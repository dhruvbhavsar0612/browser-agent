import type { AppConfigType, ModelInfo, ProviderInfo } from '@browser-agent/core'
import { ErrorBanner } from '../ErrorBanner.js'
import { useTheme, type ThemeMode } from '../ThemeProvider.js'
import { modelLabel, type SettingsPageId, type TestState } from './types.js'

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export type GeneralPageProps = {
  config: AppConfigType | null
  modelOptions: { provider: ProviderInfo; models: ModelInfo[] }[]
  selectedModel: string
  savingModel: boolean
  testState: TestState
  testMessage: string
  readiness: {
    connectedProviders: number
    enabledModels: number
    defaultModel: string | null
  }
  onSaveModel: (model: string) => void
  onTestModel: () => void
  onDismissTestError: () => void
  onNavigate: (page: SettingsPageId) => void
}

export function GeneralPage({
  config,
  modelOptions,
  selectedModel,
  savingModel,
  testState,
  testMessage,
  readiness,
  onSaveModel,
  onTestModel,
  onDismissTestError,
  onNavigate,
}: GeneralPageProps) {
  const { mode, setMode } = useTheme()

  return (
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>General</h1>
        <p>Appearance, default model, and workspace status.</p>
      </header>

      <section className="settings-group">
        <h2 className="settings-group-title">Workspace</h2>
        <div className="settings-list">
          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Connected providers</div>
              <div className="settings-row-desc">
                {readiness.connectedProviders > 0
                  ? `${readiness.connectedProviders} provider${readiness.connectedProviders === 1 ? '' : 's'} configured locally.`
                  : 'Add an API key to connect your first model provider.'}
              </div>
            </div>
            <div className="settings-row-action">
              <button
                type="button"
                className="settings-btn settings-btn-sm"
                onClick={() => onNavigate('providers')}
              >
                {readiness.connectedProviders > 0 ? 'Manage' : 'Connect'}
              </button>
            </div>
          </div>

          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Enabled models</div>
              <div className="settings-row-desc">
                {readiness.enabledModels > 0
                  ? `${readiness.enabledModels} model${readiness.enabledModels === 1 ? '' : 's'} available in Chat.`
                  : 'Enable models from a connected provider to use them in Chat.'}
              </div>
            </div>
            <div className="settings-row-action">
              <button
                type="button"
                className="settings-btn settings-btn-sm"
                onClick={() => onNavigate('models')}
              >
                Browse models
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Appearance</h2>
        <div className="settings-list">
          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Interface theme</div>
              <div className="settings-row-desc">
                Match your system preference or lock to light or dark mode.
              </div>
            </div>
            <div className="settings-row-action">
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
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Default model</h2>
        <div className="settings-list">
          <div className="settings-list-row settings-list-row-stack">
            <div className="settings-row-inline">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="model-select">
                  New chat model
                </label>
                <div className="settings-row-desc">
                  Used automatically when you start a new conversation.
                </div>
              </div>
              <div className="settings-row-action settings-row-action-wide">
                <select
                  id="model-select"
                  className="settings-select"
                  value={selectedModel}
                  disabled={savingModel}
                  onChange={(e) => onSaveModel(e.target.value)}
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
            </div>

            {modelOptions.length === 0 ? (
              <p className="settings-hint">
                Connect a provider and enable at least one model to choose a default.
              </p>
            ) : null}
          </div>

          {config?.small_model !== undefined ? (
            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="small-model-input">
                  Small model
                </label>
                <div className="settings-row-desc">
                  Used for lightweight tasks such as titles and compaction.
                </div>
              </div>
              <div className="settings-row-action settings-row-action-wide">
                <input
                  id="small-model-input"
                  className="settings-input"
                  type="text"
                  value={config.small_model ?? ''}
                  placeholder="provider/model-id"
                  readOnly
                />
              </div>
            </div>
          ) : null}

          <div className="settings-list-row settings-list-row-stack">
            <div className="settings-row-inline">
              <div className="settings-row-copy">
                <div className="settings-row-label">Verify connection</div>
                <div className="settings-row-desc">
                  Send a lightweight prompt to confirm your default model responds end-to-end.
                </div>
              </div>
              <div className="settings-row-action">
                <button
                  type="button"
                  className="settings-btn settings-btn-primary settings-btn-sm"
                  disabled={!selectedModel || testState === 'testing'}
                  onClick={onTestModel}
                >
                  {testState === 'testing' ? 'Testing…' : 'Test model'}
                </button>
              </div>
            </div>

            {testState === 'testing' ? (
              <div className="settings-status settings-status-muted">Sending test request…</div>
            ) : testState === 'ok' ? (
              <div className="settings-status settings-status-ok">{testMessage}</div>
            ) : testState === 'error' ? (
              <ErrorBanner message={testMessage} onDismiss={onDismissTestError} />
            ) : null}
          </div>
        </div>
      </section>
    </div>
  )
}
