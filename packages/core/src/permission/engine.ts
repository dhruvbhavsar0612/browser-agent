import { evaluate, matchWildcard, type PermissionRuleEntry } from './evaluate.js'
import {
  PermissionDeniedError,
  PermissionNotFoundError,
  PermissionRejectedError,
} from './errors.js'

export type PermissionReply = 'once' | 'always' | 'reject'

export interface PermissionRequest {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata?: unknown
  runId?: string
  taskId?: string
  subagentId?: string
  actorRole?: string
  tabId?: number
  tabTitle?: string
  actionSummary?: string
}

export interface PermissionAskInput {
  id?: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata?: unknown
  /** Overrides the engine base ruleset for this call when provided. */
  ruleset?: PermissionRuleEntry[]
  /** Hard denials evaluated AFTER sessionApproved so "Always" can never bypass them. */
  hardRuleset?: PermissionRuleEntry[]
  /** Abort signal that cancels a pending ask cleanly instead of leaking the promise. */
  signal?: AbortSignal
  runId?: string
  taskId?: string
  subagentId?: string
  actorRole?: string
  tabId?: number
  tabTitle?: string
  actionSummary?: string
}

export interface PermissionReplyInput {
  id: string
  response: PermissionReply
}

export type PermissionAskHandler = (request: PermissionRequest) => void
export type PermissionResolvedHandler = (event: {
  requestId: string
  sessionID: string
  resolution: PermissionReply | 'cancelled'
}) => void

interface PendingEntry {
  info: PermissionRequest
  ruleset: PermissionRuleEntry[]
  hardRuleset: PermissionRuleEntry[]
  resolve: () => void
  reject: (error: Error) => void
  cleanupSignal?: () => void
}

export interface PermissionEngineOptions {
  ruleset?: PermissionRuleEntry[]
  hardRuleset?: PermissionRuleEntry[]
  onAsk?: PermissionAskHandler
  onResolved?: PermissionResolvedHandler
}

/**
 * Browser-safe permission engine: evaluate allow/deny/ask, defer asks until reply.
 * Session "Always" approvals are cached for the lifetime of this engine instance,
 * while hardRuleset denials always take final precedence.
 */
export class PermissionEngine {
  private readonly baseRuleset: PermissionRuleEntry[]
  private readonly baseHardRuleset: PermissionRuleEntry[]
  /** sessionID → rules added via reply("always") */
  private readonly approved = new Map<string, PermissionRuleEntry[]>()
  private readonly pending = new Map<string, PendingEntry>()
  private readonly sessionAskHandlers = new Map<string, Set<PermissionAskHandler>>()
  private readonly sessionResolvedHandlers = new Map<string, Set<PermissionResolvedHandler>>()
  private onAskHandler: PermissionAskHandler | undefined
  private onResolvedHandler: PermissionResolvedHandler | undefined

  constructor(options: PermissionEngineOptions = {}) {
    this.baseRuleset = options.ruleset ? [...options.ruleset] : []
    this.baseHardRuleset = options.hardRuleset ? [...options.hardRuleset] : []
    this.onAskHandler = options.onAsk
    this.onResolvedHandler = options.onResolved
  }

  /** Replace or clear the global ask callback (e.g. UI modal listener). */
  onAsk(handler: PermissionAskHandler | undefined): void {
    this.onAskHandler = handler
  }

  /** Replace or clear the global resolved callback. */
  onResolved(handler: PermissionResolvedHandler | undefined): void {
    this.onResolvedHandler = handler
  }

  /** Register a session-scoped ask listener without clobbering other sessions/runs. */
  addSessionListener(
    sessionID: string,
    handlers: {
      onAsk?: PermissionAskHandler
      onResolved?: PermissionResolvedHandler
    },
  ): () => void {
    if (handlers.onAsk) {
      const set = this.sessionAskHandlers.get(sessionID) ?? new Set()
      set.add(handlers.onAsk)
      this.sessionAskHandlers.set(sessionID, set)
    }
    if (handlers.onResolved) {
      const set = this.sessionResolvedHandlers.get(sessionID) ?? new Set()
      set.add(handlers.onResolved)
      this.sessionResolvedHandlers.set(sessionID, set)
    }
    return () => {
      if (handlers.onAsk) {
        const set = this.sessionAskHandlers.get(sessionID)
        set?.delete(handlers.onAsk)
        if (set?.size === 0) this.sessionAskHandlers.delete(sessionID)
      }
      if (handlers.onResolved) {
        const set = this.sessionResolvedHandlers.get(sessionID)
        set?.delete(handlers.onResolved)
        if (set?.size === 0) this.sessionResolvedHandlers.delete(sessionID)
      }
    }
  }

  getRuleset(): PermissionRuleEntry[] {
    return [...this.baseRuleset]
  }

  /** Session-approved allow rules from prior "Always" replies. */
  getApproved(sessionID: string): PermissionRuleEntry[] {
    return [...(this.approved.get(sessionID) ?? [])]
  }

  listPending(sessionID?: string): PermissionRequest[] {
    const all = Array.from(this.pending.values(), (entry) => ({ ...entry.info }))
    return sessionID ? all.filter((req) => req.sessionID === sessionID) : all
  }

