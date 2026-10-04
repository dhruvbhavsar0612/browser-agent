import {
  ConfigService,
  CredentialVault,
  McpMarketplaceService,
  RemoteMcpRegistry,
  GITHUB_MCP_SERVER_ID,
  GITHUB_RESEARCH_SKILL,
  createMemoryStorage,
  createRequest,
  type McpDiscovery,
} from '@browser-agent/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMessageBus } from '../bus.js'
import { dispatchMcpMessage, registerMcpHandlers } from './mcp.js'

const discovery: McpDiscovery = {
  serverId: 'docs',
  serverName: 'Docs',
  serverVersion: { name: 'docs-server', version: '1.2.3' },
  protocolVersion: '2025-11-25',
  transport: 'streamable-http',
  discoveredAt: 1,
  tools: [
    {
      name: 'search',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    },
  ],
  resources: [{ uri: 'docs://guide', name: 'Guide' }],
  prompts: [{ name: 'summarize' }],
}

const githubDiscovery: McpDiscovery = {
  ...discovery,
  serverId: GITHUB_MCP_SERVER_ID,
  serverName: 'GitHub',
  serverVersion: { name: 'github-mcp-server', version: '1.0.0' },
  tools: [
    {
      name: 'get_file_contents',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    },
    { name: 'create_issue', inputSchema: { type: 'object' } },
  ],
}

