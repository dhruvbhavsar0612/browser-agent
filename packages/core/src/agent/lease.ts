export type ToolCapability = 'read' | 'act' | 'control'

export type ActorRole = 'system1' | 'system2' | 'reader' | 'actor'

/**
 * Deterministic capability ceiling per actor role.
 * Config or prompts can narrow these sets, never widen them.
 */
export const ROLE_CAPABILITIES: Record<ActorRole, ReadonlySet<ToolCapability>> = {
  system1: new Set<ToolCapability>(['read', 'control']),
  system2: new Set<ToolCapability>(['read', 'act', 'control']),
  reader: new Set<ToolCapability>(['read']),
  actor: new Set<ToolCapability>(['read', 'act']),
}

export function capabilitiesForRole(
  role: ActorRole,
  narrowTo?: Iterable<ToolCapability>,
): ReadonlySet<ToolCapability> {
  const ceiling = ROLE_CAPABILITIES[role]
  if (!narrowTo) return ceiling
  const narrowed = new Set<ToolCapability>()
  for (const cap of narrowTo) {
    if (ceiling.has(cap)) narrowed.add(cap)
  }
  return narrowed
}

export interface ActLease {
  scopeKey: string
  holderActorId: string
  holderRole: 'system2' | 'actor'
  fencingToken: number
  acquiredAt: number
  parentActorId?: string
}

export class CapabilityDeniedError extends Error {
  readonly actorId: string
  readonly actorRole: ActorRole
  readonly toolId: string
  readonly capability: ToolCapability

  constructor(actorId: string, actorRole: ActorRole, toolId: string, capability: ToolCapability) {
    super(
      `Capability denied: role "${actorRole}" (actor "${actorId}") cannot execute "${toolId}" (requires "${capability}" capability).`,
    )
    this.name = 'CapabilityDeniedError'
    this.actorId = actorId
    this.actorRole = actorRole
    this.toolId = toolId
    this.capability = capability
  }
}

export class ActLeaseConflictError extends Error {
  readonly scopeKey: string
  readonly currentHolder: ActLease

  constructor(scopeKey: string, currentHolder: ActLease) {
    super(
      `ActLease conflict on scope "${scopeKey}": already held by ${currentHolder.holderRole} "${currentHolder.holderActorId}" (token ${currentHolder.fencingToken}). Only one actor may act on a webpage at a time.`,
    )
    this.name = 'ActLeaseConflictError'
    this.scopeKey = scopeKey
    this.currentHolder = { ...currentHolder }
  }
}

export class ActLeaseRequiredError extends Error {
  readonly scopeKey: string
  readonly actorId: string
  readonly toolId: string

  constructor(scopeKey: string, actorId: string, toolId: string, reason?: string) {
    super(
      `ActLease required for "${toolId}" by actor "${actorId}" on scope "${scopeKey}"${reason ? `: ${reason}` : '.'}`,
    )
    this.name = 'ActLeaseRequiredError'
    this.scopeKey = scopeKey
    this.actorId = actorId
    this.toolId = toolId
  }
}

interface InternalLeaseEntry {
  lease: ActLease
  signal?: AbortSignal
  parentSignal?: AbortSignal
  cleanupAbort?: () => void
  cleanupParentAbort?: () => void
}

/**
 * Synchronous, single-actor exclusive write-lease coordinator with monotonic fencing tokens.
 * Guarantees at most one entity (either System-2 OR one designated Actor subagent) can mutate
 * webpage state within a scope at any instant.
 */
export class ActLeaseManager {
  private readonly leases = new Map<string, InternalLeaseEntry>()
  private readonly tokens = new Map<string, number>()

  private nextToken(scopeKey: string): number {
    const next = (this.tokens.get(scopeKey) ?? 0) + 1
    this.tokens.set(scopeKey, next)
    return next
  }

  private bindAbort(scopeKey: string, actorId: string, signal?: AbortSignal): (() => void) | undefined {
    if (!signal) return undefined
    const onAbort = () => {
      const current = this.leases.get(scopeKey)
      if (!current) return
      if (current.lease.holderActorId === actorId) {
        if (current.lease.parentActorId) {
          this.returnToParent(scopeKey, actorId, current.lease.parentActorId, current.parentSignal)
        } else {
          this.release(scopeKey, actorId)
        }
      } else if (current.lease.parentActorId === actorId) {
        // Parent aborted while child held the lease — release completely.
        this.release(scopeKey, actorId)
      }
    }
    if (signal.aborted) {
      onAbort()
      return undefined
    }
    signal.addEventListener('abort', onAbort, { once: true })
    return () => signal.removeEventListener('abort', onAbort)
  }

  acquire(
    scopeKey: string,
    actorId: string,
    role: ActorRole,
    signal?: AbortSignal,
  ): ActLease {
    if (role !== 'system2' && role !== 'actor') {
      throw new CapabilityDeniedError(actorId, role, 'act_lease.acquire', 'act')
    }
    if (signal?.aborted) {
      throw new ActLeaseRequiredError(scopeKey, actorId, 'act_lease.acquire', 'signal already aborted')
    }
    const existing = this.leases.get(scopeKey)
    if (existing) {
      throw new ActLeaseConflictError(scopeKey, existing.lease)
    }

    const lease: ActLease = {
      scopeKey,
      holderActorId: actorId,
      holderRole: role,
      fencingToken: this.nextToken(scopeKey),
      acquiredAt: Date.now(),
    }
    const cleanupAbort = this.bindAbort(scopeKey, actorId, signal)
    this.leases.set(scopeKey, { lease, signal, cleanupAbort })
    return { ...lease }
  }

