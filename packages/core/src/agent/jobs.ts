import { tool, type LanguageModel, type ModelMessage, type ToolSet } from 'ai'
import { z } from 'zod'
import type { S2TaskSnapshot, StreamEvent, SubagentSnapshot } from '../messaging/index.js'
import type { AgentRunStatus, SessionStore } from '../session/index.js'
import {
  ActLeaseConflictError,
  ActLeaseManager,
  ActLeaseRequiredError,
  CapabilityDeniedError,
  CapabilityGuard,
  ROLE_CAPABILITIES,
  type ToolCapability,
} from './lease.js'
import { runAgentLoop } from './loop.js'

const MAX_PARALLEL_READERS = 4
const MAX_SUMMARY_CHARS = 2_500

export interface TaskOutcome {
  taskId: string
  sessionId: string
  status: 'completed' | 'failed' | 'blocked' | 'cancelled'
  goal: string
  summary: string
  error?: string
  subagentSummaries?: Array<{
    subagentId: string
    role: 'reader' | 'actor'
    label: string
    status: SubagentSnapshot['status']
    summary?: string
  }>
  finishedAt: number
}

export interface RoleExecutionInput {
  sessionId: string
  runId: string
  parentRunId?: string
  role: 'system2' | 'reader' | 'actor'
  goal: string
  allowedCapabilities: ReadonlySet<ToolCapability>
  leaseScope: string
  /** Static token for actor subagents, or undefined for readers. */
  leaseToken?: number
  /** Dynamic token getter for System-2 whose token advances after actor handoffs. */
  getLeaseToken?: () => number | undefined
  signal: AbortSignal
  boundTabId?: number
}

export interface RoleExecutionEnvironment {
  model: LanguageModel
  modelRef?: string
  system?: string
  /** Capability-filtered browser + MCP tools already bound to scoped bridge & guard. */
  tools: ToolSet
  steps?: number
  providerOptions?: Parameters<typeof runAgentLoop>[0]['providerOptions']
  headers?: Record<string, string>
  formatError?: (error: unknown) => string
  prepareStep?: Parameters<typeof runAgentLoop>[0]['prepareStep']
  doomLoop?: Parameters<typeof runAgentLoop>[0]['doomLoop']
  cleanup?: () => Promise<void> | void
}

export interface AgentJobManagerOptions {
  leaseManager: ActLeaseManager
  guard: CapabilityGuard
  sessions?: SessionStore
  defaultLeaseScope?: string
  maxParallelReaders?: number
  resolveRoleEnv: (input: RoleExecutionInput) => Promise<RoleExecutionEnvironment>
  onTaskUpdate?: (sessionId: string, task: S2TaskSnapshot) => void
  onSubagentUpdate?: (sessionId: string, subagent: SubagentSnapshot) => void
  onHandback?: (outcome: TaskOutcome) => void
  onJobSettled?: (outcome: TaskOutcome) => void | Promise<void>
}

interface ActiveSubagent {
  snapshot: SubagentSnapshot
  controller: AbortController
  summary?: string
}

interface ActiveJob {
  snapshot: S2TaskSnapshot
  goal: string
  controller: AbortController
  leaseScope: string
  allowAct: boolean
  boundTabId?: number
  currentLeaseToken?: number
  steeringQueue: string[]
  subagents: Map<string, ActiveSubagent>
  activeReaders: number
  readerWaiters: Array<() => void>
  donePromise?: Promise<TaskOutcome>
}

function isTaskActive(status: S2TaskSnapshot['status']): boolean {
  return (
    status === 'queued' ||
    status === 'planning' ||
    status === 'running' ||
    status === 'waiting_permission' ||
    status === 'handing_back'
  )
}

function isSubagentActive(status: SubagentSnapshot['status']): boolean {
  return status === 'starting' || status === 'running' || status === 'waiting_permission'
}

function subagentToRunStatus(status: SubagentSnapshot['status']): AgentRunStatus {
  switch (status) {
    case 'starting':
      return 'queued'
    case 'running':
      return 'running'
    case 'waiting_permission':
      return 'blocked'
    case 'done':
      return 'completed'
    case 'error':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
  }
}

function truncateSummary(text: string | undefined, fallback: string): string {
  const clean = (text ?? '').trim()
  if (!clean) return fallback
  if (clean.length <= MAX_SUMMARY_CHARS) return clean
  return `${clean.slice(0, MAX_SUMMARY_CHARS - 1)}…`
}

