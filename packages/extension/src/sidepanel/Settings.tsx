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
  type ProviderInfo,
  type ReasoningEffortType,
  type VaultListEntry,
} from '@browser-agent/core'
import { sendRequest } from './client.js'
import { RemoteMcpSettings } from './RemoteMcpSettings.js'
import './Settings.css'

const KEY_PROVIDERS = [
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    oauth: false as const,
    keyHint: 'Low-cost open coding models. Subscribe at opencode.ai, then paste your API key.',
    keyLink: 'https://opencode.ai/docs/go',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    oauth: false as const,
    keyHint: 'OpenCode Zen models. Get an API key from the OpenCode console.',
    keyLink: 'https://opencode.ai/docs/zen',
  },
  { id: 'anthropic', label: 'Anthropic', oauth: true as const, oauthLabel: 'Claude' },
  { id: 'openai', label: 'OpenAI', oauth: true as const, oauthLabel: 'ChatGPT' },
  {
    id: 'google',
    label: 'Google AI Studio (Gemini)',
    oauth: false as const,
    keyHint: 'Create a key at aistudio.google.com/apikey',
    keyLink: 'https://aistudio.google.com/apikey',
  },
  { id: 'openrouter', label: 'OpenRouter', oauth: false as const },
  { id: 'openai-compatible', label: 'OpenAI-compatible', oauth: false as const },
] as const

