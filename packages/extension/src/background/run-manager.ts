import type { S2TaskSnapshot, SubagentSnapshot } from '@browser-agent/core'
import { detachAll } from './browser/debugger.js'
import { hideAllAgentIndicators } from './browser/indicator.js'

const RUNTIME_STATE_KEY = 'browser-agent.runtime-state'

export interface PersistedRuntimeState {
  activeTaskIds: string[]
  updatedAt: number
}

export interface TrackedSystem1Run {
  requestId: string
  messageId: string
  sessionId: string
  controller: AbortController
}

/**
 * Tracks live System-1 replies, System-2 tasks, and subagents in the MV3 service worker
 * decoupled from individual chrome.runtime.Port lifetimes, with session-storage persistence
 * for clean restart reconciliation.
 */
export class RunManager {
  private readonly system1Runs = new Map<string, TrackedSystem1Run>()
  private readonly tasks = new Map<string, S2TaskSnapshot>()
  private readonly subagents = new Map<string, SubagentSnapshot>()

  registerSystem1(run: TrackedSystem1Run): void {
    this.system1Runs.set(run.sessionId, run)
  }

  clearSystem1(sessionId: string, requestId?: string): void {
    const existing = this.system1Runs.get(sessionId)
    if (!existing) return
    if (requestId && existing.requestId !== requestId) return
    this.system1Runs.delete(sessionId)
  }

  getActiveSystem1(sessionId: string): TrackedSystem1Run | undefined {
    return this.system1Runs.get(sessionId)
  }

  abortSystem1(sessionId: string, requestId?: string): boolean {
    const existing = this.system1Runs.get(sessionId)
    if (!existing) return false
    if (requestId && existing.requestId !== requestId) return false
    existing.controller.abort()
    this.system1Runs.delete(sessionId)
    return true
  }

  upsertTask(task: S2TaskSnapshot): void {
    this.tasks.set(task.taskId, { ...task })
    void this.persistActiveIds()
  }

  upsertSubagent(subagent: SubagentSnapshot): void {
    this.subagents.set(subagent.subagentId, { ...subagent })
  }

  listTasks(sessionId: string): S2TaskSnapshot[] {
    return Array.from(this.tasks.values())
      .filter((t) => t.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  listSubagents(sessionId: string): SubagentSnapshot[] {
    return Array.from(this.subagents.values())
      .filter((s) => s.sessionId === sessionId)
      .sort((a, b) => a.updatedAt - b.updatedAt)
  }

  hasAnyActiveRun(): boolean {
    if (this.system1Runs.size > 0) return true
    for (const task of this.tasks.values()) {
      if (
        task.status === 'queued' ||
        task.status === 'planning' ||
        task.status === 'running' ||
        task.status === 'waiting_permission' ||
        task.status === 'handing_back'
      ) {
        return true
      }
    }
    return false
  }

  private async persistActiveIds(): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.session) return
    const activeTaskIds = Array.from(this.tasks.values())
      .filter(
        (t) =>
          t.status === 'queued' ||
          t.status === 'planning' ||
          t.status === 'running' ||
          t.status === 'waiting_permission',
      )
      .map((t) => t.taskId)
    try {
      await chrome.storage.session.set({
        [RUNTIME_STATE_KEY]: {
          activeTaskIds,
          updatedAt: Date.now(),
        } satisfies PersistedRuntimeState,
      })
    } catch {
      // ignore storage errors in tests or restricted contexts
    }
  }

  /**
   * Called once on MV3 service worker boot: cleans up any orphaned debugger sessions or
   * tab indicators left over from a prior service-worker suspension/crash.
   */
  async reconcileAfterRestart(): Promise<string[]> {
    if (typeof chrome === 'undefined' || !chrome.storage?.session) return []
    try {
      const result = await chrome.storage.session.get(RUNTIME_STATE_KEY)
      const prev = result[RUNTIME_STATE_KEY] as PersistedRuntimeState | undefined
      const interrupted = prev?.activeTaskIds ?? []
      if (interrupted.length > 0) {
        await Promise.all([detachAll(), hideAllAgentIndicators()])
        await chrome.storage.session.set({
          [RUNTIME_STATE_KEY]: { activeTaskIds: [], updatedAt: Date.now() },
        })
      }
      return interrupted
    } catch {
      return []
    }
  }

  async onSuspend(): Promise<void> {
    await this.persistActiveIds()
    await hideAllAgentIndicators()
  }

  resetForTests(): void {
    for (const run of this.system1Runs.values()) run.controller.abort()
    this.system1Runs.clear()
    this.tasks.clear()
    this.subagents.clear()
  }
}