function shortTitle(goal: string): string {
  const clean = goal.trim().replace(/\s+/g, ' ')
  return clean.length <= 72 ? clean : `${clean.slice(0, 71)}…`
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

function createChildAbortController(parentSignal: AbortSignal): {
  controller: AbortController
  dispose: () => void
} {
  const controller = new AbortController()
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason)
    return { controller, dispose: () => {} }
  }
  const onParentAbort = () => controller.abort(parentSignal.reason)
  parentSignal.addEventListener('abort', onParentAbort, { once: true })
  return {
    controller,
    dispose: () => parentSignal.removeEventListener('abort', onParentAbort),
  }
}

export class AgentJobManager {
  private readonly activeBySession = new Map<string, ActiveJob>()
  private readonly jobsById = new Map<string, ActiveJob>()
  private readonly recentBySession = new Map<string, S2TaskSnapshot>()
  private readonly defaultLeaseScope: string
  private readonly maxParallelReaders: number

  constructor(private readonly options: AgentJobManagerOptions) {
    this.defaultLeaseScope = options.defaultLeaseScope ?? 'browser'
    this.maxParallelReaders = Math.max(1, options.maxParallelReaders ?? MAX_PARALLEL_READERS)
  }

  getActiveJob(sessionId: string): S2TaskSnapshot | null {
    const job = this.activeBySession.get(sessionId)
    return job ? { ...job.snapshot } : null
  }

  getJob(taskId: string): S2TaskSnapshot | null {
    const job = this.jobsById.get(taskId)
    return job ? { ...job.snapshot } : null
  }

  listSubagents(sessionId: string): SubagentSnapshot[] {
    const job = this.activeBySession.get(sessionId)
    if (!job) return []
    return Array.from(job.subagents.values(), (entry) => ({ ...entry.snapshot }))
  }

  getLatestTask(sessionId: string): S2TaskSnapshot | null {
    return this.getActiveJob(sessionId) ?? this.recentBySession.get(sessionId) ?? null
  }

  listActiveJobs(): S2TaskSnapshot[] {
    return Array.from(this.activeBySession.values(), (job) => ({ ...job.snapshot }))
  }

  async waitForJob(taskId: string): Promise<TaskOutcome | null> {
    const job = this.jobsById.get(taskId)
    if (!job?.donePromise) return null
    return job.donePromise
  }

  /**
   * Dispatch a new System-2 background job for `sessionId`.
   * Returns immediately without blocking System-1 conversation.
   */
  async dispatchTask(input: {
    sessionId: string
    goal: string
    context?: string
    allowAct?: boolean
    tabId?: number
    leaseScope?: string
  }): Promise<
    | { dispatched: true; taskId: string; status: S2TaskSnapshot['status']; allowAct: boolean }
    | { dispatched: false; error: string; activeTaskId?: string }
  > {
    const existing = this.activeBySession.get(input.sessionId)
    if (existing && isTaskActive(existing.snapshot.status)) {
      return {
        dispatched: false,
        error: `A background task (${existing.snapshot.taskId}) is already active in this session. Use task_steer to update it or task_cancel to stop it first.`,
        activeTaskId: existing.snapshot.taskId,
      }
    }

    const taskId = `s2-${crypto.randomUUID().slice(0, 8)}`
    const leaseScope = input.leaseScope ?? this.defaultLeaseScope
    const wantAct = input.allowAct !== false
    const controller = new AbortController()

    let leaseToken: number | undefined
    if (wantAct) {
      try {
        const lease = this.options.leaseManager.acquire(leaseScope, taskId, 'system2', controller.signal)
        leaseToken = lease.fencingToken
      } catch (err) {
        if (err instanceof ActLeaseConflictError) {
          return {
            dispatched: false,
            error: `Cannot start acting background task right now: ${err.message}`,
          }
        }
        throw err
      }
    }

    const now = Date.now()
    const snapshot: S2TaskSnapshot = {
      taskId,
      sessionId: input.sessionId,
      status: 'running',
      title: shortTitle(input.goal),
      startedAt: now,
      updatedAt: now,
    }

    const job: ActiveJob = {
      snapshot,
      goal: input.goal,
      controller,
      leaseScope,
      allowAct: wantAct,
      boundTabId: input.tabId,
      currentLeaseToken: leaseToken,
      steeringQueue: [],
      subagents: new Map(),
      activeReaders: 0,
      readerWaiters: [],
    }

    this.activeBySession.set(input.sessionId, job)
    this.jobsById.set(taskId, job)
    this.recentBySession.set(input.sessionId, { ...snapshot })

    if (this.options.sessions) {
      await this.options.sessions.createRun({
        id: taskId,
        sessionId: input.sessionId,
        role: 'system2',
        status: 'running',
        goal: input.goal,
        fencingToken: leaseToken,
      })
    }

    this.emitTaskUpdate(job)

    // Launch asynchronously — System-1 returns immediately.
    job.donePromise = this.executeJob(job, input.context)
    return {
      dispatched: true,
      taskId,
      status: snapshot.status,
      allowAct: wantAct,
    }
  }

