import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  SENSITIVE_DEFAULT_RULES,
  SESSION_CHANGE_CHANNEL,
  evaluate,
  fromConfig,
  isCredentialProviderId,
  listEnabledModelGroups,
  rulesForExecutionMode,
  type AppConfigType,
  type CompactionConfigType,
  type ModelDiscoverySource,
  type ModelInfo,
  type ProviderInfo,
  type ReasoningEffortType,
  type VaultListEntry,
} from '@browser-agent/core'
import { sendRequest } from './client.js'
import { ErrorBanner } from './ErrorBanner.js'
import { RemoteMcpSettings } from './RemoteMcpSettings.js'
import { useTheme, type ThemeMode } from './ThemeProvider.js'
import './Settings.css'

type BuiltInProviderMeta = {
  id: string
  label: string
  keyHint: string
  keyLink?: string
  keyLinkLabel?: string
  placeholder: string
  authNote?: string
}

const KEY_PROVIDERS: readonly BuiltInProviderMeta[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    keyHint: 'Create an API key in Anthropic Console.',
    keyLink: 'https://console.anthropic.com/settings/keys',
    keyLinkLabel: 'console.anthropic.com',
    placeholder: 'sk-ant-api…',
    authNote:
      'Uses Anthropic API keys directly. Claude Pro/Max web subscriptions do not provide third-party OAuth API access.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    keyHint: 'Create an API key in the OpenAI Platform dashboard.',
    keyLink: 'https://platform.openai.com/api-keys',
    keyLinkLabel: 'platform.openai.com',
    placeholder: 'sk-proj-…',
    authNote:
      'Uses OpenAI Platform API keys. Consumer ChatGPT Plus/Pro web logins cannot call api.openai.com directly.',
  },
  {
    id: 'google',
    label: 'Google AI Studio (Gemini)',
    keyHint: 'Create a Gemini API key in Google AI Studio.',
    keyLink: 'https://aistudio.google.com/apikey',
    keyLinkLabel: 'aistudio.google.com',
    placeholder: 'AIza…',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    keyHint: 'Access Claude, GPT, Gemini, and open models with one key.',
    keyLink: 'https://openrouter.ai/keys',
    keyLinkLabel: 'openrouter.ai',
    placeholder: 'sk-or-…',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    keyHint: 'Low-cost open coding models. Subscribe at opencode.ai, then paste your API key.',
    keyLink: 'https://opencode.ai/docs/go',
    keyLinkLabel: 'opencode.ai/docs/go',
    placeholder: 'sk-…',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    keyHint: 'OpenCode Zen models. Get an API key from the OpenCode console.',
    keyLink: 'https://opencode.ai/docs/zen',
    keyLinkLabel: 'opencode.ai/docs/zen',
    placeholder: 'sk-…',
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    keyHint: 'Connect Ollama, LM Studio, vLLM, or any OpenAI-compatible HTTP endpoint.',
    placeholder: 'Optional for local servers',
  },
] as const

const RECOMMENDED_MODEL_PATTERNS: Record<string, RegExp[]> = {
  anthropic: [/^claude-sonnet-4-[56]$/i, /^claude-haiku-4-5/i, /^claude-opus-4-[567]$/i],
  openai: [/^gpt-4o-mini$/i, /^gpt-4\.1$/i, /^gpt-4\.1-mini$/i, /^gpt-4o$/i, /^gpt-5-mini$/i],
  google: [/^gemini-2\.5-flash$/i, /^gemini-2\.5-pro$/i, /^gemini-2\.0-flash$/i],
  openrouter: [
    /^anthropic\/claude-sonnet/i,
    /^openai\/gpt-4o-mini/i,
    /^google\/gemini-2\.5-flash$/i,
  ],
}

const NAV_SECTIONS = [
  { id: 'providers', label: 'Providers' },
  { id: 'defaults', label: 'Defaults' },
  { id: 'agent', label: 'Agent' },
  { id: 'mcp', label: 'MCP' },
  { id: 'chat-backup', label: 'Chat backup' },
  { id: 'permissions', label: 'Permissions' },
] as const

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const DRIVE_BACKUP_CONNECTED_KEY = 'browser-agent.drive-backup-connected'

type KeyProviderId = string
type OAuthProviderId = 'openai' | 'anthropic'
type DiscoveryStatus = {
  fetchedAt: number
  source: ModelDiscoverySource
  offline: boolean
  error?: string
}

type TestState = 'idle' | 'testing' | 'ok' | 'error'

function hasKey(
  entries: VaultListEntry[],
  providerId: string,
  type: 'api' | 'oauth' = 'api',
): boolean {
  return entries.some((entry) => entry.providerId === providerId && entry.type === type)
}

function hasAnyCredential(entries: VaultListEntry[], providerId: string): boolean {
  return entries.some((entry) => entry.providerId === providerId)
}

function modelLabel(model: {
  name: string
  toolCall: boolean
  vision: boolean
  context: number
}): string {
  const tags: string[] = []
  if (model.toolCall) tags.push('tools')
  if (model.vision) tags.push('vision')
  if (model.context > 0) tags.push(`${Math.round(model.context / 1000)}k ctx`)
  return tags.length > 0 ? `${model.name} (${tags.join(', ')})` : model.name
}

function pickRecommendedModels(providerId: string, models: ModelInfo[]): ModelInfo[] {
  const patterns = RECOMMENDED_MODEL_PATTERNS[providerId]
  if (patterns) {
    const picked: ModelInfo[] = []
    for (const pattern of patterns) {
      const match = models.find((m) => pattern.test(m.id) && !picked.some((p) => p.id === m.id))
      if (match) picked.push(match)
      if (picked.length >= 3) break
    }
    if (picked.length > 0) return picked
  }
  const toolCapable = models.filter((m) => m.toolCall)
  return (toolCapable.length > 0 ? toolCapable : models).slice(0, 3)
}

function ProviderModelPreview({ provider }: { provider: ProviderInfo }) {
  const models = provider.models.slice(0, 5)
  if (models.length === 0) return null
  return (
    <div className="settings-model-preview" aria-label="Discovered models">
      {models.map((model) => (
        <span key={model.id} title={model.id}>
          {model.name}
        </span>
      ))}
      {provider.models.length > models.length ? (
        <span className="settings-model-preview-more">
          +{provider.models.length - models.length} more
        </span>
      ) : null}
    </div>
  )
}

