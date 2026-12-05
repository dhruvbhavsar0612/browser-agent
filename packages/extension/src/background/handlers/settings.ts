import {
  ConfigService,
  CredentialVault,
  ModelsDevService,
  catalogToProviders,
  createResponse,
  credentialSecretToApiKey,
  fetchOpenAICompatibleModels,
  formatProviderErrorText,
  getBundledSnapshot,
  generateText,
  getModel,
  isCredentialProviderId,
  isModelEnabled,
  isOpenCodeProviderId,
  MissingApiKeyError,
  OPENCODE_PROVIDER_DEFAULTS,
  providerInfoFromEnabledConfig,
  resolveProviderBaseURL,
  isSecureRemoteUrl,
  type Envelope,
  type ModelDiscoverySource,
  type ModelInfo,
  type ProviderDiscoveryResult,
  type ProviderInfo,
  type VaultListEntry,
} from '@browser-agent/core'
import type { MessageBus } from '../bus.js'

export const SETTINGS_PROVIDERS = [
  'opencode-go',
  'opencode',
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'openai-compatible',
] as const

export type SettingsProviderId = (typeof SETTINGS_PROVIDERS)[number]

const MODELS_DEV_PROVIDERS = new Set<string>(['anthropic', 'openai', 'google', 'openrouter'])

export type DiscoveryStatus = {
  fetchedAt: number
  source: ModelDiscoverySource
  offline: boolean
  error?: string
}

export function parseModelRef(model: string): { providerID: string; modelID: string } {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) {
    throw new Error('Invalid model format; expected providerID/modelID')
  }
  return {
    providerID: model.slice(0, slash),
    modelID: model.slice(slash + 1),
  }
}

export function formatModelRef(providerID: string, modelID: string): string {
  return `${providerID}/${modelID}`
}

async function resolveModelOptions(
  providerID: string,
  vault: CredentialVault,
  config: ConfigService,
): Promise<{ apiKey?: string; baseURL?: string; name?: string; headers?: Record<string, string> }> {
  const cred = await vault.get(providerID)
  const cfg = await config.get()
  const providerCfg = cfg.provider[providerID]
  const options = providerCfg?.options as { baseURL?: string } | undefined

  return {
    apiKey: cred ? credentialSecretToApiKey(cred.secret, cred.type) : undefined,
    baseURL: resolveProviderBaseURL(providerID, providerCfg?.api ?? options?.baseURL),
    name:
      providerCfg?.name ??
      OPENCODE_PROVIDER_DEFAULTS[providerID as keyof typeof OPENCODE_PROVIDER_DEFAULTS]?.name ??
      providerID,
    headers: providerCfg?.options?.headers,
  }
}

export async function loadCompatibleModels(deps: {
  models: ModelsDevService
  vault: CredentialVault
  config: ConfigService
  providerID?: string
  forceRefresh?: boolean
}): Promise<ProviderDiscoveryResult> {
  const providerID = deps.providerID ?? 'openai-compatible'
  const cached = await deps.models.getCachedProvider(providerID)
  if (cached && !deps.forceRefresh) return cached
  const options = await resolveModelOptions(providerID, deps.vault, deps.config)
  const baseURL = options.baseURL?.trim()
  if (!baseURL) {
    throw new Error(`Provider "${providerID}" needs a base URL before discovery`)
  }

  try {
    const provider = await fetchOpenAICompatibleModels({
      baseURL,
      apiKey: options.apiKey,
      headers: options.headers,
      providerID,
      name: options.name ?? providerID,
    })
    const fetchedAt = Date.now()
    await deps.models.cacheProvider(provider, { fetchedAt, source: 'network' })
    return { provider, fetchedAt, source: 'network', offline: false }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    if (cached) {
      return {
        ...cached,
        source: 'cache',
        offline: true,
        error,
      }
    }
    throw err
  }
}

