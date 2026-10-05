import { createRequest } from '@browser-agent/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMessageBus } from '../bus.js'
import { registerDriveBackupHandlers } from './drive-backup.js'

const backup = {
  format: 'browser-agent-chat-backup',
  formatVersion: 1,
  exportedAt: '2026-10-04T00:00:00.000Z',
  sessions: [],
}

describe('Google Drive chat backup handlers', () => {
  const fetchMock = vi.fn()
  const getAuthToken = vi.fn()
  const removeCachedAuthToken = vi.fn()
  const storageSet = vi.fn()
  const storageRemove = vi.fn()
  const exportBackup = vi.fn()
  const importBackup = vi.fn()
  const bus = createMessageBus()

  beforeEach(() => {
    vi.clearAllMocks()
    getAuthToken.mockResolvedValue({ token: 'access-token' })
    removeCachedAuthToken.mockResolvedValue(undefined)
    exportBackup.mockResolvedValue(backup)
    importBackup.mockResolvedValue({ importedSessions: 2, skippedSessions: 1 })
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/upload/drive/v3/files') && init?.method === 'POST') {
        return Response.json({
          id: 'new-backup',
          name: 'browser-agent-chat-backup.json',
          modifiedTime: '2026-10-04T01:00:00.000Z',
        })
      }
      if (url.includes('/upload/drive/v3/files/') && init?.method === 'PATCH') {
        return Response.json({
          id: 'backup-file',
          name: 'browser-agent-chat-backup.json',
          modifiedTime: '2026-10-04T02:00:00.000Z',
        })
      }
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        const isRestoreLookup = fetchMock.mock.calls.filter(([callUrl]) =>
          String(callUrl).startsWith('https://www.googleapis.com/drive/v3/files?'),
        ).length
        return Response.json({
          files:
            isRestoreLookup >= 3
              ? [{ id: 'backup-file', name: 'browser-agent-chat-backup.json' }]
              : [],
        })
      }
      if (url.includes('/files/backup-file?alt=media')) {
        return new Response(JSON.stringify(backup), { status: 200 })
      }
      throw new Error(`Unexpected mocked Drive request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('chrome', {
      identity: { getAuthToken, removeCachedAuthToken },
      runtime: {
        getManifest: () => ({ oauth2: { client_id: 'test.apps.googleusercontent.com' } }),
      },
      storage: { local: { set: storageSet, remove: storageRemove } },
    })
    registerDriveBackupHandlers(bus, { exportBackup, importBackup } as never)
  })

  afterEach(() => vi.unstubAllGlobals())

  async function dispatch(
    type:
      | 'drive-backup.connect'
      | 'drive-backup.save'
      | 'drive-backup.restore'
      | 'drive-backup.disconnect',
  ) {
    return bus.dispatch(createRequest(type), {} as chrome.runtime.MessageSender)
  }

  it('connects, saves a private app-data backup, restores it, and disconnects', async () => {
    const connected = await dispatch('drive-backup.connect')
    expect(connected.payload).toMatchObject({ connected: true, backupAvailable: false })
    expect(getAuthToken).toHaveBeenCalledWith({
      interactive: true,
      scopes: ['https://www.googleapis.com/auth/drive.appdata'],
    })

    const saved = await dispatch('drive-backup.save')
    expect(saved.payload).toMatchObject({ savedAt: '2026-10-04T01:00:00.000Z' })
    const upload = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('upload/drive/v3/files') && init?.method === 'POST',
    )
    expect(String(upload?.[0])).toContain('uploadType=multipart')
    expect(String(upload?.[1]?.body)).toContain('"parents":["appDataFolder"]')
    expect(String(upload?.[1]?.body)).toContain('browser-agent-chat-backup')

    const restored = await dispatch('drive-backup.restore')
    expect(restored.payload).toEqual({ importedSessions: 2, skippedSessions: 1 })
    expect(importBackup).toHaveBeenCalledWith(backup)

    const savedAgain = await dispatch('drive-backup.save')
    expect(savedAgain.payload).toMatchObject({ savedAt: '2026-10-04T02:00:00.000Z' })
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).includes('/upload/drive/v3/files/backup-file') && init?.method === 'PATCH',
      ),
    ).toBe(true)

    const disconnected = await dispatch('drive-backup.disconnect')
    expect(disconnected.payload).toEqual({ connected: false })
    expect(removeCachedAuthToken).toHaveBeenCalledWith({ token: 'access-token' })
    expect(storageRemove).toHaveBeenCalledWith('browser-agent.drive-backup-connected')
  })

  it('explains when OAuth is missing from this build', async () => {
    vi.stubGlobal('chrome', {
      identity: { getAuthToken, removeCachedAuthToken },
      runtime: { getManifest: () => ({}) },
      storage: { local: { set: storageSet, remove: storageRemove } },
    })
    await expect(dispatch('drive-backup.connect')).rejects.toThrow(
      'Google Drive backup is not configured in this build',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clears an expired Google token and asks the user to reconnect after a 401', async () => {
    fetchMock.mockResolvedValueOnce(new Response('expired', { status: 401 }))
    await expect(dispatch('drive-backup.connect')).rejects.toThrow(
      'Google Drive access expired or was revoked. Reconnect Google Drive to continue.',
    )
    expect(removeCachedAuthToken).toHaveBeenCalledWith({ token: 'access-token' })
    expect(storageRemove).toHaveBeenCalledWith('browser-agent.drive-backup-connected')
  })

  it('clears connected state when a silent token refresh requires interactive sign-in', async () => {
    getAuthToken.mockRejectedValueOnce(new Error('User interaction required'))
    storageRemove.mockResolvedValueOnce(undefined)

    await expect(dispatch('drive-backup.save')).rejects.toThrow(
      'Google Drive access is missing or expired. Reconnect Google Drive to continue.',
    )
    expect(getAuthToken).toHaveBeenCalledWith({
      interactive: false,
      scopes: ['https://www.googleapis.com/auth/drive.appdata'],
    })
    expect(storageRemove).toHaveBeenCalledWith('browser-agent.drive-backup-connected')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
