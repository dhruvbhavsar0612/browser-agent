import { useEffect, useMemo, useState } from 'react'
import {
  SENSITIVE_DEFAULT_RULES,
  evaluate,
  fromConfig,
  rulesForExecutionMode,
  type AppConfigType,
} from '@browser-agent/core'
import { sendRequest } from '../client.js'
import {
  ACT_POLICY_STORAGE_KEY,
  normalizeActPolicy,
  type ActPolicy,
} from '../modes.js'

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

export type PermissionsPageProps = {
  config: AppConfigType | null
  onConfig: (config: AppConfigType) => void
  setError: (error: string | null) => void
}

export function PermissionsPage({ config, onConfig, setError }: PermissionsPageProps) {
  const [actPolicy, setActPolicy] = useState<ActPolicy>('approval')
  const [drafts, setDrafts] = useState<SiteRuleDraft[]>([])
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [previewUrl, setPreviewUrl] = useState('https://example.com/checkout')
  const [previewTool, setPreviewTool] = useState('click')

  useEffect(() => {
    if (!config) return
    setDrafts(permissionToDrafts(config.permission))
    if (config.executionMode === 'auto' || config.executionMode === 'approval') {
      setActPolicy(config.executionMode)
    }
  }, [config])

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return
    void chrome.storage.local
      .get(ACT_POLICY_STORAGE_KEY)
      .then((stored) => {
        if (stored[ACT_POLICY_STORAGE_KEY]) {
          setActPolicy(normalizeActPolicy(stored[ACT_POLICY_STORAGE_KEY]))
        }
      })
      .catch(() => undefined)
  }, [])

  const updateActPolicy = async (next: ActPolicy) => {
    setActPolicy(next)
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [ACT_POLICY_STORAGE_KEY]: next }).catch(() => undefined)
    }
    if (config && config.executionMode !== 'plan') {
      const res = await sendRequest('config.set', { executionMode: next })
      if (res.type !== 'error' && res.payload) {
        onConfig(res.payload as AppConfigType)
      }
    }
  }

  const previewAction = useMemo(() => {
    const rules = [
      ...rulesForExecutionMode(actPolicy),
      ...fromConfig(draftsToPermission(drafts)),
      ...SENSITIVE_DEFAULT_RULES,
    ]
    return evaluate(previewTool, previewUrl, rules).action
  }, [actPolicy, drafts, previewTool, previewUrl])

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
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>Permissions</h1>
        <p>
          Control how Act mode interacts with pages. Sensitive paths (checkout, payment, login) are
          always denied by default.
        </p>
      </header>

      <section className="settings-group">
        <h2 className="settings-group-title">Act mode behavior</h2>
        <div className="settings-list">
          <div className="settings-list-row">
            <div className="settings-row-copy">
              <div className="settings-row-label">Action approval</div>
              <div className="settings-row-desc">
                Choose whether Act mode asks before clicking, typing, or navigating, or runs
                automatically unless blocked by a rule.
              </div>
            </div>
            <div className="settings-row-action">
              <div className="segmented" role="group" aria-label="Act mode approval policy">
                <button
                  type="button"
                  className={`segmented-btn${actPolicy === 'approval' ? ' active' : ''}`}
                  aria-pressed={actPolicy === 'approval'}
                  onClick={() => void updateActPolicy('approval')}
                >
                  Ask first
                </button>
                <button
                  type="button"
                  className={`segmented-btn${actPolicy === 'auto' ? ' active' : ''}`}
                  aria-pressed={actPolicy === 'auto'}
                  onClick={() => void updateActPolicy('auto')}
                >
                  Auto-run
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <div className="settings-group-head">
          <h2 className="settings-group-title">Site &amp; tool rules</h2>
          <button
            type="button"
            className="settings-btn settings-btn-sm"
            onClick={() =>
              setDrafts((prev) => [
                ...prev,
                { permission: 'click', pattern: 'https://github.com/*', action: 'deny' },
              ])
            }
          >
            Add rule
          </button>
        </div>

        <div className="settings-list">
          <div className="settings-list-row settings-list-row-stack">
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
                    className="settings-icon-danger"
                    aria-label="Remove rule"
                    title="Remove rule"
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
                className="settings-btn settings-btn-primary settings-btn-sm"
                disabled={saving}
                onClick={() => void save()}
              >
                {saving ? 'Saving…' : 'Save rules'}
              </button>
              {savedNotice ? <span className="settings-saved-inline">Saved</span> : null}
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Rule preview</h2>
        <div className="settings-list">
          <div className="settings-list-row settings-list-row-stack">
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
                aria-label="Preview URL"
              />
              <span className={`settings-preview-action settings-preview-${previewAction}`}>
                {previewAction}
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