export async function listConnectedProviders(deps: {
  models: ModelsDevService
  vault: CredentialVault
  config: ConfigService
}): Promise<{ providers: ProviderInfo[]; discovery: Record<string, DiscoveryStatus> }> {
  const config = await deps.config.get()
  const credentials = await deps.vault.list()
  const credentialProviders = new Set(credentials.map((entry) => entry.providerId))
  const providers: ProviderInfo[] = []
  const discovery: Record<string, DiscoveryStatus> = {}

  for (const [providerID, providerConfig] of Object.entries(config.provider)) {
    if (!providerConfig.enabled) continue
    const connected = isCredentialProviderId(providerID)
      ? credentialProviders.has(providerID)
      : Boolean(
          providerConfig.api ??
          (providerConfig.options as { baseURL?: string } | undefined)?.baseURL,
        )
    if (!connected) continue
    const cached = await deps.models.getCachedProvider(providerID)
    if (cached) {
      providers.push(cached.provider)
      discovery[providerID] = {
        fetchedAt: cached.fetchedAt,
        source: cached.source,
        offline: cached.offline,
        error: cached.error,
      }
      continue
    }

    // Config-enabled models must still appear in pickers if discovery cache is cold.
    const synthesized = providerInfoFromEnabledConfig(providerID, config)
    if (synthesized) {
      providers.push(synthesized)
    }
  }

  return { providers, discovery }
}

export async function discoverProviderModels(
  providerID: string,
  deps: {
    models: ModelsDevService
    vault: CredentialVault
    config: ConfigService
  },
  opts?: { forceRefresh?: boolean },
): Promise<ProviderDiscoveryResult> {
  const config = await deps.config.get()
  const providerConfig = config.provider[providerID]
  if (!providerConfig?.enabled) {
    throw new Error(`Enable provider "${providerID}" before discovering models`)
  }

  if (MODELS_DEV_PROVIDERS.has(providerID) || isOpenCodeProviderId(providerID)) {
    if (!(await deps.vault.get(providerID))) {
      throw new Error(`Connect provider "${providerID}" before discovering models`)
    }
    if (MODELS_DEV_PROVIDERS.has(providerID)) {
      return deps.models.discoverProvider(providerID, {
        forceRefresh: opts?.forceRefresh,
      })
    }
  }

  return loadCompatibleModels({
    ...deps,
    providerID,
    forceRefresh: opts?.forceRefresh,
  })
}

const PREFERRED_PROBE_MODELS: Record<string, readonly string[]> = {
  anthropic: [
    'claude-haiku-4-5-20251001',
    'claude-haiku-4-5',
    'claude-3-5-haiku-latest',
    'claude-sonnet-4-5',
    'claude-sonnet-4-5-20250929',
    'claude-sonnet-4-6',
  ],
  openai: [
    'gpt-4o-mini',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'gpt-5-mini',
    'gpt-5.4-nano',
    'gpt-3.5-turbo',
  ],
  google: [
    'gemini-2.5-flash',
    'gemini-2.0-flash',
    'gemini-2.5-flash-lite',
    'gemini-flash-lite-latest',
  ],
  openrouter: [
    'openai/gpt-4o-mini',
    'openai/gpt-4.1-nano',
    'google/gemini-2.5-flash',
    'meta-llama/llama-3.1-8b-instruct',
  ],
}

export function pickProbeModelId(providerId: string, models: ModelInfo[]): string {
  const byId = new Set(models.map((m) => m.id))
  const preferred = PREFERRED_PROBE_MODELS[providerId] ?? []
  for (const candidate of preferred) {
    if (byId.has(candidate)) return candidate
  }

  if (providerId === 'anthropic') {
    const haiku = models.find((m) => /haiku/i.test(m.id))
    if (haiku) return haiku.id
    const sonnet = models.find((m) => /sonnet/i.test(m.id))
    if (sonnet) return sonnet.id
  }

  if (providerId === 'openai') {
    const standard = models.find(
      (m) => /^gpt-/i.test(m.id) && !/image|realtime|audio|search|deep-research|pro$/i.test(m.id),
    )
    if (standard) return standard.id
  }

  if (providerId === 'google') {
    const flash = models.find((m) => /flash/i.test(m.id) && !/image/i.test(m.id))
    if (flash) return flash.id
  }

  return models[0]?.id ?? ''
}

async function fetchAnthropicFallbackModelId(apiKey: string, baseURL?: string): Promise<string | null> {
  try {
    const root = (baseURL?.trim() || 'https://api.anthropic.com/v1').replace(/\/+$/, '')
    const res = await fetch(`${root}/models`, {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        Accept: 'application/json',
      },
    })
    if (!res.ok) return null
    const body = (await res.json()) as { data?: Array<{ id?: string }> }
    const ids = (body.data ?? []).map((item) => item.id).filter((id): id is string => Boolean(id))
    if (ids.length === 0) return null
    const haiku = ids.find((id) => /haiku/i.test(id))
    if (haiku) return haiku
    const sonnet = ids.find((id) => /sonnet/i.test(id))
    return sonnet ?? ids[0] ?? null
  } catch {
    return null
  }
}

