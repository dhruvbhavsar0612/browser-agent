import { ErrorBanner } from '../ErrorBanner.js'

export type BackupPageProps = {
  chatBackupBusy: boolean
  chatBackupMessage: string
  chatBackupError: string | null
  onDismissChatBackupError: () => void
  onExportChatBackup: () => void
  onImportChatBackup: (file: File, input: HTMLInputElement) => void
  driveBackupConfigured: boolean
  driveBackupConnected: boolean
  driveBackupBusy: boolean
  driveBackupMessage: string
  driveBackupError: string | null
  onDismissDriveBackupError: () => void
  onDriveBackupAction: (action: 'connect' | 'save' | 'restore' | 'disconnect') => void
}

export function BackupPage({
  chatBackupBusy,
  chatBackupMessage,
  chatBackupError,
  onDismissChatBackupError,
  onExportChatBackup,
  onImportChatBackup,
  driveBackupConfigured,
  driveBackupConnected,
  driveBackupBusy,
  driveBackupMessage,
  driveBackupError,
  onDismissDriveBackupError,
  onDriveBackupAction,
}: BackupPageProps) {
  return (
    <div className="settings-page-content">
      <header className="settings-page-header">
        <h1>Backup &amp; Storage</h1>
        <p>
          Export or restore chat transcripts between installs. Imports merge without overwriting
          existing conversations.
        </p>
      </header>

      <section className="settings-group">
        <h2 className="settings-group-title">Local file backup</h2>
        <div className="settings-list">
          <div className="settings-list-row settings-list-row-stack">
            <div className="settings-row-inline">
              <div className="settings-row-copy">
                <div className="settings-row-label">JSON transcript archive</div>
                <div className="settings-row-desc">
                  Includes messages, tool calls, and summaries — never API keys. The exported file
                  is unencrypted, so store it privately.
                </div>
              </div>
              <div className="settings-row">
                <button
                  type="button"
                  className="settings-btn settings-btn-primary settings-btn-sm"
                  disabled={chatBackupBusy}
                  onClick={onExportChatBackup}
                >
                  {chatBackupBusy ? 'Working…' : 'Download'}
                </button>
                <label className="settings-btn settings-btn-sm settings-backup-import">
                  Restore file
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={chatBackupBusy}
                    onChange={(event) => {
                      const input = event.currentTarget
                      const file = input.files?.[0]
                      if (file) onImportChatBackup(file, input)
                    }}
                  />
                </label>
              </div>
            </div>

            {chatBackupError ? (
              <ErrorBanner message={chatBackupError} onDismiss={onDismissChatBackupError} />
            ) : null}
            {chatBackupMessage ? (
              <p className="settings-success" role="status">
                {chatBackupMessage}
              </p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Google Drive</h2>
        <div className="settings-list">
          <div className="settings-list-row settings-list-row-stack">
            <div className="settings-row-inline">
              <div className="settings-row-copy">
                <div className="settings-row-label">Private app-data backup</div>
                <div className="settings-row-desc">
                  Keep a single backup in your Google Drive app data. Browser Agent only requests
                  access to its own backup file.
                </div>
              </div>
              <div className="settings-row">
                {!driveBackupConnected ? (
                  <button
                    type="button"
                    className="settings-btn settings-btn-primary settings-btn-sm"
                    disabled={!driveBackupConfigured || driveBackupBusy}
                    onClick={() => onDriveBackupAction('connect')}
                  >
                    {driveBackupBusy ? 'Connecting…' : 'Connect Drive'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="settings-btn settings-btn-primary settings-btn-sm"
                      disabled={driveBackupBusy}
                      onClick={() => onDriveBackupAction('save')}
                    >
                      {driveBackupBusy ? 'Working…' : 'Back up'}
                    </button>
                    <button
                      type="button"
                      className="settings-btn settings-btn-sm"
                      disabled={driveBackupBusy}
                      onClick={() => onDriveBackupAction('restore')}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      className="settings-btn settings-btn-sm"
                      disabled={driveBackupBusy}
                      onClick={() => onDriveBackupAction('disconnect')}
                    >
                      Disconnect
                    </button>
                  </>
                )}
              </div>
            </div>

            {!driveBackupConfigured ? (
              <p className="settings-hint" role="status">
                Drive sign-in is not configured in this build (requires a Google OAuth client ID and
                stable extension key).
              </p>
            ) : null}
            {driveBackupError ? (
              <ErrorBanner message={driveBackupError} onDismiss={onDismissDriveBackupError} />
            ) : null}
            {driveBackupMessage ? (
              <p className="settings-success" role="status">
                {driveBackupMessage}
              </p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  )
}
