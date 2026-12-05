import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanguageModel, ModelMessage, TextStreamPart, ToolSet } from 'ai'
import { z } from 'zod'
import { MemorySessionStore } from '../session/index.js'
import { defineTool, toAiSdkTools } from '../tools/index.js'
import {
  ActLeaseConflictError,
  ActLeaseManager,
  CapabilityDeniedError,
  CapabilityGuard,
} from './lease.js'

type StreamTextCall = {
  model: { __role?: string }
  messages: ModelMessage[]
  tools?: ToolSet
  abortSignal?: AbortSignal
  prepareStep?: (args: { stepNumber: number; messages: ModelMessage[] }) => Promise<{
    messages?: ModelMessage[]
  }>
}

const streamTextMock = vi.fn()

vi.mock('ai', async (importOriginal) => {
  const mod = await importOriginal<typeof import('ai')>()
  return {
    ...mod,
    streamText: (opts: StreamTextCall) => streamTextMock(opts),
  }
})

import { AgentJobManager, type TaskOutcome } from './jobs.js'

function makeStream(parts: TextStreamPart<ToolSet>[]) {
  return {
    fullStream: (async function* () {
      for (const part of parts) {
        yield part
      }
    })(),
  }
}

const fakeReadTool = defineTool({
  id: 'fake_read',
  description: 'Read-only test tool',
  capability: 'read',
  parameters: z.object({ topic: z.string() }),
  permission: 'page.read',
  permissionPatterns: () => ['*'],
  execute: async ({ topic }) => ({ observed: `read:${topic}` }),
})

const fakeActTool = defineTool({
  id: 'fake_act',
  description: 'Mutating webpage test tool',
  capability: 'act',
  parameters: z.object({ action: z.string() }),
  permission: 'act.click',
  permissionPatterns: () => ['*'],
  execute: async ({ action }) => ({ acted: `act:${action}` }),
})