  steerJob(sessionId: string, instruction: string, taskId?: string): { ok: boolean; message: string } {
    const job = taskId ? this.jobsById.get(taskId) : this.activeBySession.get(sessionId)
    if (!job || job.snapshot.sessionId !== sessionId) {
      return { ok: false, message: 'No active background task found to steer.' }
    }
    if (!isTaskActive(job.snapshot.status)) {
      return { ok: false, message: `Task ${job.snapshot.taskId} is already ${job.snapshot.status}.` }
    }
    const trimmed = instruction.trim()
    if (!trimmed) return { ok: false, message: 'Steering instruction cannot be empty.' }
    job.steeringQueue.push(trimmed)
    job.snapshot.updatedAt = Date.now()
    this.emitTaskUpdate(job)
    return { ok: true, message: `Queued steering update for task ${job.snapshot.taskId}.` }
  }

  cancelSubagent(sessionId: string, subagentId: string): { ok: boolean; message: string } {
    const job = this.activeBySession.get(sessionId)
    if (!job) return { ok: false, message: 'No active background task in this session.' }
    const sub = job.subagents.get(subagentId)
    if (!sub) return { ok: false, message: `Subagent "${subagentId}" not found.` }
    sub.controller.abort('cancelled by user')
    sub.snapshot.status = 'cancelled'
    sub.snapshot.activeTool = undefined
    sub.snapshot.updatedAt = Date.now()
    this.emitSubagentUpdate(sessionId, sub.snapshot)
    return { ok: true, message: `Cancelled ${sub.snapshot.role} subagent "${subagentId}".` }
  }

  cancelJob(sessionId: string, taskId?: string): { ok: boolean; message: string } {
    const job = taskId ? this.jobsById.get(taskId) : this.activeBySession.get(sessionId)
    if (!job || job.snapshot.sessionId !== sessionId) {
      return { ok: false, message: 'No active background task to cancel.' }
    }
    job.controller.abort('cancelled by user')
    for (const sub of job.subagents.values()) {
      if (isSubagentActive(sub.snapshot.status)) {
        sub.controller.abort('parent task cancelled')
      }
    }
    return { ok: true, message: `Cancellation requested for task ${job.snapshot.taskId}.` }
  }

  cancelAll(): void {
    for (const job of this.activeBySession.values()) {
      job.controller.abort('runtime shutdown')
      for (const sub of job.subagents.values()) {
        sub.controller.abort('runtime shutdown')
      }
    }
  }

  /**
   * Control tools exposed exclusively to System-1 (Frontline LLM).
   * System-1 never holds an ActLease and cannot call webpage mutation tools.
   */
  createSystem1ControlTools(
    sessionId: string,
    opts?: { boundTabId?: number; allowActDefault?: boolean },
  ): ToolSet {
    return {
      task_dispatch: tool({
        description:
          'Dispatch a multi-step research or webpage-automation task to the background System-2 orchestrator. Returns immediately so you can keep talking to the user while System-2 works.',
        inputSchema: z.object({
          goal: z.string().min(1).describe('Clear description of what System-2 should accomplish.'),
          context: z
            .string()
            .optional()
            .describe('Relevant context from the conversation (URLs, constraints, user preferences).'),
          allowAct: z
            .boolean()
            .optional()
            .describe('Set false for purely read-only research tasks; defaults to true when actions are allowed.'),
          tabId: z.number().int().optional().describe('Optional target tab ID to focus work on.'),
        }),
        execute: async ({ goal, context, allowAct, tabId }) => {
          this.options.guard.assertAllowed({
            actorId: `s1-${sessionId}`,
            actorRole: 'system1',
            allowedCapabilities: ROLE_CAPABILITIES.system1,
            toolId: 'task_dispatch',
            capability: 'control',
          })
          return this.dispatchTask({
            sessionId,
            goal,
            context,
            allowAct: allowAct ?? opts?.allowActDefault ?? true,
            tabId: tabId ?? opts?.boundTabId,
          })
        },
      }),

      task_status: tool({
        description:
          'Inspect the live status of the background System-2 orchestrator task and its active Reader/Actor subagents.',
        inputSchema: z.object({
          taskId: z
            .string()
            .optional()
            .describe('Optional task ID; defaults to the active or latest task in this session.'),
        }),
        execute: async ({ taskId }) => {
          this.options.guard.assertAllowed({
            actorId: `s1-${sessionId}`,
            actorRole: 'system1',
            allowedCapabilities: ROLE_CAPABILITIES.system1,
            toolId: 'task_status',
            capability: 'control',
          })
          const task = taskId ? this.getJob(taskId) : this.getLatestTask(sessionId)
          if (!task || task.sessionId !== sessionId) {
            return { active: false, message: 'No background task has been dispatched in this session.' }
          }
          const subagents = this.listSubagents(sessionId)
          return {
            active: isTaskActive(task.status),
            task,
            subagents,
          }
        },
      }),

      task_steer: tool({
        description:
          'Send a mid-flight course correction or additional user requirement to the currently running System-2 background task.',
        inputSchema: z.object({
          instruction: z
            .string()
            .min(1)
            .describe('New constraint, clarification, or priority change for System-2.'),
          taskId: z.string().optional(),
        }),
        execute: async ({ instruction, taskId }) => {
          this.options.guard.assertAllowed({
            actorId: `s1-${sessionId}`,
            actorRole: 'system1',
            allowedCapabilities: ROLE_CAPABILITIES.system1,
            toolId: 'task_steer',
            capability: 'control',
          })
          return this.steerJob(sessionId, instruction, taskId)
        },
      }),

      task_cancel: tool({
        description:
          'Stop the active background System-2 task (or a specific subagent) immediately.',
        inputSchema: z.object({
          taskId: z.string().optional(),
          subagentId: z.string().optional().describe('If provided, cancels only this subagent.'),
        }),
        execute: async ({ taskId, subagentId }) => {
          this.options.guard.assertAllowed({
            actorId: `s1-${sessionId}`,
            actorRole: 'system1',
            allowedCapabilities: ROLE_CAPABILITIES.system1,
            toolId: 'task_cancel',
            capability: 'control',
          })
          if (subagentId) return this.cancelSubagent(sessionId, subagentId)
          return this.cancelJob(sessionId, taskId)
        },
      }),
    }
  }

