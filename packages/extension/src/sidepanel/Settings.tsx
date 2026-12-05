import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  SESSION_CHANGE_CHANNEL,
  isCredentialProviderId,
  listEnabledModelGroups,
  type AppConfigType,
  type CompactionConfigType,
  type ProviderInfo,
  type ReasoningEffortType,
  type VaultListEntry,
} from '@browser-agent/core'
import { sendRequest } from './client.js'
import { ErrorBanner } from './ErrorBanner.js'
import { RemoteMcpSettings } from './RemoteMcpSettings.js'
import { GeneralPage } from './settings/GeneralPage.js'
import { ProvidersPage } from './settings/ProvidersPage.js'
import { ModelsPage } from './settings/ModelsPage.js'
import { PermissionsPage } from './settings/PermissionsPage.js'
import { ContextPage } from './settings/ContextPage.js'
import { BackupPage } from './settings/BackupPage.js'
import {
  KEY_PROVIDERS,
  SETTINGS_NAV_GROUPS,
  hasAnyCredential,
  parseSettingsPageHash,
  pickRecommendedModels,
  readHeaderDraft,
  type DiscoveryStatus,
  type SettingsPageId,
  type TestState,
} from './settings/types.js'
import './Settings.css'

const DRIVE_BACKUP_CONNECTED_KEY = 'browser-agent.drive-backup-connected'

function NavIcon({ id }: { id: SettingsPageId }) {
  switch (id) {
    case 'general':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.35" />
          <path
            d="M13.2 8c0-.4-.1-.8-.2-1.1l1.2-.9-1.1-1.9-1.4.4a5.2 5.2 0 0 0-1.9-1.1L9.4 2H6.6l-.4 1.4a5.2 5.2 0 0 0-1.9 1.1l-1.4-.4-1.1 1.9 1.2.9a5.2 5.2 0 0 0 0 2.2l-1.2.9 1.1 1.9 1.4-.4a5.2 5.2 0 0 0 1.9 1.1l.4 1.4h2.8l.4-1.4a5.2 5.2 0 0 0 1.9-1.1l1.4.4 1.1-1.9-1.2-.9c.1-.3.2-.7.2-1.1Z"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'providers':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M6.5 9.5a3 3 0 1 1-4.24-4.24l1.8-1.8a3 3 0 0 1 4.24 4.24"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <path
            d="M9.5 6.5a3 3 0 1 1 4.24 4.24l-1.8 1.8a3 3 0 0 1-4.24-4.24"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      )
    case 'models':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
          <rect x="9" y="2.25" width="4.75" height="4.75" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
          <rect x="2.25" y="9" width="4.75" height="4.75" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
          <rect x="9" y="9" width="4.75" height="4.75" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      )
    case 'permissions':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 2L3 4.2v3.7c0 3.1 2.1 5.4 5 6.1 2.9-.7 5-3 5-6.1V4.2L8 2Z"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'mcp':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="4" cy="4.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="12" cy="4.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="11.75" r="1.75" stroke="currentColor" strokeWidth="1.3" />
          <path
            d="M5.4 5.6L7 10.2M10.6 5.6L9 10.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      )
    case 'context':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3 4.25h10M3 8h7.5M3 11.75h5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </svg>
      )
    case 'backup':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.75 5.25C2.75 4 5.1 3 8 3s5.25 1 5.25 2.25v5.5C13.25 12 10.9 13 8 13s-5.25-1-5.25-2.25v-5.5Z"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M2.75 5.25C2.75 6.5 5.1 7.5 8 7.5s5.25-1 5.25-2.25"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </svg>
      )
  }
}

