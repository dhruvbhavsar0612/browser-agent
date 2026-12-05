import {
  ConfigService,
  CredentialVault,
  createChromeStorage,
  createResponse,
  IndexedDbSessionStore,
  ModelsDevService,
  McpMarketplaceService,
  RemoteMcpRegistry,
  isModelEnabled,
  parseModelRef,
  type Envelope,
} from '@browser-agent/core'
import { createMessageBus, runDemoStream } from './bus.js'
import { registerAgentHandlers } from './handlers/agent.js'
import { registerOAuthHandlers } from './handlers/oauth.js'
import { registerMcpHandlers } from './handlers/mcp.js'
import { registerSettingsHandlers } from './handlers/settings.js'
import { registerDriveBackupHandlers } from './handlers/drive-backup.js'
import { installOpenCodeUserAgentRule } from './opencode-headers.js'

const storage = createChromeStorage()
const config = new ConfigService(storage)
const models = new ModelsDevService(storage)
const vault = new CredentialVault(storage)
const mcp = new RemoteMcpRegistry(config, vault, storage, {
  oauthRedirectUrl: () => chrome.identity.getRedirectURL('mcp'),
})
const mcpMarketplace = new McpMarketplaceService()
const sessions = new IndexedDbSessionStore()
const bus = createMessageBus()

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  void config.get()
  void installOpenCodeUserAgentRule()
})

void installOpenCodeUserAgentRule()

chrome.runtime.onSuspend.addListener(() => {
  void agentRuntime.onSuspend()
  void mcp.closeAll()
})

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-side-panel') return
  void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (tab?.windowId != null) {
      void chrome.sidePanel.open({ windowId: tab.windowId })
    }
  })
})

bus
  .on('ping', (message) => createResponse(message, 'pong', { ok: true, ts: Date.now() }))
  .on('config.get', async (message) => createResponse(message, 'config.get', await config.get()))
  .on('config.set', async (message) =>
    createResponse(message, 'config.set', await config.set((message.payload ?? {}) as never)),
  )
  .on('session.list', async (message) =>
    createResponse(message, 'session.list', await sessions.listSessions()),
  )
  .on('session.create', async (message) => {
    const payload = (message.payload ?? {}) as { title?: string; agent?: string; model?: string }
    const appConfig = await config.get()
    const model = payload.model ?? appConfig.model
    if (model) {
      const ref = parseModelRef(model)
      if (!isModelEnabled(appConfig, ref.providerID, ref.modelID)) {
        throw new Error(`Model "${model}" is not enabled`)
      }
    }
    const session = await sessions.createSession({
      title: payload.title,
      agent: payload.agent ?? 'act',
      model,
    })
    return createResponse(message, 'session.create', session)
  })
  .on('session.update', async (message) => {
    const payload = (message.payload ?? {}) as {
      id: string
      title?: string
      agent?: string
      model?: string
    }
    const updated = await sessions.updateSession(payload.id, {
      title: payload.title,
      agent: payload.agent,
      model: payload.model,
    })
    return createResponse(message, 'session.update', updated)
  })
  .on('session.delete', async (message) => {
    const payload = (message.payload ?? {}) as { id: string }
    await sessions.deleteSession(payload.id)
    return createResponse(message, 'session.delete', { ok: true })
  })
  .on('session.get', async (message) => {
    const payload = (message.payload ?? {}) as { id: string }
    return createResponse(message, 'session.get', await sessions.getTranscript(payload.id))
  })
  .on('chat-backup.export', async (message) =>
    createResponse(message, 'chat-backup.export', { backup: await sessions.exportBackup() }),
  )
  .on('chat-backup.import', async (message) => {
    const payload = (message.payload ?? {}) as { backup?: unknown }
    if (!payload.backup) throw new Error('Choose a Browser Agent chat backup file first')
    return createResponse(
      message,
      'chat-backup.import',
      await sessions.importBackup(payload.backup),
    )
  })
  .onPort('stream.demo', async (message: Envelope, port) => {
    await runDemoStream(bus, port, message)
  })

registerSettingsHandlers(bus, { vault, models, config })
registerMcpHandlers(bus, { config, vault, registry: mcp, marketplace: mcpMarketplace })
const agentRuntime = registerAgentHandlers(bus, { config, vault, sessions, models, mcp })
registerDriveBackupHandlers(bus, sessions)
registerOAuthHandlers(bus, { vault })

void agentRuntime.reconcileAfterRestart()

bus.listen()

console.info('[browser-agent] service worker ready')
