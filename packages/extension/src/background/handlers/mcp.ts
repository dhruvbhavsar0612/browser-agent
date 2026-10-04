import {
  McpCredentialSetPayload,
  McpGitHubConnectPayload,
  McpGitHubOAuthRequestPayload,
  McpGitHubTestPayload,
  McpMarketplaceImportPayload,
  McpMarketplaceSearchPayload,
  McpOAuthCompletePayload,
  McpResourceReadPayload,
  McpServerCreatePayload,
  McpServerIdPayload,
  McpServerUpdatePayload,
  connectorManifestToConfig,
  createMemoryStorage,
  GITHUB_MCP_SERVER_ID,
  GITHUB_RESEARCH_SKILL,
  githubMcpServerConfig,
  createResponse,
  ConfigService,
  CredentialVault,
  type Envelope,
  type McpMarketplaceService,
  RemoteMcpRegistry,
} from '@browser-agent/core'
import type { MessageBus } from '../bus.js'

async function discoverGitHubDraft(token: string) {
  const storage = createMemoryStorage()
  const config = new ConfigService(storage)
  const vault = new CredentialVault(storage)
  const server = githubMcpServerConfig()
  await config.set({ mcp: { [GITHUB_MCP_SERVER_ID]: server } })
  await vault.setMcp(GITHUB_MCP_SERVER_ID, token, 'api')
  const registry = new RemoteMcpRegistry(config, vault, storage)
  try {
    const health = await registry.testConnection(GITHUB_MCP_SERVER_ID)
    if (!health.ok) throw new Error(health.error?.message ?? 'GitHub MCP connection failed')
    return await registry.discover(GITHUB_MCP_SERVER_ID)
  } finally {
    await registry.closeAll()
  }
}

export interface McpHandlerDeps {
  config: ConfigService
  vault: CredentialVault
  registry: RemoteMcpRegistry
  marketplace: McpMarketplaceService
  discoverGitHubDraft?: typeof discoverGitHubDraft
  githubOAuthClientId?: string
  fetchImpl?: typeof fetch
}

function oauthRedirectUrl(): string {
  return chrome.identity.getRedirectURL('mcp')
}

async function launchIdentityFlow(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url, interactive: true }, (callbackUrl) => {
      if (chrome.runtime.lastError) {
        reject(new Error(`MCP OAuth failed: ${chrome.runtime.lastError.message}`))
        return
      }
      if (!callbackUrl) {
        reject(new Error('MCP OAuth was cancelled before the server returned a callback'))
        return
      }
      resolve(callbackUrl)
    })
  })
}

