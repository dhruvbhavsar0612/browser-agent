import { useMemo, useState } from 'react'
import type {
  AppConfigType,
  ProviderInfo,
  ReasoningEffortType,
  VaultListEntry,
} from '@browser-agent/core'
import { ErrorBanner } from '../ErrorBanner.js'
import {
  KEY_PROVIDERS,
  hasAnyCredential,
  type DiscoveryStatus,
  type SettingsPageId,
} from './types.js'

export type ModelsPageProps = {
  config: AppConfigType | null
  providers: ProviderInfo[]
  vaultEntries: VaultListEntry[]
  discovery: Record<string, DiscoveryStatus>
  selectedModel: string
  initialProviderFilter?: string | null
  refreshingProvider: string | null
  providerErrors: Record<string, string>
  providerNotices: Record<string, string>
  setProviderError: (key: string, message: string | null) => void
  onRefreshModels: (providerId: string) => Promise<void>
  onSetModelEnabled: (provider: ProviderInfo, modelId: string, enabled: boolean) => Promise<void>
  onEnableRecommended: (provider: ProviderInfo) => Promise<void>
  onSetAllModelsEnabled: (provider: ProviderInfo, enabled: boolean) => Promise<void>
  onSetReasoningEffort: (
    provider: ProviderInfo,
    modelId: string,
    effort: ReasoningEffortType | '',
  ) => Promise<void>
  onSaveDefaultModel: (modelRef: string) => Promise<void>
  onNavigate: (page: SettingsPageId) => void
}