export async function runModelTest(
  providerID: string,
  modelID: string,
  deps: { vault: CredentialVault; config: ConfigService },
): Promise<{ ok: boolean; text?: string; error?: string }> {
  let providerName = providerID
  let baseURL: string | undefined
  let credentialType: 'api' | 'oauth' | undefined
  try {
    const appConfig = await deps.config.get()
    if (!isModelEnabled(appConfig, providerID, modelID)) {
      throw new Error(`Model "${providerID}/${modelID}" is not enabled`)
    }
    const cred = await deps.vault.get(providerID)
    credentialType = cred?.type
    const options = await resolveModelOptions(providerID, deps.vault, deps.config)
    providerName = options.name ?? providerID
    baseURL = options.baseURL
    const model = await getModel(providerID, modelID, {
      ...options,
      sessionID: 'model-test',
      requestID: 'model-test',
    })
    const result = await generateText({
      model,
      prompt: 'ping',
      maxOutputTokens: 16,
    })
    const text = result.text.trim()
    return { ok: true, text: text || '(empty response)' }
  } catch (err) {
    if (err instanceof MissingApiKeyError) {
      return { ok: false, error: err.message }
    }
    return {
      ok: false,
      error: formatProviderErrorText(err, {
        providerId: providerID,
        providerName,
        modelId: modelID,
        baseURL,
        credentialType,
      }),
    }
  }
}

export type ProviderConnectionDraft = {
  providerId: string
  name?: string
  api?: string
  secret?: string
  headers?: Record<string, string>
}

