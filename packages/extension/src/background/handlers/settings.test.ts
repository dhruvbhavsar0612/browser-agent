import {
  ConfigService,
  CredentialVault,
  ModelsDevService,
  MODELS_CACHE_KEY,
  createMemoryStorage,
  createRequest,
  generateText,
  getBundledSnapshot,
} from '@browser-agent/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMessageBus } from '../bus.js'
import {
  dispatchSettingsMessage,
  formatModelRef,
  parseModelRef,
  pickProbeModelId,
  registerSettingsHandlers,
  runModelTest,
} from './settings.js'

vi.mock('@browser-agent/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@browser-agent/core')>()
  return {
    ...actual,
    generateText: vi.fn(),
  }
})

const generateTextMock = vi.mocked(generateText)

describe('settings model ref', () => {
  it('parses and formats provider/model ids', () => {
    expect(parseModelRef('openai/gpt-4.1')).toEqual({
      providerID: 'openai',
      modelID: 'gpt-4.1',
    })
    expect(formatModelRef('anthropic', 'claude-sonnet-4-20250514')).toBe(
      'anthropic/claude-sonnet-4-20250514',
    )
  })

  it('rejects invalid model refs', () => {
    expect(() => parseModelRef('no-slash')).toThrow(/providerID\/modelID/)
    expect(() => parseModelRef('/only-model')).toThrow()
    expect(() => parseModelRef('provider/')).toThrow()
  })
})