  /**
   * Orchestration tools exposed exclusively to System-2.
   * Enforces deterministic parallel Readers and at-most-1 exclusive Actor via ActLease transfer.
   */
  private createSystem2OrchestrationTools(job: ActiveJob): ToolSet {
    return {
      subagent_spawn: tool({
        description:
          'Spawn read-only Reader subagents (may run in parallel) or at most ONE designated Actor subagent (atomically transfers exclusive webpage action lock until it finishes).',
        inputSchema: z.object({
          role: z
            .enum(['reader', 'actor'])
            .describe(
              '"reader" for strictly read-only inspection/research; "actor" for single exclusive webpage actions.',
            ),
          goal: z.string().min(1).optional().describe('Goal for a single subagent.'),
          context: z.string().optional().describe('Extra context or instructions for a single subagent.'),
          tabId: z.number().int().optional().describe('Optional tab ID to focus this subagent on.'),
          tasks: z
            .array(
              z.object({
                goal: z.string().min(1),
                context: z.string().optional(),
                tabId: z.number().int().optional(),
              }),
            )
            .optional()
            .describe('Optional batch of goals to run in parallel (ONLY permitted for role="reader").'),
        }),
        execute: async ({ role, goal, context, tabId, tasks }) => {
          this.options.guard.assertAllowed({
            actorId: job.snapshot.taskId,
            actorRole: 'system2',
            allowedCapabilities: job.allowAct
              ? ROLE_CAPABILITIES.system2
              : new Set<ToolCapability>(['read', 'control']),
            toolId: 'subagent_spawn',
            capability: 'control',
          })

          if (role === 'actor') {
            if (tasks && tasks.length > 1) {
              throw new ActLeaseConflictError(
                job.leaseScope,
                this.options.leaseManager.getLease(job.leaseScope) ?? {
                  scopeKey: job.leaseScope,
                  holderActorId: job.snapshot.taskId,
                  holderRole: 'system2',
                  fencingToken: job.currentLeaseToken ?? 0,
                  acquiredAt: Date.now(),
                },
              )
            }
            const single = tasks?.[0] ?? (goal ? { goal, context, tabId } : undefined)
            if (!single) {
              throw new Error('subagent_spawn requires either "goal" or a single item in "tasks".')
            }
            return this.runActorSubagent(job, single)
          }

          // role === 'reader'
          const batch = tasks && tasks.length > 0 ? tasks : goal ? [{ goal, context, tabId }] : []
          if (batch.length === 0) {
            throw new Error('subagent_spawn requires either "goal" or a non-empty "tasks" array.')
          }
          if (batch.length === 1) {
            return this.runReaderSubagent(job, batch[0]!)
          }
          const results = await Promise.all(batch.map((item) => this.runReaderSubagent(job, item)))
          return { role: 'reader', parallelCount: results.length, results }
        },
      }),
    }
  }

