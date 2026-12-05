import { useState } from 'react'
import type { AppConfigType, ProviderInfo, VaultListEntry } from '@browser-agent/core'
import { ErrorBanner } from '../ErrorBanner.js'
import {
  KEY_PROVIDERS,
  hasAnyCredential,
  hasKey,
  readHeaderDraft,
  type SettingsPageId,
} from './types.js'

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

export type CustomProviderDraft = {
  id: string
  name: string
  api: string
  secret: string
  headers: string
}

export type ProvidersPageProps = {
  config: AppConfigType | null
  vaultEntries: VaultListEntry[]
  keyInputs: Partial<Record<string, string>>
  setKeyInputs: React.Dispatch<React.SetStateAction<Partial<Record<string, string>>>>
  baseURL: string
  setBaseURL: (value: string) => void
  customHeadersJson: string
  customURLs: Record<string, string>
  setCustomURLs: React.Dispatch<React.SetStateAction<Record<string, string>>>
  customDraft: CustomProviderDraft
  setCustomDraft: React.Dispatch<React.SetStateAction<CustomProviderDraft>>
  customProbe: ProviderInfo | null
  setCustomProbe: (value: ProviderInfo | null) => void
  probeProviders: Record<string, ProviderInfo>
  setProbeProviders: React.Dispatch<React.SetStateAction<Record<string, ProviderInfo>>>
  providerNameDrafts: Record<string, string>
  setProviderNameDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>
  providerHeaderDrafts: Record<string, string>
  setProviderHeaderDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>
  providerErrors: Record<string, string>
  providerNotices: Record<string, string>
  setProviderError: (key: string, message: string | null) => void
  savingKey: string | null
  testingProvider: string | null
  oauthBusy: 'openai' | 'anthropic' | null
  onConnectProvider: (
    providerId: string,
    draft: { name?: string; api?: string; secret?: string; headers?: Record<string, string> },
    draftKey?: string,
  ) => Promise<boolean>
  onTestProvider: (
    providerId: string,
    draft: { name?: string; api?: string; secret?: string; headers?: Record<string, string> },
    draftKey?: string,
  ) => Promise<void>
  onToggleProvider: (providerId: string, enabled: boolean) => Promise<void>
  onDeleteKey: (providerId: string, type?: 'api' | 'oauth') => Promise<void>
  onDisconnectOAuth: (providerId: 'openai' | 'anthropic') => Promise<void>
  onTestCustomProvider: () => Promise<void>
  onSaveCustomProvider: () => Promise<void>
  onClearAllKeys: () => Promise<void>
  onNavigateModels: (providerId?: string) => void
  onNavigate: (page: SettingsPageId) => void
}