  /**
   * Atomically transfers an active lease from System-2 to a single designated Actor subagent.
   * System-2's previous fencingToken is immediately invalidated so System-2 and the Actor
   * subagent can never both act simultaneously, nor can System-2 spawn a second Actor subagent.
   */
  transfer(
    scopeKey: string,
    fromActorId: string,
    toActorId: string,
    toRole: ActorRole,
    childSignal?: AbortSignal,
  ): ActLease {
    if (toRole !== 'actor') {
      throw new CapabilityDeniedError(toActorId, toRole, 'act_lease.transfer', 'act')
    }
    const existing = this.leases.get(scopeKey)
    if (!existing) {
      throw new ActLeaseRequiredError(scopeKey, fromActorId, 'act_lease.transfer', 'no active lease held by parent')
    }
    if (existing.lease.holderActorId !== fromActorId) {
      throw new ActLeaseConflictError(scopeKey, existing.lease)
    }
    if (childSignal?.aborted) {
      throw new ActLeaseRequiredError(scopeKey, toActorId, 'act_lease.transfer', 'child signal already aborted')
    }

    const parentSignal = existing.signal
    existing.cleanupAbort?.()
    existing.cleanupParentAbort?.()
    const nextLease: ActLease = {
      scopeKey,
      holderActorId: toActorId,
      holderRole: 'actor',
      fencingToken: this.nextToken(scopeKey),
      acquiredAt: Date.now(),
      parentActorId: fromActorId,
    }
    const cleanupAbort = this.bindAbort(scopeKey, toActorId, childSignal)
    const cleanupParentAbort = this.bindAbort(scopeKey, fromActorId, parentSignal)
    this.leases.set(scopeKey, {
      lease: nextLease,
      signal: childSignal,
      parentSignal,
      cleanupAbort,
      cleanupParentAbort,
    })
    return { ...nextLease }
  }

  /**
   * Returns a transferred lease from an Actor subagent back to System-2 with a fresh fencingToken.
   * If parentSignal is already aborted, releases the lease completely instead.
   */
  returnToParent(
    scopeKey: string,
    childActorId: string,
    parentActorId: string,
    parentSignal?: AbortSignal,
  ): ActLease | null {
    const existing = this.leases.get(scopeKey)
    if (!existing || existing.lease.holderActorId !== childActorId) {
      return this.getLease(scopeKey)
    }
    const effectiveParentSignal = parentSignal ?? existing.parentSignal
    existing.cleanupAbort?.()
    existing.cleanupParentAbort?.()

    if (effectiveParentSignal?.aborted) {
      this.leases.delete(scopeKey)
      return null
    }

    const restored: ActLease = {
      scopeKey,
      holderActorId: parentActorId,
      holderRole: 'system2',
      fencingToken: this.nextToken(scopeKey),
      acquiredAt: Date.now(),
    }
    const cleanupAbort = this.bindAbort(scopeKey, parentActorId, effectiveParentSignal)
    this.leases.set(scopeKey, { lease: restored, signal: effectiveParentSignal, cleanupAbort })
    return { ...restored }
  }

  release(scopeKey: string, actorId?: string): boolean {
    const existing = this.leases.get(scopeKey)
    if (!existing) return false
    if (actorId && existing.lease.holderActorId !== actorId && existing.lease.parentActorId !== actorId) {
      return false
    }
    existing.cleanupAbort?.()
    existing.cleanupParentAbort?.()
    this.leases.delete(scopeKey)
    return true
  }

  verify(scopeKey: string, actorId: string, fencingToken?: number): boolean {
    const existing = this.leases.get(scopeKey)
    if (!existing) return false
    if (existing.lease.holderActorId !== actorId) return false
    if (fencingToken !== undefined && existing.lease.fencingToken !== fencingToken) return false
    return true
  }

  getLease(scopeKey: string): ActLease | null {
    const existing = this.leases.get(scopeKey)
    return existing ? { ...existing.lease } : null
  }

  listLeases(): ActLease[] {
    return Array.from(this.leases.values(), (entry) => ({ ...entry.lease }))
  }
}

export interface CapabilityAssertionInput {
  actorId: string
  actorRole: ActorRole
  allowedCapabilities?: ReadonlySet<ToolCapability>
  toolId: string
  capability: ToolCapability
  leaseScope?: string
  leaseToken?: number
}

/**
 * Un-bypassable runtime execution gate evaluated before every tool execution.
 */
export class CapabilityGuard {
  constructor(private readonly leaseManager: ActLeaseManager) {}

  assertAllowed(input: CapabilityAssertionInput): void {
    const ceiling = ROLE_CAPABILITIES[input.actorRole]
    const allowed = input.allowedCapabilities
      ? capabilitiesForRole(input.actorRole, input.allowedCapabilities)
      : ceiling

    if (!allowed.has(input.capability)) {
      throw new CapabilityDeniedError(
        input.actorId,
        input.actorRole,
        input.toolId,
        input.capability,
      )
    }

    if (input.capability === 'act') {
      const scope = input.leaseScope ?? 'browser'
      if (!this.leaseManager.verify(scope, input.actorId, input.leaseToken)) {
        const holder = this.leaseManager.getLease(scope)
        const reason = holder
          ? `lease is currently held by ${holder.holderRole} "${holder.holderActorId}" (token ${holder.fencingToken})`
          : 'no active ActLease'
        throw new ActLeaseRequiredError(scope, input.actorId, input.toolId, reason)
      }
    }
  }
}