export function SettingsView() {
  const { mode, setMode } = useTheme()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [providerErrors, setProviderErrors] = useState<Record<string, string>>({})
  const [providerNotices, setProviderNotices] = useState<Record<string, string>>({})
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({})
  const [chatBackupBusy, setChatBackupBusy] = useState(false)
  const [chatBackupMessage, setChatBackupMessage] = useState('')
  const [chatBackupError, setChatBackupError] = useState<string | null>(null)
  const [driveBackupBusy, setDriveBackupBusy] = useState(false)
  const [driveBackupMessage, setDriveBackupMessage] = useState('')
  const [driveBackupError, setDriveBackupError] = useState<string | null>(null)
  const [driveBackupConnected, setDriveBackupConnected] = useState(false)
  const [vaultEntries, setVaultEntries] = useState<VaultListEntry[]>([])
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [discovery, setDiscovery] = useState<Record<string, DiscoveryStatus>>({})
  const [config, setConfig] = useState<AppConfigType | null>(null)
  const [keyInputs, setKeyInputs] = useState<Partial<Record<KeyProviderId, string>>>({})
  const [baseURL, setBaseURL] = useState('')
  const [customHeadersJson, setCustomHeadersJson] = useState('')
  const [customURLs, setCustomURLs] = useState<Record<string, string>>({})
  const [customDraft, setCustomDraft] = useState({
    id: '',
    name: '',
    api: '',
    secret: '',
    headers: '',
  })
  const [customProbe, setCustomProbe] = useState<ProviderInfo | null>(null)
  const [probeProviders, setProbeProviders] = useState<Record<string, ProviderInfo>>({})
  const [providerNameDrafts, setProviderNameDrafts] = useState<Record<string, string>>({})
  const [providerHeaderDrafts, setProviderHeaderDrafts] = useState<Record<string, string>>({})
  const [openProviderId, setOpenProviderId] = useState<string | null>('anthropic')
  const [modelSearch, setModelSearch] = useState<Record<string, string>>({})
  const [selectedModel, setSelectedModel] = useState('')
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [savingModel, setSavingModel] = useState(false)
  const [refreshingProvider, setRefreshingProvider] = useState<string | null>(null)
  const [testingProvider, setTestingProvider] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>('idle')
  const [testMessage, setTestMessage] = useState('')
  const [oauthBusy, setOauthBusy] = useState<OAuthProviderId | null>(null)
  const [compactionDraft, setCompactionDraft] = useState<CompactionConfigType | null>(null)
  const [savingCompaction, setSavingCompaction] = useState(false)
  const [compactionSaved, setCompactionSaved] = useState(false)
  const [activeSection, setActiveSection] = useState<string>('providers')
  const mainRef = useRef<HTMLElement>(null)
  const driveBackupConfigured = Boolean(chrome.runtime.getManifest().oauth2?.client_id)

  const setProviderError = useCallback((key: string, message: string | null) => {
    setProviderErrors((prev) => {
      if (!message) {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      return { ...prev, [key]: message }
    })
  }, [])

  const setProviderNotice = useCallback((key: string, message: string | null) => {
    setProviderNotices((prev) => {
      if (!message) {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      }
      return { ...prev, [key]: message }
    })
  }, [])

  const applyModelsResponse = useCallback((modelsRes: Awaited<ReturnType<typeof sendRequest>>) => {
    if (modelsRes.type === 'error') {
      throw new Error(String((modelsRes.payload as { message?: string })?.message))
    }
    const catalog = ((modelsRes.payload as { providers?: ProviderInfo[] })?.providers ??
      []) as ProviderInfo[]
    const statuses = (modelsRes.payload as { discovery?: Record<string, DiscoveryStatus> })
      ?.discovery
    setProviders(catalog)
    setDiscovery(statuses ?? {})
  }, [])

  const refreshModels = useCallback(
    async (providerId: string, opts?: { forceRefresh?: boolean }) => {
      setRefreshingProvider(providerId)
      setProviderError(providerId, null)
      try {
        const modelsRes = await sendRequest('models.discover', {
          providerId,
          forceRefresh: opts?.forceRefresh ?? true,
        })
        if (modelsRes.type === 'error') {
          throw new Error(String((modelsRes.payload as { message?: string })?.message))
        }
        const result = modelsRes.payload as DiscoveryStatus & { provider: ProviderInfo }
        setProviders((prev) => [
          result.provider,
          ...prev.filter((provider) => provider.id !== result.provider.id),
        ])
        setDiscovery((prev) => ({
          ...prev,
          [providerId]: {
            fetchedAt: result.fetchedAt,
            source: result.source,
            offline: result.offline,
            error: result.error,
          },
        }))
      } finally {
        setRefreshingProvider(null)
      }
    },
    [setProviderError],
  )

  const load = useCallback(async () => {
    setError(null)
    try {
      const [vaultRes, modelsRes, configRes] = await Promise.all([
        sendRequest('vault.list'),
        sendRequest('models.list'),
        sendRequest('config.get'),
      ])

      if (vaultRes.type === 'error')
        throw new Error(String((vaultRes.payload as { message?: string })?.message))
      if (configRes.type === 'error')
        throw new Error(String((configRes.payload as { message?: string })?.message))

      const entries = ((vaultRes.payload as { entries?: VaultListEntry[] })?.entries ??
        []) as VaultListEntry[]
      const cfg = configRes.payload as AppConfigType

      applyModelsResponse(modelsRes)
      setVaultEntries(entries)
      setConfig(cfg)
      setCompactionDraft(cfg.compaction)
      setOpenProviderId(
        Object.entries(cfg.provider).find(([, item]) => item.enabled)?.[0] ?? 'anthropic',
      )
      setSelectedModel(cfg.model ?? '')
      setBaseURL(
        cfg.provider['openai-compatible']?.api ??
          (cfg.provider['openai-compatible']?.options as { baseURL?: string } | undefined)
            ?.baseURL ??
          '',
      )
      const compatibleHeaders = cfg.provider['openai-compatible']?.options?.headers
      setCustomHeadersJson(
        compatibleHeaders && Object.keys(compatibleHeaders).length > 0
          ? JSON.stringify(compatibleHeaders, null, 2)
          : '',
      )
      setCustomURLs(
        Object.fromEntries(
          Object.entries(cfg.provider)
            .filter(([id]) => !KEY_PROVIDERS.some((provider) => provider.id === id))
            .map(([id, provider]) => [
              id,
              provider.api ?? (provider.options as { baseURL?: string } | undefined)?.baseURL ?? '',
            ]),
        ),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [applyModelsResponse])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void chrome.storage.local
      .get(DRIVE_BACKUP_CONNECTED_KEY)
      .then((result) => setDriveBackupConnected(result[DRIVE_BACKUP_CONNECTED_KEY] === true))
      .catch(() => setDriveBackupConnected(false))
  }, [])

  useEffect(() => {
    if (config && !savingCompaction) {
      setCompactionDraft(config.compaction)
    }
  }, [config, savingCompaction])

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id)
          }
        }
      },
      { rootMargin: '-20% 0px -70% 0px' },
    )
    const ids = NAV_SECTIONS.map((s) => s.id)
    for (const id of ids) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [loading])

  const modelOptions = useMemo(() => {
    if (!config) return []
    const connections = Object.fromEntries(
      Object.keys(config.provider).map((providerId) => [
        providerId,
        {
          hasCredential: hasAnyCredential(vaultEntries, providerId),
          hasEndpoint: Boolean(
            config.provider[providerId]?.api ??
              (config.provider[providerId]?.options as { baseURL?: string } | undefined)?.baseURL ??
              (providerId === 'openai-compatible'
                ? baseURL.trim()
                : customURLs[providerId]?.trim()),
          ),
        },
      ]),
    )
    return listEnabledModelGroups(config, providers, { connections })
  }, [baseURL, config, customURLs, providers, vaultEntries])

  const readiness = useMemo(() => {
    const connectedCount = KEY_PROVIDERS.filter((p) => {
      if (p.id === 'openai-compatible') {
        const url =
          config?.provider[p.id]?.api ??
          (config?.provider[p.id]?.options as { baseURL?: string } | undefined)?.baseURL ??
          ''
        return Boolean(url.trim())
      }
      return hasAnyCredential(vaultEntries, p.id)
    }).length
    const customConnectedCount = Object.entries(config?.provider ?? {}).filter(
      ([id, p]) =>
        !KEY_PROVIDERS.some((b) => b.id === id) &&
        Boolean(p.api ?? (p.options as { baseURL?: string } | undefined)?.baseURL),
    ).length
    const enabledModelCount = modelOptions.reduce((sum, group) => sum + group.models.length, 0)
    return {
      connectedProviders: connectedCount + customConnectedCount,
      enabledModels: enabledModelCount,
      defaultModel: selectedModel || null,
    }
  }, [config, modelOptions, selectedModel, vaultEntries])

  function readHeaderDraft(raw: string): Record<string, string> {
    if (!raw.trim()) return {}
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(
        'Invalid JSON in Request headers.\nCheck for missing quotes or trailing commas.\nHow to fix: Enter a JSON object like {"X-Custom-Header": "value"}, or clear the field.',
      )
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request headers must be a JSON object with string values.')
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`Header “${name}” must be a string.`)
      if (/^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token)$/i.test(name)) {
        throw new Error(`Store secret header “${name}” in the API key field instead.`)
      }
      headers[name] = value
    }
    return headers
  }

  async function testProviderConnection(
    providerId: string,
    draft: { name?: string; api?: string; secret?: string; headers?: Record<string, string> },
    draftKey = providerId,
  ) {
    setTestingProvider(draftKey)
    setProviderError(draftKey, null)
    setProviderNotice(draftKey, null)
    try {
      const response = await sendRequest('provider.test', { providerId, ...draft })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { provider: ProviderInfo }
      setProbeProviders((prev) => ({ ...prev, [draftKey]: result.provider }))
      if (draftKey === 'custom-draft') setCustomProbe(result.provider)
      setProviderNotice(
        draftKey,
        `Test succeeded (${result.provider.models.length} models found). Click "Verify & connect" to save.`,
      )
    } catch (err) {
      setProbeProviders((prev) => {
        const next = { ...prev }
        delete next[draftKey]
        return next
      })
      if (draftKey === 'custom-draft') setCustomProbe(null)
      setProviderError(draftKey, err instanceof Error ? err.message : String(err))
    } finally {
      setTestingProvider(null)
    }
  }

  async function connectProvider(
    providerId: string,
    draft: { name?: string; api?: string; secret?: string; headers?: Record<string, string> },
    draftKey = providerId,
  ): Promise<boolean> {
    setSavingKey(draftKey)
    setProviderError(draftKey, null)
    setProviderNotice(draftKey, null)
    try {
      const response = await sendRequest('provider.connect', { providerId, ...draft })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as {
        provider: ProviderInfo
        config: AppConfigType
        entries: VaultListEntry[]
      }
      setConfig(result.config)
      setVaultEntries(result.entries)
      setProviders((prev) => [
        result.provider,
        ...prev.filter((provider) => provider.id !== result.provider.id),
      ])
      setDiscovery((prev) => ({
        ...prev,
        [providerId]: { fetchedAt: Date.now(), source: 'network', offline: false },
      }))
      setKeyInputs((prev) => ({ ...prev, [providerId]: '' }))
      setProbeProviders((prev) => {
        const next = { ...prev }
        delete next[draftKey]
        return next
      })
      if (draftKey === 'custom-draft') setCustomProbe(null)
      const enabledNow = Object.values(result.config.provider[providerId]?.models ?? {}).filter(
        (m) => m.enabled,
      ).length
      setProviderNotice(
        draftKey,
        enabledNow > 0
          ? `Connected and enabled. ${enabledNow} model${enabledNow === 1 ? '' : 's'} active.`
          : `Connected! ${result.provider.models.length} models discovered — enable at least one model below to use in Chat.`,
      )
      return true
    } catch (err) {
      setProviderError(draftKey, err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSavingKey(null)
    }
  }

  function clearedRoutingPatch(
    cfg: AppConfigType,
    matches: (ref: string) => boolean,
  ): { small_model?: null; routing?: Record<string, null> } {
    const patch: { small_model?: null; routing?: Record<string, null> } = {}
    if (cfg.small_model && matches(cfg.small_model)) {
      patch.small_model = null
    }
    const routingPatch: Record<string, null> = {}
    const routing = cfg.routing
    if (routing) {
      for (const key of ['system1Model', 'system2Model', 'researchModel', 'actorModel'] as const) {
        const value = routing[key]
        if (value && matches(value)) routingPatch[key] = null
      }
    }
    if (Object.keys(routingPatch).length > 0) {
      patch.routing = routingPatch
    }
    return patch
  }

  async function toggleProvider(providerId: string, enabled: boolean) {
    if (!config) return
    setProviderError(providerId, null)
    const clearsDefault = !enabled && config.model?.startsWith(`${providerId}/`)
    const routingCleanup = !enabled
      ? clearedRoutingPatch(config, (ref) => ref.startsWith(`${providerId}/`))
      : {}
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : undefined,
        ...routingCleanup,
        provider: { [providerId]: { enabled } },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const next = response.payload as AppConfigType
      setConfig(next)
      if (clearsDefault) {
        setSelectedModel('')
      }
      if (!enabled) {
        setProviders((prev) => prev.filter((provider) => provider.id !== providerId))
        setDiscovery((prev) => {
          const nextDiscovery = { ...prev }
          delete nextDiscovery[providerId]
          return nextDiscovery
        })
      }
      if (enabled) {
        const connected = isCredentialProviderId(providerId)
          ? hasAnyCredential(vaultEntries, providerId)
          : Boolean(
              next.provider[providerId]?.api ??
                (next.provider[providerId]?.options as { baseURL?: string } | undefined)?.baseURL,
            )
        if (connected) await refreshModels(providerId, { forceRefresh: false })
      }
    } catch (err) {
      setProviderError(providerId, err instanceof Error ? err.message : String(err))
    }
  }

  async function setModelEnabled(provider: ProviderInfo, modelId: string, enabled: boolean) {
    if (!config) return
    const model = provider.models.find((item) => item.id === modelId)
    if (!model) return
    const ref = `${provider.id}/${model.id}`
    const clearsDefault = !enabled && config.model === ref
    const setsFirstDefault = enabled && !config.model?.trim()
    const routingCleanup = !enabled ? clearedRoutingPatch(config, (val) => val === ref) : {}
    setProviderError(provider.id, null)
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : setsFirstDefault ? ref : undefined,
        ...routingCleanup,
        provider: {
          [provider.id]: {
            models: {
              [model.id]: {
                enabled,
                name: model.name,
                tool_call: model.toolCall,
              },
            },
          },
        },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const updated = response.payload as AppConfigType
      setConfig(updated)
      if (clearsDefault) setSelectedModel('')
      else if (setsFirstDefault) setSelectedModel(ref)
    } catch (err) {
      setProviderError(provider.id, err instanceof Error ? err.message : String(err))
    }
  }

  async function enableRecommendedModels(provider: ProviderInfo) {
    if (!config) return
    const recommended = pickRecommendedModels(provider.id, provider.models)
    if (recommended.length === 0) return
    const models = Object.fromEntries(
      recommended.map((model) => [
        model.id,
        { enabled: true, name: model.name, tool_call: model.toolCall },
      ]),
    )
    const firstRef = `${provider.id}/${recommended[0]!.id}`
    const setsFirstDefault = !config.model?.trim()
    setProviderError(provider.id, null)
    try {
      const response = await sendRequest('config.set', {
        model: setsFirstDefault ? firstRef : undefined,
        provider: { [provider.id]: { models } },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
      if (setsFirstDefault) setSelectedModel(firstRef)
      setProviderNotice(
        provider.id,
        `Enabled ${recommended.map((m) => m.name).join(', ')}${setsFirstDefault ? ' and set default model.' : '.'}`,
      )
    } catch (err) {
      setProviderError(provider.id, err instanceof Error ? err.message : String(err))
    }
  }

  async function setAllModelsEnabled(provider: ProviderInfo, enabled: boolean) {
    if (!config) return
    const clearsDefault = !enabled && config.model?.startsWith(`${provider.id}/`)
    const routingCleanup = !enabled
      ? clearedRoutingPatch(config, (ref) => ref.startsWith(`${provider.id}/`))
      : {}
    const models = Object.fromEntries(
      provider.models.map((model) => [
        model.id,
        { enabled, name: model.name, tool_call: model.toolCall },
      ]),
    )
    setProviderError(provider.id, null)
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : undefined,
        ...routingCleanup,
        provider: { [provider.id]: { models } },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
      if (clearsDefault) setSelectedModel('')
    } catch (err) {
      setProviderError(provider.id, err instanceof Error ? err.message : String(err))
    }
  }

  async function setModelReasoningEffort(
    provider: ProviderInfo,
    modelId: string,
    effort: ReasoningEffortType | '',
  ) {
    if (!config) return
    setProviderError(provider.id, null)
    try {
      const response = await sendRequest('config.set', {
        provider: {
          [provider.id]: {
            models: {
              [modelId]: {
                reasoning_effort: effort as ReasoningEffortType,
              },
            },
          },
        },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
    } catch (err) {
      setProviderError(provider.id, err instanceof Error ? err.message : String(err))
    }
  }

  async function testCustomProvider() {
    const id = customDraft.id.trim().toLowerCase()
    const api = customDraft.api.trim()
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
      setProviderError(
        'custom-draft',
        'Invalid Provider ID.\nHow to fix: Use lowercase letters, numbers, dots, dashes, or underscores (for example, ollama or vllm).',
      )
      return
    }
    if (KEY_PROVIDERS.some((provider) => provider.id === id)) {
      setProviderError('custom-draft', `Provider ID “${id}” is reserved by a built-in provider.`)
      return
    }
    if (!api) {
      setProviderError(
        'custom-draft',
        'Base URL is required.\nHow to fix: Enter an OpenAI-compatible URL ending in /v1 (for example, http://127.0.0.1:11434/v1).',
      )
      return
    }
    setProviderError('custom-draft', null)
    let headers: Record<string, string>
    try {
      headers = readHeaderDraft(customDraft.headers)
    } catch (err) {
      setProviderError('custom-draft', err instanceof Error ? err.message : String(err))
      return
    }
    await testProviderConnection(
      id,
      { name: customDraft.name.trim() || id, api, secret: customDraft.secret, headers },
      'custom-draft',
    )
  }

  async function saveCustomProvider() {
    const id = customDraft.id.trim().toLowerCase()
    const api = customDraft.api.trim()
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
      setProviderError(
        'custom-draft',
        'Invalid Provider ID.\nHow to fix: Use lowercase letters, numbers, dots, dashes, or underscores (for example, ollama).',
      )
      return
    }
    if (KEY_PROVIDERS.some((provider) => provider.id === id)) {
      setProviderError('custom-draft', `Provider ID “${id}” is reserved by a built-in provider.`)
      return
    }
    if (!api) {
      setProviderError('custom-draft', 'Base URL is required for a custom provider.')
      return
    }
    let headers: Record<string, string>
    try {
      headers = readHeaderDraft(customDraft.headers)
    } catch (err) {
      setProviderError('custom-draft', err instanceof Error ? err.message : String(err))
      return
    }
    const connected = await connectProvider(
      id,
      {
        name: customDraft.name.trim() || id,
        api,
        secret: customDraft.secret,
        headers,
      },
      'custom-draft',
    )
    if (connected) {
      setCustomURLs((prev) => ({ ...prev, [id]: api }))
      setCustomDraft({ id: '', name: '', api: '', secret: '', headers: '' })
      setOpenProviderId(id)
    }
  }

  async function deleteKey(providerId: string, type: 'api' | 'oauth' = 'api') {
    setProviderError(providerId, null)
    try {
      const response = await sendRequest('vault.delete', { providerId, type })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const entries = ((response.payload as { entries?: VaultListEntry[] })?.entries ??
        []) as VaultListEntry[]
      setVaultEntries(entries)
      setProviderNotice(providerId, 'API key removed.')
      if (
        config?.model?.startsWith(`${providerId}/`) &&
        !entries.some((entry) => entry.providerId === providerId)
      ) {
        const configResponse = await sendRequest('config.set', { model: null })
        if (configResponse.type !== 'error') {
          setConfig(configResponse.payload as AppConfigType)
          setSelectedModel('')
        }
      }
    } catch (err) {
      setProviderError(providerId, err instanceof Error ? err.message : String(err))
    }
  }

  async function disconnectOAuth(providerId: OAuthProviderId) {
    setOauthBusy(providerId)
    setProviderError(providerId, null)
    try {
      const response = await sendRequest('oauth.disconnect', { providerId })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { entries?: VaultListEntry[] }
      if (result.entries) setVaultEntries(result.entries)
      if (
        config?.model?.startsWith(`${providerId}/`) &&
        !result.entries?.some((entry) => entry.providerId === providerId)
      ) {
        const configResponse = await sendRequest('config.set', { model: null })
        if (configResponse.type !== 'error') {
          setConfig(configResponse.payload as AppConfigType)
          setSelectedModel('')
        }
      }
      setProviderNotice(providerId, 'Legacy OAuth session disconnected. You can now connect with an API key.')
    } catch (err) {
      setProviderError(providerId, err instanceof Error ? err.message : String(err))
    } finally {
      setOauthBusy(null)
    }
  }

  async function clearAllKeys() {
    if (!window.confirm('Remove all stored API keys and OAuth sessions?')) return
    setError(null)
    try {
      const response = await sendRequest('vault.clear')
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setVaultEntries([])
      if (
        config?.model &&
        isCredentialProviderId(config.model.slice(0, config.model.indexOf('/')))
      ) {
        const configResponse = await sendRequest('config.set', { model: null })
        if (configResponse.type !== 'error') {
          setConfig(configResponse.payload as AppConfigType)
          setSelectedModel('')
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveModel(model: string) {
    setSelectedModel(model)
    setSavingModel(true)
    setError(null)
    try {
      const response = await sendRequest('config.set', { model: model || null })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingModel(false)
    }
  }

  async function exportChatBackup() {
    setChatBackupBusy(true)
    setChatBackupMessage('')
    setChatBackupError(null)
    try {
      const response = await sendRequest('chat-backup.export')
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const backup = (response.payload as { backup: unknown }).backup
      const date = new Date().toISOString().slice(0, 10)
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `browser-agent-chats-${date}.json`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
      setChatBackupMessage(
        'Backup downloaded. Keep it somewhere safe; it contains your chat history.',
      )
    } catch (err) {
      setChatBackupError(err instanceof Error ? err.message : String(err))
    } finally {
      setChatBackupBusy(false)
    }
  }

  async function importChatBackup(file: File, input: HTMLInputElement) {
    setChatBackupBusy(true)
    setChatBackupMessage('')
    setChatBackupError(null)
    try {
      const backup = JSON.parse(await file.text()) as unknown
      const response = await sendRequest('chat-backup.import', { backup })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { importedSessions: number; skippedSessions: number }
      setChatBackupMessage(
        `Restored ${result.importedSessions} chats. ${result.skippedSessions} existing chats were skipped.`,
      )
      const channel = new BroadcastChannel(SESSION_CHANGE_CHANNEL)
      channel.postMessage({ type: 'restored' })
      channel.close()
    } catch (err) {
      setChatBackupError(err instanceof Error ? err.message : String(err))
    } finally {
      input.value = ''
      setChatBackupBusy(false)
    }
  }

  async function runDriveBackupAction(action: 'connect' | 'save' | 'restore' | 'disconnect') {
    setDriveBackupBusy(true)
    setDriveBackupMessage('')
    setDriveBackupError(null)
    try {
      const type = `drive-backup.${action}` as const
      const response = await sendRequest(type)
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const payload = (response.payload ?? {}) as {
        connected?: boolean
        backupAvailable?: boolean
        modifiedTime?: string
        savedAt?: string
        importedSessions?: number
        skippedSessions?: number
      }
      setDriveBackupConnected(action !== 'disconnect')
      if (action === 'connect') {
        setDriveBackupMessage(
          payload.backupAvailable
            ? `Connected. A backup from ${payload.modifiedTime ? new Date(payload.modifiedTime).toLocaleString() : 'an earlier session'} is available to restore.`
            : 'Connected. No earlier backup was found; save one to start.',
        )
      } else if (action === 'save') {
        setDriveBackupMessage(
          `Chat backup saved to your Google Drive app data${payload.savedAt ? ` at ${new Date(payload.savedAt).toLocaleString()}` : ''}.`,
        )
      } else if (action === 'restore') {
        setDriveBackupMessage(
          `Restored ${payload.importedSessions ?? 0} chats. ${payload.skippedSessions ?? 0} existing chats were skipped.`,
        )
        const channel = new BroadcastChannel(SESSION_CHANGE_CHANNEL)
        channel.postMessage({ type: 'restored' })
        channel.close()
      } else {
        setDriveBackupMessage('Google Drive disconnected from this extension.')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('Reconnect Google Drive')) setDriveBackupConnected(false)
      setDriveBackupError(message)
    } finally {
      setDriveBackupBusy(false)
    }
  }

  async function testModel(overrideModel?: string) {
    const target = overrideModel ?? selectedModel
    setTestState('testing')
    setTestMessage('')
    try {
      const response = await sendRequest('model.test', target ? { model: target } : {})
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { ok: boolean; text?: string; error?: string }
      if (result.ok) {
        setTestState('ok')
        setTestMessage(
          result.text
            ? `${target ? `${target}: ` : ''}Model replied: ${result.text}`
            : 'Model responded successfully.',
        )
      } else {
        setTestState('error')
        setTestMessage(result.error ?? 'Model test failed.')
      }
    } catch (err) {
      setTestState('error')
      setTestMessage(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveDecoupledMode(enabled: boolean) {
    setError(null)
    try {
      const response = await sendRequest('config.set', { decoupledMode: enabled })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveRoutingField(
    field: 'system1Model' | 'system2Model' | 'researchModel' | 'actorModel',
    value: string,
  ) {
    setSavingModel(true)
    setError(null)
    try {
      const response = await sendRequest('config.set', {
        routing: { [field]: value.trim() ? value.trim() : null },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingModel(false)
    }
  }

  async function saveSmallModel(value: string) {
    setSavingModel(true)
    setError(null)
    try {
      const response = await sendRequest('config.set', {
        small_model: value.trim() ? value.trim() : null,
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingModel(false)
    }
  }

  async function saveCompaction() {
    if (!config || !compactionDraft) return
    setSavingCompaction(true)
    setCompactionSaved(false)
    setError(null)
    try {
      const response = await sendRequest('config.set', { compaction: compactionDraft })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
      setCompactionSaved(true)
      window.setTimeout(() => setCompactionSaved(false), 2400)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingCompaction(false)
    }
  }

  function scrollToSection(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  if (loading) {
    return (
      <div className="settings">
        <p className="settings-loading">Loading settings…</p>
      </div>
    )
  }

  return (
    <div className="settings">
      <div className="settings-header">
        <div className="settings-header-copy">
          <h1>Settings</h1>
          <p className="settings-lede">
            Bring your own API keys. Credentials stay encrypted in local browser storage only.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Appearance theme">
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`segmented-btn${mode === opt.value ? ' active' : ''}`}
              aria-pressed={mode === opt.value}
              onClick={() => setMode(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {NAV_SECTIONS.map((section) => (
            <button
              key={section.id}
              type="button"
              className={`settings-nav-item${activeSection === section.id ? ' settings-nav-item-active' : ''}`}
              onClick={() => scrollToSection(section.id)}
            >
              {section.label}
            </button>
          ))}
        </nav>

        <main className="settings-main" ref={mainRef}>
          {/* ── Providers ─────────────────────────────── */}
          <section className="settings-section" id="providers">
            <div className="settings-section-heading">
              <h2>AI providers</h2>
              <p className="settings-section-desc">
                Paste an API key to verify and connect a provider, then enable the models you want
                available in Chat.
              </p>
            </div>

            <div className="settings-readiness" role="status">
              <div className="settings-readiness-item">
                <span className="settings-readiness-label">Providers</span>
                <strong
                  className={
                    readiness.connectedProviders > 0
                      ? 'settings-readiness-ok'
                      : 'settings-readiness-muted'
                  }
                >
                  {readiness.connectedProviders > 0
                    ? `${readiness.connectedProviders} connected`
                    : 'None connected'}
                </strong>
              </div>
              <div className="settings-readiness-item">
                <span className="settings-readiness-label">Chat models</span>
                <strong
                  className={
                    readiness.enabledModels > 0
                      ? 'settings-readiness-ok'
                      : readiness.connectedProviders > 0
                        ? 'settings-readiness-warn'
                        : 'settings-readiness-muted'
                  }
                >
                  {readiness.enabledModels > 0
                    ? `${readiness.enabledModels} enabled`
                    : '0 enabled — pick one below'}
                </strong>
              </div>
              <div className="settings-readiness-item">
                <span className="settings-readiness-label">Default model</span>
                <strong
                  className={
                    readiness.defaultModel
                      ? 'settings-readiness-ok'
                      : 'settings-readiness-muted'
                  }
                >
                  {readiness.defaultModel ?? 'Not set'}
                </strong>
              </div>
            </div>

            {KEY_PROVIDERS.map((provider) => {
              const configured = hasKey(vaultEntries, provider.id, 'api')
              const legacyOAuth =
                (provider.id === 'openai' || provider.id === 'anthropic') &&
                hasKey(vaultEntries, provider.id, 'oauth')
              const anyCred = hasAnyCredential(vaultEntries, provider.id)
              const enabled = config?.provider[provider.id]?.enabled === true
              const savedBaseURL =
                config?.provider[provider.id]?.api ??
                (config?.provider[provider.id]?.options as { baseURL?: string } | undefined)
                  ?.baseURL ??
                ''
              const connected =
                provider.id === 'openai-compatible' ? Boolean(savedBaseURL.trim()) : anyCred
              const discovered = providers.find((item) => item.id === provider.id)
              const verified = probeProviders[provider.id]
              const providerDiscovery = discovery[provider.id]
              const cardError = providerErrors[provider.id]
              const cardNotice = providerNotices[provider.id]
              const isOpen = openProviderId === provider.id
              const query = (modelSearch[provider.id] ?? '').trim().toLowerCase()
              const visibleModels =
                discovered?.models.filter(
                  (model) =>
                    !query ||
                    model.name.toLowerCase().includes(query) ||
                    model.id.toLowerCase().includes(query),
                ) ?? []
              const enabledModelCount = Object.values(
                config?.provider[provider.id]?.models ?? {},
              ).filter((m) => m.enabled).length

              const buildDraft = () => {
                const headers = readHeaderDraft(
                  providerHeaderDrafts[provider.id] ??
                    (provider.id === 'openai-compatible' ? customHeadersJson : ''),
                )
                return {
                  name:
                    providerNameDrafts[provider.id] ??
                    config?.provider[provider.id]?.name ??
                    provider.label,
                  api: provider.id === 'openai-compatible' ? baseURL : undefined,
                  secret: keyInputs[provider.id],
                  headers,
                }
              }

              const canTestOrConnect =
                (Boolean(keyInputs[provider.id]?.trim()) || configured || legacyOAuth) &&
                (provider.id !== 'openai-compatible' || Boolean(baseURL.trim()))

              return (
                <div
                  key={provider.id}
                  className={`settings-provider${isOpen ? ' settings-provider-open' : ''}${cardError ? ' settings-provider-has-error' : ''}`}
                >
                  <div className="settings-provider-header">
                    <div className="settings-provider-title">
                      <button
                        type="button"
                        className="settings-provider-summary"
                        aria-expanded={isOpen}
                        onClick={() =>
                          setOpenProviderId((current) =>
                            current === provider.id ? null : provider.id,
                          )
                        }
                      >
                        <span
                          className={`settings-provider-dot${
                            connected && enabled
                              ? ' settings-provider-dot-ok'
                              : connected
                                ? ' settings-provider-dot-warn'
                                : ''
                          }`}
                          aria-hidden="true"
                        />
                        <span className="settings-provider-name">{provider.label}</span>
                        <span className="settings-provider-chevron" aria-hidden="true">
                          {isOpen ? '−' : '+'}
                        </span>
                      </button>
                    </div>
                    <div className="settings-provider-badges">
                      {legacyOAuth ? (
                        <span
                          className="settings-badge settings-badge-warn"
                          title="Legacy OAuth token stored — disconnect and use an API key"
                        >
                          Legacy OAuth
                        </span>
                      ) : null}
                      {connected && enabled ? (
                        <span
                          className={`settings-badge ${enabledModelCount > 0 ? 'settings-badge-ok' : 'settings-badge-warn'}`}
                        >
                          {enabledModelCount > 0
                            ? `${enabledModelCount} model${enabledModelCount === 1 ? '' : 's'}`
                            : '0 models'}
                        </span>
                      ) : (
                        <span className={`settings-badge ${connected ? 'settings-badge-ok' : ''}`}>
                          {connected ? 'Connected' : 'Not connected'}
                        </span>
                      )}
                      <label
                        className={`settings-enable${!connected ? ' settings-enable-needs-key' : ''}`}
                        title={
                          connected
                            ? enabled
                              ? 'Disable this provider'
                              : 'Enable this provider'
                            : 'Connect an API key first to enable this provider'
                        }
                        onClick={(event) => {
                          if (!connected) {
                            event.preventDefault()
                            setOpenProviderId(provider.id)
                          }
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          disabled={!connected}
                          onChange={(event) =>
                            void toggleProvider(provider.id, event.target.checked)
                          }
                        />
                        Enabled
                      </label>
                    </div>
                  </div>

                  {isOpen ? (
                    <div className="settings-provider-body">
                      {legacyOAuth ? (
                        <div className="settings-legacy-oauth" role="status">
                          <div className="settings-legacy-oauth-copy">
                            <strong>Legacy OAuth session detected</strong>
                            <p>
                              Consumer {provider.id === 'openai' ? 'ChatGPT' : 'Claude'} OAuth
                              tokens are rejected by the standard API and override API keys while
                              connected. Disconnect OAuth, then paste an API key below.
                            </p>
                          </div>
                          <button
                            type="button"
                            className="settings-btn settings-btn-danger"
                            disabled={oauthBusy === provider.id}
                            onClick={() =>
                              void disconnectOAuth(provider.id as OAuthProviderId)
                            }
                          >
                            {oauthBusy === provider.id ? 'Disconnecting…' : 'Disconnect OAuth'}
                          </button>
                        </div>
                      ) : null}

                      <div className="settings-provider-block">
                        <p className="settings-hint">
                          {provider.keyHint}{' '}
                          {provider.keyLink ? (
                            <a href={provider.keyLink} target="_blank" rel="noreferrer">
                              Get key at {provider.keyLinkLabel ?? provider.keyLink}
                            </a>
                          ) : null}
                        </p>
                        {provider.authNote ? (
                          <p className="settings-hint settings-auth-note">{provider.authNote}</p>
                        ) : null}

                        {provider.id === 'openai-compatible' ? (
                          <div className="settings-field">
                            <label htmlFor="base-url">Base URL</label>
                            <input
                              id="base-url"
                              className="settings-input"
                              type="url"
                              placeholder="http://127.0.0.1:11434/v1"
                              value={baseURL}
                              onChange={(e) => {
                                setBaseURL(e.target.value)
                                setProviderError(provider.id, null)
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[provider.id]
                                  return next
                                })
                              }}
                            />
                            <p className="settings-hint">
                              Must end with <code>/v1</code> and expose <code>/models</code> and{' '}
                              <code>/chat/completions</code>.
                            </p>
                          </div>
                        ) : null}

                        <div className="settings-field">
                          <label htmlFor={`key-${provider.id}`}>
                            API key
                            {configured ? (
                              <span className="settings-field-saved">Saved in local vault</span>
                            ) : null}
                          </label>
                          <div className="settings-key-input-wrap">
                            <input
                              id={`key-${provider.id}`}
                              className="settings-input"
                              type={revealedKeys[provider.id] ? 'text' : 'password'}
                              autoComplete="off"
                              spellCheck={false}
                              placeholder={
                                configured ? 'Paste a new key to replace saved key' : provider.placeholder
                              }
                              value={keyInputs[provider.id] ?? ''}
                              onChange={(e) => {
                                setKeyInputs((prev) => ({
                                  ...prev,
                                  [provider.id]: e.target.value,
                                }))
                                setProviderError(provider.id, null)
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[provider.id]
                                  return next
                                })
                              }}
                            />
                            <button
                              type="button"
                              className="settings-reveal-btn"
                              onClick={() =>
                                setRevealedKeys((prev) => ({
                                  ...prev,
                                  [provider.id]: !prev[provider.id],
                                }))
                              }
                            >
                              {revealedKeys[provider.id] ? 'Hide' : 'Show'}
                            </button>
                          </div>
                        </div>

                        <details className="settings-advanced">
                          <summary>Advanced options (custom display name &amp; headers)</summary>
                          <div className="settings-advanced-body">
                            <div className="settings-field">
                              <label htmlFor={`provider-name-${provider.id}`}>Display name</label>
                              <input
                                id={`provider-name-${provider.id}`}
                                className="settings-input"
                                placeholder={provider.label}
                                value={
                                  providerNameDrafts[provider.id] ??
                                  config?.provider[provider.id]?.name ??
                                  ''
                                }
                                onChange={(event) => {
                                  setProviderNameDrafts((prev) => ({
                                    ...prev,
                                    [provider.id]: event.target.value,
                                  }))
                                }}
                              />
                            </div>
                            <div className="settings-field">
                              <label htmlFor={`provider-headers-${provider.id}`}>
                                Request headers (JSON)
                              </label>
                              <textarea
                                id={`provider-headers-${provider.id}`}
                                className="settings-input settings-textarea"
                                rows={3}
                                placeholder={'{\n  "X-Custom-Header": "value"\n}'}
                                value={
                                  providerHeaderDrafts[provider.id] ??
                                  (provider.id === 'openai-compatible' ? customHeadersJson : '')
                                }
                                onChange={(event) => {
                                  setProviderHeaderDrafts((prev) => ({
                                    ...prev,
                                    [provider.id]: event.target.value,
                                  }))
                                }}
                              />
                              <p className="settings-hint">
                                Optional JSON object. Keep secret tokens in the API key field.
                              </p>
                            </div>
                          </div>
                        </details>

                        <div className="settings-row">
                          <button
                            type="button"
                            className="settings-btn settings-btn-primary"
                            disabled={
                              !canTestOrConnect ||
                              savingKey === provider.id ||
                              testingProvider === provider.id
                            }
                            onClick={() => {
                              try {
                                void connectProvider(provider.id, buildDraft())
                              } catch (err) {
                                setProviderError(
                                  provider.id,
                                  err instanceof Error ? err.message : String(err),
                                )
                              }
                            }}
                          >
                            {savingKey === provider.id
                              ? 'Verifying & saving…'
                              : configured
                                ? 'Verify & update'
                                : 'Verify & connect'}
                          </button>

                          <button
                            type="button"
                            className="settings-btn"
                            disabled={
                              !canTestOrConnect ||
                              testingProvider === provider.id ||
                              savingKey === provider.id
                            }
                            onClick={() => {
                              try {
                                void testProviderConnection(provider.id, buildDraft())
                              } catch (err) {
                                setProviderError(
                                  provider.id,
                                  err instanceof Error ? err.message : String(err),
                                )
                              }
                            }}
                          >
                            {testingProvider === provider.id ? 'Testing…' : 'Test only'}
                          </button>

                          {configured ? (
                            <button
                              type="button"
                              className="settings-btn settings-btn-danger"
                              onClick={() => void deleteKey(provider.id, 'api')}
                            >
                              Remove key
                            </button>
                          ) : null}
                        </div>

                        {cardError ? (
                          <ErrorBanner
                            message={cardError}
                            onDismiss={() => setProviderError(provider.id, null)}
                          />
                        ) : null}

                        {cardNotice ? (
                          <p className="settings-success" role="status">
                            {cardNotice}
                          </p>
                        ) : null}

                        {verified ? <ProviderModelPreview provider={verified} /> : null}
                      </div>

                      <div className="settings-provider-block settings-provider-models-block">
                        <div className="settings-models-header">
                          <h3>Models</h3>
                          <div className="settings-row">
                            <button
                              type="button"
                              className="settings-btn settings-btn-sm"
                              disabled={
                                !enabled || !connected || refreshingProvider === provider.id
                              }
                              onClick={() =>
                                void refreshModels(provider.id).catch((err) =>
                                  setProviderError(
                                    provider.id,
                                    err instanceof Error ? err.message : String(err),
                                  ),
                                )
                              }
                            >
                              {refreshingProvider === provider.id
                                ? 'Refreshing…'
                                : discovered
                                  ? 'Refresh'
                                  : 'Discover models'}
                            </button>
                            {discovered ? (
                              <>
                                <button
                                  type="button"
                                  className="settings-btn settings-btn-sm settings-btn-subtle-accent"
                                  onClick={() => void enableRecommendedModels(discovered)}
                                >
                                  Enable recommended
                                </button>
                                <button
                                  type="button"
                                  className="settings-btn settings-btn-sm"
                                  onClick={() => void setAllModelsEnabled(discovered, true)}
                                >
                                  Enable all
                                </button>
                                <button
                                  type="button"
                                  className="settings-btn settings-btn-sm"
                                  onClick={() => void setAllModelsEnabled(discovered, false)}
                                >
                                  Disable all
                                </button>
                              </>
                            ) : null}
                          </div>
                        </div>

                        {!connected ? (
                          <p className="settings-hint">
                            {provider.id === 'openai-compatible'
                              ? 'Enter a Base URL above and click Verify & connect to load models.'
                              : 'Paste your API key above and click Verify & connect to load models.'}
                          </p>
                        ) : !enabled ? (
                          <p className="settings-hint">
                            Turn on <strong>Enabled</strong> in the header above to pick models for
                            Chat.
                          </p>
                        ) : !discovered ? (
                          <p className="settings-hint">
                            No models loaded yet. Click <strong>Discover models</strong> to fetch
                            available models.
                          </p>
                        ) : (
                          <div className="settings-models">
                            <input
                              className="settings-input"
                              type="search"
                              placeholder={`Filter ${discovered.models.length} models…`}
                              value={modelSearch[provider.id] ?? ''}
                              onChange={(event) =>
                                setModelSearch((prev) => ({
                                  ...prev,
                                  [provider.id]: event.target.value,
                                }))
                              }
                            />
                            <div className="settings-model-list">
                              {visibleModels.map((model) => {
                                const modelRef = `${provider.id}/${model.id}`
                                const modelEnabled =
                                  config?.provider[provider.id]?.models[model.id]?.enabled === true
                                const isDefault = selectedModel === modelRef
                                const currentEffort =
                                  config?.provider[provider.id]?.models[model.id]?.reasoning_effort
                                return (
                                  <div className="settings-model-row" key={model.id}>
                                    <label className="settings-model-check">
                                      <input
                                        type="checkbox"
                                        checked={modelEnabled}
                                        onChange={(event) =>
                                          void setModelEnabled(
                                            discovered,
                                            model.id,
                                            event.target.checked,
                                          )
                                        }
                                      />
                                      <span title={model.id}>{modelLabel(model)}</span>
                                    </label>
                                    {modelEnabled ? (
                                      <div className="settings-model-controls">
                                        {isDefault ? (
                                          <span className="settings-default-pill">Default</span>
                                        ) : (
                                          <button
                                            type="button"
                                            className="settings-default-btn"
                                            onClick={() => void saveModel(modelRef)}
                                          >
                                            Set default
                                          </button>
                                        )}
                                        <div className="settings-model-effort">
                                          <label
                                            className="settings-model-effort-label"
                                            htmlFor={`effort-${provider.id}-${model.id}`}
                                          >
                                            Thinking
                                          </label>
                                          <select
                                            id={`effort-${provider.id}-${model.id}`}
                                            className="settings-select settings-effort-select"
                                            value={currentEffort ?? ''}
                                            onChange={(e) =>
                                              void setModelReasoningEffort(
                                                discovered,
                                                model.id,
                                                e.target.value as ReasoningEffortType | '',
                                              )
                                            }
                                          >
                                            <option value="">Default</option>
                                            <option value="none">None</option>
                                            <option value="low">Low</option>
                                            <option value="medium">Medium</option>
                                            <option value="high">High</option>
                                          </select>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                )
                              })}
                              {visibleModels.length === 0 ? (
                                <p className="settings-hint settings-empty-search">
                                  No models match “{modelSearch[provider.id]}”.
                                </p>
                              ) : null}
                            </div>
                          </div>
                        )}
                        {providerDiscovery ? (
                          <p
                            className={`settings-hint${providerDiscovery.offline ? ' settings-offline' : ''}`}
                          >
                            {providerDiscovery.offline
                              ? 'Using cached model list (offline). '
                              : `${discovered?.models.length ?? 0} models available. `}
                            {providerDiscovery.error ?? ''}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              )
            })}

            {/* Custom & local providers */}
            <div className="settings-subsection">
              <h3 className="settings-subsection-title">Custom &amp; local providers</h3>
              <p className="settings-hint">
                Add Ollama, LM Studio, vLLM, or any OpenAI-compatible gateway. Every connection is
                verified before saving.
              </p>
              <div className="settings-provider settings-custom-provider-form">
                <div className="settings-field">
                  <label htmlFor="custom-provider-id">Provider ID</label>
                  <input
                    id="custom-provider-id"
                    className="settings-input"
                    placeholder="ollama"
                    value={customDraft.id}
                    onChange={(event) => {
                      setCustomDraft((prev) => ({ ...prev, id: event.target.value }))
                      setProviderError('custom-draft', null)
                      setCustomProbe(null)
                    }}
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="custom-provider-name">Display name</label>
                  <input
                    id="custom-provider-name"
                    className="settings-input"
                    placeholder="Local Ollama"
                    value={customDraft.name}
                    onChange={(event) => {
                      setCustomDraft((prev) => ({ ...prev, name: event.target.value }))
                      setCustomProbe(null)
                    }}
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="custom-provider-url">Base URL</label>
                  <input
                    id="custom-provider-url"
                    className="settings-input"
                    type="url"
                    placeholder="http://127.0.0.1:11434/v1"
                    value={customDraft.api}
                    onChange={(event) => {
                      setCustomDraft((prev) => ({ ...prev, api: event.target.value }))
                      setProviderError('custom-draft', null)
                      setCustomProbe(null)
                    }}
                  />
                </div>
                <div className="settings-field">
                  <label htmlFor="custom-provider-key">
                    API key <span className="settings-field-note">optional for local servers</span>
                  </label>
                  <input
                    id="custom-provider-key"
                    className="settings-input"
                    type="password"
                    autoComplete="off"
                    placeholder="Enter API key"
                    value={customDraft.secret}
                    onChange={(event) => {
                      setCustomDraft((prev) => ({ ...prev, secret: event.target.value }))
                      setCustomProbe(null)
                    }}
                  />
                </div>
                <details className="settings-advanced">
                  <summary>Advanced connection options</summary>
                  <div className="settings-advanced-body">
                    <label htmlFor="custom-provider-headers">Request headers (JSON)</label>
                    <textarea
                      id="custom-provider-headers"
                      className="settings-input settings-textarea"
                      rows={3}
                      placeholder={'{\n  "X-Custom-Header": "value"\n}'}
                      value={customDraft.headers}
                      onChange={(event) => {
                        setCustomDraft((prev) => ({ ...prev, headers: event.target.value }))
                        setCustomProbe(null)
                      }}
                    />
                    <p className="settings-hint">Keep API keys in the API key field.</p>
                  </div>
                </details>
                <div className="settings-row">
                  <button
                    type="button"
                    className="settings-btn settings-btn-primary"
                    disabled={savingKey === 'custom-draft' || testingProvider === 'custom-draft'}
                    onClick={() => void saveCustomProvider()}
                  >
                    {savingKey === 'custom-draft' ? 'Verifying & saving…' : 'Verify & connect'}
                  </button>
                  <button
                    type="button"
                    className="settings-btn"
                    disabled={testingProvider === 'custom-draft' || savingKey === 'custom-draft'}
                    onClick={() => void testCustomProvider()}
                  >
                    {testingProvider === 'custom-draft' ? 'Testing…' : 'Test only'}
                  </button>
                </div>
                {providerErrors['custom-draft'] ? (
                  <div className="settings-custom-span">
                    <ErrorBanner
                      message={providerErrors['custom-draft']}
                      onDismiss={() => setProviderError('custom-draft', null)}
                    />
                  </div>
                ) : null}
                {customProbe ? (
                  <div className="settings-custom-span">
                    <p className="settings-success" role="status">
                      Connection works ({customProbe.models.length} models found). Click Verify &amp;
                      connect to save.
                    </p>
                    <ProviderModelPreview provider={customProbe} />
                  </div>
                ) : null}
              </div>

              {Object.entries(config?.provider ?? {})
                .filter(([id]) => !KEY_PROVIDERS.some((provider) => provider.id === id))
                .map(([providerId, providerConfig]) => {
                  const discovered = providers.find((provider) => provider.id === providerId)
                  const query = (modelSearch[providerId] ?? '').trim().toLowerCase()
                  const visibleModels =
                    discovered?.models.filter(
                      (model) =>
                        !query ||
                        model.id.toLowerCase().includes(query) ||
                        model.name.toLowerCase().includes(query),
                    ) ?? []
                  const savedURL =
                    providerConfig.api ??
                    (providerConfig.options as { baseURL?: string } | undefined)?.baseURL ??
                    ''
                  const connected = Boolean(savedURL.trim())
                  const status = discovery[providerId]
                  const configured = hasKey(vaultEntries, providerId)
                  const verified = probeProviders[providerId]
                  const cardError = providerErrors[providerId]
                  const cardNotice = providerNotices[providerId]
                  const isOpen = openProviderId === providerId
                  const enabledModelCount = Object.values(providerConfig.models ?? {}).filter(
                    (m) => m.enabled,
                  ).length

                  return (
                    <div
                      className={`settings-provider${isOpen ? ' settings-provider-open' : ''}`}
                      key={providerId}
                    >
                      <div className="settings-provider-header">
                        <div className="settings-provider-title">
                          <button
                            type="button"
                            className="settings-provider-summary"
                            aria-expanded={isOpen}
                            onClick={() =>
                              setOpenProviderId((current) =>
                                current === providerId ? null : providerId,
                              )
                            }
                          >
                            <span
                              className={`settings-provider-dot${connected && providerConfig.enabled ? ' settings-provider-dot-ok' : ''}`}
                              aria-hidden="true"
                            />
                            <span className="settings-provider-name">
                              {providerConfig.name ?? providerId}
                            </span>
                            <span className="settings-provider-chevron" aria-hidden="true">
                              {isOpen ? '−' : '+'}
                            </span>
                          </button>
                        </div>
                        <div className="settings-provider-badges">
                          <span
                            className={`settings-badge ${
                              connected && providerConfig.enabled && enabledModelCount > 0
                                ? 'settings-badge-ok'
                                : connected
                                  ? 'settings-badge-warn'
                                  : ''
                            }`}
                          >
                            {connected
                              ? `${enabledModelCount} model${enabledModelCount === 1 ? '' : 's'}`
                              : 'Disconnected'}
                          </span>
                          <label className="settings-enable">
                            <input
                              type="checkbox"
                              checked={providerConfig.enabled}
                              disabled={!connected}
                              onChange={(event) =>
                                void toggleProvider(providerId, event.target.checked)
                              }
                            />
                            Enabled
                          </label>
                        </div>
                      </div>
                      {isOpen ? (
                        <div className="settings-provider-body">
                          <div className="settings-provider-block">
                            <div className="settings-field">
                              <label htmlFor={`custom-name-${providerId}`}>Display name</label>
                              <input
                                id={`custom-name-${providerId}`}
                                className="settings-input"
                                value={providerNameDrafts[providerId] ?? ''}
                                placeholder={providerConfig.name ?? providerId}
                                onChange={(event) => {
                                  setProviderNameDrafts((prev) => ({
                                    ...prev,
                                    [providerId]: event.target.value,
                                  }))
                                  setProbeProviders((prev) => {
                                    const next = { ...prev }
                                    delete next[providerId]
                                    return next
                                  })
                                }}
                              />
                            </div>
                            <div className="settings-field">
                              <label htmlFor={`custom-url-${providerId}`}>Base URL</label>
                              <input
                                id={`custom-url-${providerId}`}
                                className="settings-input"
                                type="url"
                                value={customURLs[providerId] ?? ''}
                                onChange={(event) => {
                                  setCustomURLs((prev) => ({
                                    ...prev,
                                    [providerId]: event.target.value,
                                  }))
                                  setProviderError(providerId, null)
                                  setProbeProviders((prev) => {
                                    const next = { ...prev }
                                    delete next[providerId]
                                    return next
                                  })
                                }}
                              />
                            </div>
                            <div className="settings-field">
                              <label htmlFor={`custom-key-${providerId}`}>
                                API key <span className="settings-field-note">optional</span>
                              </label>
                              <input
                                id={`custom-key-${providerId}`}
                                className="settings-input"
                                type="password"
                                value={keyInputs[providerId] ?? ''}
                                placeholder={configured ? 'Paste a replacement key' : 'Optional'}
                                onChange={(event) => {
                                  setKeyInputs((prev) => ({
                                    ...prev,
                                    [providerId]: event.target.value,
                                  }))
                                  setProviderError(providerId, null)
                                  setProbeProviders((prev) => {
                                    const next = { ...prev }
                                    delete next[providerId]
                                    return next
                                  })
                                }}
                              />
                            </div>
                            <details className="settings-advanced">
                              <summary>Advanced connection options</summary>
                              <div className="settings-advanced-body">
                                <label htmlFor={`custom-headers-${providerId}`}>
                                  Request headers (JSON)
                                </label>
                                <textarea
                                  id={`custom-headers-${providerId}`}
                                  className="settings-input settings-textarea"
                                  rows={3}
                                  placeholder={'{\n  "X-Custom-Header": "value"\n}'}
                                  value={
                                    providerHeaderDrafts[providerId] ??
                                    JSON.stringify(providerConfig.options?.headers ?? {}, null, 2)
                                  }
                                  onChange={(event) => {
                                    setProviderHeaderDrafts((prev) => ({
                                      ...prev,
                                      [providerId]: event.target.value,
                                    }))
                                  }}
                                />
                              </div>
                            </details>
                            <div className="settings-row">
                              <button
                                type="button"
                                className="settings-btn settings-btn-primary"
                                disabled={savingKey === providerId || testingProvider === providerId}
                                onClick={() => {
                                  let headers: Record<string, string>
                                  try {
                                    headers = readHeaderDraft(
                                      providerHeaderDrafts[providerId] ??
                                        JSON.stringify(providerConfig.options?.headers ?? {}),
                                    )
                                  } catch (err) {
                                    setProviderError(
                                      providerId,
                                      err instanceof Error ? err.message : String(err),
                                    )
                                    return
                                  }
                                  void connectProvider(providerId, {
                                    name:
                                      providerNameDrafts[providerId] ??
                                      providerConfig.name ??
                                      providerId,
                                    api: customURLs[providerId],
                                    secret: keyInputs[providerId],
                                    headers,
                                  })
                                }}
                              >
                                {savingKey === providerId ? 'Verifying & saving…' : 'Verify & update'}
                              </button>
                              <button
                                type="button"
                                className="settings-btn"
                                disabled={testingProvider === providerId || savingKey === providerId}
                                onClick={() => {
                                  let headers: Record<string, string>
                                  try {
                                    headers = readHeaderDraft(
                                      providerHeaderDrafts[providerId] ??
                                        JSON.stringify(providerConfig.options?.headers ?? {}),
                                    )
                                  } catch (err) {
                                    setProviderError(
                                      providerId,
                                      err instanceof Error ? err.message : String(err),
                                    )
                                    return
                                  }
                                  void testProviderConnection(providerId, {
                                    name:
                                      providerNameDrafts[providerId] ??
                                      providerConfig.name ??
                                      providerId,
                                    api: customURLs[providerId],
                                    secret: keyInputs[providerId],
                                    headers,
                                  })
                                }}
                              >
                                {testingProvider === providerId ? 'Testing…' : 'Test only'}
                              </button>
                              {configured ? (
                                <button
                                  type="button"
                                  className="settings-btn settings-btn-danger"
                                  onClick={() => void deleteKey(providerId)}
                                >
                                  Remove key
                                </button>
                              ) : null}
                            </div>

                            {cardError ? (
                              <ErrorBanner
                                message={cardError}
                                onDismiss={() => setProviderError(providerId, null)}
                              />
                            ) : null}
                            {cardNotice ? (
                              <p className="settings-success" role="status">
                                {cardNotice}
                              </p>
                            ) : null}
                            {verified ? <ProviderModelPreview provider={verified} /> : null}
                          </div>

                          <div className="settings-provider-block settings-provider-models-block">
                            <div className="settings-models-header">
                              <h3>Models</h3>
                              <div className="settings-row">
                                <button
                                  type="button"
                                  className="settings-btn settings-btn-sm"
                                  disabled={
                                    !providerConfig.enabled ||
                                    !connected ||
                                    refreshingProvider === providerId
                                  }
                                  onClick={() =>
                                    void refreshModels(providerId).catch((err) =>
                                      setProviderError(
                                        providerId,
                                        err instanceof Error ? err.message : String(err),
                                      ),
                                    )
                                  }
                                >
                                  {refreshingProvider === providerId
                                    ? 'Refreshing…'
                                    : discovered
                                      ? 'Refresh'
                                      : 'Discover models'}
                                </button>
                                {discovered ? (
                                  <>
                                    <button
                                      type="button"
                                      className="settings-btn settings-btn-sm"
                                      onClick={() => void setAllModelsEnabled(discovered, true)}
                                    >
                                      Enable all
                                    </button>
                                    <button
                                      type="button"
                                      className="settings-btn settings-btn-sm"
                                      onClick={() => void setAllModelsEnabled(discovered, false)}
                                    >
                                      Disable all
                                    </button>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            {discovered && providerConfig.enabled && connected ? (
                              <div className="settings-models">
                                <input
                                  className="settings-input"
                                  type="search"
                                  placeholder={`Filter ${discovered.models.length} models…`}
                                  value={modelSearch[providerId] ?? ''}
                                  onChange={(event) =>
                                    setModelSearch((prev) => ({
                                      ...prev,
                                      [providerId]: event.target.value,
                                    }))
                                  }
                                />
                                <div className="settings-model-list">
                                  {visibleModels.map((model) => {
                                    const modelRef = `${providerId}/${model.id}`
                                    const modelEnabled =
                                      providerConfig.models[model.id]?.enabled === true
                                    const isDefault = selectedModel === modelRef
                                    const currentEffort =
                                      providerConfig.models[model.id]?.reasoning_effort
                                    return (
                                      <div className="settings-model-row" key={model.id}>
                                        <label className="settings-model-check">
                                          <input
                                            type="checkbox"
                                            checked={modelEnabled}
                                            onChange={(event) =>
                                              void setModelEnabled(
                                                discovered,
                                                model.id,
                                                event.target.checked,
                                              )
                                            }
                                          />
                                          <span title={model.id}>{modelLabel(model)}</span>
                                        </label>
                                        {modelEnabled ? (
                                          <div className="settings-model-controls">
                                            {isDefault ? (
                                              <span className="settings-default-pill">Default</span>
                                            ) : (
                                              <button
                                                type="button"
                                                className="settings-default-btn"
                                                onClick={() => void saveModel(modelRef)}
                                              >
                                                Set default
                                              </button>
                                            )}
                                            <div className="settings-model-effort">
                                              <label
                                                className="settings-model-effort-label"
                                                htmlFor={`effort-custom-${providerId}-${model.id}`}
                                              >
                                                Thinking
                                              </label>
                                              <select
                                                id={`effort-custom-${providerId}-${model.id}`}
                                                className="settings-select settings-effort-select"
                                                value={currentEffort ?? ''}
                                                onChange={(e) =>
                                                  void setModelReasoningEffort(
                                                    discovered,
                                                    model.id,
                                                    e.target.value as ReasoningEffortType | '',
                                                  )
                                                }
                                              >
                                                <option value="">Default</option>
                                                <option value="none">None</option>
                                                <option value="low">Low</option>
                                                <option value="medium">Medium</option>
                                                <option value="high">High</option>
                                              </select>
                                            </div>
                                          </div>
                                        ) : null}
                                      </div>
                                    )
                                  })}
                                </div>
                                {status ? (
                                  <p
                                    className={`settings-hint${status.offline ? ' settings-offline' : ''}`}
                                  >
                                    {status.offline
                                      ? 'Using cached model list (offline). '
                                      : `${discovered.models.length} models available. `}
                                    {status.error ?? ''}
                                  </p>
                                ) : null}
                              </div>
                            ) : (
                              <p className="settings-hint">
                                {providerConfig.enabled && connected
                                  ? 'No models discovered yet.'
                                  : 'Enable and configure this provider to discover models.'}
                              </p>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
            </div>

            <details className="settings-advanced settings-danger-zone">
              <summary>Danger zone: remove all saved credentials</summary>
              <p className="settings-hint">
                Clears every stored API key and legacy OAuth session from local browser storage.
              </p>
              <button
                type="button"
                className="settings-btn settings-btn-danger"
                onClick={() => void clearAllKeys()}
              >
                Remove all keys
              </button>
            </details>
          </section>

          {/* ── Defaults ──────────────────────────────── */}
          <section className="settings-section" id="defaults">
            <div className="settings-section-heading">
              <h2>Defaults</h2>
              <p className="settings-section-desc">
                Choose the default model for new chats and verify it responds end-to-end.
              </p>
            </div>

            <div className="settings-field">
              <label htmlFor="model-select">Default model</label>
              <select
                id="model-select"
                className="settings-select"
                value={selectedModel}
                disabled={savingModel}
                onChange={(e) => void saveModel(e.target.value)}
              >
                <option value="">Select a model…</option>
                {modelOptions.map(({ provider, models }) => (
                  <optgroup key={provider.id} label={provider.name}>
                    {models.map((model) => {
                      const value = `${provider.id}/${model.id}`
                      return (
                        <option key={value} value={value}>
                          {modelLabel(model)}
                        </option>
                      )
                    })}
                  </optgroup>
                ))}
              </select>
            </div>

            <div className="settings-decoupled-card">
              <label className="settings-decoupled-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(config?.decoupledMode)}
                  onChange={(e) => void saveDecoupledMode(e.target.checked)}
                />
                <span className="settings-decoupled-copy">
                  <strong>Decoupled mode (System-1 + System-2)</strong>
                  <span>
                    Keep a fast frontline chat model responsive while a background orchestrator runs
                    parallel read-only subagents and at most one exclusive webpage actor at a time.
                  </span>
                </span>
              </label>

              <div className="settings-field">
                <label htmlFor="s2-model-select">
                  Orchestrator model (System-2)
                  <span className="settings-field-note">Plans & delegates background tasks</span>
                </label>
                <div className="settings-row">
                  <select
                    id="s2-model-select"
                    className="settings-select"
                    value={config?.routing?.system2Model ?? ''}
                    disabled={savingModel || modelOptions.length === 0}
                    onChange={(e) => void saveRoutingField('system2Model', e.target.value)}
                  >
                    <option value="">Same as default model</option>
                    {modelOptions.map(({ provider, models }) => (
                      <optgroup key={provider.id} label={provider.name}>
                        {models.map((model) => {
                          const value = `${provider.id}/${model.id}`
                          return (
                            <option key={value} value={value}>
                              {modelLabel(model)}
                            </option>
                          )
                        })}
                      </optgroup>
                    ))}
                  </select>
                  {config?.routing?.system2Model ? (
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={testState === 'testing'}
                      onClick={() => void testModel(config.routing?.system2Model)}
                    >
                      Test
                    </button>
                  ) : null}
                </div>
              </div>

              <details className="settings-role-advanced">
                <summary>Advanced role overrides</summary>
                <div className="settings-role-grid">
                  <div className="settings-field">
                    <label htmlFor="s1-model-select">Frontline (System-1)</label>
                    <select
                      id="s1-model-select"
                      className="settings-select"
                      value={config?.routing?.system1Model ?? ''}
                      disabled={savingModel || modelOptions.length === 0}
                      onChange={(e) => void saveRoutingField('system1Model', e.target.value)}
                    >
                      <option value="">Same as default model</option>
                      {modelOptions.map(({ provider, models }) => (
                        <optgroup key={provider.id} label={provider.name}>
                          {models.map((model) => {
                            const value = `${provider.id}/${model.id}`
                            return (
                              <option key={value} value={value}>
                                {modelLabel(model)}
                              </option>
                            )
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  <div className="settings-field">
                    <label htmlFor="reader-model-select">Reader subagents (read-only)</label>
                    <select
                      id="reader-model-select"
                      className="settings-select"
                      value={config?.routing?.researchModel ?? ''}
                      disabled={savingModel || modelOptions.length === 0}
                      onChange={(e) => void saveRoutingField('researchModel', e.target.value)}
                    >
                      <option value="">Same as orchestrator</option>
                      {modelOptions.map(({ provider, models }) => (
                        <optgroup key={provider.id} label={provider.name}>
                          {models.map((model) => {
                            const value = `${provider.id}/${model.id}`
                            return (
                              <option key={value} value={value}>
                                {modelLabel(model)}
                              </option>
                            )
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  <div className="settings-field">
                    <label htmlFor="actor-model-select">Actor subagent (exclusive lock)</label>
                    <select
                      id="actor-model-select"
                      className="settings-select"
                      value={config?.routing?.actorModel ?? ''}
                      disabled={savingModel || modelOptions.length === 0}
                      onChange={(e) => void saveRoutingField('actorModel', e.target.value)}
                    >
                      <option value="">Same as orchestrator</option>
                      {modelOptions.map(({ provider, models }) => (
                        <optgroup key={provider.id} label={provider.name}>
                          {models.map((model) => {
                            const value = `${provider.id}/${model.id}`
                            return (
                              <option key={value} value={value}>
                                {modelLabel(model)}
                              </option>
                            )
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </div>

                  <div className="settings-field">
                    <label htmlFor="small-model-select">Small model (compaction)</label>
                    <select
                      id="small-model-select"
                      className="settings-select"
                      value={config?.small_model ?? ''}
                      disabled={savingModel || modelOptions.length === 0}
                      onChange={(e) => void saveSmallModel(e.target.value)}
                    >
                      <option value="">Same as active model</option>
                      {modelOptions.map(({ provider, models }) => (
                        <optgroup key={provider.id} label={provider.name}>
                          {models.map((model) => {
                            const value = `${provider.id}/${model.id}`
                            return (
                              <option key={value} value={value}>
                                {modelLabel(model)}
                              </option>
                            )
                          })}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                </div>
              </details>
            </div>

            <div className="settings-row">
              <button
                type="button"
                className="settings-btn settings-btn-primary"
                disabled={!selectedModel || testState === 'testing'}
                onClick={() => void testModel()}
              >
                {testState === 'testing' ? 'Testing…' : 'Test default model'}
              </button>
            </div>

            {modelOptions.length === 0 ? (
              <p className="settings-hint">
                Connect a provider above and check at least one model to make it selectable here and
                in Chat.
              </p>
            ) : null}

            {testState === 'testing' ? (
              <div className="settings-status settings-status-muted">Sending test request…</div>
            ) : testState === 'ok' ? (
              <div className="settings-status settings-status-ok">{testMessage}</div>
            ) : testState === 'error' ? (
              <ErrorBanner message={testMessage} onDismiss={() => setTestState('idle')} />
            ) : null}
          </section>

          {/* ── Agent / Compaction ────────────────────── */}
          <section className="settings-section" id="agent">
            <div className="settings-section-heading">
              <h2>Agent</h2>
              <p className="settings-section-desc">
                Context compaction summarizes older turns so long conversations stay within the
                model’s context window.
              </p>
            </div>

            {compactionDraft ? (
              <div className="settings-compaction">
                <div className="settings-compaction-grid">
                  <div className="settings-field">
                    <label htmlFor="compaction-threshold">
                      Threshold
                      <span className="settings-field-note">
                        {Math.round((compactionDraft.threshold ?? 0.72) * 100)}% of context window
                        (0.70–0.75)
                      </span>
                    </label>
                    <input
                      id="compaction-threshold"
                      className="settings-input"
                      type="number"
                      min={0.7}
                      max={0.75}
                      step={0.01}
                      value={compactionDraft.threshold}
                      onChange={(e) =>
                        setCompactionDraft((prev) =>
                          prev ? { ...prev, threshold: parseFloat(e.target.value) } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="compaction-recent-turns">
                      Recent turns
                      <span className="settings-field-note">keep last N turns verbatim</span>
                    </label>
                    <input
                      id="compaction-recent-turns"
                      className="settings-input"
                      type="number"
                      min={1}
                      step={1}
                      value={compactionDraft.recentTurns}
                      onChange={(e) =>
                        setCompactionDraft((prev) =>
                          prev ? { ...prev, recentTurns: parseInt(e.target.value, 10) } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="compaction-reserve-tokens">
                      Reserve tokens
                      <span className="settings-field-note">reserved for model reply</span>
                    </label>
                    <input
                      id="compaction-reserve-tokens"
                      className="settings-input"
                      type="number"
                      min={1024}
                      step={256}
                      value={compactionDraft.reserveTokens}
                      onChange={(e) =>
                        setCompactionDraft((prev) =>
                          prev ? { ...prev, reserveTokens: parseInt(e.target.value, 10) } : prev,
                        )
                      }
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="compaction-max-tool">
                      Max tool result chars
                      <span className="settings-field-note">truncate large page outputs</span>
                    </label>
                    <input
                      id="compaction-max-tool"
                      className="settings-input"
                      type="number"
                      min={1000}
                      step={1000}
                      value={compactionDraft.maxToolResultChars}
                      onChange={(e) =>
                        setCompactionDraft((prev) =>
                          prev
                            ? { ...prev, maxToolResultChars: parseInt(e.target.value, 10) }
                            : prev,
                        )
                      }
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="compaction-fallback-tokens">
                      Fallback context tokens
                      <span className="settings-field-note">used when model omits context size</span>
                    </label>
                    <input
                      id="compaction-fallback-tokens"
                      className="settings-input"
                      type="number"
                      min={8192}
                      step={4096}
                      value={compactionDraft.fallbackContextTokens}
                      onChange={(e) =>
                        setCompactionDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                fallbackContextTokens: parseInt(e.target.value, 10),
                              }
                            : prev,
                        )
                      }
                    />
                  </div>
                </div>

                <div className="settings-row">
                  <button
                    type="button"
                    className="settings-btn settings-btn-primary"
                    disabled={savingCompaction}
                    onClick={() => void saveCompaction()}
                  >
                    {savingCompaction ? 'Saving…' : 'Save compaction settings'}
                  </button>
                  <button
                    type="button"
                    className="settings-btn"
                    onClick={() => config && setCompactionDraft(config.compaction)}
                  >
                    Reset
                  </button>
                  {compactionSaved ? <span className="settings-saved-inline">Saved</span> : null}
                </div>
              </div>
            ) : null}
          </section>

          {/* ── MCP ───────────────────────────────────── */}
          <section className="settings-section" id="mcp">
            <div className="settings-section-heading">
              <h2>MCP</h2>
              <p className="settings-section-desc">
                Model Context Protocol servers extend Browser Agent with external tools.
              </p>
            </div>
            <RemoteMcpSettings />
          </section>

          {/* ── Chat backup ───────────────────────────── */}
          <section className="settings-section" id="chat-backup">
            <div className="settings-section-heading">
              <h2>Chat backup and restore</h2>
              <p className="settings-section-desc">
                Export or restore chat transcripts between installs. Imports merge without
                overwriting existing chats.
              </p>
            </div>
            <div className="settings-provider settings-backup-panel">
              <p className="settings-hint">
                Backups include messages, tool calls, and summaries — never API keys. The JSON file
                is unencrypted, so store it privately.
              </p>
              <div className="settings-row">
                <button
                  type="button"
                  className="settings-btn settings-btn-primary"
                  disabled={chatBackupBusy}
                  onClick={() => void exportChatBackup()}
                >
                  {chatBackupBusy ? 'Working…' : 'Download backup'}
                </button>
                <label className="settings-btn settings-backup-import">
                  Restore from file
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={chatBackupBusy}
                    onChange={(event) => {
                      const input = event.currentTarget
                      const file = input.files?.[0]
                      if (file) void importChatBackup(file, input)
                    }}
                  />
                </label>
              </div>
              {chatBackupError ? (
                <ErrorBanner
                  message={chatBackupError}
                  onDismiss={() => setChatBackupError(null)}
                />
              ) : null}
              {chatBackupMessage ? (
                <p className="settings-success" role="status">
                  {chatBackupMessage}
                </p>
              ) : null}
              <div className="settings-backup-divider" />
              <h3>Google Drive backup</h3>
              <p className="settings-hint">
                Keep one private backup in your Google Drive app data. Browser Agent only requests
                access to its own backup file.
              </p>
              {!driveBackupConfigured ? (
                <p className="settings-hint" role="status">
                  Drive sign-in is not configured in this build (requires a Google OAuth client ID
                  and stable extension key).
                </p>
              ) : null}
              <div className="settings-row">
                {!driveBackupConnected ? (
                  <button
                    type="button"
                    className="settings-btn settings-btn-primary"
                    disabled={!driveBackupConfigured || driveBackupBusy}
                    onClick={() => void runDriveBackupAction('connect')}
                  >
                    {driveBackupBusy ? 'Connecting…' : 'Connect Google Drive'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="settings-btn settings-btn-primary"
                      disabled={driveBackupBusy}
                      onClick={() => void runDriveBackupAction('save')}
                    >
                      {driveBackupBusy ? 'Working…' : 'Back up to Drive'}
                    </button>
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={driveBackupBusy}
                      onClick={() => void runDriveBackupAction('restore')}
                    >
                      Restore from Drive
                    </button>
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={driveBackupBusy}
                      onClick={() => void runDriveBackupAction('disconnect')}
                    >
                      Disconnect
                    </button>
                  </>
                )}
              </div>
              {driveBackupError ? (
                <ErrorBanner
                  message={driveBackupError}
                  onDismiss={() => setDriveBackupError(null)}
                />
              ) : null}
              {driveBackupMessage ? (
                <p className="settings-success" role="status">
                  {driveBackupMessage}
                </p>
              ) : null}
            </div>
          </section>

          {/* ── Permissions ───────────────────────────── */}
          <section className="settings-section" id="permissions">
            <SiteRulesSection config={config} onConfig={setConfig} setError={setError} />
          </section>
        </main>
      </div>
    </div>
  )
}

type SiteRuleDraft = {
  permission: string
  pattern: string
  action: 'allow' | 'ask' | 'deny'
}

function permissionToDrafts(permission: AppConfigType['permission']): SiteRuleDraft[] {
  if (typeof permission === 'string') {
    return [{ permission: '*', pattern: '*', action: permission }]
  }
  const drafts: SiteRuleDraft[] = []
  for (const [tool, value] of Object.entries(permission ?? {})) {
    if (typeof value === 'string') {
      drafts.push({ permission: tool, pattern: '*', action: value })
    } else if (value && typeof value === 'object') {
      for (const [pattern, action] of Object.entries(value)) {
        drafts.push({
          permission: tool,
          pattern,
          action: action as SiteRuleDraft['action'],
        })
      }
    }
  }
  return drafts
}

function draftsToPermission(drafts: SiteRuleDraft[]): AppConfigType['permission'] {
  const next: Record<string, 'allow' | 'ask' | 'deny' | Record<string, 'allow' | 'ask' | 'deny'>> =
    {}
  for (const draft of drafts) {
    const permission = draft.permission.trim() || '*'
    const pattern = draft.pattern.trim() || '*'
    if (pattern === '*') {
      next[permission] = draft.action
      continue
    }
    const existing = next[permission]
    if (!existing || typeof existing === 'string') {
      next[permission] = {
        ...(typeof existing === 'string' ? { '*': existing } : {}),
        [pattern]: draft.action,
      }
    } else {
      existing[pattern] = draft.action
    }
  }
  return next
}

function SiteRulesSection({
  config,
  onConfig,
  setError,
}: {
  config: AppConfigType | null
  onConfig: (config: AppConfigType) => void
  setError: (error: string | null) => void
}) {
  const [drafts, setDrafts] = useState<SiteRuleDraft[]>([])
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('https://example.com/checkout')
  const [previewTool, setPreviewTool] = useState('click')

  useEffect(() => {
    if (!config) return
    setDrafts(permissionToDrafts(config.permission))
  }, [config])

  const previewAction = useMemo(() => {
    const rules = [
      ...rulesForExecutionMode(config?.executionMode ?? 'approval'),
      ...fromConfig(draftsToPermission(drafts)),
      ...SENSITIVE_DEFAULT_RULES,
    ]
    return evaluate(previewTool, previewUrl, rules).action
  }, [config?.executionMode, drafts, previewTool, previewUrl])

  const save = async () => {
    setSaving(true)
    setSavedNotice(false)
    setError(null)
    try {
      const permission = draftsToPermission(drafts)
      const res = await sendRequest('config.set', { permission })
      if (res.type === 'error') {
        throw new Error(String((res.payload as { message?: string })?.message))
      }
      onConfig(res.payload as AppConfigType)
      setSavedNotice(true)
      window.setTimeout(() => setSavedNotice(false), 2400)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="settings-section-heading">
        <h2>Permissions</h2>
        <p className="settings-section-desc">
          URL globs per tool. Sensitive paths (checkout, payment, login) are denied by default and
          always take priority.
        </p>
      </div>

      <div className="settings-rules">
        {drafts.map((draft, index) => (
          <div className="settings-rule-row" key={`${draft.permission}-${index}`}>
            <input
              className="settings-input"
              value={draft.permission}
              placeholder="click"
              aria-label="Permission"
              onChange={(e) =>
                setDrafts((prev) =>
                  prev.map((item, i) =>
                    i === index ? { ...item, permission: e.target.value } : item,
                  ),
                )
              }
            />
            <input
              className="settings-input"
              value={draft.pattern}
              placeholder="https://github.com/*"
              aria-label="URL pattern"
              onChange={(e) =>
                setDrafts((prev) =>
                  prev.map((item, i) =>
                    i === index ? { ...item, pattern: e.target.value } : item,
                  ),
                )
              }
            />
            <select
              className="settings-select"
              value={draft.action}
              aria-label="Action"
              onChange={(e) =>
                setDrafts((prev) =>
                  prev.map((item, i) =>
                    i === index
                      ? { ...item, action: e.target.value as SiteRuleDraft['action'] }
                      : item,
                  ),
                )
              }
            >
              <option value="allow">allow</option>
              <option value="ask">ask</option>
              <option value="deny">deny</option>
            </select>
            <button
              type="button"
              className="settings-btn settings-btn-danger"
              aria-label="Remove rule"
              onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <div className="settings-row">
        <button
          type="button"
          className="settings-btn"
          onClick={() =>
            setDrafts((prev) => [
              ...prev,
              { permission: 'click', pattern: 'https://github.com/*', action: 'deny' },
            ])
          }
        >
          Add rule
        </button>
        <button
          type="button"
          className="settings-btn settings-btn-primary"
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : 'Save rules'}
        </button>
        {savedNotice ? <span className="settings-saved-inline">Saved</span> : null}
      </div>

      <div className="settings-field">
        <label htmlFor="rule-preview-url">Rule match preview</label>
        <div className="settings-rule-preview">
          <select
            className="settings-select"
            value={previewTool}
            onChange={(e) => setPreviewTool(e.target.value)}
            aria-label="Preview tool"
          >
            {['click', 'type', 'navigate', 'page_read'].map((tool) => (
              <option key={tool} value={tool}>
                {tool}
              </option>
            ))}
          </select>
          <input
            id="rule-preview-url"
            className="settings-input"
            value={previewUrl}
            onChange={(e) => setPreviewUrl(e.target.value)}
          />
          <span className={`settings-preview-action settings-preview-${previewAction}`}>
            {previewAction}
          </span>
        </div>
      </div>
    </>
  )
}