const NAV_SECTIONS = [
  { id: 'providers', label: 'Providers' },
  { id: 'defaults', label: 'Defaults' },
  { id: 'agent', label: 'Agent' },
  { id: 'mcp', label: 'MCP' },
  { id: 'chat-backup', label: 'Chat backup' },
  { id: 'permissions', label: 'Permissions' },
] as const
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
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [chatBackupBusy, setChatBackupBusy] = useState(false)
  const [chatBackupMessage, setChatBackupMessage] = useState('')
  const [driveBackupBusy, setDriveBackupBusy] = useState(false)
  const [driveBackupMessage, setDriveBackupMessage] = useState('')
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
  const [openProviderId, setOpenProviderId] = useState<string | null>('openai-compatible')
  const [modelSearch, setModelSearch] = useState<Record<string, string>>({})
  const [selectedModel, setSelectedModel] = useState('')
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [savingModel, setSavingModel] = useState(false)
  const [refreshingProvider, setRefreshingProvider] = useState<string | null>(null)
  const [testingProvider, setTestingProvider] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>('idle')
  const [testMessage, setTestMessage] = useState('')
  const [oauthBusy, setOauthBusy] = useState<OAuthProviderId | null>(null)
  const [oauthPaste, setOauthPaste] = useState<Partial<Record<OAuthProviderId, string>>>({})
  const [oauthManual, setOauthManual] = useState<Partial<Record<OAuthProviderId, boolean>>>({})
  const [oauthAuthUrl, setOauthAuthUrl] = useState<Partial<Record<OAuthProviderId, string>>>({})
  const [oauthMessage, setOauthMessage] = useState<Partial<Record<OAuthProviderId, string>>>({})
  const [compactionDraft, setCompactionDraft] = useState<CompactionConfigType | null>(null)
  const [savingCompaction, setSavingCompaction] = useState(false)
  const [activeSection, setActiveSection] = useState<string>('providers')
  const mainRef = useRef<HTMLElement>(null)
  const driveBackupConfigured = Boolean(chrome.runtime.getManifest().oauth2?.client_id)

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
    [],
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
        Object.entries(cfg.provider).find(([, item]) => item.enabled)?.[0] ?? 'openai-compatible',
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

  // Sync compaction draft when config changes externally
  useEffect(() => {
    if (config && !savingCompaction) {
      setCompactionDraft(config.compaction)
    }
  }, [config, savingCompaction])

  // Poll vault while a manual OAuth paste UI is open
  useEffect(() => {
    const pendingProviders = (Object.keys(oauthManual) as OAuthProviderId[]).filter(
      (id) => oauthManual[id],
    )
    if (pendingProviders.length === 0) return

    let cancelled = false
    const tick = async () => {
      try {
        const vaultRes = await sendRequest('vault.list')
        if (cancelled || vaultRes.type === 'error') return
        const entries = ((vaultRes.payload as { entries?: VaultListEntry[] })?.entries ??
          []) as VaultListEntry[]
        setVaultEntries(entries)
        for (const providerId of pendingProviders) {
          if (hasKey(entries, providerId, 'oauth')) {
            setOauthManual((prev) => ({ ...prev, [providerId]: false }))
            setOauthPaste((prev) => ({ ...prev, [providerId]: '' }))
            setOauthMessage((prev) => ({ ...prev, [providerId]: 'Connected.' }))
            if (config?.provider[providerId]?.enabled) {
              void refreshModels(providerId).catch(() => undefined)
            }
          }
        }
      } catch {
        // ignore transient errors while polling
      }
    }

    const id = window.setInterval(() => void tick(), 2000)
    void tick()
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [config, oauthManual, refreshModels])

  // Track active section via IntersectionObserver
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
            (providerId === 'openai-compatible' ? baseURL.trim() : customURLs[providerId]?.trim()),
          ),
        },
      ]),
    )
    return listEnabledModelGroups(config, providers, { connections })
  }, [baseURL, config, customURLs, providers, vaultEntries])

  function readHeaderDraft(raw: string): Record<string, string> {
    if (!raw.trim()) return {}
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error('Headers must be valid JSON with string values.')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Headers must be a JSON object with string values.')
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`Header “${name}” must be a string.`)
      if (/^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token)$/i.test(name)) {
        throw new Error(`Store secret header “${name}” in a credential field instead.`)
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
    setError(null)
    try {
      const response = await sendRequest('provider.test', { providerId, ...draft })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { provider: ProviderInfo }
      setProbeProviders((prev) => ({ ...prev, [draftKey]: result.provider }))
      setCustomProbe(draftKey === 'custom-draft' ? result.provider : null)
    } catch (err) {
      setProbeProviders((prev) => {
        const next = { ...prev }
        delete next[draftKey]
        return next
      })
      if (draftKey === 'custom-draft') setCustomProbe(null)
      setError(err instanceof Error ? err.message : String(err))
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
    setError(null)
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
      setCustomProbe(null)
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSavingKey(null)
    }
  }

  async function toggleProvider(providerId: string, enabled: boolean) {
    if (!config) return
    setError(null)
    const clearsDefault = !enabled && config.model?.startsWith(`${providerId}/`)
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : undefined,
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
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function setModelEnabled(provider: ProviderInfo, modelId: string, enabled: boolean) {
    if (!config) return
    const model = provider.models.find((item) => item.id === modelId)
    if (!model) return
    const ref = `${provider.id}/${model.id}`
    const clearsDefault = !enabled && config.model === ref
    setError(null)
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : undefined,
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
      setConfig(response.payload as AppConfigType)
      if (clearsDefault) setSelectedModel('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function setAllModelsEnabled(provider: ProviderInfo, enabled: boolean) {
    if (!config) return
    const clearsDefault = !enabled && config.model?.startsWith(`${provider.id}/`)
    const models = Object.fromEntries(
      provider.models.map((model) => [
        model.id,
        { enabled, name: model.name, tool_call: model.toolCall },
      ]),
    )
    setError(null)
    try {
      const response = await sendRequest('config.set', {
        model: clearsDefault ? null : undefined,
        provider: { [provider.id]: { models } },
      })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
      if (clearsDefault) setSelectedModel('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function setModelReasoningEffort(
    provider: ProviderInfo,
    modelId: string,
    effort: ReasoningEffortType | '',
  ) {
    if (!config) return
    setError(null)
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
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function testCustomProvider() {
    const id = customDraft.id.trim().toLowerCase()
    const api = customDraft.api.trim()
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
      setError('Provider ID must use lowercase letters, numbers, dots, dashes, or underscores.')
      return
    }
    if (KEY_PROVIDERS.some((provider) => provider.id === id)) {
      setError('That provider ID is reserved by a built-in provider.')
      return
    }
    if (!api) {
      setError('A base URL is required for a custom or local provider.')
      return
    }
    setError(null)
    let headers: Record<string, string>
    try {
      headers = readHeaderDraft(customDraft.headers)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
    let headers: Record<string, string>
    try {
      headers = readHeaderDraft(customDraft.headers)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return
    }
    const connected = await connectProvider(
      id,
      {
        name: customDraft.name.trim() || id,
        api: customDraft.api.trim(),
        secret: customDraft.secret,
        headers,
      },
      'custom-draft',
    )
    if (connected) {
      setCustomURLs((prev) => ({ ...prev, [id]: customDraft.api.trim() }))
      setCustomDraft({ id: '', name: '', api: '', secret: '', headers: '' })
    }
  }

  async function deleteKey(providerId: string, type: 'api' | 'oauth' = 'api') {
    setError(null)
    try {
      const response = await sendRequest('vault.delete', { providerId, type })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const entries = ((response.payload as { entries?: VaultListEntry[] })?.entries ??
        []) as VaultListEntry[]
      setVaultEntries(entries)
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
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function connectOAuth(providerId: OAuthProviderId) {
    setOauthBusy(providerId)
    setError(null)
    setOauthMessage((prev) => ({ ...prev, [providerId]: '' }))
    try {
      const response = await sendRequest('oauth.connect', { providerId })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as {
        ok?: boolean
        connected?: boolean
        entries?: VaultListEntry[]
        authUrl?: string
        manual?: boolean
      }
      if (result.entries) setVaultEntries(result.entries)
      if (result.connected) {
        setOauthManual((prev) => ({ ...prev, [providerId]: false }))
        setOauthPaste((prev) => ({ ...prev, [providerId]: '' }))
        setOauthMessage((prev) => ({ ...prev, [providerId]: 'Connected.' }))
        if (config?.provider[providerId]?.enabled) {
          await refreshModels(providerId)
        }
        return
      }
      if (result.manual) {
        setOauthManual((prev) => ({ ...prev, [providerId]: true }))
        if (result.authUrl) {
          setOauthAuthUrl((prev) => ({ ...prev, [providerId]: result.authUrl }))
        }
        setOauthMessage((prev) => ({
          ...prev,
          [providerId]:
            'Complete sign-in in the opened tab. If it does not finish automatically, paste the authorization code below.',
        }))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setOauthBusy(null)
    }
  }

  async function completeOAuth(providerId: OAuthProviderId) {
    const code = oauthPaste[providerId]?.trim()
    if (!code) return
    setOauthBusy(providerId)
    setError(null)
    try {
      const response = await sendRequest('oauth.complete', { providerId, code })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { entries?: VaultListEntry[] }
      if (result.entries) setVaultEntries(result.entries)
      setOauthManual((prev) => ({ ...prev, [providerId]: false }))
      setOauthPaste((prev) => ({ ...prev, [providerId]: '' }))
      setOauthMessage((prev) => ({ ...prev, [providerId]: 'Connected.' }))
      if (config?.provider[providerId]?.enabled) {
        await refreshModels(providerId)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setOauthBusy(null)
    }
  }

  async function disconnectOAuth(providerId: OAuthProviderId) {
    setOauthBusy(providerId)
    setError(null)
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
      setOauthMessage((prev) => ({ ...prev, [providerId]: 'Disconnected.' }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setOauthBusy(null)
    }
  }

  async function clearAllKeys() {
    if (!window.confirm('Remove all stored API keys?')) return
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
      setChatBackupMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setChatBackupBusy(false)
    }
  }

  async function importChatBackup(file: File, input: HTMLInputElement) {
    setChatBackupBusy(true)
    setChatBackupMessage('')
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
      setChatBackupMessage(err instanceof Error ? err.message : String(err))
    } finally {
      input.value = ''
      setChatBackupBusy(false)
    }
  }

  async function runDriveBackupAction(action: 'connect' | 'save' | 'restore' | 'disconnect') {
    setDriveBackupBusy(true)
    setDriveBackupMessage('')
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
      setDriveBackupMessage(message)
    } finally {
      setDriveBackupBusy(false)
    }
  }

  async function testModel() {
    setTestState('testing')
    setTestMessage('')
    setError(null)
    try {
      const response = await sendRequest(
        'model.test',
        selectedModel ? { model: selectedModel } : {},
      )
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      const result = response.payload as { ok: boolean; text?: string; error?: string }
      if (result.ok) {
        setTestState('ok')
        setTestMessage(result.text ? `Response: ${result.text}` : 'Model responded successfully.')
      } else {
        setTestState('error')
        setTestMessage(result.error ?? 'Model test failed.')
      }
    } catch (err) {
      setTestState('error')
      setTestMessage(err instanceof Error ? err.message : String(err))
    }
  }

  async function saveCompaction() {
    if (!config || !compactionDraft) return
    setSavingCompaction(true)
    setError(null)
    try {
      const response = await sendRequest('config.set', { compaction: compactionDraft })
      if (response.type === 'error') {
        throw new Error(String((response.payload as { message?: string })?.message))
      }
      setConfig(response.payload as AppConfigType)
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
        <h1>Settings</h1>
        <p className="settings-lede">
          Bring your own API keys. Secrets stay encrypted in local storage only.
        </p>
      </div>

      {error ? <p className="settings-error">{error}</p> : null}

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
                Test a connection before saving it. Then choose which models are available in chat.
              </p>
            </div>

            {KEY_PROVIDERS.map((provider) => {
              const configured = hasKey(vaultEntries, provider.id, 'api')
              const oauthConnected = provider.oauth && hasKey(vaultEntries, provider.id, 'oauth')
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
              const query = (modelSearch[provider.id] ?? '').trim().toLowerCase()
              const visibleModels =
                discovered?.models.filter(
                  (model) =>
                    !query ||
                    model.name.toLowerCase().includes(query) ||
                    model.id.toLowerCase().includes(query),
                ) ?? []
              return (
                <div key={provider.id} className="settings-provider">
                  {/* Step A: Enable */}
                  <div className="settings-provider-header">
                    <div className="settings-provider-title">
                      <button
                        type="button"
                        className="settings-provider-summary"
                        aria-expanded={openProviderId === provider.id}
                        onClick={() =>
                          setOpenProviderId((current) =>
                            current === provider.id ? null : provider.id,
                          )
                        }
                      >
                        <span className="settings-provider-name">{provider.label}</span>
                        <span className="settings-provider-chevron" aria-hidden="true">
                          {openProviderId === provider.id ? '−' : '+'}
                        </span>
                      </button>
                    </div>
                    <div className="settings-provider-badges">
                      <label className="settings-enable">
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
                      {oauthConnected ? (
                        <span className="settings-badge settings-badge-ok">OAuth</span>
                      ) : null}
                      <span className={`settings-badge ${connected ? 'settings-badge-ok' : ''}`}>
                        {connected ? 'Connected' : 'Not connected'}
                      </span>
                    </div>
                  </div>

                  {openProviderId === provider.id ? (
                    <>
                      {/* Step B: Connect */}
                      <div className="settings-provider-step">
                        <span className="settings-step-badge settings-step-badge-muted">B</span>
                        <div className="settings-step-body">
                          {'keyHint' in provider && provider.keyHint ? (
                            <p className="settings-hint">
                              {provider.keyHint}{' '}
                              {'keyLink' in provider && provider.keyLink ? (
                                <a href={provider.keyLink} target="_blank" rel="noreferrer">
                                  Docs
                                </a>
                              ) : null}
                            </p>
                          ) : null}

                          <div className="settings-field">
                            <label htmlFor={`provider-name-${provider.id}`}>Provider name</label>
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
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[provider.id]
                                  return next
                                })
                              }}
                            />
                          </div>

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
                                  setProbeProviders((prev) => {
                                    const next = { ...prev }
                                    delete next[provider.id]
                                    return next
                                  })
                                }}
                              />
                              <p className="settings-hint">
                                Test checks <code>{'{URL}/models'}</code> and sends a short request.
                                It will not save until the test succeeds.
                              </p>
                            </div>
                          ) : null}

                          <details className="settings-advanced">
                            <summary>Advanced connection options</summary>
                            <label htmlFor={`provider-headers-${provider.id}`}>
                              Request headers
                            </label>
                            <textarea
                              id={`provider-headers-${provider.id}`}
                              className="settings-input settings-textarea"
                              rows={4}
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
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[provider.id]
                                  return next
                                })
                              }}
                            />
                            <p className="settings-hint">
                              Optional JSON object. Put secret values in the API key field.
                            </p>
                          </details>

                          {provider.oauth ? (
                            <div className="settings-oauth">
                              <div className="settings-oauth-title">
                                Sign in with {provider.oauthLabel}
                              </div>
                              <p className="settings-hint">
                                Optional OAuth alongside a BYOK API key. OAuth is preferred when
                                both are set.
                              </p>
                              <div className="settings-row">
                                {oauthConnected ? (
                                  <button
                                    type="button"
                                    className="settings-btn settings-btn-danger"
                                    disabled={oauthBusy === provider.id}
                                    onClick={() => void disconnectOAuth(provider.id)}
                                  >
                                    {oauthBusy === provider.id
                                      ? 'Working…'
                                      : `Disconnect ${provider.oauthLabel}`}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="settings-btn settings-btn-primary"
                                    disabled={oauthBusy === provider.id}
                                    onClick={() => void connectOAuth(provider.id)}
                                  >
                                    {oauthBusy === provider.id
                                      ? 'Connecting…'
                                      : `Connect ${provider.oauthLabel}`}
                                  </button>
                                )}
                              </div>
                              {oauthMessage[provider.id] ? (
                                <p className="settings-hint">{oauthMessage[provider.id]}</p>
                              ) : null}
                              {oauthManual[provider.id] ? (
                                <>
                                  {oauthAuthUrl[provider.id] ? (
                                    <p className="settings-hint">
                                      If the tab did not open,{' '}
                                      <a
                                        href={oauthAuthUrl[provider.id]}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        open sign-in
                                      </a>
                                      .
                                    </p>
                                  ) : null}
                                  <div className="settings-field">
                                    <label htmlFor={`oauth-code-${provider.id}`}>
                                      Authorization code
                                    </label>
                                    <input
                                      id={`oauth-code-${provider.id}`}
                                      className="settings-input"
                                      type="text"
                                      autoComplete="off"
                                      placeholder="Paste code or callback URL"
                                      value={oauthPaste[provider.id] ?? ''}
                                      onChange={(e) =>
                                        setOauthPaste((prev) => ({
                                          ...prev,
                                          [provider.id]: e.target.value,
                                        }))
                                      }
                                    />
                                  </div>
                                  <div className="settings-row">
                                    <button
                                      type="button"
                                      className="settings-btn settings-btn-primary"
                                      disabled={
                                        !oauthPaste[provider.id]?.trim() ||
                                        oauthBusy === provider.id
                                      }
                                      onClick={() => void completeOAuth(provider.id)}
                                    >
                                      Complete sign-in
                                    </button>
                                  </div>
                                </>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="settings-field">
                            <label htmlFor={`key-${provider.id}`}>API key</label>
                            <input
                              id={`key-${provider.id}`}
                              className="settings-input"
                              type="password"
                              autoComplete="off"
                              placeholder={
                                configured
                                  ? 'Enter new key to replace'
                                  : provider.id === 'google'
                                    ? 'AIza…'
                                    : 'sk-…'
                              }
                              value={keyInputs[provider.id] ?? ''}
                              onChange={(e) => {
                                setKeyInputs((prev) => ({
                                  ...prev,
                                  [provider.id]: e.target.value,
                                }))
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[provider.id]
                                  return next
                                })
                              }}
                            />
                          </div>

                          <div className="settings-row">
                            <button
                              type="button"
                              className="settings-btn settings-btn-primary"
                              disabled={
                                (!keyInputs[provider.id]?.trim() &&
                                  !configured &&
                                  !oauthConnected) ||
                                (provider.id === 'openai-compatible' && !baseURL.trim()) ||
                                testingProvider === provider.id
                              }
                              onClick={() => {
                                let headers: Record<string, string>
                                try {
                                  headers = readHeaderDraft(
                                    providerHeaderDrafts[provider.id] ??
                                      (provider.id === 'openai-compatible'
                                        ? customHeadersJson
                                        : ''),
                                  )
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : String(err))
                                  return
                                }
                                void testProviderConnection(provider.id, {
                                  name:
                                    providerNameDrafts[provider.id] ??
                                    config?.provider[provider.id]?.name ??
                                    provider.label,
                                  api: provider.id === 'openai-compatible' ? baseURL : undefined,
                                  secret: keyInputs[provider.id],
                                  headers,
                                })
                              }}
                            >
                              {testingProvider === provider.id ? 'Testing…' : 'Test and discover'}
                            </button>
                            {verified ? (
                              <button
                                type="button"
                                className="settings-btn settings-btn-primary"
                                disabled={savingKey === provider.id}
                                onClick={() => {
                                  let headers: Record<string, string>
                                  try {
                                    headers = readHeaderDraft(
                                      providerHeaderDrafts[provider.id] ??
                                        (provider.id === 'openai-compatible'
                                          ? customHeadersJson
                                          : ''),
                                    )
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : String(err))
                                    return
                                  }
                                  void connectProvider(provider.id, {
                                    name:
                                      providerNameDrafts[provider.id] ??
                                      config?.provider[provider.id]?.name ??
                                      provider.label,
                                    api: provider.id === 'openai-compatible' ? baseURL : undefined,
                                    secret: keyInputs[provider.id],
                                    headers,
                                  })
                                }}
                              >
                                {savingKey === provider.id ? 'Connecting…' : 'Save and connect'}
                              </button>
                            ) : null}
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
                          {verified ? (
                            <>
                              <p className="settings-success" role="status">
                                Connection works. {verified.models.length} models found. Save and
                                connect to keep this provider.
                              </p>
                              <ProviderModelPreview provider={verified} />
                            </>
                          ) : null}
                        </div>
                      </div>

                      {/* Step C: Discover & enable models */}
                      <div className="settings-provider-step">
                        <div className="settings-step-body">
                          <div className="settings-models">
                            <div className="settings-row">
                              <button
                                type="button"
                                className="settings-btn"
                                disabled={
                                  !enabled || !connected || refreshingProvider === provider.id
                                }
                                onClick={() =>
                                  void refreshModels(provider.id).catch((err) =>
                                    setError(err instanceof Error ? err.message : String(err)),
                                  )
                                }
                              >
                                {refreshingProvider === provider.id
                                  ? 'Discovering…'
                                  : discovered
                                    ? 'Refresh models'
                                    : 'Discover models'}
                              </button>
                              {discovered ? (
                                <>
                                  <button
                                    type="button"
                                    className="settings-btn"
                                    onClick={() => void setAllModelsEnabled(discovered, true)}
                                  >
                                    Enable all
                                  </button>
                                  <button
                                    type="button"
                                    className="settings-btn"
                                    onClick={() => void setAllModelsEnabled(discovered, false)}
                                  >
                                    Disable all
                                  </button>
                                </>
                              ) : null}
                            </div>
                            {!enabled ? (
                              <p className="settings-hint">
                                Enable this provider to discover or use models.
                              </p>
                            ) : !connected ? (
                              <p className="settings-hint">
                                {provider.id === 'openai-compatible'
                                  ? 'Save a base URL to connect this provider.'
                                  : 'Add an API key or OAuth account to connect this provider.'}
                              </p>
                            ) : !discovered ? (
                              <p className="settings-hint">No models discovered yet.</p>
                            ) : (
                              <>
                                <input
                                  className="settings-input"
                                  type="search"
                                  placeholder={`Search ${discovered.models.length} models…`}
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
                                    const modelEnabled =
                                      config?.provider[provider.id]?.models[model.id]?.enabled ===
                                      true
                                    const currentEffort =
                                      config?.provider[provider.id]?.models[model.id]
                                        ?.reasoning_effort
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
                                              <option value="">— default</option>
                                              <option value="none">none</option>
                                              <option value="low">low</option>
                                              <option value="medium">medium</option>
                                              <option value="high">high</option>
                                            </select>
                                          </div>
                                        ) : null}
                                      </div>
                                    )
                                  })}
                                  {visibleModels.length === 0 ? (
                                    <p className="settings-hint">No models match this search.</p>
                                  ) : null}
                                </div>
                              </>
                            )}
                            {providerDiscovery ? (
                              <p
                                className={`settings-hint${providerDiscovery.offline ? ' settings-offline' : ''}`}
                              >
                                {providerDiscovery.offline
                                  ? 'Offline — using cached models. '
                                  : `Discovered ${discovered?.models.length ?? 0} models. `}
                                {providerDiscovery.error ?? ''}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
              )
            })}

            {/* Custom & local providers */}
            <div className="settings-subsection">
              <h3 className="settings-subsection-title">Custom &amp; local providers</h3>
              <p className="settings-hint">
                Add an OpenAI-compatible endpoint. Nothing is saved until its connection test
                succeeds.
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
                  <label htmlFor="custom-provider-headers">Request headers</label>
                  <textarea
                    id="custom-provider-headers"
                    className="settings-input settings-textarea"
                    rows={4}
                    placeholder={'{\n  "X-Custom-Header": "value"\n}'}
                    value={customDraft.headers}
                    onChange={(event) => {
                      setCustomDraft((prev) => ({ ...prev, headers: event.target.value }))
                      setCustomProbe(null)
                    }}
                  />
                  <p className="settings-hint">Keep API keys in the API key field.</p>
                </details>
                <div className="settings-row">
                  <button
                    type="button"
                    className="settings-btn settings-btn-primary"
                    disabled={testingProvider === 'custom-draft'}
                    onClick={() => void testCustomProvider()}
                  >
                    {testingProvider === 'custom-draft' ? 'Testing…' : 'Test and discover'}
                  </button>
                  {customProbe ? (
                    <button
                      type="button"
                      className="settings-btn settings-btn-primary"
                      disabled={savingKey === 'custom-draft'}
                      onClick={() => void saveCustomProvider()}
                    >
                      {savingKey === 'custom-draft' ? 'Connecting…' : 'Save and connect'}
                    </button>
                  ) : null}
                </div>
                {customProbe ? (
                  <>
                    <p className="settings-success" role="status">
                      Connection works. {customProbe.models.length} models found. Save and connect
                      to keep this provider.
                    </p>
                    <ProviderModelPreview provider={customProbe} />
                  </>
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
                  return (
                    <div className="settings-provider" key={providerId}>
                      <div className="settings-provider-header">
                        <div className="settings-provider-title">
                          <button
                            type="button"
                            className="settings-provider-summary"
                            aria-expanded={openProviderId === providerId}
                            onClick={() =>
                              setOpenProviderId((current) =>
                                current === providerId ? null : providerId,
                              )
                            }
                          >
                            <span className="settings-provider-name">
                              {providerConfig.name ?? providerId}
                            </span>
                            <span className="settings-provider-chevron" aria-hidden="true">
                              {openProviderId === providerId ? '−' : '+'}
                            </span>
                          </button>
                        </div>
                        <div className="settings-provider-badges">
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
                          <span
                            className={`settings-badge ${connected ? 'settings-badge-ok' : ''}`}
                          >
                            {connected ? 'Configured' : 'Disconnected'}
                          </span>
                        </div>
                      </div>
                      {openProviderId === providerId ? (
                        <>
                          <div className="settings-field">
                            <label htmlFor={`custom-name-${providerId}`}>Provider name</label>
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
                            <label htmlFor={`custom-url-${providerId}`}>Provider URL</label>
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
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[providerId]
                                  return next
                                })
                              }}
                            />
                          </div>
                          <div className="settings-field">
                            <label htmlFor={`custom-key-${providerId}`}>API key (optional)</label>
                            <input
                              id={`custom-key-${providerId}`}
                              className="settings-input"
                              type="password"
                              value={keyInputs[providerId] ?? ''}
                              placeholder={configured ? 'Enter a replacement key' : 'Optional'}
                              onChange={(event) => {
                                setKeyInputs((prev) => ({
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
                          <details className="settings-advanced">
                            <summary>Advanced connection options</summary>
                            <label htmlFor={`custom-headers-${providerId}`}>Request headers</label>
                            <textarea
                              id={`custom-headers-${providerId}`}
                              className="settings-input settings-textarea"
                              rows={4}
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
                                setProbeProviders((prev) => {
                                  const next = { ...prev }
                                  delete next[providerId]
                                  return next
                                })
                              }}
                            />
                          </details>
                          <div className="settings-row">
                            <button
                              type="button"
                              className="settings-btn"
                              disabled={testingProvider === providerId}
                              onClick={() => {
                                let headers: Record<string, string>
                                try {
                                  headers = readHeaderDraft(
                                    providerHeaderDrafts[providerId] ??
                                      JSON.stringify(providerConfig.options?.headers ?? {}),
                                  )
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : String(err))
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
                              {testingProvider === providerId ? 'Testing…' : 'Test and discover'}
                            </button>
                            {verified ? (
                              <button
                                type="button"
                                className="settings-btn settings-btn-primary"
                                disabled={savingKey === providerId}
                                onClick={() => {
                                  let headers: Record<string, string>
                                  try {
                                    headers = readHeaderDraft(
                                      providerHeaderDrafts[providerId] ??
                                        JSON.stringify(providerConfig.options?.headers ?? {}),
                                    )
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : String(err))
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
                                {savingKey === providerId ? 'Connecting…' : 'Save and connect'}
                              </button>
                            ) : null}
                            {configured ? (
                              <button
                                type="button"
                                className="settings-btn settings-btn-danger"
                                onClick={() => void deleteKey(providerId)}
                              >
                                Remove key
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="settings-btn"
                              disabled={
                                !providerConfig.enabled ||
                                !connected ||
                                refreshingProvider === providerId
                              }
                              onClick={() =>
                                void refreshModels(providerId).catch((err) =>
                                  setError(err instanceof Error ? err.message : String(err)),
                                )
                              }
                            >
                              {refreshingProvider === providerId
                                ? 'Discovering…'
                                : discovered
                                  ? 'Refresh models'
                                  : 'Discover models'}
                            </button>
                          </div>
                          {verified ? (
                            <>
                              <p className="settings-success" role="status">
                                Connection works. {verified.models.length} models found. Save and
                                connect to keep this provider.
                              </p>
                              <ProviderModelPreview provider={verified} />
                            </>
                          ) : null}
                          {discovered && providerConfig.enabled && connected ? (
                            <div className="settings-models">
                              <div className="settings-row">
                                <button
                                  type="button"
                                  className="settings-btn"
                                  onClick={() => void setAllModelsEnabled(discovered, true)}
                                >
                                  Enable all
                                </button>
                                <button
                                  type="button"
                                  className="settings-btn"
                                  onClick={() => void setAllModelsEnabled(discovered, false)}
                                >
                                  Disable all
                                </button>
                              </div>
                              <input
                                className="settings-input"
                                type="search"
                                placeholder={`Search ${discovered.models.length} models…`}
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
                                  const modelEnabled =
                                    providerConfig.models[model.id]?.enabled === true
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
                                            <option value="">— default</option>
                                            <option value="none">none</option>
                                            <option value="low">low</option>
                                            <option value="medium">medium</option>
                                            <option value="high">high</option>
                                          </select>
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
                                    ? 'Offline — using cached models. '
                                    : `Discovered ${discovered.models.length} models. `}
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
                        </>
                      ) : null}
                    </div>
                  )
                })}
            </div>

            <details className="settings-advanced settings-danger-zone">
              <summary>Danger zone: remove all saved keys</summary>
              <p className="settings-hint">
                This disconnects every API-key provider. You can reconnect them at any time.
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
                The default model is used when no model is selected in the chat.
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

            {config?.small_model !== undefined ? (
              <div className="settings-field">
                <label htmlFor="small-model-input">Small model</label>
                <input
                  id="small-model-input"
                  className="settings-input"
                  type="text"
                  value={config.small_model ?? ''}
                  placeholder="provider/model-id"
                  readOnly
                />
                <p className="settings-hint">
                  Used for lightweight tasks (titles, compaction). Set via config file.
                </p>
              </div>
            ) : null}

            <div className="settings-row">
              <button
                type="button"
                className="settings-btn settings-btn-primary"
                disabled={!selectedModel || testState === 'testing'}
                onClick={() => void testModel()}
              >
                {testState === 'testing' ? 'Testing…' : 'Test model'}
              </button>
            </div>

            {modelOptions.length === 0 ? (
              <p className="settings-hint">
                Connect and enable a provider, discover its models, then enable at least one model.
                Enabled models appear here and in the Chat model picker.
              </p>
            ) : null}

            {testState !== 'idle' ? (
              <div
                className={`settings-status ${
                  testState === 'ok'
                    ? 'settings-status-ok'
                    : testState === 'error'
                      ? 'settings-status-err'
                      : 'settings-status-muted'
                }`}
              >
                {testState === 'testing' ? 'Sending ping…' : testMessage}
              </div>
            ) : null}
          </section>

          {/* ── Agent / Compaction ────────────────────── */}
          <section className="settings-section" id="agent">
            <div className="settings-section-heading">
              <h2>Agent</h2>
              <p className="settings-section-desc">
                Context compaction controls how the agent summarises long conversations to stay
                within the model's context window.
              </p>
            </div>

            {compactionDraft ? (
              <div className="settings-compaction">
                <div className="settings-compaction-grid">
                  <div className="settings-field">
                    <label htmlFor="compaction-threshold">
                      Threshold
                      <span className="settings-field-note">
                        {Math.round((compactionDraft.threshold ?? 0.72) * 100)}% — compact when this
                        fraction of context is used (0.70–0.75)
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
                      <span className="settings-field-note">preserve last N turns verbatim</span>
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
                      <span className="settings-field-note">tokens reserved for response</span>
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
                      <span className="settings-field-note">truncate long tool outputs</span>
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
                      <span className="settings-field-note">
                        assumed window when model has none reported
                      </span>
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
                </div>
              </div>
            ) : null}
          </section>

          {/* ── MCP ───────────────────────────────────── */}
          <section className="settings-section" id="mcp">
            <div className="settings-section-heading">
              <h2>MCP</h2>
              <p className="settings-section-desc">
                Model Context Protocol servers extend the agent with external tools.
              </p>
            </div>
            <RemoteMcpSettings />
          </section>

          <section className="settings-section" id="chat-backup">
            <div className="settings-section-heading">
              <h2>Chat backup and restore</h2>
              <p className="settings-section-desc">
                Move chat history between installs with a portable backup. Imports merge safely:
                existing chat IDs are skipped and never overwritten.
              </p>
            </div>
            <div className="settings-provider settings-backup-panel">
              <p className="settings-hint">
                Backups include chat messages, tool calls, and compaction summaries. They do not
                include API keys. The JSON file is unencrypted, so store it somewhere private.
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
              {chatBackupMessage ? (
                <p className="settings-hint" role="status">
                  {chatBackupMessage}
                </p>
              ) : null}
              <div className="settings-backup-divider" />
              <h3>Google Drive backup</h3>
              <p className="settings-hint">
                Keep one private backup in your Google Drive app data. After reinstalling, sign in
                with the same Google account and restore it here. Browser Agent only requests access
                to its own backup data.
              </p>
              {!driveBackupConfigured ? (
                <p className="settings-hint" role="status">
                  Drive sign-in is not enabled in this build. The release build needs a Google OAuth
                  client ID and a stable extension key.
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
              {driveBackupMessage ? (
                <p className="settings-hint" role="status">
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
    setError(null)
    try {
      const permission = draftsToPermission(drafts)
      const res = await sendRequest('config.set', { permission })
      if (res.type === 'error') {
        throw new Error(String((res.payload as { message?: string })?.message))
      }
      onConfig(res.payload as AppConfigType)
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
          URL globs per tool. Sensitive paths (checkout / payment / login) are denied by default and
          always win.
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
      </div>

      <div className="settings-field">
        <label htmlFor="rule-preview-url">Match preview</label>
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