  private async acquireReaderSlot(job: ActiveJob): Promise<void> {
    if (job.activeReaders < this.maxParallelReaders) {
      job.activeReaders += 1
      return
    }
    await new Promise<void>((resolve) => {
      job.readerWaiters.push(resolve)
    })
    job.activeReaders += 1
  }

  private releaseReaderSlot(job: ActiveJob): void {
    job.activeReaders = Math.max(0, job.activeReaders - 1)
    const next = job.readerWaiters.shift()
    if (next) next()
  }

  private async runReaderSubagent(
    job: ActiveJob,
    spec: { goal: string; context?: string; tabId?: number },
  ): Promise<{
    subagentId: string
    role: 'reader'
    status: SubagentSnapshot['status']
    summary: string
    error?: string
  }> {
    const subagentId = `rdr-${crypto.randomUUID().slice(0, 8)}`
    const { controller, dispose } = createChildAbortController(job.controller.signal)
    const now = Date.now()
    const snapshot: SubagentSnapshot = {
      subagentId,
      taskId: job.snapshot.taskId,
      sessionId: job.snapshot.sessionId,
      role: 'reader',
      status: 'starting',
      label: shortTitle(spec.goal),
      tabId: spec.tabId ?? job.boundTabId,
      toolCount: 0,
      updatedAt: now,
    }
    const entry: ActiveSubagent = { snapshot, controller }
    job.subagents.set(subagentId, entry)
    this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)

    if (this.options.sessions) {
      await this.options.sessions.createRun({
        id: subagentId,
        sessionId: job.snapshot.sessionId,
        parentRunId: job.snapshot.taskId,
        role: 'reader',
        status: 'queued',
        goal: spec.goal,
      })
    }

