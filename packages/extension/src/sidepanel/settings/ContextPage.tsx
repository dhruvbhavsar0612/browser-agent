import type { AppConfigType, CompactionConfigType } from '@browser-agent/core'

export type ContextPageProps = {
  config: AppConfigType | null
  compactionDraft: CompactionConfigType | null
  setCompactionDraft: React.Dispatch<React.SetStateAction<CompactionConfigType | null>>
  savingCompaction: boolean
  compactionSaved: boolean
  onSaveCompaction: () => void
}

export function ContextPage({
  config,
  compactionDraft,
  setCompactionDraft,
  savingCompaction,
  compactionSaved,
  onSaveCompaction,
}: ContextPageProps) {
  return (
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>Context</h1>
        <p>
          Context compaction summarizes older turns so long conversations stay within the model’s
          context window.
        </p>
      </header>

      {compactionDraft ? (
        <section className="settings-group">
          <h2 className="settings-group-title">Compaction thresholds</h2>
          <div className="settings-list">
            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="compaction-threshold">
                  Trigger threshold
                </label>
                <div className="settings-row-desc">
                  Compact at {Math.round((compactionDraft.threshold ?? 0.72) * 100)}% of context
                  window (0.70–0.75).
                </div>
              </div>
              <div className="settings-row-action settings-row-action-num">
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
            </div>

            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="compaction-recent-turns">
                  Recent turns kept
                </label>
                <div className="settings-row-desc">
                  Number of recent turns preserved verbatim without summarizing.
                </div>
              </div>
              <div className="settings-row-action settings-row-action-num">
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
            </div>

            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="compaction-reserve-tokens">
                  Reserve tokens
                </label>
                <div className="settings-row-desc">Headroom reserved for the model’s response.</div>
              </div>
              <div className="settings-row-action settings-row-action-num">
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
            </div>

            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="compaction-max-tool">
                  Max tool result chars
                </label>
                <div className="settings-row-desc">
                  Truncate oversized page reads or tool outputs beyond this length.
                </div>
              </div>
              <div className="settings-row-action settings-row-action-num">
                <input
                  id="compaction-max-tool"
                  className="settings-input"
                  type="number"
                  min={1000}
                  step={1000}
                  value={compactionDraft.maxToolResultChars}
                  onChange={(e) =>
                    setCompactionDraft((prev) =>
                      prev ? { ...prev, maxToolResultChars: parseInt(e.target.value, 10) } : prev,
                    )
                  }
                />
              </div>
            </div>

            <div className="settings-list-row">
              <div className="settings-row-copy">
                <label className="settings-row-label" htmlFor="compaction-fallback-tokens">
                  Fallback context tokens
                </label>
                <div className="settings-row-desc">
                  Assumed window size when a model does not advertise its limit.
                </div>
              </div>
              <div className="settings-row-action settings-row-action-num">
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
                        ? { ...prev, fallbackContextTokens: parseInt(e.target.value, 10) }
                        : prev,
                    )
                  }
                />
              </div>
            </div>
          </div>

          <div className="settings-row">
            <button
              type="button"
              className="settings-btn settings-btn-primary settings-btn-sm"
              disabled={savingCompaction}
              onClick={onSaveCompaction}
            >
              {savingCompaction ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              className="settings-btn settings-btn-sm"
              onClick={() => config && setCompactionDraft(config.compaction)}
            >
              Reset
            </button>
            {compactionSaved ? <span className="settings-saved-inline">Saved</span> : null}
          </div>
        </section>
      ) : null}
    </div>
  )
}