describe('AgentJobManager', () => {
  beforeEach(() => {
    streamTextMock.mockReset()
  })

  it('dispatches System-2 non-blockingly, persists runs, and triggers handback on completion', async () => {
    const leaseManager = new ActLeaseManager()
    const guard = new CapabilityGuard(leaseManager)
    const store = new MemorySessionStore()
    const session = await store.createSession({ agent: 'system1' })
    const settled: TaskOutcome[] = []

    let releaseS2!: () => void
    const s2Gate = new Promise<void>((resolve) => {
      releaseS2 = resolve
    })

    streamTextMock.mockImplementation(() => ({
      fullStream: (async function* () {
        await s2Gate
        yield { type: 'text-delta', id: 't1', text: 'Found 3 pricing tiers.' }
        yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
      })(),
    }))

    const manager = new AgentJobManager({
      leaseManager,
      guard,
      sessions: store,
      resolveRoleEnv: async (input) => ({
        model: { __role: input.role } as unknown as LanguageModel,
        modelRef: 'test/s2',
        tools: {},
      }),
      onJobSettled: (outcome) => {
        settled.push(outcome)
      },
    })

    const controlTools = manager.createSystem1ControlTools(session.id)
    const dispatchRes = await controlTools.task_dispatch!.execute!(
      { goal: 'Compare pricing tiers' },
      {} as never,
    )

    expect(dispatchRes).toMatchObject({ dispatched: true, status: 'running', allowAct: true })
    // System-2 is still running and holding the ActLease
    expect(settled).toHaveLength(0)
    expect(leaseManager.getLease('browser')?.holderRole).toBe('system2')

    // Second dispatch while active is deterministically rejected
    const second = await controlTools.task_dispatch!.execute!(
      { goal: 'Another job' },
      {} as never,
    )
    expect(second).toMatchObject({ dispatched: false })

    releaseS2()
    const outcome = await manager.waitForJob((dispatchRes as { taskId: string }).taskId)
    expect(outcome?.status).toBe('completed')
    expect(outcome?.summary).toBe('Found 3 pricing tiers.')
    expect(settled).toHaveLength(1)
    // Lease released cleanly after completion
    expect(leaseManager.getLease('browser')).toBeNull()

    const runs = await store.listRuns(session.id)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).toBe('completed')

    await store.deleteSession(session.id)
    expect(await store.listRuns(session.id)).toHaveLength(0)
  })

  it('runs parallel reader subagents while deterministically denying any write attempts', async () => {
    const leaseManager = new ActLeaseManager()
    const guard = new CapabilityGuard(leaseManager)
    const readerWriteErrors: unknown[] = []
    let concurrentReaders = 0
    let peakConcurrentReaders = 0

    streamTextMock.mockImplementation((opts: StreamTextCall) => {
      if (opts.model.__role === 'system2') {
        return {
          fullStream: (async function* () {
            const batchResult = await opts.tools!.subagent_spawn!.execute!(
              {
                role: 'reader',
                tasks: [
                  { goal: 'Inspect tab A' },
                  { goal: 'Inspect tab B' },
                  { goal: 'Inspect tab C' },
                ],
              },
              {} as never,
            )
            yield {
              type: 'text-delta',
              id: 's2',
              text: `Readers finished: ${(batchResult as { parallelCount: number }).parallelCount}`,
            }
            yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
          })(),
        }
      }

      // Reader subagent tries both a read tool and a smuggled act tool
      return {
        fullStream: (async function* () {
          concurrentReaders += 1
          peakConcurrentReaders = Math.max(peakConcurrentReaders, concurrentReaders)
          await new Promise((r) => setTimeout(r, 15))
          const readRes = await opts.tools!.fake_read!.execute!({ topic: 'pricing' }, {} as never)
          try {
            // Even if an act tool reference were smuggled in, CapabilityGuard blocks it
            await opts.tools!.smuggled_act!.execute!({ action: 'click' }, {} as never)
          } catch (err) {
            readerWriteErrors.push(err)
          }
          concurrentReaders -= 1
          yield { type: 'text-delta', id: 'r1', text: JSON.stringify(readRes) }
          yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
        })(),
      }
    })

    const manager = new AgentJobManager({
      leaseManager,
      guard,
      resolveRoleEnv: async (input) => {
        const tools = toAiSdkTools([fakeReadTool], {
          sessionId: input.sessionId,
          actorId: input.runId,
          actorRole: input.role,
          allowedCapabilities: input.allowedCapabilities,
          leaseScope: input.leaseScope,
          leaseToken: input.leaseToken,
          getLeaseToken: input.getLeaseToken,
          guard,
          ask: async () => {},
        })
        if (input.role === 'reader') {
          const smuggled = toAiSdkTools([fakeActTool], {
            sessionId: input.sessionId,
            actorId: input.runId,
            actorRole: 'reader',
            allowedCapabilities: input.allowedCapabilities,
            leaseScope: input.leaseScope,
            guard,
            ask: async () => {},
          })
          tools.smuggled_act = smuggled.fake_act!
        }
        return {
          model: { __role: input.role } as unknown as LanguageModel,
          tools,
        }
      },
    })

    const dispatch = await manager.dispatchTask({
      sessionId: 'sess-readers',
      goal: 'Read three tabs in parallel',
    })
    expect(dispatch.dispatched).toBe(true)
    const outcome = await manager.waitForJob((dispatch as { taskId: string }).taskId)
    expect(outcome?.status).toBe('completed')
    expect(outcome?.summary).toBe('Readers finished: 3')
    expect(peakConcurrentReaders).toBeGreaterThanOrEqual(2)
    expect(readerWriteErrors).toHaveLength(3)
    for (const err of readerWriteErrors) {
      expect(err).toBeInstanceOf(CapabilityDeniedError)
    }
  })

  it('transfers ActLease atomically to at most 1 actor, blocks a 2nd concurrent actor, and restores token to System-2', async () => {
    const leaseManager = new ActLeaseManager()
    const guard = new CapabilityGuard(leaseManager)
    let secondActorError: unknown
    let s2ActWhileActorRunningError: unknown
    let s2ActAfterActorReturned: unknown

    streamTextMock.mockImplementation((opts: StreamTextCall) => {
      if (opts.model.__role === 'system2') {
        return {
          fullStream: (async function* () {
            const firstActorPromise = opts.tools!.subagent_spawn!.execute!(
              { role: 'actor', goal: 'Submit checkout form' },
              {} as never,
            )

            // Wait a microtask for transfer() to run synchronously
            await Promise.resolve()

            // Attempting to spawn a 2nd concurrent Actor must deterministically fail
            try {
              await opts.tools!.subagent_spawn!.execute!(
                { role: 'actor', goal: 'Second concurrent actor' },
                {} as never,
              )
            } catch (err) {
              secondActorError = err
            }

            // System-2 itself trying to act while Actor holds the lease must fail
            try {
              await opts.tools!.fake_act!.execute!({ action: 's2-sneaky-click' }, {} as never)
            } catch (err) {
              s2ActWhileActorRunningError = err
            }

            await firstActorPromise

            // Once Actor returns lease with fresh fencingToken, System-2 can act again!
            s2ActAfterActorReturned = await opts.tools!.fake_act!.execute!(
              { action: 's2-followup-click' },
              {} as never,
            )

            yield { type: 'text-delta', id: 's2', text: 'Actor and follow-up succeeded.' }
            yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
          })(),
        }
      }

      // Actor subagent
      return {
        fullStream: (async function* () {
          await new Promise((r) => setTimeout(r, 20))
          const acted = await opts.tools!.fake_act!.execute!({ action: 'submit' }, {} as never)
          yield { type: 'text-delta', id: 'a1', text: JSON.stringify(acted) }
          yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
        })(),
      }
    })

    const manager = new AgentJobManager({
      leaseManager,
      guard,
      resolveRoleEnv: async (input) => ({
        model: { __role: input.role } as unknown as LanguageModel,
        tools: toAiSdkTools([fakeReadTool, fakeActTool], {
          sessionId: input.sessionId,
          actorId: input.runId,
          actorRole: input.role,
          allowedCapabilities: input.allowedCapabilities,
          leaseScope: input.leaseScope,
          leaseToken: input.leaseToken,
          getLeaseToken: input.getLeaseToken,
          guard,
          ask: async () => {},
        }),
      }),
    })

    const dispatch = await manager.dispatchTask({
      sessionId: 'sess-actor',
      goal: 'Delegate form submission to Actor',
    })
    const outcome = await manager.waitForJob((dispatch as { taskId: string }).taskId)
    expect(outcome?.status).toBe('completed')
    expect(secondActorError).toBeInstanceOf(ActLeaseConflictError)
    expect(s2ActWhileActorRunningError).toBeDefined()
    expect(s2ActAfterActorReturned).toEqual({ acted: 'act:s2-followup-click' })
    expect(leaseManager.getLease('browser')).toBeNull()
  })

  it('injects task_steer updates into System-2 prepareStep and supports task_cancel', async () => {
    const leaseManager = new ActLeaseManager()
    const guard = new CapabilityGuard(leaseManager)
    let injectedMessages: ModelMessage[] | undefined

    streamTextMock.mockImplementation((opts: StreamTextCall) => ({
      fullStream: (async function* () {
        await new Promise((r) => setTimeout(r, 15))
        if (opts.prepareStep) {
          const prepared = await opts.prepareStep({ stepNumber: 1, messages: opts.messages })
          injectedMessages = prepared.messages
        }
        yield { type: 'text-delta', id: 's2', text: 'Steered cleanly.' }
        yield { type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: {} as never }
      })(),
    }))

    const manager = new AgentJobManager({
      leaseManager,
      guard,
      resolveRoleEnv: async (input) => ({
        model: { __role: input.role } as unknown as LanguageModel,
        tools: {},
      }),
    })

    const dispatch = await manager.dispatchTask({
      sessionId: 'sess-steer',
      goal: 'Search docs',
    })
    const steerRes = manager.steerJob('sess-steer', 'Focus only on MV3 service workers')
    expect(steerRes.ok).toBe(true)

    const outcome = await manager.waitForJob((dispatch as { taskId: string }).taskId)
    expect(outcome?.status).toBe('completed')
    expect(injectedMessages?.at(-1)?.content).toContain('Focus only on MV3 service workers')
  })

  it('cancels a running job cleanly and delivers a cancelled handback', async () => {
    const leaseManager = new ActLeaseManager()
    const guard = new CapabilityGuard(leaseManager)
    const outcomes: TaskOutcome[] = []

    streamTextMock.mockImplementation((opts: StreamTextCall) => ({
      fullStream: (async function* () {
        await new Promise<void>((resolve) => {
          if (opts.abortSignal?.aborted) resolve()
          else opts.abortSignal?.addEventListener('abort', () => resolve(), { once: true })
        })
        yield { type: 'abort' }
      })(),
    }))

    const manager = new AgentJobManager({
      leaseManager,
      guard,
      resolveRoleEnv: async (input) => ({
        model: { __role: input.role } as unknown as LanguageModel,
        tools: {},
      }),
      onJobSettled: (o) => {
        outcomes.push(o)
      },
    })

    const dispatch = await manager.dispatchTask({
      sessionId: 'sess-cancel',
      goal: 'Long running task',
    })
    const cancelRes = manager.cancelJob('sess-cancel')
    expect(cancelRes.ok).toBe(true)

    const outcome = await manager.waitForJob((dispatch as { taskId: string }).taskId)
    expect(outcome?.status).toBe('cancelled')
    expect(outcomes).toHaveLength(1)
    expect(leaseManager.getLease('browser')).toBeNull()
  })
})