/** Test a connection without saving its endpoint or credential. */
export async function probeProviderConnection(
  draft: ProviderConnectionDraft,
  deps: { vault: CredentialVault },
): Promise<{ provider: ProviderInfo; text: string }> {
  const providerId = draft.providerId.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(providerId)) {
    throw new Error(
      'Provider ID must use lowercase letters, numbers, dots, dashes, or underscores.',
    )
  }

  const configuredSecret = draft.secret?.trim()
  const storedCredential = configuredSecret ? null : await deps.vault.get(providerId)
  const credentialType: 'api' | 'oauth' | undefined = configuredSecret
    ? 'api'
    : storedCredential?.type
  const apiKey = configuredSecret
    ? configuredSecret
    : storedCredential
      ? credentialSecretToApiKey(storedCredential.secret, storedCredential.type)
      : undefined
  const baseURL = resolveProviderBaseURL(providerId, draft.api)
  const providerName = draft.name?.trim() || providerId

  if (providerId === 'anthropic' && apiKey?.startsWith('sk-ant-oat')) {
    throw new Error(
      [
        'Claude OAuth token cannot be used as an Anthropic API key',
        'Keys starting with "sk-ant-oat" are Claude CLI OAuth tokens, which Anthropic blocks for direct browser API requests.',
        'How to fix: Create a standard API key (starts with sk-ant-api) at https://console.anthropic.com/settings/keys and paste it here.',
        'Details: provider=anthropic | token_prefix=sk-ant-oat',
      ].join('\n'),
    )
  }

  const headers = draft.headers ?? {}
  for (const [name, value] of Object.entries(headers)) {
    if (!name.trim() || typeof value !== 'string') {
      throw new Error('Advanced headers must be named string values.')
    }
    if (/^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token)$/i.test(name)) {
      throw new Error(`Store secret header “${name}” in the encrypted credential vault.`)
    }
  }

  if (baseURL && !isSecureRemoteUrl(baseURL)) {
    throw new Error('Provider URLs must use HTTPS. HTTP is allowed for localhost only.')
  }

  let provider: ProviderInfo
  let testModelId: string
  const catalogProviders = catalogToProviders(getBundledSnapshot())
  const catalogProvider = catalogProviders.find((item) => item.id === providerId)

  if (MODELS_DEV_PROVIDERS.has(providerId)) {
    if (!apiKey) throw new Error(`Add an API key for ${draft.name?.trim() || providerId} first.`)
    if (!catalogProvider?.models[0]) {
      throw new Error(`No bundled test model is available for ${providerId}.`)
    }
    provider = {
      ...catalogProvider,
      name: draft.name?.trim() || catalogProvider.name,
    }
    testModelId = pickProbeModelId(providerId, catalogProvider.models)
  } else {
    const resolvedURL = baseURL?.trim()
    if (!resolvedURL) {
      throw new Error('Add a provider URL before testing this connection.')
    }
    if (isCredentialProviderId(providerId) && !apiKey) {
      throw new Error(`Add an API key for ${draft.name?.trim() || providerId} first.`)
    }
    try {
      provider = await fetchOpenAICompatibleModels({
        baseURL: resolvedURL,
        apiKey,
        headers,
        providerID: providerId,
        name: providerName,
      })
    } catch (err) {
      throw new Error(
        formatProviderErrorText(err, {
          providerId,
          providerName,
          baseURL: resolvedURL,
          credentialType,
        }),
      )
    }
    testModelId = pickProbeModelId(providerId, provider.models)
    if (!testModelId) throw new Error('The provider returned no models.')
  }

  const runProbe = async (modelIdToTest: string) => {
    const model = await getModel(providerId, modelIdToTest, {
      apiKey,
      baseURL,
      headers,
      name: draft.name?.trim() || provider.name,
      sessionID: 'provider-connection-test',
      requestID: 'provider-connection-test',
    })
    return generateText({
      model,
      prompt: 'Reply with exactly: connected',
      maxOutputTokens: 32,
    })
  }

  try {
    const result = await runProbe(testModelId)
    return { provider, text: result.text.trim() || 'Connection succeeded.' }
  } catch (err) {
    // If Anthropic's bundled probe model isn't enabled on this account, query /v1/models and retry once.
    const status = (err as { statusCode?: number; status?: number } | null)?.statusCode
    if (providerId === 'anthropic' && apiKey && (status === 404 || /not_found/i.test(String(err)))) {
      const fallbackModelId = await fetchAnthropicFallbackModelId(apiKey, baseURL)
      if (fallbackModelId && fallbackModelId !== testModelId) {
        try {
          const retryResult = await runProbe(fallbackModelId)
          return { provider, text: retryResult.text.trim() || 'Connection succeeded.' }
        } catch (retryErr) {
          throw new Error(
            formatProviderErrorText(retryErr, {
              providerId,
              providerName: provider.name,
              modelId: fallbackModelId,
              baseURL,
              credentialType,
            }),
          )
        }
      }
    }
    throw new Error(
      formatProviderErrorText(err, {
        providerId,
        providerName: provider.name,
        modelId: testModelId,
        baseURL,
        credentialType,
      }),
    )
  }
}

async function connectProviderDraft(
  draft: ProviderConnectionDraft,
  deps: { vault: CredentialVault; models: ModelsDevService; config: ConfigService },
): Promise<{
  provider: ProviderInfo
  config: Awaited<ReturnType<ConfigService['get']>>
  entries: VaultListEntry[]
}> {
  const providerId = draft.providerId.trim().toLowerCase()
  const probe = await probeProviderConnection(draft, deps)
  const cfg = await deps.config.get()
  const secret = draft.secret?.trim()

  const existingModels = cfg.provider[providerId]?.models ?? {}
  const models = Object.fromEntries(
    probe.provider.models.map((model) => [
      model.id,
      {
        ...existingModels[model.id],
        name: model.name,
        tool_call: model.toolCall,
        enabled: existingModels[model.id]?.enabled ?? false,
      },
    ]),
  )
  const previousCredential = secret ? await deps.vault.get(providerId, 'api') : undefined
  const previousOAuth = secret ? await deps.vault.get(providerId, 'oauth') : undefined
  if (secret) {
    await deps.vault.set(providerId, secret, 'api')
    // Clear stale OAuth token so the verified API key is not shadowed by an unusable OAuth session.
    if (previousOAuth) await deps.vault.delete(providerId, 'oauth')
  }
  let providerConfig: Awaited<ReturnType<ConfigService['get']>>
  try {
    providerConfig = await deps.config.set({
      provider: {
        [providerId]: {
          enabled: true,
          name: draft.name?.trim() || providerId,
          ...(draft.api?.trim() ? { api: draft.api.trim() } : {}),
          options: { headers: draft.headers ?? {} },
          models,
        },
      },
    })
  } catch (error) {
    if (secret) {
      if (previousCredential) await deps.vault.set(providerId, previousCredential.secret, 'api')
      else await deps.vault.delete(providerId, 'api')
      if (previousOAuth) await deps.vault.set(providerId, previousOAuth.secret, 'oauth')
    }
    throw error
  }
  await deps.models.cacheProvider(probe.provider, { source: 'network' })
  return { provider: probe.provider, config: providerConfig, entries: await deps.vault.list() }
}

