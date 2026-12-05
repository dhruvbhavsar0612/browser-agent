import { describe, expect, it, vi } from 'vitest'
import {
  ActLeaseConflictError,
  ActLeaseManager,
  ActLeaseRequiredError,
  CapabilityDeniedError,
  CapabilityGuard,
  ROLE_CAPABILITIES,
  capabilitiesForRole,
} from './lease.js'
import {
  PermissionDeniedError,
  PermissionEngine,
  PermissionRejectedError,
  buildHardRuleset,
  fromConfig,
} from '../permission/index.js'
import { clickTool, filterToolsByCapability, listTools, toAiSdkTools } from '../tools/index.js'
import { classifyMcpTool } from '../mcp/ai-tools.js'

describe('ActLeaseManager & CapabilityGuard', () => {
  it('blocks reader and system1 roles from acquiring ActLease', () => {
    const leases = new ActLeaseManager()
    expect(() => leases.acquire('browser', 'r1', 'reader')).toThrow(CapabilityDeniedError)
    expect(() => leases.acquire('browser', 's1', 'system1')).toThrow(CapabilityDeniedError)
  })

  it('enforces single-actor lease with monotonic fencing tokens across System-2 -> Actor handoff', () => {
    const leases = new ActLeaseManager()
    const guard = new CapabilityGuard(leases)

    const s2Lease = leases.acquire('browser', 's2-job-1', 'system2')
    expect(s2Lease.fencingToken).toBe(1)

    // A second system2 or actor cannot acquire concurrently
    expect(() => leases.acquire('browser', 's2-job-2', 'system2')).toThrow(ActLeaseConflictError)
    expect(() => leases.acquire('browser', 'actor-1', 'actor')).toThrow(ActLeaseConflictError)

    // System-2 can act while holding token 1
    expect(() =>
      guard.assertAllowed({
        actorId: 's2-job-1',
        actorRole: 'system2',
        toolId: 'click',
        capability: 'act',
        leaseScope: 'browser',
        leaseToken: s2Lease.fencingToken,
      }),
    ).not.toThrow()

    // Atomic transfer to designated Actor subagent invalidates System-2's token
    const actorLease = leases.transfer('browser', 's2-job-1', 'actor-1', 'actor')
    expect(actorLease.fencingToken).toBe(2)

    // System-2 CANNOT act while actor-1 holds the lease
    expect(() =>
      guard.assertAllowed({
        actorId: 's2-job-1',
        actorRole: 'system2',
        toolId: 'click',
        capability: 'act',
        leaseScope: 'browser',
        leaseToken: s2Lease.fencingToken,
      }),
    ).toThrow(ActLeaseRequiredError)

    // System-2 CANNOT spawn a second actor subagent while actor-1 holds the lease
    expect(() => leases.transfer('browser', 's2-job-1', 'actor-2', 'actor')).toThrow(
      ActLeaseConflictError,
    )

    // Actor-1 CAN act with token 2
    expect(() =>
      guard.assertAllowed({
        actorId: 'actor-1',
        actorRole: 'actor',
        toolId: 'click',
        capability: 'act',
        leaseScope: 'browser',
        leaseToken: actorLease.fencingToken,
      }),
    ).not.toThrow()

    // Return lease back to System-2 with token 3; actor-1's token 2 is now stale
    const restored = leases.returnToParent('browser', 'actor-1', 's2-job-1')
    expect(restored?.fencingToken).toBe(3)
    expect(() =>
      guard.assertAllowed({
        actorId: 'actor-1',
        actorRole: 'actor',
        toolId: 'click',
        capability: 'act',
        leaseScope: 'browser',
        leaseToken: actorLease.fencingToken,
      }),
    ).toThrow(ActLeaseRequiredError)
  })

  it('auto-returns actor lease on child AbortSignal and releases on parent abort', () => {
    const leases = new ActLeaseManager()
    const parent = new AbortController()
    const child = new AbortController()

    leases.acquire('browser', 's2', 'system2', parent.signal)
    leases.transfer('browser', 's2', 'actor-1', 'actor', child.signal)
    expect(leases.getLease('browser')?.holderActorId).toBe('actor-1')

    child.abort()
    expect(leases.getLease('browser')?.holderActorId).toBe('s2')

    parent.abort()
    expect(leases.getLease('browser')).toBeNull()
  })

  it('deterministically blocks reader subagents at ToolSet filter AND execution guard even if act tool is injected', async () => {
    const leases = new ActLeaseManager()
    const guard = new CapabilityGuard(leases)

    // Layer 1: structural ToolSet exclusion
    const readerTools = filterToolsByCapability(listTools(), ROLE_CAPABILITIES.reader)
    expect(readerTools.map((t) => t.id).sort()).toEqual([
      'echo',
      'get_time',
      'page_grep',
      'page_read',
      'tabs_list',
    ])
    expect(readerTools.some((t) => t.capability !== 'read')).toBe(false)

    // Layer 2: even if clickTool is manually forced into a reader's ToolSet, execution fails before ask/execute
    const ask = vi.fn(async () => undefined)
    const injected = toAiSdkTools([clickTool], {
      sessionId: 's1',
      actorId: 'reader-1',
      actorRole: 'reader',
      allowedCapabilities: capabilitiesForRole('reader'),
      leaseScope: 'browser',
      guard,
      ask,
    })

    const click = injected.click as { execute: (args: unknown, opts: unknown) => Promise<unknown> }
    await expect(
      click.execute({ ref: 'ref_1' }, { toolCallId: 'c1', messages: [] }),
    ).rejects.toBeInstanceOf(CapabilityDeniedError)
    expect(ask).not.toHaveBeenCalled()
  })

  it('classifies MCP tools fail-closed to act unless explicitly readOnly and non-destructive', () => {
    expect(classifyMcpTool(undefined)).toBe('act')
    expect(classifyMcpTool({ readOnlyHint: true })).toBe('read')
    expect(classifyMcpTool({ readOnlyHint: true, destructiveHint: true })).toBe('act')
    expect(classifyMcpTool({ readOnlyHint: true, openWorldHint: true })).toBe('act')
    expect(classifyMcpTool({ readOnlyHint: true }, { enabled: true, forceAct: true })).toBe('act')
  })

  it('prevents prior Always approvals from bypassing hardRuleset denials and supports AbortSignal cancellation', async () => {
    const onAsk = vi.fn()
    const engine = new PermissionEngine({
      ruleset: fromConfig({ click: 'ask' }),
      onAsk,
    })

    // Approve click "always" on a normal page
    const first = engine.ask({
      sessionID: 'ses-1',
      permission: 'click',
      patterns: ['*'],
    })
    engine.reply({ id: onAsk.mock.calls[0]![0]!.id, response: 'always' })
    await first

    // Now test sensitive checkout URL + reader capability hardRuleset: MUST still deny!
    const hardRuleset = buildHardRuleset({ allowedCapabilities: ROLE_CAPABILITIES.reader })
    await expect(
      engine.ask({
        sessionID: 'ses-1',
        permission: 'click',
        patterns: ['https://shop.example/checkout'],
        hardRuleset,
      }),
    ).rejects.toBeInstanceOf(PermissionDeniedError)

    // AbortSignal cancels a pending ask cleanly
    const controller = new AbortController()
    const pending = engine.ask({
      sessionID: 'ses-2',
      permission: 'navigate',
      patterns: ['https://example.com'],
      signal: controller.signal,
    })
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(PermissionRejectedError)
    expect(engine.listPending('ses-2')).toHaveLength(0)
  })
})