    await this.acquireReaderSlot(job)
    let env: RoleExecutionEnvironment | undefined
    try {
      if (controller.signal.aborted) {
        snapshot.status = 'cancelled'
        snapshot.updatedAt = Date.now()
        this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
        await this.options.sessions?.updateRun(subagentId, {
          status: 'cancelled',
          completedAt: Date.now(),
        })
        return {
          subagentId,
          role: 'reader',
          status: 'cancelled',
          summary: 'Cancelled before start.',
        }
      }

      snapshot.status = 'running'
      snapshot.updatedAt = Date.now()
      this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
      await this.options.sessions?.updateRun(subagentId, { status: 'running' })

      env = await this.options.resolveRoleEnv({
        sessionId: job.snapshot.sessionId,
        runId: subagentId,
        parentRunId: job.snapshot.taskId,
        role: 'reader',
        goal: spec.goal,
        allowedCapabilities: ROLE_CAPABILITIES.reader,
        leaseScope: job.leaseScope,
        leaseToken: undefined,
        signal: controller.signal,
        boundTabId: spec.tabId ?? job.boundTabId,
      })

      const promptParts = [
        `Research goal: ${spec.goal}`,
        spec.context ? `Context:\n${spec.context}` : undefined,
        'Return a concise, factual summary of what you observed. You have strictly read-only access.',
      ].filter(Boolean)

      const loopResult = await runAgentLoop({
        model: env.model,
        messages: [{ role: 'user', content: promptParts.join('\n\n') }],
        system: env.system,
        tools: env.tools,
        steps: env.steps ?? 6,
        abortSignal: controller.signal,
        providerOptions: env.providerOptions,
        headers: env.headers,
        formatError: env.formatError,
        prepareStep: env.prepareStep,
        doomLoop: env.doomLoop,
        onEvent: (event) => this.handleSubagentStreamEvent(job.snapshot.sessionId, entry, event),
      })

      snapshot.activeTool = undefined
      if (controller.signal.aborted) {
        snapshot.status = 'cancelled'
        entry.summary = 'Cancelled.'
      } else if (loopResult.error) {
        snapshot.status = 'error'
        snapshot.error = formatError(loopResult.error)
        entry.summary = `Reader failed: ${snapshot.error}`
      } else {
        snapshot.status = 'done'
        entry.summary = truncateSummary(loopResult.text, 'Reader completed with no text output.')
      }

      snapshot.resultSummary = entry.summary
      snapshot.updatedAt = Date.now()
      this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
      await this.options.sessions?.updateRun(subagentId, {
        status: subagentToRunStatus(snapshot.status),
        summary: entry.summary,
        error: snapshot.error,
        modelRef: env.modelRef,
        completedAt: Date.now(),
      })

      return {
        subagentId,
        role: 'reader',
        status: snapshot.status,
        summary: entry.summary,
        ...(snapshot.error ? { error: snapshot.error } : {}),
      }
    } catch (err) {
      const msg = formatError(err)
      snapshot.activeTool = undefined
      snapshot.status = controller.signal.aborted ? 'cancelled' : 'error'
      snapshot.error = msg
      snapshot.resultSummary = msg
      snapshot.updatedAt = Date.now()
      entry.summary = msg
      this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
      await this.options.sessions?.updateRun(subagentId, {
        status: subagentToRunStatus(snapshot.status),
        error: msg,
        completedAt: Date.now(),
      })
      return { subagentId, role: 'reader', status: snapshot.status, summary: msg, error: msg }
    } finally {
      await env?.cleanup?.()
      this.releaseReaderSlot(job)
      dispose()
    }
  }

  private async runActorSubagent(
    job: ActiveJob,
    spec: { goal: string; context?: string; tabId?: number },
  ): Promise<{
    subagentId: string
    role: 'actor'
    status: SubagentSnapshot['status']
    summary: string
    error?: string
  }> {
    if (!job.allowAct) {
      throw new ActLeaseRequiredError(
        job.leaseScope,
        job.snapshot.taskId,
        'subagent_spawn(actor)',
        'System-2 job was dispatched in read-only mode (allowAct=false)',
      )
    }

    const subagentId = `act-${crypto.randomUUID().slice(0, 8)}`
    const { controller, dispose } = createChildAbortController(job.controller.signal)

    // Synchronous atomic transfer: fails immediately with ActLeaseConflictError if another
    // actor subagent is already holding the lease, and invalidates System-2's own token!
    const actorLease = this.options.leaseManager.transfer(
      job.leaseScope,
      job.snapshot.taskId,
      subagentId,
      'actor',
      controller.signal,
    )
    job.currentLeaseToken = undefined
    job.snapshot.updatedAt = Date.now()
    this.emitTaskUpdate(job)

    const now = Date.now()
    const snapshot: SubagentSnapshot = {
      subagentId,
      taskId: job.snapshot.taskId,
      sessionId: job.snapshot.sessionId,
      role: 'actor',
      status: 'running',
      label: shortTitle(spec.goal),
      tabId: spec.tabId ?? job.boundTabId,
      toolCount: 0,
      updatedAt: now,
    }
    const entry: ActiveSubagent = { snapshot, controller }
    job.subagents.set(subagentId, entry)
    this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)

    if (this.options.sessions) {
      await this.options.sessions.createRun({
        id: subagentId,
        sessionId: job.snapshot.sessionId,
        parentRunId: job.snapshot.taskId,
        role: 'actor',
        status: 'running',
        goal: spec.goal,
        fencingToken: actorLease.fencingToken,
      })
    }

    let env: RoleExecutionEnvironment | undefined
    try {
      env = await this.options.resolveRoleEnv({
        sessionId: job.snapshot.sessionId,
        runId: subagentId,
        parentRunId: job.snapshot.taskId,
        role: 'actor',
        goal: spec.goal,
        allowedCapabilities: ROLE_CAPABILITIES.actor,
        leaseScope: job.leaseScope,
        leaseToken: actorLease.fencingToken,
        signal: controller.signal,
        boundTabId: spec.tabId ?? job.boundTabId,
      })

      const promptParts = [
        `Action goal: ${spec.goal}`,
        spec.context ? `Context:\n${spec.context}` : undefined,
        'You hold the exclusive browser action lock. Execute the requested browser actions carefully and report the exact resulting page state.',
      ].filter(Boolean)

      const loopResult = await runAgentLoop({
        model: env.model,
        messages: [{ role: 'user', content: promptParts.join('\n\n') }],
        system: env.system,
        tools: env.tools,
        steps: env.steps ?? 10,
        abortSignal: controller.signal,
        providerOptions: env.providerOptions,
        headers: env.headers,
        formatError: env.formatError,
        prepareStep: env.prepareStep,
        doomLoop: env.doomLoop,
        onEvent: (event) => this.handleSubagentStreamEvent(job.snapshot.sessionId, entry, event),
      })

      snapshot.activeTool = undefined
      if (controller.signal.aborted) {
        snapshot.status = 'cancelled'
        entry.summary = 'Actor subagent cancelled.'
      } else if (loopResult.error) {
        snapshot.status = 'error'
        snapshot.error = formatError(loopResult.error)
        entry.summary = `Actor failed: ${snapshot.error}`
      } else {
        snapshot.status = 'done'
        entry.summary = truncateSummary(loopResult.text, 'Actor completed actions.')
      }

      snapshot.resultSummary = entry.summary
      snapshot.updatedAt = Date.now()
      this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
      await this.options.sessions?.updateRun(subagentId, {
        status: subagentToRunStatus(snapshot.status),
        summary: entry.summary,
        error: snapshot.error,
        modelRef: env.modelRef,
        completedAt: Date.now(),
      })

      return {
        subagentId,
        role: 'actor',
        status: snapshot.status,
        summary: entry.summary,
        ...(snapshot.error ? { error: snapshot.error } : {}),
      }
    } catch (err) {
      const msg = formatError(err)
      snapshot.activeTool = undefined
      snapshot.status = controller.signal.aborted ? 'cancelled' : 'error'
      snapshot.error = msg
      snapshot.resultSummary = msg
      snapshot.updatedAt = Date.now()
      entry.summary = msg
      this.emitSubagentUpdate(job.snapshot.sessionId, snapshot)
      await this.options.sessions?.updateRun(subagentId, {
        status: subagentToRunStatus(snapshot.status),
        error: msg,
        completedAt: Date.now(),
      })
      return { subagentId, role: 'actor', status: snapshot.status, summary: msg, error: msg }
    } finally {
      await env?.cleanup?.()
      const restored = this.options.leaseManager.returnToParent(
        job.leaseScope,
        subagentId,
        job.snapshot.taskId,
        job.controller.signal,
      )
      job.currentLeaseToken = restored?.fencingToken
      job.snapshot.updatedAt = Date.now()
      this.emitTaskUpdate(job)
      dispose()
    }
  }

  private async executeJob(job: ActiveJob, context?: string): Promise<TaskOutcome> {
    let env: RoleExecutionEnvironment | undefined
    let outcome: TaskOutcome
    try {
      const allowedCapabilities = job.allowAct
        ? ROLE_CAPABILITIES.system2
        : new Set<ToolCapability>(['read', 'control'])

      env = await this.options.resolveRoleEnv({
        sessionId: job.snapshot.sessionId,
        runId: job.snapshot.taskId,
        role: 'system2',
        goal: job.goal,
        allowedCapabilities,
        leaseScope: job.leaseScope,
        getLeaseToken: () => job.currentLeaseToken,
        signal: job.controller.signal,
        boundTabId: job.boundTabId,
      })

      if (env.modelRef) {
        job.snapshot.model = env.modelRef
        job.snapshot.updatedAt = Date.now()
        this.emitTaskUpdate(job)
      }

      const orchestrationTools = this.createSystem2OrchestrationTools(job)
      const combinedTools: ToolSet = { ...env.tools, ...orchestrationTools }

      const initialPrompt = [
        `Objective: ${job.goal}`,
        context ? `Context from conversation:\n${context}` : undefined,
        job.allowAct
          ? 'You are System-2 (Orchestrator). You may spawn parallel "reader" subagents for read-only inspection, act directly on webpages, or delegate webpage actions to at most ONE "actor" subagent at a time. When finished (or blocked), provide a concise final summary for System-1 to relay to the user.'
          : 'You are System-2 (Orchestrator) in read-only mode. You may read pages and spawn parallel "reader" subagents, but cannot mutate webpages. Provide a concise final summary for System-1 to relay to the user.',
      ]
        .filter(Boolean)
        .join('\n\n')

      const basePrepareStep = env.prepareStep
      const prepareStep: NonNullable<Parameters<typeof runAgentLoop>[0]['prepareStep']> = async (
        stepArgs,
      ) => {
        const baseResult = basePrepareStep ? await basePrepareStep(stepArgs) : undefined
        if (job.steeringQueue.length === 0) return baseResult ?? {}
        const notes = job.steeringQueue.splice(0, job.steeringQueue.length)
        const steeringMessage: ModelMessage = {
          role: 'user',
          content: `[Steering update from user/System-1]:\n${notes.map((n) => `- ${n}`).join('\n')}`,
        }
        const currentMessages =
          (baseResult && 'messages' in baseResult && baseResult.messages) || stepArgs.messages
        return {
          ...(baseResult ?? {}),
          messages: [...currentMessages, steeringMessage],
        }
      }

      const loopResult = await runAgentLoop({
        model: env.model,
        messages: [{ role: 'user', content: initialPrompt }],
        system: env.system,
        tools: combinedTools,
        steps: env.steps ?? 16,
        abortSignal: job.controller.signal,
        providerOptions: env.providerOptions,
        headers: env.headers,
        formatError: env.formatError,
        prepareStep,
        doomLoop: env.doomLoop,
        onEvent: (event) => this.handleJobStreamEvent(job, event),
      })

      const subagentSummaries = Array.from(job.subagents.values(), (entry) => ({
        subagentId: entry.snapshot.subagentId,
        role: entry.snapshot.role,
        label: entry.snapshot.label,
        status: entry.snapshot.status,
        summary: entry.summary,
      }))

      if (job.controller.signal.aborted) {
        outcome = {
          taskId: job.snapshot.taskId,
          sessionId: job.snapshot.sessionId,
          status: 'cancelled',
          goal: job.goal,
          summary: truncateSummary(loopResult.text, 'Background task was cancelled.'),
          subagentSummaries,
          finishedAt: Date.now(),
        }
      } else if (loopResult.error) {
        const errMsg = formatError(loopResult.error)
        const isBlocked =
          loopResult.error instanceof CapabilityDeniedError ||
          loopResult.error instanceof ActLeaseConflictError ||
          /rejected|denied/i.test(errMsg)
        outcome = {
          taskId: job.snapshot.taskId,
          sessionId: job.snapshot.sessionId,
          status: isBlocked ? 'blocked' : 'failed',
          goal: job.goal,
          summary: truncateSummary(loopResult.text, errMsg),
          error: errMsg,
          subagentSummaries,
          finishedAt: Date.now(),
        }
      } else {
        outcome = {
          taskId: job.snapshot.taskId,
          sessionId: job.snapshot.sessionId,
          status: 'completed',
          goal: job.goal,
          summary: truncateSummary(loopResult.text, 'Background task finished.'),
          subagentSummaries,
          finishedAt: Date.now(),
        }
      }
    } catch (err) {
      const errMsg = formatError(err)
      outcome = {
        taskId: job.snapshot.taskId,
        sessionId: job.snapshot.sessionId,
        status: job.controller.signal.aborted ? 'cancelled' : 'failed',
        goal: job.goal,
        summary: errMsg,
        error: errMsg,
        finishedAt: Date.now(),
      }
    } finally {
      // Abort any lingering subagents & release ActLease cleanly
      for (const sub of job.subagents.values()) {
        if (isSubagentActive(sub.snapshot.status)) {
          sub.controller.abort('parent task finished')
        }
      }
      this.options.leaseManager.release(job.leaseScope, job.snapshot.taskId)
      job.currentLeaseToken = undefined
      await env?.cleanup?.()
    }

    job.snapshot.status = outcome.status === 'blocked' ? 'failed' : outcome.status
    job.snapshot.summary = outcome.summary
    job.snapshot.updatedAt = outcome.finishedAt

    if (this.activeBySession.get(job.snapshot.sessionId) === job) {
      this.activeBySession.delete(job.snapshot.sessionId)
    }
    this.recentBySession.set(job.snapshot.sessionId, { ...job.snapshot })

    if (this.options.sessions) {
      await this.options.sessions.updateRun(job.snapshot.taskId, {
        status: outcome.status,
        summary: outcome.summary,
        error: outcome.error,
        modelRef: env?.modelRef,
        completedAt: outcome.finishedAt,
      })
    }

    this.emitTaskUpdate(job)
    this.options.onHandback?.(outcome)
    try {
      await this.options.onJobSettled?.(outcome)
    } catch (err) {
      console.error('[browser-agent] onJobSettled callback failed', err)
    }

    return outcome
  }

  private handleJobStreamEvent(job: ActiveJob, event: StreamEvent): void {
    if (event.kind === 'tool-call') {
      job.snapshot.summary = `Running ${event.toolName}…`
      job.snapshot.updatedAt = Date.now()
      this.emitTaskUpdate(job)
    } else if (event.kind === 'tool-result') {
      job.snapshot.updatedAt = Date.now()
      this.emitTaskUpdate(job)
    }
  }

  private handleSubagentStreamEvent(
    sessionId: string,
    entry: ActiveSubagent,
    event: StreamEvent,
  ): void {
    if (event.kind === 'tool-call') {
      entry.snapshot.activeTool = {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      }
      entry.snapshot.toolCount = (entry.snapshot.toolCount ?? 0) + 1
      entry.snapshot.updatedAt = Date.now()
      this.emitSubagentUpdate(sessionId, entry.snapshot)
    } else if (event.kind === 'tool-result') {
      entry.snapshot.activeTool = undefined
      entry.snapshot.updatedAt = Date.now()
      this.emitSubagentUpdate(sessionId, entry.snapshot)
    }
  }

  private emitTaskUpdate(job: ActiveJob): void {
    const snap = { ...job.snapshot }
    this.recentBySession.set(job.snapshot.sessionId, snap)
    this.options.onTaskUpdate?.(job.snapshot.sessionId, snap)
  }

  private emitSubagentUpdate(sessionId: string, snapshot: SubagentSnapshot): void {
    this.options.onSubagentUpdate?.(sessionId, { ...snapshot })
  }
}