export function registerMcpHandlers(bus: MessageBus, deps: McpHandlerDeps): void {
  const discoverDraft = deps.discoverGitHubDraft ?? discoverGitHubDraft
  const githubOAuthClientId = deps.githubOAuthClientId ?? import.meta.env.VITE_GITHUB_CLIENT_ID
  const fetchImpl = deps.fetchImpl ?? fetch
  const githubDeviceFlows = new Map<
    string,
    { deviceCode: string; token?: string; expiresAt: number; intervalSeconds: number }
  >()
  const getGitHubToken = (input: { token?: string; oauthRequestId?: string }): string => {
    if (input.token) return input.token
    const flow = input.oauthRequestId ? githubDeviceFlows.get(input.oauthRequestId) : undefined
    if (!flow?.token) throw new Error('Finish GitHub authorization before testing the connection')
    return flow.token
  }
  bus
    .on('mcp.server.list', async (message) => {
      const config = await deps.config.get()
      const [discoveries, credentials] = await Promise.all([
        deps.registry.listCachedDiscoveries(),
        deps.vault.listMcp(),
      ])
      return createResponse(message, 'mcp.server.list', {
        servers: config.mcp,
        marketplaceSkills: config.marketplaceSkills,
        discoveries,
        credentials,
      })
    })
    .on('mcp.server.create', async (message) => {
      const payload = McpServerCreatePayload.parse(message.payload)
      const current = await deps.config.get()
      if (current.mcp[payload.id]) throw new Error(`MCP server "${payload.id}" already exists`)
      const config = await deps.config.set({ mcp: { [payload.id]: payload.server } })
      return createResponse(message, 'mcp.server.create', {
        id: payload.id,
        server: config.mcp[payload.id],
      })
    })
    .on('mcp.server.update', async (message) => {
      const payload = McpServerUpdatePayload.parse(message.payload)
      const current = await deps.config.get()
      if (!current.mcp[payload.id]) throw new Error(`Unknown MCP server "${payload.id}"`)
      await deps.registry.close(payload.id)
      const config = await deps.config.set({ mcp: { [payload.id]: payload.patch } })
      return createResponse(message, 'mcp.server.update', {
        id: payload.id,
        server: config.mcp[payload.id],
      })
    })
    .on('mcp.server.delete', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      await Promise.all([
        deps.registry.close(id),
        deps.registry.clearCachedDiscovery(id),
        deps.vault.deleteMcp(id),
      ])
      const config = await deps.config.get()
      const marketplaceSkills = Object.fromEntries(
        Object.entries(config.marketplaceSkills)
          .filter(([, skill]) => skill.connectorId !== id)
          .map(([skillId, skill]) => [skillId, skill]),
      )
      const skillPatch = Object.fromEntries(
        Object.keys(config.marketplaceSkills)
          .filter((skillId) => !marketplaceSkills[skillId])
          .map((skillId) => [skillId, null]),
      )
      await deps.config.set({ mcp: { [id]: null }, marketplaceSkills: skillPatch })
      return createResponse(message, 'mcp.server.delete', { ok: true, id })
    })
    .on('mcp.server.test', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      return createResponse(message, 'mcp.server.test', await deps.registry.testConnection(id))
    })
    .on('mcp.server.discover', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      const discovery = await deps.registry.discover(id)
      const current = await deps.config.get()
      const server = current.mcp[id]
      if (!server) throw new Error(`Unknown MCP server "${id}"`)
      const tools = Object.fromEntries(
        discovery.tools.map((tool) => [
          tool.name,
          { enabled: server.tools[tool.name]?.enabled ?? true },
        ]),
      )
      await deps.config.set({ mcp: { [id]: { tools } } })
      return createResponse(message, 'mcp.server.discover', discovery)
    })
    .on('mcp.credential.set', async (message) => {
      const { id, secret } = McpCredentialSetPayload.parse(message.payload)
      const server = (await deps.config.get()).mcp[id]
      if (!server) throw new Error(`Unknown MCP server "${id}"`)
      if (server.auth.mode !== 'bearer' && server.auth.mode !== 'api-key') {
        throw new Error('Set MCP auth mode to bearer or API key before saving a manual credential')
      }
      await deps.vault.setMcp(id, secret, 'api')
      await deps.registry.close(id)
      return createResponse(message, 'mcp.credential.set', {
        ok: true,
        credentials: await deps.vault.listMcp(),
      })
    })
    .on('mcp.credential.delete', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      await deps.vault.deleteMcp(id, 'api')
      await deps.registry.close(id)
      return createResponse(message, 'mcp.credential.delete', {
        ok: true,
        credentials: await deps.vault.listMcp(),
      })
    })
    .on('mcp.oauth.connect', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      const redirectUrl = oauthRedirectUrl()
      const pending = await deps.registry.beginOAuth(id, redirectUrl)
      const callbackUrl = await launchIdentityFlow(pending.authorizationUrl)
      const health = await deps.registry.completeOAuth(id, callbackUrl, redirectUrl)
      return createResponse(message, 'mcp.oauth.connect', { ok: health.ok, health })
    })
    .on('mcp.oauth.complete', async (message) => {
      const { id, callbackUrl } = McpOAuthCompletePayload.parse(message.payload)
      const health = await deps.registry.completeOAuth(id, callbackUrl, oauthRedirectUrl())
      return createResponse(message, 'mcp.oauth.complete', { ok: health.ok, health })
    })
    .on('mcp.oauth.disconnect', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      await deps.registry.disconnectOAuth(id)
      return createResponse(message, 'mcp.oauth.disconnect', { ok: true, id })
    })
    .on('mcp.resources.list', async (message) => {
      const { id } = McpServerIdPayload.parse(message.payload)
      return createResponse(message, 'mcp.resources.list', {
        resources: await deps.registry.listResources(id),
      })
    })
    .on('mcp.resources.read', async (message) => {
      const { id, uri } = McpResourceReadPayload.parse(message.payload)
      return createResponse(message, 'mcp.resources.read', {
        result: await deps.registry.readResource(id, uri),
      })
    })
    .on('mcp.marketplace.search', async (message) => {
      const payload = McpMarketplaceSearchPayload.parse(message.payload ?? {})
      const connectors = await deps.marketplace.search(payload.query, payload)
      return createResponse(message, 'mcp.marketplace.search', { connectors })
    })
    .on('mcp.marketplace.import', async (message) => {
      const payload = McpMarketplaceImportPayload.parse(message.payload)
      const converted = connectorManifestToConfig(payload.manifest)
      const id = payload.id ?? converted.id
      const current = await deps.config.get()
      if (current.mcp[id]) throw new Error(`MCP server "${id}" already exists`)
      const config = await deps.config.set({ mcp: { [id]: converted.config } })
      return createResponse(message, 'mcp.marketplace.import', {
        id,
        server: config.mcp[id],
      })
    })
    .on('mcp.github.oauth.start', async (message) => {
      if (!githubOAuthClientId) {
        throw new Error(
          'GitHub sign-in is not configured in this build. Use a fine-grained token or configure a GitHub App client ID.',
        )
      }
      const response = await fetchImpl('https://github.com/login/device/code', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ client_id: githubOAuthClientId }),
      })
      if (!response.ok) throw new Error(`GitHub device authorization returned ${response.status}`)
      const payload = (await response.json()) as {
        device_code?: string
        user_code?: string
        verification_uri?: string
        expires_in?: number
        interval?: number
        error?: string
      }
      if (!payload.device_code || !payload.user_code || !payload.verification_uri) {
        throw new Error(payload.error ?? 'GitHub did not return a device authorization code')
      }
      const requestId = crypto.randomUUID()
      const expiresIn = Math.max(30, payload.expires_in ?? 600)
      const intervalSeconds = Math.max(5, payload.interval ?? 5)
      githubDeviceFlows.set(requestId, {
        deviceCode: payload.device_code,
        expiresAt: Date.now() + expiresIn * 1000,
        intervalSeconds,
      })
      return createResponse(message, 'mcp.github.oauth.start', {
        requestId,
        userCode: payload.user_code,
        verificationUri: payload.verification_uri,
        expiresIn,
        intervalSeconds,
      })
    })
    .on('mcp.github.oauth.poll', async (message) => {
      const { requestId } = McpGitHubOAuthRequestPayload.parse(message.payload)
      const flow = githubDeviceFlows.get(requestId)
      if (!flow) throw new Error('GitHub sign-in expired. Start again to get a new code.')
      if (flow.token) return createResponse(message, 'mcp.github.oauth.poll', { authorized: true })
      if (Date.now() >= flow.expiresAt) {
        githubDeviceFlows.delete(requestId)
        throw new Error('GitHub sign-in code expired. Start again to get a new code.')
      }
      const response = await fetchImpl('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: githubOAuthClientId ?? '',
          device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      })
      const payload = (await response.json()) as { access_token?: string; error?: string }
      if (payload.access_token) {
        flow.token = payload.access_token
        return createResponse(message, 'mcp.github.oauth.poll', { authorized: true })
      }
      if (payload.error === 'authorization_pending') {
        return createResponse(message, 'mcp.github.oauth.poll', { authorized: false })
      }
      if (payload.error === 'slow_down') {
        flow.intervalSeconds += 5
        return createResponse(message, 'mcp.github.oauth.poll', {
          authorized: false,
          intervalSeconds: flow.intervalSeconds,
        })
      }
      githubDeviceFlows.delete(requestId)
      const errors: Record<string, string> = {
        access_denied: 'GitHub authorization was denied.',
        expired_token: 'GitHub sign-in code expired. Start again to get a new code.',
        incorrect_client_credentials:
          'This GitHub App client ID is invalid or device flow is disabled.',
      }
      throw new Error(
        errors[payload.error ?? ''] ??
          `GitHub authorization failed: ${payload.error ?? response.status}`,
      )
    })
    .on('mcp.github.oauth.cancel', async (message) => {
      const { requestId } = McpGitHubOAuthRequestPayload.parse(message.payload)
      githubDeviceFlows.delete(requestId)
      return createResponse(message, 'mcp.github.oauth.cancel', { ok: true })
    })
    .on('mcp.github.test', async (message) => {
      const auth = McpGitHubTestPayload.parse(message.payload)
      const token = getGitHubToken(auth)
      const discovery = await discoverDraft(token)
      return createResponse(message, 'mcp.github.test', { discovery })
    })
    .on('mcp.github.connect', async (message) => {
      const payload = McpGitHubConnectPayload.parse(message.payload)
      const token = getGitHubToken(payload)
      const oauthRequestId = 'oauthRequestId' in payload ? payload.oauthRequestId : undefined
      const discovery = await discoverDraft(token)
      const availableTools = new Set(discovery.tools.map((tool) => tool.name))
      const unavailable = payload.enabledTools.filter((tool) => !availableTools.has(tool))
      if (unavailable.length > 0) {
        throw new Error(`GitHub MCP no longer provides: ${unavailable.join(', ')}`)
      }

      const currentConfig = await deps.config.get()
      const existingServer = currentConfig.mcp[GITHUB_MCP_SERVER_ID]
      if (existingServer && existingServer.provenance?.sourceId !== 'github/github-mcp-server') {
        throw new Error(
          `A different MCP server already uses the ID "${GITHUB_MCP_SERVER_ID}". Rename or remove it before installing this plugin.`,
        )
      }
      const existingCredential = await deps.vault.getMcp(GITHUB_MCP_SERVER_ID, 'api')
      await deps.vault.setMcp(GITHUB_MCP_SERVER_ID, token, 'api')
      const server = {
        ...githubMcpServerConfig(),
        tools: Object.fromEntries(
          discovery.tools.map((tool) => [
            tool.name,
            { enabled: payload.enabledTools.includes(tool.name) },
          ]),
        ),
      }
      try {
        const config = await deps.config.set({
          mcp: { [GITHUB_MCP_SERVER_ID]: server },
          marketplaceSkills: {
            [GITHUB_RESEARCH_SKILL.id]: {
              name: GITHUB_RESEARCH_SKILL.name,
              description: GITHUB_RESEARCH_SKILL.description,
              connectorId: GITHUB_MCP_SERVER_ID,
              requiredTools: GITHUB_RESEARCH_SKILL.requiredTools,
              instructions: GITHUB_RESEARCH_SKILL.instructions,
              enabled: payload.enableSkill,
              provenance: GITHUB_RESEARCH_SKILL.provenance,
            },
          },
        })
        await deps.registry.close(GITHUB_MCP_SERVER_ID)
        await deps.registry.cacheDiscovery(discovery)
        if (oauthRequestId) githubDeviceFlows.delete(oauthRequestId)
        return createResponse(message, 'mcp.github.connect', {
          id: GITHUB_MCP_SERVER_ID,
          server: config.mcp[GITHUB_MCP_SERVER_ID],
          discovery,
          skills: config.marketplaceSkills,
        })
      } catch (error) {
        if (existingCredential) {
          await deps.vault.setMcp(GITHUB_MCP_SERVER_ID, existingCredential.secret, 'api')
        } else {
          await deps.vault.deleteMcp(GITHUB_MCP_SERVER_ID, 'api')
        }
        throw error
      }
    })
}

/** @internal test helper */
export async function dispatchMcpMessage(bus: MessageBus, message: Envelope): Promise<Envelope> {
  return bus.dispatch(message, {} as chrome.runtime.MessageSender)
}