describe('remote MCP message handlers', () => {
  const storage = createMemoryStorage()
  const config = new ConfigService(storage)
  const vault = new CredentialVault(storage)
  const registry = {
    listCachedDiscoveries: vi.fn().mockResolvedValue([]),
    testConnection: vi.fn().mockResolvedValue({ ok: true, serverId: 'docs', checkedAt: 1 }),
    discover: vi.fn().mockResolvedValue(discovery),
    close: vi.fn().mockResolvedValue(undefined),
    closeAll: vi.fn().mockResolvedValue(undefined),
    clearCachedDiscovery: vi.fn().mockResolvedValue(undefined),
    cacheDiscovery: vi.fn().mockResolvedValue(undefined),
    listResources: vi.fn().mockResolvedValue(discovery.resources),
    readResource: vi.fn().mockResolvedValue({ content: [] }),
    disconnectOAuth: vi.fn().mockResolvedValue(undefined),
  } as unknown as RemoteMcpRegistry
  const marketplace = {
    search: vi.fn().mockResolvedValue([
      {
        id: 'official/docs',
        name: 'Official Docs',
        description: 'Docs connector',
        version: '1.0.0',
        url: 'https://registry.example/mcp',
        transport: 'streamable-http',
        authMode: 'none',
        provenance: { provider: 'official-mcp' },
        manifest: {},
      },
    ]),
  } as unknown as McpMarketplaceService
  const discoverGitHubDraft = vi.fn().mockResolvedValue(githubDiscovery)
  const fetchImpl = vi.fn()
  const bus = createMessageBus()

  beforeEach(async () => {
    await config.reset()
    await vault.clear()
    vi.clearAllMocks()
    registerMcpHandlers(bus, {
      config,
      vault,
      registry,
      marketplace,
      discoverGitHubDraft,
      githubOAuthClientId: 'public-client-id',
      fetchImpl: fetchImpl as never,
    })
  })

  it('creates, tests, discovers, filters, and deletes a server', async () => {
    const created = await dispatchMcpMessage(
      bus,
      createRequest('mcp.server.create', {
        id: 'docs',
        server: {
          type: 'remote',
          name: 'Docs',
          url: 'https://mcp.example/mcp',
          transport: 'auto',
          enabled: true,
          headers: {},
          auth: { mode: 'none' },
          tools: {},
        },
      }),
    )
    expect(created.type).toBe('mcp.server.create')

    const tested = await dispatchMcpMessage(bus, createRequest('mcp.server.test', { id: 'docs' }))
    expect(tested.payload).toMatchObject({ ok: true })

    const discovered = await dispatchMcpMessage(
      bus,
      createRequest('mcp.server.discover', { id: 'docs' }),
    )
    expect((discovered.payload as McpDiscovery).tools[0]?.name).toBe('search')
    expect((await config.get()).mcp.docs?.tools.search?.enabled).toBe(true)

    await dispatchMcpMessage(
      bus,
      createRequest('mcp.server.update', {
        id: 'docs',
        patch: { tools: { search: { enabled: false } } },
      }),
    )
    expect((await config.get()).mcp.docs?.tools.search?.enabled).toBe(false)

    await dispatchMcpMessage(bus, createRequest('mcp.server.delete', { id: 'docs' }))
    expect((await config.get()).mcp.docs).toBeUndefined()
    expect(registry.clearCachedDiscovery).toHaveBeenCalledWith('docs')
  })

  it('stores manual secrets only in the MCP vault namespace', async () => {
    await config.set({
      mcp: {
        docs: {
          name: 'Docs',
          url: 'https://mcp.example/mcp',
          auth: { mode: 'bearer' },
        },
      },
    })
    const response = await dispatchMcpMessage(
      bus,
      createRequest('mcp.credential.set', { id: 'docs', secret: 'top-secret' }),
    )
    expect(JSON.stringify(response)).not.toContain('top-secret')
    expect((await vault.getMcp('docs'))?.secret).toBe('top-secret')
    expect(JSON.stringify(await config.get())).not.toContain('top-secret')
  })

  it('searches the canonical registry and imports compatible connector manifests', async () => {
    const searched = await dispatchMcpMessage(
      bus,
      createRequest('mcp.marketplace.search', { query: 'docs' }),
    )
    expect((searched.payload as { connectors: unknown[] }).connectors).toHaveLength(1)
    expect(marketplace.search).toHaveBeenCalledWith(
      'docs',
      expect.objectContaining({ source: 'official' }),
    )

    const imported = await dispatchMcpMessage(
      bus,
      createRequest('mcp.marketplace.import', {
        manifest: {
          schemaVersion: '1.0',
          kind: 'connector',
          id: 'official/docs',
          version: '1.0.0',
          name: 'Official Docs',
          description: 'Docs',
          transport: { streamableHttp: { url: 'https://registry.example/mcp' } },
          auth: { type: 'none' },
          registry: {
            provider: 'official-mcp',
            sourceUrl: 'https://registry.modelcontextprotocol.io/server/docs',
            sourceId: 'official/docs@1.0.0',
          },
        },
      }),
    )
    expect((imported.payload as { id: string }).id).toBe('official-docs')
    expect((await config.get()).mcp['official-docs']?.provenance?.provider).toBe('official-mcp')
  })

  it('keeps GitHub discovery staged, then saves the selected toolset and skill with the token', async () => {
    const tested = await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.test', { token: 'fine-grained-token' }),
    )
    expect(tested.payload).toMatchObject({ discovery: { serverId: GITHUB_MCP_SERVER_ID } })
    expect((await config.get()).mcp[GITHUB_MCP_SERVER_ID]).toBeUndefined()
    expect(await vault.getMcp(GITHUB_MCP_SERVER_ID)).toBeUndefined()

    const connected = await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.connect', {
        token: 'fine-grained-token',
        enabledTools: ['get_file_contents'],
        enableSkill: true,
      }),
    )
    const savedConfig = await config.get()
    expect(connected.type).toBe('mcp.github.connect')
    expect(savedConfig.mcp[GITHUB_MCP_SERVER_ID]).toMatchObject({
      headers: { 'X-MCP-Readonly': 'true', 'X-MCP-Toolsets': 'repos,issues,pull_requests' },
      tools: {
        get_file_contents: { enabled: true },
        create_issue: { enabled: false },
      },
    })
    expect(savedConfig.marketplaceSkills[GITHUB_RESEARCH_SKILL.id]).toMatchObject({
      connectorId: GITHUB_MCP_SERVER_ID,
      enabled: true,
      provenance: { sourceId: GITHUB_RESEARCH_SKILL.id },
    })
    expect((await vault.getMcp(GITHUB_MCP_SERVER_ID))?.secret).toBe('fine-grained-token')
  })

  it('authorizes through GitHub device flow without exposing or saving the token before connect', async () => {
    fetchImpl
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            device_code: 'private-device-code',
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://github.com/login/device',
            expires_in: 600,
            interval: 5,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'github-oauth-access-token' }), {
          status: 200,
        }),
      )

    const started = await dispatchMcpMessage(bus, createRequest('mcp.github.oauth.start'))
    const flow = started.payload as { requestId: string; userCode: string }
    expect(flow.userCode).toBe('ABCD-EFGH')
    expect(JSON.stringify(started)).not.toContain('private-device-code')

    const pending = await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.oauth.poll', { requestId: flow.requestId }),
    )
    expect(pending.payload).toEqual({ authorized: false })

    const authorized = await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.oauth.poll', { requestId: flow.requestId }),
    )
    expect(authorized.payload).toEqual({ authorized: true })
    expect(JSON.stringify(authorized)).not.toContain('github-oauth-access-token')

    const tested = await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.test', { oauthRequestId: flow.requestId }),
    )
    expect(tested.type).toBe('mcp.github.test')
    expect(discoverGitHubDraft).toHaveBeenCalledWith('github-oauth-access-token')
    expect(await vault.getMcp(GITHUB_MCP_SERVER_ID)).toBeUndefined()

    await dispatchMcpMessage(
      bus,
      createRequest('mcp.github.connect', {
        oauthRequestId: flow.requestId,
        enabledTools: ['get_file_contents'],
        enableSkill: true,
      }),
    )
    expect((await vault.getMcp(GITHUB_MCP_SERVER_ID))?.secret).toBe('github-oauth-access-token')
    expect((await config.get()).mcp[GITHUB_MCP_SERVER_ID]?.tools).toEqual({
      get_file_contents: { enabled: true },
      create_issue: { enabled: false },
    })
  })

  it('requires a configured GitHub App client ID to start browser sign-in', async () => {
    const noOAuthBus = createMessageBus()
    registerMcpHandlers(noOAuthBus, {
      config,
      vault,
      registry,
      marketplace,
      discoverGitHubDraft,
      githubOAuthClientId: '',
    })
    await expect(
      dispatchMcpMessage(noOAuthBus, createRequest('mcp.github.oauth.start')),
    ).rejects.toThrow('GitHub sign-in is not configured in this build')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