export interface SettingsHandlerDeps {
  vault: CredentialVault
  models: ModelsDevService
  config: ConfigService
}

export function registerSettingsHandlers(bus: MessageBus, deps: SettingsHandlerDeps): void {
  const { vault, models, config } = deps

  bus
    .on('vault.set', async (message) => {
      const payload = (message.payload ?? {}) as {
        providerId?: string
        secret?: string
        type?: 'api' | 'oauth'
      }
      const providerId = payload.providerId?.trim()
      const secret = payload.secret?.trim()
      if (!providerId || !secret) {
        throw new Error('providerId and secret are required')
      }
      await vault.set(providerId, secret, payload.type ?? 'api')
      const entries = await vault.list()
      return createResponse(message, 'vault.set', { ok: true, entries })
    })
    .on('vault.list', async (message) => {
      const entries: VaultListEntry[] = await vault.list()
      return createResponse(message, 'vault.list', { entries })
    })
    .on('vault.delete', async (message) => {
      const payload = (message.payload ?? {}) as {
        providerId?: string
        type?: 'api' | 'oauth'
      }
      const providerId = payload.providerId?.trim()
      if (!providerId) {
        throw new Error('providerId is required')
      }
      await vault.delete(providerId, payload.type)
      const entries = await vault.list()
      return createResponse(message, 'vault.delete', { ok: true, entries })
    })
    .on('vault.clear', async (message) => {
      await vault.clear()
      return createResponse(message, 'vault.clear', { ok: true, entries: [] })
    })
    .on('models.list', async (message) => {
      const { providers, discovery } = await listConnectedProviders({ models, vault, config })
      return createResponse(message, 'models.list', {
        providers,
        discovery,
      })
    })
    .on('models.discover', async (message) => {
      const payload = (message.payload ?? {}) as {
        providerId?: string
        forceRefresh?: boolean
      }
      const providerId = payload.providerId?.trim()
      if (!providerId) throw new Error('providerId is required')
      const result = await discoverProviderModels(
        providerId,
        { models, vault, config },
        { forceRefresh: payload.forceRefresh ?? true },
      )
      return createResponse(message, 'models.discover', result)
    })
    .on('provider.test', async (message) => {
      const draft = (message.payload ?? {}) as ProviderConnectionDraft
      const result = await probeProviderConnection(draft, { vault })
      return createResponse(message, 'provider.test', result)
    })
    .on('provider.connect', async (message) => {
      const draft = (message.payload ?? {}) as ProviderConnectionDraft
      const result = await connectProviderDraft(draft, { vault, models, config })
      return createResponse(message, 'provider.connect', result)
    })
    .on('model.test', async (message) => {
      const payload = (message.payload ?? {}) as {
        providerID?: string
        modelID?: string
        model?: string
      }

      let providerID = payload.providerID?.trim()
      let modelID = payload.modelID?.trim()

      if (payload.model?.trim()) {
        ;({ providerID, modelID } = parseModelRef(payload.model.trim()))
      }

      if (!providerID || !modelID) {
        const cfg = await config.get()
        if (!cfg.model?.trim()) {
          throw new Error('No model selected; set a default model or pass providerID/modelID')
        }
        ;({ providerID, modelID } = parseModelRef(cfg.model.trim()))
      }

      const result = await runModelTest(providerID, modelID, { vault, config })
      return createResponse(message, 'model.test', result)
    })
}

/** @internal test helper — invoke a registered handler without chrome.runtime */
export async function dispatchSettingsMessage(
  bus: MessageBus,
  message: Envelope,
): Promise<Envelope> {
  return bus.dispatch(message, {} as chrome.runtime.MessageSender)
}
