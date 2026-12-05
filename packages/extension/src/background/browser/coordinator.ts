import {
  ActLeaseManager,
  ActLeaseRequiredError,
  CapabilityDeniedError,
  type ActorRole,
  type BrowserBridge,
} from '@browser-agent/core'
import { detachForRun } from './debugger.js'
import { acquireAgentIndicator, releaseRunIndicators } from './indicator.js'

export interface ScopedBridgeOptions {
  actorId: string
  actorRole: ActorRole
  mode: 'readonly' | 'actor'
  leaseScope?: string
  leaseToken?: number
  getLeaseToken?: () => number | undefined
  signal?: AbortSignal
}

/**
 * Coordinates concurrent read-only subagent inspections against an exclusive,
 * serialized single-actor write/focus/CDP/clipboard path.
 */
export class BrowserCoordinator {
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly baseBridge: BrowserBridge,
    private readonly leaseManager: ActLeaseManager,
  ) {}

  /** Serialize mutating Chrome actions (CDP input, navigation, focus, OS clipboard). */
  async withActorLock<T>(
    actorId: string,
    scopeKey: string,
    leaseToken: number | undefined,
    toolId: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!this.leaseManager.verify(scopeKey, actorId, leaseToken)) {
      throw new ActLeaseRequiredError(scopeKey, actorId, toolId, 'caller does not hold valid ActLease')
    }
    if (signal?.aborted) {
      throw new Error(`Action "${toolId}" aborted before acquiring actor lock`)
    }

    const previous = this.writeQueue
    let releaseQueue!: () => void
    this.writeQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve
    })

    await previous
    try {
      // Re-verify after waiting in queue in case lease was revoked/transferred
      if (!this.leaseManager.verify(scopeKey, actorId, leaseToken)) {
        throw new ActLeaseRequiredError(scopeKey, actorId, toolId, 'ActLease expired while waiting')
      }
      if (signal?.aborted) {
        throw new Error(`Action "${toolId}" aborted`)
      }
      return await fn()
    } finally {
      releaseQueue()
    }
  }

  /**
   * Release only the debugger attachments and tab indicators owned by `runId`.
   * Safe to call when a fast System-1 reply or subagent finishes without disrupting other runs.
   */
  async cleanupRun(runId: string): Promise<void> {
    await Promise.all([detachForRun(runId), releaseRunIndicators(runId)])
  }

  /**
   * Issue a capability-scoped BrowserBridge handle.
   * - `readonly`: allows only `tabsList`, `tabsGet`, and `pageRead`; physically rejects all mutations/focus/CDP.
   * - `actor`: requires valid ActLease and serializes all mutating calls through `withActorLock`.
   */
  createScopedBridge(opts: ScopedBridgeOptions): BrowserBridge {
    const scope = opts.leaseScope ?? 'browser'

    const denyReadOnly = (toolId: string): never => {
      throw new CapabilityDeniedError(opts.actorId, opts.actorRole, toolId, 'act')
    }

    const runAct = <T>(toolId: string, tabId: number | undefined, fn: () => Promise<T>): Promise<T> => {
      if (opts.mode !== 'actor') {
        return Promise.reject(new CapabilityDeniedError(opts.actorId, opts.actorRole, toolId, 'act'))
      }
      const token = opts.getLeaseToken ? opts.getLeaseToken() : opts.leaseToken
      return this.withActorLock(opts.actorId, scope, token, toolId, opts.signal, async () => {
        if (tabId != null) {
          void acquireAgentIndicator(tabId, opts.actorId)
        }
        return fn()
      })
    }

    return {
      // Parallel read-only methods (zero focus or DOM mutation)
      tabsList: () => this.baseBridge.tabsList(),
      tabsGet: (tabId) => this.baseBridge.tabsGet(tabId),
      pageRead: (tabId, readOpts) => this.baseBridge.pageRead(tabId, readOpts),

      // Exclusive actor-only methods
      tabsFocus: (tabId) =>
        opts.mode === 'readonly'
          ? denyReadOnly('tabs_focus')
          : runAct('tabs_focus', tabId, () => this.baseBridge.tabsFocus(tabId)),
      tabsOpen: (url, openOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('tabs_open')
          : runAct('tabs_open', undefined, () => this.baseBridge.tabsOpen(url, openOpts)),
      tabsClose: (tabId) =>
        opts.mode === 'readonly'
          ? denyReadOnly('tabs_close')
          : runAct('tabs_close', undefined, () => this.baseBridge.tabsClose(tabId)),
      navigate: (tabId, url) =>
        opts.mode === 'readonly'
          ? denyReadOnly('navigate')
          : runAct('navigate', tabId, () => this.baseBridge.navigate(tabId, url)),
      waitForLoad: (tabId, timeoutMs) =>
        opts.mode === 'readonly'
          ? denyReadOnly('wait_for_load')
          : runAct('wait_for_load', tabId, () => this.baseBridge.waitForLoad(tabId, timeoutMs)),
      pageScreenshot: (tabId, shotOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('page_screenshot')
          : runAct('page_screenshot', tabId, () => this.baseBridge.pageScreenshot(tabId, shotOpts)),
      resolveRef: (tabId, ref) =>
        opts.mode === 'readonly'
          ? denyReadOnly('resolve_ref')
          : runAct('resolve_ref', tabId, () => this.baseBridge.resolveRef(tabId, ref)),
      click: (tabId, clickOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('click')
          : runAct('click', tabId, () => this.baseBridge.click(tabId, clickOpts)),
      type: (tabId, typeOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('type')
          : runAct('type', tabId, () => this.baseBridge.type(tabId, typeOpts)),
      scroll: (tabId, scrollOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('scroll')
          : runAct('scroll', tabId, () => this.baseBridge.scroll(tabId, scrollOpts)),
      hover: (tabId, hoverOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('hover')
          : runAct('hover', tabId, () => this.baseBridge.hover(tabId, hoverOpts)),
      select: (tabId, selectOpts) =>
        opts.mode === 'readonly'
          ? denyReadOnly('select')
          : runAct('select', tabId, () => this.baseBridge.select(tabId, selectOpts)),
    }
  }
}
