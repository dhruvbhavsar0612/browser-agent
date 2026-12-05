import {
  ActLeaseManager,
  ActLeaseRequiredError,
  CapabilityDeniedError,
  type BrowserBridge,
} from '@browser-agent/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserCoordinator } from './coordinator.js'

function createFakeBridge(): BrowserBridge {
  return {
    tabsList: vi.fn(async () => [
      { id: 1, windowId: 1, title: 'Docs', url: 'https://example.com', active: true },
    ]),
    tabsGet: vi.fn(async (id) => ({
      id,
      windowId: 1,
      title: 'Docs',
      url: 'https://example.com',
      active: true,
    })),
    tabsFocus: vi.fn(async (id) => ({
      id,
      windowId: 1,
      title: 'Docs',
      url: 'https://example.com',
      active: true,
    })),
    tabsOpen: vi.fn(async (url) => ({
      id: 2,
      windowId: 1,
      title: 'New',
      url,
      active: false,
    })),
    tabsClose: vi.fn(async () => ({ closed: true })),
    navigate: vi.fn(async (id, url) => ({
      id,
      windowId: 1,
      title: 'Nav',
      url,
      active: true,
    })),
    waitForLoad: vi.fn(async () => undefined),
    pageRead: vi.fn(async () => ({
      pageContent: 'button "Go" [ref_1]',
      viewport: { width: 1280, height: 720 },
      truncated: false,
    })),
    pageScreenshot: vi.fn(async () => ({
      mimeType: 'image/jpeg' as const,
      dataBase64: 'AAA',
      byteLength: 3,
    })),
    resolveRef: vi.fn(async () => ({ ok: true as const, x: 10, y: 20 })),
    click: vi.fn(async () => ({ x: 10, y: 20, refId: 'ref_1' })),
    type: vi.fn(async () => ({ typed: 'hi' })),
    scroll: vi.fn(async () => ({ direction: 'down' as const })),
    hover: vi.fn(async () => ({ x: 10, y: 20 })),
    select: vi.fn(async () => ({ selected: 'opt', refId: 'ref_1' })),
  }
}

describe('BrowserCoordinator', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', {
      tabs: { sendMessage: vi.fn(async () => undefined) },
      debugger: { detach: vi.fn((_t, cb) => cb?.()) },
    })
  })

  it('allows parallel read-only calls while physically rejecting write/focus/screenshot calls', async () => {
    const leases = new ActLeaseManager()
    const base = createFakeBridge()
    const coordinator = new BrowserCoordinator(base, leases)

    const reader1 = coordinator.createScopedBridge({
      actorId: 'reader-1',
      actorRole: 'reader',
      mode: 'readonly',
    })
    const reader2 = coordinator.createScopedBridge({
      actorId: 'reader-2',
      actorRole: 'reader',
      mode: 'readonly',
    })

    const [a, b] = await Promise.all([reader1.pageRead(1), reader2.pageRead(2)])
    expect(a.pageContent).toContain('ref_1')
    expect(b.pageContent).toContain('ref_1')

    expect(() => reader1.click(1, { refId: 'ref_1' })).toThrow(CapabilityDeniedError)
    expect(() => reader1.tabsFocus(1)).toThrow(CapabilityDeniedError)
    expect(() => reader1.navigate(1, 'https://evil.com')).toThrow(CapabilityDeniedError)
    expect(() => reader1.pageScreenshot(1)).toThrow(CapabilityDeniedError)
    expect(() => reader1.resolveRef(1, 'ref_1')).toThrow(CapabilityDeniedError)
    expect(base.click).not.toHaveBeenCalled()
  })

  it('requires valid fencingToken on actor bridge and rejects stale System-2 token after transfer', async () => {
    const leases = new ActLeaseManager()
    const base = createFakeBridge()
    const coordinator = new BrowserCoordinator(base, leases)

    const s2Lease = leases.acquire('browser', 's2-1', 'system2')
    const s2Bridge = coordinator.createScopedBridge({
      actorId: 's2-1',
      actorRole: 'system2',
      mode: 'actor',
      leaseScope: 'browser',
      leaseToken: s2Lease.fencingToken,
    })

    await expect(s2Bridge.click(1, { refId: 'ref_1' })).resolves.toEqual({
      x: 10,
      y: 20,
      refId: 'ref_1',
    })

    // Transfer lease to single actor subagent
    const actorLease = leases.transfer('browser', 's2-1', 'actor-1', 'actor')
    const actorBridge = coordinator.createScopedBridge({
      actorId: 'actor-1',
      actorRole: 'actor',
      mode: 'actor',
      leaseScope: 'browser',
      leaseToken: actorLease.fencingToken,
    })

    // Old System-2 bridge can NO LONGER click
    await expect(s2Bridge.click(1, { refId: 'ref_1' })).rejects.toBeInstanceOf(
      ActLeaseRequiredError,
    )
    // Designated actor bridge CAN click
    await expect(actorBridge.click(1, { refId: 'ref_1' })).resolves.toEqual({
      x: 10,
      y: 20,
      refId: 'ref_1',
    })
  })
})