export function ProvidersPage({
  config,
  vaultEntries,
  keyInputs,
  setKeyInputs,
  baseURL,
  setBaseURL,
  customHeadersJson,
  customURLs,
  setCustomURLs,
  customDraft,
  setCustomDraft,
  customProbe,
  setCustomProbe,
  probeProviders,
  setProbeProviders,
  providerNameDrafts,
  setProviderNameDrafts,
  providerHeaderDrafts,
  setProviderHeaderDrafts,
  providerErrors,
  providerNotices,
  setProviderError,
  savingKey,
  testingProvider,
  oauthBusy,
  onConnectProvider,
  onTestProvider,
  onToggleProvider,
  onDeleteKey,
  onDisconnectOAuth,
  onTestCustomProvider,
  onSaveCustomProvider,
  onClearAllKeys,
  onNavigateModels,
}: ProvidersPageProps) {
  const [openProviderId, setOpenProviderId] = useState<string | null>(() => {
    const firstEnabled = Object.entries(config?.provider ?? {}).find(([, item]) => item.enabled)?.[0]
    return firstEnabled ?? 'anthropic'
  })
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({})
  const [addingCustom, setAddingCustom] = useState(false)

  const customProviders = Object.entries(config?.provider ?? {}).filter(
    ([id]) => !KEY_PROVIDERS.some((provider) => provider.id === id),
  )

  return (
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>Providers</h1>
        <p>Connect API keys to discover models. Credentials stay encrypted in local browser storage.</p>
      </header>

      <section className="settings-group">
        <h2 className="settings-group-title">Built-in providers</h2>
        <div className="settings-list">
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
            const verified = probeProviders[provider.id]
            const cardError = providerErrors[provider.id]
            const cardNotice = providerNotices[provider.id]
            const isOpen = openProviderId === provider.id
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
                className={`settings-accordion-row${isOpen ? ' is-open' : ''}${cardError ? ' has-error' : ''}`}
              >
                <div className="settings-accordion-head">
                  <button
                    type="button"
                    className="settings-accordion-trigger"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpenProviderId((current) => (current === provider.id ? null : provider.id))
                    }
                  >
                    <span
                      className={`settings-status-dot${
                        connected && enabled
                          ? ' is-ok'
                          : connected
                            ? ' is-warn'
                            : ''
                      }`}
                      aria-hidden="true"
                    />
                    <span className="settings-accordion-name">{provider.label}</span>
                  </button>

                  <div className="settings-accordion-meta">
                    {legacyOAuth ? (
                      <span className="settings-pill settings-pill-warn">Legacy OAuth</span>
                    ) : null}
                    {connected && enabled ? (
                      <button
                        type="button"
                        className={`settings-pill settings-pill-link ${enabledModelCount > 0 ? 'settings-pill-ok' : 'settings-pill-warn'}`}
                        onClick={() => onNavigateModels(provider.id)}
                      >
                        {enabledModelCount} model{enabledModelCount === 1 ? '' : 's'}
                      </button>
                    ) : (
                      <span className={`settings-pill${connected ? ' settings-pill-ok' : ''}`}>
                        {connected ? 'Connected' : 'Not connected'}
                      </span>
                    )}
                    <label
                      className={`settings-switch${!connected ? ' is-disabled' : ''}`}
                      title={
                        connected
                          ? enabled
                            ? 'Disable provider'
                            : 'Enable provider'
                          : 'Connect an API key first'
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
                        onChange={(event) => void onToggleProvider(provider.id, event.target.checked)}
                      />
                      <span>Enabled</span>
                    </label>
                    <button
                      type="button"
                      className="settings-chevron-btn"
                      aria-label={isOpen ? `Collapse ${provider.label}` : `Expand ${provider.label}`}
                      onClick={() =>
                        setOpenProviderId((current) =>
                          current === provider.id ? null : provider.id,
                        )
                      }
                    >
                      <svg
                        className={isOpen ? 'is-open' : ''}
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M3 4.5L6 7.5L9 4.5"
                          stroke="currentColor"
                          strokeWidth="1.35"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  </div>
                </div>

                {isOpen ? (
                  <div className="settings-accordion-body">
                    {legacyOAuth ? (
                      <div className="settings-callout-warn" role="status">
                        <div>
                          <strong>Legacy OAuth session detected</strong>
                          <p>
                            Consumer {provider.id === 'openai' ? 'ChatGPT' : 'Claude'} OAuth tokens
                            are rejected by the standard API. Disconnect OAuth, then paste an API
                            key below.
                          </p>
                        </div>
                        <button
                          type="button"
                          className="settings-btn settings-btn-danger settings-btn-sm"
                          disabled={oauthBusy === provider.id}
                          onClick={() =>
                            void onDisconnectOAuth(provider.id as 'openai' | 'anthropic')
                          }
                        >
                          {oauthBusy === provider.id ? 'Disconnecting…' : 'Disconnect OAuth'}
                        </button>
                      </div>
                    ) : null}

                    <p className="settings-hint">
                      {provider.keyHint}{' '}
                      {provider.keyLink ? (
                        <a href={provider.keyLink} target="_blank" rel="noreferrer">
                          {provider.keyLinkLabel ?? provider.keyLink}
                        </a>
                      ) : null}
                    </p>
                    {provider.authNote ? (
                      <p className="settings-hint settings-note-box">{provider.authNote}</p>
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
                          className="settings-input settings-input-mono"
                          type={revealedKeys[provider.id] ? 'text' : 'password'}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={
                            configured
                              ? 'Paste a new key to replace saved key'
                              : provider.placeholder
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
                          className="settings-btn settings-btn-sm"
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
                      <summary>Advanced options</summary>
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
                        </div>
                      </div>
                    </details>

                    <div className="settings-row">
                      <button
                        type="button"
                        className="settings-btn settings-btn-primary settings-btn-sm"
                        disabled={
                          !canTestOrConnect ||
                          savingKey === provider.id ||
                          testingProvider === provider.id
                        }
                        onClick={() => {
                          try {
                            void onConnectProvider(provider.id, buildDraft())
                          } catch (err) {
                            setProviderError(
                              provider.id,
                              err instanceof Error ? err.message : String(err),
                            )
                          }
                        }}
                      >
                        {savingKey === provider.id
                          ? 'Verifying…'
                          : configured
                            ? 'Verify & update'
                            : 'Verify & connect'}
                      </button>

                      <button
                        type="button"
                        className="settings-btn settings-btn-sm"
                        disabled={
                          !canTestOrConnect ||
                          testingProvider === provider.id ||
                          savingKey === provider.id
                        }
                        onClick={() => {
                          try {
                            void onTestProvider(provider.id, buildDraft())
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

                      {connected && enabled ? (
                        <button
                          type="button"
                          className="settings-btn settings-btn-sm"
                          onClick={() => onNavigateModels(provider.id)}
                        >
                          Manage models
                        </button>
                      ) : null}

                      {configured ? (
                        <button
                          type="button"
                          className="settings-btn settings-btn-danger settings-btn-sm settings-btn-push"
                          onClick={() => void onDeleteKey(provider.id, 'api')}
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
                ) : null}
              </div>
            )
          })}
        </div>
      </section>

      <section className="settings-group">
        <div className="settings-group-head">
          <h2 className="settings-group-title">Custom &amp; local providers</h2>
          <button
            type="button"
            className="settings-btn settings-btn-sm"
            onClick={() => setAddingCustom((prev) => !prev)}
          >
            {addingCustom ? 'Cancel' : 'Add provider'}
          </button>
        </div>

        {addingCustom ? (
          <div className="settings-list">
            <div className="settings-form-grid">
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
                  API key <span className="settings-field-note">optional</span>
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
              <details className="settings-advanced settings-grid-span">
                <summary>Request headers (JSON)</summary>
                <div className="settings-advanced-body">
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
                </div>
              </details>
              <div className="settings-row settings-grid-span">
                <button
                  type="button"
                  className="settings-btn settings-btn-primary settings-btn-sm"
                  disabled={savingKey === 'custom-draft' || testingProvider === 'custom-draft'}
                  onClick={() => void onSaveCustomProvider()}
                >
                  {savingKey === 'custom-draft' ? 'Verifying…' : 'Verify & connect'}
                </button>
                <button
                  type="button"
                  className="settings-btn settings-btn-sm"
                  disabled={testingProvider === 'custom-draft' || savingKey === 'custom-draft'}
                  onClick={() => void onTestCustomProvider()}
                >
                  {testingProvider === 'custom-draft' ? 'Testing…' : 'Test only'}
                </button>
              </div>
              {providerErrors['custom-draft'] ? (
                <div className="settings-grid-span">
                  <ErrorBanner
                    message={providerErrors['custom-draft']}
                    onDismiss={() => setProviderError('custom-draft', null)}
                  />
                </div>
              ) : null}
              {customProbe ? (
                <div className="settings-grid-span">
                  <p className="settings-success" role="status">
                    Connection works ({customProbe.models.length} models found). Click Verify &amp;
                    connect to save.
                  </p>
                  <ProviderModelPreview provider={customProbe} />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {customProviders.length > 0 ? (
          <div className="settings-list">
            {customProviders.map(([providerId, providerConfig]) => {
              const savedURL =
                providerConfig.api ??
                (providerConfig.options as { baseURL?: string } | undefined)?.baseURL ??
                ''
              const connected = Boolean(savedURL.trim())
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
                  key={providerId}
                  className={`settings-accordion-row${isOpen ? ' is-open' : ''}`}
                >
                  <div className="settings-accordion-head">
                    <button
                      type="button"
                      className="settings-accordion-trigger"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpenProviderId((current) =>
                          current === providerId ? null : providerId,
                        )
                      }
                    >
                      <span
                        className={`settings-status-dot${connected && providerConfig.enabled ? ' is-ok' : ''}`}
                        aria-hidden="true"
                      />
                      <span className="settings-accordion-name">
                        {providerConfig.name ?? providerId}
                      </span>
                    </button>
                    <div className="settings-accordion-meta">
                      <button
                        type="button"
                        className={`settings-pill settings-pill-link ${enabledModelCount > 0 ? 'settings-pill-ok' : ''}`}
                        onClick={() => onNavigateModels(providerId)}
                      >
                        {enabledModelCount} model{enabledModelCount === 1 ? '' : 's'}
                      </button>
                      <label className="settings-switch">
                        <input
                          type="checkbox"
                          checked={providerConfig.enabled}
                          disabled={!connected}
                          onChange={(event) =>
                            void onToggleProvider(providerId, event.target.checked)
                          }
                        />
                        <span>Enabled</span>
                      </label>
                    </div>
                  </div>
                  {isOpen ? (
                    <div className="settings-accordion-body">
                      <div className="settings-field">
                        <label htmlFor={`custom-name-${providerId}`}>Display name</label>
                        <input
                          id={`custom-name-${providerId}`}
                          className="settings-input"
                          value={providerNameDrafts[providerId] ?? ''}
                          placeholder={providerConfig.name ?? providerId}
                          onChange={(event) =>
                            setProviderNameDrafts((prev) => ({
                              ...prev,
                              [providerId]: event.target.value,
                            }))
                          }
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
                          }}
                        />
                      </div>
                      <div className="settings-field">
                        <label htmlFor={`custom-key-${providerId}`}>
                          API key <span className="settings-field-note">optional</span>
                        </label>
                        <input
                          id={`custom-key-${providerId}`}
                          className="settings-input settings-input-mono"
                          type="password"
                          value={keyInputs[providerId] ?? ''}
                          placeholder={configured ? 'Paste a replacement key' : 'Optional'}
                          onChange={(event) => {
                            setKeyInputs((prev) => ({
                              ...prev,
                              [providerId]: event.target.value,
                            }))
                            setProviderError(providerId, null)
                          }}
                        />
                      </div>
                      <div className="settings-row">
                        <button
                          type="button"
                          className="settings-btn settings-btn-primary settings-btn-sm"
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
                            void onConnectProvider(providerId, {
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
                          {savingKey === providerId ? 'Verifying…' : 'Verify & update'}
                        </button>
                        <button
                          type="button"
                          className="settings-btn settings-btn-sm"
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
                            void onTestProvider(providerId, {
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
                            className="settings-btn settings-btn-danger settings-btn-sm settings-btn-push"
                            onClick={() => void onDeleteKey(providerId)}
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
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : !addingCustom ? (
          <p className="settings-hint">
            Add Ollama, LM Studio, vLLM, or any OpenAI-compatible gateway.
          </p>
        ) : null}
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Credentials</h2>
        <div className="settings-list">
          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Remove all saved credentials</div>
              <div className="settings-row-desc">
                Clears every stored API key and legacy OAuth session from local browser storage.
              </div>
            </div>
            <div className="settings-row-action">
              <button
                type="button"
                className="settings-btn settings-btn-danger settings-btn-sm"
                onClick={() => void onClearAllKeys()}
              >
                Remove all keys
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
