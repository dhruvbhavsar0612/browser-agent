import { createResponse, type Envelope, type SessionStore } from '@browser-agent/core'
import type { MessageBus } from '../bus.js'

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const BACKUP_NAME = 'browser-agent-chat-backup.json'
const CONNECTED_KEY = 'browser-agent.drive-backup-connected'

type DriveFile = { id: string; name: string; modifiedTime?: string }

function ensureConfigured(): void {
  if (!chrome.runtime.getManifest().oauth2?.client_id) {
    throw new Error(
      'Google Drive backup is not configured in this build. Add a Google OAuth client ID and stable extension key to the build settings.',
    )
  }
}

async function getToken(interactive: boolean): Promise<string> {
  ensureConfigured()
  try {
    const { token } = await chrome.identity.getAuthToken({ interactive, scopes: [DRIVE_SCOPE] })
    if (token) return token
    if (interactive) throw new Error('Google did not return an access token')
  } catch (error) {
    if (interactive) {
      throw new Error(
        `Google Drive sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  await chrome.storage.local.remove(CONNECTED_KEY).catch(() => undefined)
  throw new Error('Google Drive access is missing or expired. Reconnect Google Drive to continue.')
}

async function driveRequest<T>(token: string, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers },
  })
  if (!response.ok) {
    const detail = await response.text()
    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token }).catch(() => undefined)
      await chrome.storage.local.remove(CONNECTED_KEY)
      throw new Error(
        'Google Drive access expired or was revoked. Reconnect Google Drive to continue.',
      )
    }
    throw new Error(`Google Drive returned ${response.status}${detail ? `: ${detail}` : ''}`)
  }
  if (response.status === 204) return undefined as T
  if (url.includes('alt=media')) return JSON.parse(await response.text()) as T
  return (await response.json()) as T
}

async function latestBackup(token: string): Promise<DriveFile | null> {
  const query = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${BACKUP_NAME}' and trashed = false`,
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: '1',
  })
  const result = await driveRequest<{ files?: DriveFile[] }>(
    token,
    `https://www.googleapis.com/drive/v3/files?${query.toString()}`,
  )
  return result.files?.[0] ?? null
}

async function writeBackup(token: string, backup: unknown): Promise<DriveFile> {
  const file = await latestBackup(token)
  const content = JSON.stringify(backup)
  if (file) {
    return driveRequest<DriveFile>(
      token,
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(file.id)}?uploadType=media&fields=id,name,modifiedTime`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: content },
    )
  }

  const boundary = `browser-agent-${crypto.randomUUID()}`
  const metadata = JSON.stringify({
    name: BACKUP_NAME,
    mimeType: 'application/json',
    parents: ['appDataFolder'],
  })
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n')
  return driveRequest<DriveFile>(
    token,
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime',
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
  )
}

export function registerDriveBackupHandlers(bus: MessageBus, sessions: SessionStore): void {
  bus
    .on('drive-backup.connect', async (message) => {
      const token = await getToken(true)
      const file = await latestBackup(token)
      await chrome.storage.local.set({ [CONNECTED_KEY]: true })
      return createResponse(message, 'drive-backup.connect', {
        connected: true,
        backupAvailable: Boolean(file),
        modifiedTime: file?.modifiedTime,
      })
    })
    .on('drive-backup.save', async (message) => {
      const token = await getToken(false)
      const backup = await sessions.exportBackup()
      const file = await writeBackup(token, backup)
      await chrome.storage.local.set({ [CONNECTED_KEY]: true })
      return createResponse(message, 'drive-backup.save', {
        savedAt: file.modifiedTime ?? new Date().toISOString(),
      })
    })
    .on('drive-backup.restore', async (message) => {
      const token = await getToken(false)
      const file = await latestBackup(token)
      if (!file) throw new Error('No Browser Agent chat backup was found in this Google account')
      const backup = await driveRequest<unknown>(
        token,
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`,
      )
      const result = await sessions.importBackup(backup)
      await chrome.storage.local.set({ [CONNECTED_KEY]: true })
      return createResponse(message, 'drive-backup.restore', result)
    })
    .on('drive-backup.disconnect', async (message) => {
      const { token } = await chrome.identity
        .getAuthToken({ interactive: false, scopes: [DRIVE_SCOPE] })
        .catch(() => ({ token: undefined }))
      if (token) await chrome.identity.removeCachedAuthToken({ token })
      await chrome.storage.local.remove(CONNECTED_KEY)
      return createResponse(message, 'drive-backup.disconnect', { connected: false })
    })
}