  private emitAsk(info: PermissionRequest): void {
    const scoped = this.sessionAskHandlers.get(info.sessionID)
    if (scoped && scoped.size > 0) {
      for (const handler of scoped) handler(info)
      return
    }
    this.onAskHandler?.(info)
  }

  private emitResolved(
    requestId: string,
    sessionID: string,
    resolution: PermissionReply | 'cancelled',
  ): void {
    const event = { requestId, sessionID, resolution }
    const scoped = this.sessionResolvedHandlers.get(sessionID)
    if (scoped && scoped.size > 0) {
      for (const handler of scoped) handler(event)
    }
    this.onResolvedHandler?.(event)
  }

  /** Cancel and reject all pending asks belonging to a specific runId or sessionID. */
  cancelPending(filter: { runId?: string; sessionID?: string }): number {
    let count = 0
    for (const [id, entry] of [...this.pending.entries()]) {
      if (filter.runId && entry.info.runId !== filter.runId) continue
      if (filter.sessionID && entry.info.sessionID !== filter.sessionID) continue
      this.pending.delete(id)
      entry.cleanupSignal?.()
      entry.reject(new PermissionRejectedError('Permission request cancelled'))
      this.emitResolved(id, entry.info.sessionID, 'cancelled')
      count += 1
    }
    return count
  }

  /**
   * Evaluate permission for patterns. Resolves immediately on allow;
   * throws PermissionDeniedError on deny; otherwise waits for reply().
   */
  ask(input: PermissionAskInput): Promise<void> {
    const ruleset = input.ruleset ?? this.baseRuleset
    const hardRuleset = [...this.baseHardRuleset, ...(input.hardRuleset ?? [])]
    const sessionApproved = this.approved.get(input.sessionID) ?? []

    let needsAsk = false
    for (const pattern of input.patterns) {
      const rule = evaluate(input.permission, pattern, ruleset, sessionApproved, hardRuleset)
      if (rule.action === 'deny') {
        const relevant = [...ruleset, ...sessionApproved, ...hardRuleset].filter((r) =>
          matchWildcard(input.permission, r.permission),
        )
        return Promise.reject(new PermissionDeniedError(input.permission, input.patterns, relevant))
      }
      if (rule.action === 'allow') continue
      needsAsk = true
    }

    if (!needsAsk) return Promise.resolve()

    if (input.signal?.aborted) {
      return Promise.reject(new PermissionRejectedError('Permission request aborted'))
    }

    const id = input.id ?? crypto.randomUUID()
    const info: PermissionRequest = {
      id,
      sessionID: input.sessionID,
      permission: input.permission,
      patterns: [...input.patterns],
      metadata: input.metadata,
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.subagentId ? { subagentId: input.subagentId } : {}),
      ...(input.actorRole ? { actorRole: input.actorRole } : {}),
      ...(input.tabId != null ? { tabId: input.tabId } : {}),
      ...(input.tabTitle ? { tabTitle: input.tabTitle } : {}),
      ...(input.actionSummary ? { actionSummary: input.actionSummary } : {}),
    }

    return new Promise<void>((resolve, reject) => {
      let cleanupSignal: (() => void) | undefined
      if (input.signal) {
        const onAbort = () => {
          const entry = this.pending.get(id)
          if (!entry) return
          this.pending.delete(id)
          reject(new PermissionRejectedError('Permission request aborted'))
          this.emitResolved(id, info.sessionID, 'cancelled')
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        cleanupSignal = () => input.signal?.removeEventListener('abort', onAbort)
      }

      this.pending.set(id, { info, ruleset, hardRuleset, resolve, reject, cleanupSignal })
      this.emitAsk(info)
    })
  }

  reply(input: PermissionReplyInput): void {
    const existing = this.pending.get(input.id)
    if (!existing) throw new PermissionNotFoundError(input.id)

    this.pending.delete(input.id)
    existing.cleanupSignal?.()

    if (input.response === 'reject') {
      existing.reject(new PermissionRejectedError())
      this.emitResolved(input.id, existing.info.sessionID, 'reject')
      return
    }

    if (input.response === 'always') {
      const list = this.approved.get(existing.info.sessionID) ?? []
      for (const pattern of existing.info.patterns) {
        list.push({
          permission: existing.info.permission,
          pattern,
          action: 'allow',
        })
      }
      this.approved.set(existing.info.sessionID, list)

      // Auto-resolve other pending asks in this session that are now fully allowed
      const approved = list
      for (const [id, item] of [...this.pending.entries()]) {
        if (item.info.sessionID !== existing.info.sessionID) continue
        const ok = item.info.patterns.every(
          (pattern) =>
            evaluate(item.info.permission, pattern, item.ruleset, approved, item.hardRuleset)
              .action === 'allow',
        )
        if (!ok) continue
        this.pending.delete(id)
        item.cleanupSignal?.()
        item.resolve()
        this.emitResolved(id, item.info.sessionID, 'always')
      }
    }

    existing.resolve()
    this.emitResolved(input.id, existing.info.sessionID, input.response)
  }
}