describe('settings handlers', () => {
  const storage = createMemoryStorage()
  const vault = new CredentialVault(storage)
  const config = new ConfigService(storage)
  const models = new ModelsDevService(storage, async () => Response.json(getBundledSnapshot()))
  const bus = createMessageBus()

  beforeEach(async () => {
    await vault.clear()
    await config.reset()
    await storage.removeLocal(MODELS_CACHE_KEY)
    generateTextMock.mockReset()
    registerSettingsHandlers(bus, { vault, models, config })
  })

  it('stores and lists vault credentials without secrets', async () => {
    const setRes = await dispatchSettingsMessage(
      bus,
      createRequest('vault.set', { providerId: 'openai', secret: 'sk-test' }),
    )
    expect(setRes.type).toBe('vault.set')
    expect((setRes.payload as { entries: { providerId: string }[] }).entries).toEqual([
      { providerId: 'openai', type: 'api' },
    ])

    const listRes = await dispatchSettingsMessage(bus, createRequest('vault.list'))
    expect(listRes.type).toBe('vault.list')
    expect(listRes.payload).toEqual({
      entries: [{ providerId: 'openai', type: 'api' }],
    })
    expect(JSON.stringify(listRes.payload)).not.toContain('sk-test')
  })

  it('keeps a custom provider draft staged until its connection test succeeds and save re-tests it', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/models')) {
        expect(new Headers(init?.headers).get('X-Tenant')).toBe('team-7')
        return Response.json({
          object: 'list',
          data: [{ id: 'team-model', object: 'model', owned_by: 'team' }],
        })
      }
      return Response.json(getBundledSnapshot())
    })
    generateTextMock.mockResolvedValue({ text: 'connected' } as never)
    const draft = {
      providerId: 'team-api',
      name: 'Team API',
      api: 'https://provider.example/v1',
      secret: 'draft-secret',
      headers: { 'X-Tenant': 'team-7' },
    }

    const tested = await dispatchSettingsMessage(bus, createRequest('provider.test', draft))
    expect(tested.type).toBe('provider.test')
    expect(
      (tested.payload as { provider: { name: string; models: { id: string }[] } }).provider,
    ).toMatchObject({ name: 'Team API', models: [{ id: 'team-model' }] })
    expect((await config.get()).provider['team-api']).toBeUndefined()
    expect(await vault.get('team-api')).toBeUndefined()
    expect(JSON.stringify(tested.payload)).not.toContain('draft-secret')

    const connected = await dispatchSettingsMessage(bus, createRequest('provider.connect', draft))
    expect(connected.type).toBe('provider.connect')
    expect((await config.get()).provider['team-api']).toMatchObject({
      enabled: true,
      name: 'Team API',
      api: 'https://provider.example/v1',
      options: { headers: { 'X-Tenant': 'team-7' } },
      models: { 'team-model': { enabled: false } },
    })
    expect((await vault.get('team-api'))?.secret).toBe('draft-secret')
    expect(JSON.stringify(connected.payload)).not.toContain('draft-secret')
    expect(generateTextMock).toHaveBeenCalledTimes(2)
    fetchSpy.mockRestore()
  })

  it('deletes and clears vault entries', async () => {
    await dispatchSettingsMessage(
      bus,
      createRequest('vault.set', { providerId: 'openai', secret: 'sk-a' }),
    )
    await dispatchSettingsMessage(
      bus,
      createRequest('vault.set', { providerId: 'anthropic', secret: 'sk-b' }),
    )

    const deleteRes = await dispatchSettingsMessage(
      bus,
      createRequest('vault.delete', { providerId: 'openai' }),
    )
    expect((deleteRes.payload as { entries: unknown[] }).entries).toHaveLength(1)

    const clearRes = await dispatchSettingsMessage(bus, createRequest('vault.clear'))
    expect(clearRes.payload).toEqual({ ok: true, entries: [] })
  })

  it('returns no models before a provider is enabled and connected', async () => {
    const res = await dispatchSettingsMessage(bus, createRequest('models.list'))
    expect(res.type).toBe('models.list')
    const providers = (res.payload as { providers: { id: string }[] }).providers
    expect(providers).toEqual([])
  })

  it('gates discovery and exposes only the requested connected provider', async () => {
    await expect(
      dispatchSettingsMessage(bus, createRequest('models.discover', { providerId: 'openai' })),
    ).rejects.toThrow(/Enable provider/)

    await config.set({ provider: { openai: { enabled: true } } })
    await expect(
      dispatchSettingsMessage(bus, createRequest('models.discover', { providerId: 'openai' })),
    ).rejects.toThrow(/Connect provider/)

    await vault.set('openai', 'sk-live')
    const discovered = await dispatchSettingsMessage(
      bus,
      createRequest('models.discover', { providerId: 'openai' }),
    )
    expect((discovered.payload as { provider: { id: string } }).provider.id).toBe('openai')

    const listed = await dispatchSettingsMessage(bus, createRequest('models.list'))
    const providers = (listed.payload as { providers: { id: string }[] }).providers
    expect(providers.map((provider) => provider.id)).toEqual(['openai'])
  })

  it('discovers openai-compatible models from /models when enabled and configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/models')) {
        return Response.json({
          object: 'list',
          data: [
            { id: 'minimax-m3', object: 'model', owned_by: 'opencode' },
            { id: 'glm-5', object: 'model', owned_by: 'opencode' },
          ],
        })
      }
      return Response.json(getBundledSnapshot())
    })

    await config.set({
      provider: {
        'openai-compatible': {
          enabled: true,
          api: 'https://opencode.ai/zen/go/v1',
        },
      },
    })
    await vault.set('openai-compatible', 'sk-zen')

    const discovered = await dispatchSettingsMessage(
      bus,
      createRequest('models.discover', { providerId: 'openai-compatible' }),
    )
    expect(discovered.type).toBe('models.discover')
    const compatible = (
      discovered.payload as {
        provider: { id: string; models: { id: string }[] }
      }
    ).provider
    expect(compatible?.models.map((m) => m.id).sort()).toEqual(['glm-5', 'minimax-m3'])
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://opencode.ai/zen/go/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-zen',
          'User-Agent': expect.stringMatching(/^browser-agent\//),
          'x-opencode-session': 'models-discover',
        }),
      }),
    )

    fetchSpy.mockRestore()
  })

  it('discovers OpenCode Go models from the default Zen/Go endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/models')) {
        return Response.json({
          object: 'list',
          data: [{ id: 'kimi-k3', object: 'model', owned_by: 'opencode' }],
        })
      }
      return Response.json(getBundledSnapshot())
    })

    await config.set({
      provider: {
        'opencode-go': {
          enabled: true,
        },
      },
    })
    await vault.set('opencode-go', 'sk-zen')

    const discovered = await dispatchSettingsMessage(
      bus,
      createRequest('models.discover', { providerId: 'opencode-go' }),
    )
    expect(discovered.type).toBe('models.discover')
    expect(
      (
        discovered.payload as { provider: { id: string; models: { id: string }[] } }
      ).provider.models.map((model) => model.id),
    ).toEqual(['kimi-k3'])
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://opencode.ai/zen/go/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-zen',
          'x-opencode-session': 'models-discover',
        }),
      }),
    )
    fetchSpy.mockRestore()
  })

  it('lists config-enabled openai-compatible models even when discovery cache is cold', async () => {
    await config.set({
      provider: {
        'openai-compatible': {
          enabled: true,
          api: 'https://opencode.ai/zen/go/v1',
          models: {
            'minimax-m2.5': { enabled: true, name: 'minimax-m2.5' },
            'qwen3.5-plus': { enabled: true, name: 'qwen3.5-plus' },
          },
        },
      },
    })

    const listed = await dispatchSettingsMessage(bus, createRequest('models.list'))
    const providers = (listed.payload as { providers: { id: string; models: { id: string }[] }[] })
      .providers
    expect(providers.map((provider) => provider.id)).toEqual(['openai-compatible'])
    expect(providers[0]?.models.map((model) => model.id).sort()).toEqual([
      'minimax-m2.5',
      'qwen3.5-plus',
    ])
  })

  it('runs model.test using vault key and generateText', async () => {
    await vault.set('openai', 'sk-live')
    await config.set({
      provider: {
        openai: {
          enabled: true,
          models: { 'gpt-4.1': { enabled: true } },
        },
      },
    })
    generateTextMock.mockResolvedValue({ text: 'pong' } as never)

    const res = await dispatchSettingsMessage(
      bus,
      createRequest('model.test', { model: 'openai/gpt-4.1' }),
    )
    expect(res.type).toBe('model.test')
    expect(res.payload).toEqual({ ok: true, text: 'pong' })

    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'ping',
        maxOutputTokens: 16,
      }),
    )
  })

  it('uses config.model when model.test has no payload', async () => {
    await config.set({
      model: 'openai/gpt-4.1-mini',
      provider: {
        openai: {
          enabled: true,
          models: { 'gpt-4.1-mini': { enabled: true } },
        },
      },
    })
    await vault.set('openai', 'sk-live')
    generateTextMock.mockResolvedValue({ text: 'ok' } as never)

    const res = await dispatchSettingsMessage(bus, createRequest('model.test'))
    expect(res.payload).toEqual({ ok: true, text: 'ok' })
  })

  it('returns structured error from runModelTest without throwing', async () => {
    await config.set({
      provider: {
        openai: {
          enabled: true,
          models: { 'gpt-4.1': { enabled: true } },
        },
      },
    })
    const result = await runModelTest('openai', 'gpt-4.1', { vault, config })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Missing API key/)
  })

  it('picks lightweight widely available probe models for anthropic and openai', () => {
    const snapshot = getBundledSnapshot()
    const anthropicModels = Object.entries(snapshot.anthropic!.models ?? {}).map(([id, m]) => ({
      id,
      name: m.name,
      providerID: 'anthropic',
      toolCall: Boolean(m.tool_call),
      vision: false,
      context: m.limit?.context ?? 0,
    }))
    const openaiModels = Object.entries(snapshot.openai!.models ?? {}).map(([id, m]) => ({
      id,
      name: m.name,
      providerID: 'openai',
      toolCall: Boolean(m.tool_call),
      vision: false,
      context: m.limit?.context ?? 0,
    }))

    expect(pickProbeModelId('anthropic', anthropicModels)).toBe('claude-haiku-4-5-20251001')
    expect(pickProbeModelId('openai', openaiModels)).toBe('gpt-4o-mini')
  })

  it('rejects sk-ant-oat Claude OAuth tokens with clear guidance', async () => {
    await expect(
      dispatchSettingsMessage(
        bus,
        createRequest('provider.test', {
          providerId: 'anthropic',
          secret: 'sk-ant-oat01-exampletoken',
        }),
      ),
    ).rejects.toThrow(/console\.anthropic\.com\/settings\/keys/)
  })

  it('clears legacy oauth token when connecting a verified API key so key is not shadowed', async () => {
    await vault.set('openai', JSON.stringify({ accessToken: 'legacy-jwt' }), 'oauth')
    generateTextMock.mockResolvedValue({ text: 'connected' } as never)

    const connected = await dispatchSettingsMessage(
      bus,
      createRequest('provider.connect', {
        providerId: 'openai',
        secret: 'sk-live-real-key',
      }),
    )
    expect(connected.type).toBe('provider.connect')
    expect(await vault.get('openai', 'oauth')).toBeUndefined()
    expect(await vault.get('openai')).toEqual({
      providerId: 'openai',
      secret: 'sk-live-real-key',
      type: 'api',
    })
  })
})
