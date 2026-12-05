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
  onSaveDecoupledMode: (enabled: boolean) => void
  onSaveRoutingField: (
    field: 'system1Model' | 'system2Model' | 'researchModel' | 'actorModel',
    value: string,
  ) => void
  onSaveSmallModel: (value: string) => void
  onTestModel: (overrideModel?: string) => void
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
  onSaveDecoupledMode,
  onSaveRoutingField,
  onSaveSmallModel,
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
                  onClick={() => onTestModel()}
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

      <section className="settings-group">
        <h2 className="settings-group-title">Orchestration &amp; model roles</h2>
        <div className="settings-list">
          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Decoupled mode (System-1 + System-2)</div>
              <div className="settings-row-desc">
                Keep a fast frontline chat model responsive while a background orchestrator runs
                parallel read-only subagents and at most one exclusive webpage actor at a time.
              </div>
            </div>
            <div className="settings-row-action">
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={Boolean(config?.decoupledMode)}
                  onChange={(e) => onSaveDecoupledMode(e.target.checked)}
                />
                <span>{config?.decoupledMode ? 'On' : 'Off'}</span>
              </label>
            </div>
          </div>

          <div className="settings-list-row">
            <div className="settings-row-copy">
              <label className="settings-row-label" htmlFor="s2-model-select">
                Orchestrator model (System-2)
              </label>
              <div className="settings-row-desc">
                Plans background work, spawns read-only subagents, and coordinates webpage actions.
              </div>
            </div>
            <div className="settings-row-action settings-row-action-wide settings-role-action-row">
              <select
                id="s2-model-select"
                className="settings-select"
                value={config?.routing?.system2Model ?? ''}
                disabled={savingModel || modelOptions.length === 0}
                onChange={(e) => onSaveRoutingField('system2Model', e.target.value)}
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
                  className="settings-btn settings-btn-sm"
                  disabled={testState === 'testing'}
                  onClick={() => onTestModel(config.routing?.system2Model)}
                >
                  Test
                </button>
              ) : null}
            </div>
          </div>

          <div className="settings-list-row settings-list-row-stack">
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
                    onChange={(e) => onSaveRoutingField('system1Model', e.target.value)}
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
                    onChange={(e) => onSaveRoutingField('researchModel', e.target.value)}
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
                    onChange={(e) => onSaveRoutingField('actorModel', e.target.value)}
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
                    onChange={(e) => onSaveSmallModel(e.target.value)}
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
        </div>
      </section>
    </div>
  )
}