export function ModelsPage({
  config,
  providers,
  vaultEntries,
  discovery,
  selectedModel,
  initialProviderFilter,
  refreshingProvider,
  providerErrors,
  providerNotices,
  setProviderError,
  onRefreshModels,
  onSetModelEnabled,
  onEnableRecommended,
  onSetAllModelsEnabled,
  onSetReasoningEffort,
  onSaveDefaultModel,
  onNavigate,
}: ModelsPageProps) {
  const [activeProviderFilter, setActiveProviderFilter] = useState<string>(
    initialProviderFilter ?? 'all',
  )
  const [search, setSearch] = useState('')

  const activeProviders = useMemo(() => {
    const entries: { id: string; label: string; connected: boolean; enabled: boolean }[] = []
    for (const meta of KEY_PROVIDERS) {
      const cfg = config?.provider[meta.id]
      const savedBaseURL =
        cfg?.api ?? (cfg?.options as { baseURL?: string } | undefined)?.baseURL ?? ''
      const connected =
        meta.id === 'openai-compatible'
          ? Boolean(savedBaseURL.trim())
          : hasAnyCredential(vaultEntries, meta.id)
      if (connected && cfg?.enabled) {
        entries.push({
          id: meta.id,
          label: cfg.name ?? meta.label,
          connected,
          enabled: true,
        })
      }
    }
    for (const [id, cfg] of Object.entries(config?.provider ?? {})) {
      if (KEY_PROVIDERS.some((p) => p.id === id)) continue
      const savedURL = cfg.api ?? (cfg.options as { baseURL?: string } | undefined)?.baseURL ?? ''
      if (savedURL.trim() && cfg.enabled) {
        entries.push({
          id,
          label: cfg.name ?? id,
          connected: true,
          enabled: true,
        })
      }
    }
    return entries
  }, [config, vaultEntries])

  const filteredProviders = useMemo(() => {
    if (
      activeProviderFilter !== 'all' &&
      activeProviders.some((p) => p.id === activeProviderFilter)
    ) {
      return activeProviders.filter((p) => p.id === activeProviderFilter)
    }
    return activeProviders
  }, [activeProviderFilter, activeProviders])

  const query = search.trim().toLowerCase()

  return (
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>Models</h1>
        <p>Choose which models appear in the Chat model picker and configure reasoning effort.</p>
      </header>

      {activeProviders.length === 0 ? (
        <div className="settings-empty-card">
          <p className="settings-row-label">No connected providers yet</p>
          <p className="settings-row-desc">
            Connect and enable at least one provider to discover and enable its models.
          </p>
          <button
            type="button"
            className="settings-btn settings-btn-primary settings-btn-sm"
            onClick={() => onNavigate('providers')}
          >
            Go to Providers
          </button>
        </div>
      ) : (
        <>
          <div className="settings-models-toolbar">
            <input
              type="search"
              className="settings-input"
              placeholder="Search models…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search models"
            />
            {activeProviders.length > 1 ? (
              <div className="settings-filter-pills" role="tablist" aria-label="Filter by provider">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeProviderFilter === 'all'}
                  className={`settings-filter-pill${activeProviderFilter === 'all' ? ' active' : ''}`}
                  onClick={() => setActiveProviderFilter('all')}
                >
                  All
                </button>
                {activeProviders.map((provider) => (
                  <button
                    key={provider.id}
                    type="button"
                    role="tab"
                    aria-selected={activeProviderFilter === provider.id}
                    className={`settings-filter-pill${activeProviderFilter === provider.id ? ' active' : ''}`}
                    onClick={() => setActiveProviderFilter(provider.id)}
                  >
                    {provider.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {filteredProviders.map((providerMeta) => {
            const discovered = providers.find((item) => item.id === providerMeta.id)
            const status = discovery[providerMeta.id]
            const cardError = providerErrors[providerMeta.id]
            const cardNotice = providerNotices[providerMeta.id]
            const visibleModels =
              discovered?.models.filter(
                (model) =>
                  !query ||
                  model.name.toLowerCase().includes(query) ||
                  model.id.toLowerCase().includes(query),
              ) ?? []

            return (
              <section className="settings-group" key={providerMeta.id}>
                <div className="settings-group-head">
                  <div className="settings-group-title-wrap">
                    <h2 className="settings-group-title">{providerMeta.label}</h2>
                    {discovered ? (
                      <span className="settings-muted-count">
                        {discovered.models.length} available
                      </span>
                    ) : null}
                  </div>
                  <div className="settings-row">
                    <button
                      type="button"
                      className="settings-btn settings-btn-sm"
                      disabled={refreshingProvider === providerMeta.id}
                      onClick={() =>
                        void onRefreshModels(providerMeta.id).catch((err) =>
                          setProviderError(
                            providerMeta.id,
                            err instanceof Error ? err.message : String(err),
                          ),
                        )
                      }
                    >
                      {refreshingProvider === providerMeta.id
                        ? 'Refreshing…'
                        : discovered
                          ? 'Refresh'
                          : 'Discover'}
                    </button>
                    {discovered ? (
                      <>
                        <button
                          type="button"
                          className="settings-btn settings-btn-sm"
                          onClick={() => void onEnableRecommended(discovered)}
                        >
                          Recommended
                        </button>
                        <button
                          type="button"
                          className="settings-btn settings-btn-sm"
                          onClick={() => void onSetAllModelsEnabled(discovered, true)}
                        >
                          Enable all
                        </button>
                        <button
                          type="button"
                          className="settings-btn settings-btn-sm"
                          onClick={() => void onSetAllModelsEnabled(discovered, false)}
                        >
                          Disable all
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>

                {cardError ? (
                  <ErrorBanner
                    message={cardError}
                    onDismiss={() => setProviderError(providerMeta.id, null)}
                  />
                ) : null}
                {cardNotice ? (
                  <p className="settings-success" role="status">
                    {cardNotice}
                  </p>
                ) : null}

                {!discovered ? (
                  <div className="settings-list">
                    <div className="settings-list-row">
                      <span className="settings-hint">
                        No models loaded yet. Click Discover to fetch available models.
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="settings-list settings-model-scroll">
                    {visibleModels.map((model) => {
                      const modelRef = `${providerMeta.id}/${model.id}`
                      const modelEnabled =
                        config?.provider[providerMeta.id]?.models[model.id]?.enabled === true
                      const isDefault = selectedModel === modelRef
                      const currentEffort =
                        config?.provider[providerMeta.id]?.models[model.id]?.reasoning_effort

                      return (
                        <div className="settings-model-item" key={model.id}>
                          <label className="settings-model-check">
                            <input
                              type="checkbox"
                              checked={modelEnabled}
                              onChange={(event) =>
                                void onSetModelEnabled(discovered, model.id, event.target.checked)
                              }
                            />
                            <span className="settings-model-name" title={model.id}>
                              {model.name}
                            </span>
                            {model.context > 0 ? (
                              <span className="settings-model-meta">
                                {Math.round(model.context / 1000)}k
                              </span>
                            ) : null}
                            {model.vision ? (
                              <span className="settings-model-meta">vision</span>
                            ) : null}
                          </label>
                          {modelEnabled ? (
                            <div className="settings-model-controls">
                              {isDefault ? (
                                <span className="settings-pill settings-pill-accent">Default</span>
                              ) : (
                                <button
                                  type="button"
                                  className="settings-ghost-btn"
                                  onClick={() => void onSaveDefaultModel(modelRef)}
                                >
                                  Set default
                                </button>
                              )}
                              <select
                                aria-label={`Thinking effort for ${model.name}`}
                                className="settings-select settings-effort-select"
                                value={currentEffort ?? ''}
                                onChange={(e) =>
                                  void onSetReasoningEffort(
                                    discovered,
                                    model.id,
                                    e.target.value as ReasoningEffortType | '',
                                  )
                                }
                              >
                                <option value="">Thinking: Default</option>
                                <option value="none">Thinking: Off</option>
                                <option value="low">Thinking: Low</option>
                                <option value="medium">Thinking: Medium</option>
                                <option value="high">Thinking: High</option>
                              </select>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                    {visibleModels.length === 0 ? (
                      <div className="settings-list-row">
                        <span className="settings-hint">No models match “{search}”.</span>
                      </div>
                    ) : null}
                  </div>
                )}

                {status?.offline ? (
                  <p className="settings-hint">
                    Using cached model list (offline). {status.error ?? ''}
                  </p>
                ) : null}
              </section>
            )
          })}
        </>
      )}
    </div>
  )
}