export function SettingsView() {
  const [activePage, setActivePage] = useState<SettingsPageId>(() => {
    if (typeof window === 'undefined') return 'general'
    return parseSettingsPageHash(window.location.hash) ?? 'general'
  })
  const [modelsProviderFilter, setModelsProviderFilter] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [providerErrors, setProviderErrors] = useState<Record<string, string>>({})
  const [providerNotices, setProviderNotices] = useState<Record<string, string>>({})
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
  const [keyInputs, setKeyInputs] = useState<Partial<Record<string, string>>>({})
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
  const [selectedModel, setSelectedModel] = useState('')
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [savingModel, setSavingModel] = useState(false)
  const [refreshingProvider, setRefreshingProvider] = useState<string | null>(null)
  const [testingProvider, setTestingProvider] = useState<string | null>(null)
  const [testState, setTestState] = useState<TestState>('idle')
  const [testMessage, setTestMessage] = useState('')
  const [oauthBusy, setOauthBusy] = useState<'openai' | 'anthropic' | null>(null)
  const [compactionDraft, setCompactionDraft] = useState<CompactionConfigType | null>(null)
  const [savingCompaction, setSavingCompaction] = useState(false)
  const [compactionSaved, setCompactionSaved] = useState(false)
  const driveBackupConfigured = Boolean(
    typeof chrome !== 'undefined' && chrome.runtime?.getManifest?.().oauth2?.client_id,
  )

  const navigateTo = useCallback((page: SettingsPageId) => {
    setActivePage(page)
    if (typeof window !== 'undefined') {
      const nextHash = `#${page}`
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash)
      }
      window.scrollTo({ top: 0 })
    }
  }, [])

  const navigateToModels = useCallback(
    (providerId?: string) => {
      setModelsProviderFilter(providerId ?? null)
      navigateTo('models')
    },
    [navigateTo],
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onHashChange = () => {
      const parsed = parseSettingsPageHash(window.location.hash)
      if (parsed) setActivePage(parsed)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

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
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return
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
        `Test succeeded (${result.provider.models.length} models found). Click Verify & connect to save.`,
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
          ? `Connected and enabled (${enabledNow} model${enabledNow === 1 ? '' : 's'} active).`
          : `Connected — ${result.provider.models.length} models discovered. Open Models to enable them for Chat.`,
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
      if (clearsDefault) setSelectedModel('')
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
      setConfig(response.payload as AppConfigType)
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

  async function disconnectOAuth(providerId: 'openai' | 'anthropic') {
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
      setProviderNotice(
        providerId,
        'Legacy OAuth session disconnected. You can now connect with an API key.',
      )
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
            : 'Model responded.',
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
      setChatBackupMessage('Backup downloaded.')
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
        `Restored ${result.importedSessions} chats (${result.skippedSessions} existing skipped).`,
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
            ? `Connected. Backup from ${payload.modifiedTime ? new Date(payload.modifiedTime).toLocaleString() : 'earlier'} is available.`
            : 'Connected. No earlier backup found.',
        )
      } else if (action === 'save') {
        setDriveBackupMessage(
          `Saved to Google Drive${payload.savedAt ? ` at ${new Date(payload.savedAt).toLocaleString()}` : ''}.`,
        )
      } else if (action === 'restore') {
        setDriveBackupMessage(
          `Restored ${payload.importedSessions ?? 0} chats (${payload.skippedSessions ?? 0} existing skipped).`,
        )
        const channel = new BroadcastChannel(SESSION_CHANGE_CHANNEL)
        channel.postMessage({ type: 'restored' })
        channel.close()
      } else {
        setDriveBackupMessage('Google Drive disconnected.')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('Reconnect Google Drive')) setDriveBackupConnected(false)
      setDriveBackupError(message)
    } finally {
      setDriveBackupBusy(false)
    }
  }

  const navBadge = (id: SettingsPageId): string | null => {
    if (id === 'providers' && readiness.connectedProviders > 0) {
      return String(readiness.connectedProviders)
    }
    if (id === 'models' && readiness.enabledModels > 0) {
      return String(readiness.enabledModels)
    }
    return null
  }

  if (loading) {
    return (
      <div className="settings-loading-shell">
        <p className="settings-loading">Loading settings…</p>
      </div>
    )
  }

  return (
    <div className="settings-shell">
      <aside className="settings-sidebar" aria-label="Settings navigation">
        <div className="settings-brand">
          <span className="settings-brand-name">Browser Agent</span>
          <span className="settings-brand-sub">Settings</span>
        </div>

        <nav className="settings-nav">
          {SETTINGS_NAV_GROUPS.map((group) => (
            <div className="settings-nav-group" key={group.label}>
              <div className="settings-nav-group-label">{group.label}</div>
              {group.items.map((item) => {
                const active = activePage === item.id
                const badge = navBadge(item.id)
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    className={`settings-nav-item${active ? ' is-active' : ''}`}
                    onClick={() => navigateTo(item.id)}
                  >
                    <span className="settings-nav-icon">
                      <NavIcon id={item.id} />
                    </span>
                    <span className="settings-nav-label">{item.label}</span>
                    {badge ? <span className="settings-nav-count">{badge}</span> : null}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
      </aside>

      <main className="settings-content">
        <div className="settings-content-inner">
          {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

          {activePage === 'general' ? (
            <GeneralPage
              config={config}
              modelOptions={modelOptions}
              selectedModel={selectedModel}
              savingModel={savingModel}
              testState={testState}
              testMessage={testMessage}
              readiness={readiness}
              onSaveModel={(model) => void saveModel(model)}
              onSaveDecoupledMode={(enabled) => void saveDecoupledMode(enabled)}
              onSaveRoutingField={(field, value) => void saveRoutingField(field, value)}
              onSaveSmallModel={(value) => void saveSmallModel(value)}
              onTestModel={(overrideModel) => void testModel(overrideModel)}
              onDismissTestError={() => setTestState('idle')}
              onNavigate={navigateTo}
            />
          ) : null}

          {activePage === 'providers' ? (
            <ProvidersPage
              config={config}
              vaultEntries={vaultEntries}
              keyInputs={keyInputs}
              setKeyInputs={setKeyInputs}
              baseURL={baseURL}
              setBaseURL={setBaseURL}
              customHeadersJson={customHeadersJson}
              customURLs={customURLs}
              setCustomURLs={setCustomURLs}
              customDraft={customDraft}
              setCustomDraft={setCustomDraft}
              customProbe={customProbe}
              setCustomProbe={setCustomProbe}
              probeProviders={probeProviders}
              setProbeProviders={setProbeProviders}
              providerNameDrafts={providerNameDrafts}
              setProviderNameDrafts={setProviderNameDrafts}
              providerHeaderDrafts={providerHeaderDrafts}
              setProviderHeaderDrafts={setProviderHeaderDrafts}
              providerErrors={providerErrors}
              providerNotices={providerNotices}
              setProviderError={setProviderError}
              savingKey={savingKey}
              testingProvider={testingProvider}
              oauthBusy={oauthBusy}
              onConnectProvider={connectProvider}
              onTestProvider={testProviderConnection}
              onToggleProvider={toggleProvider}
              onDeleteKey={deleteKey}
              onDisconnectOAuth={disconnectOAuth}
              onTestCustomProvider={testCustomProvider}
              onSaveCustomProvider={saveCustomProvider}
              onClearAllKeys={clearAllKeys}
              onNavigateModels={navigateToModels}
              onNavigate={navigateTo}
            />
          ) : null}

          {activePage === 'models' ? (
            <ModelsPage
              key={modelsProviderFilter ?? 'all'}
              config={config}
              providers={providers}
              vaultEntries={vaultEntries}
              discovery={discovery}
              selectedModel={selectedModel}
              initialProviderFilter={modelsProviderFilter}
              refreshingProvider={refreshingProvider}
              providerErrors={providerErrors}
              providerNotices={providerNotices}
              setProviderError={setProviderError}
              onRefreshModels={(id) => refreshModels(id)}
              onSetModelEnabled={setModelEnabled}
              onEnableRecommended={enableRecommendedModels}
              onSetAllModelsEnabled={setAllModelsEnabled}
              onSetReasoningEffort={setModelReasoningEffort}
              onSaveDefaultModel={saveModel}
              onNavigate={navigateTo}
            />
          ) : null}

          {activePage === 'permissions' ? (
            <PermissionsPage config={config} onConfig={setConfig} setError={setError} />
          ) : null}

          {activePage === 'mcp' ? (
            <div className="settings-page-content">
              <header className="settings-page-header">
                <h1>MCP &amp; Connectors</h1>
                <p>Extend Browser Agent with external Model Context Protocol servers and tools.</p>
              </header>
              <RemoteMcpSettings />
            </div>
          ) : null}

          {activePage === 'context' ? (
            <ContextPage
              config={config}
              compactionDraft={compactionDraft}
              setCompactionDraft={setCompactionDraft}
              savingCompaction={savingCompaction}
              compactionSaved={compactionSaved}
              onSaveCompaction={() => void saveCompaction()}
            />
          ) : null}

          {activePage === 'backup' ? (
            <BackupPage
              chatBackupBusy={chatBackupBusy}
              chatBackupMessage={chatBackupMessage}
              chatBackupError={chatBackupError}
              onDismissChatBackupError={() => setChatBackupError(null)}
              onExportChatBackup={() => void exportChatBackup()}
              onImportChatBackup={(file, input) => void importChatBackup(file, input)}
              driveBackupConfigured={driveBackupConfigured}
              driveBackupConnected={driveBackupConnected}
              driveBackupBusy={driveBackupBusy}
              driveBackupMessage={driveBackupMessage}
              driveBackupError={driveBackupError}
              onDismissDriveBackupError={() => setDriveBackupError(null)}
              onDriveBackupAction={(action) => void runDriveBackupAction(action)}
            />
          ) : null}
        </div>
      </main>
    </div>
  )
}
