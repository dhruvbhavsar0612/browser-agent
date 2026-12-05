import {
  PORT_NAMES,
  createErrorResponse,
  createResponse,
  createStreamEnvelope,
  parseEnvelope,
  parseStreamEvent,
  type Envelope,
  type MessageType,
  type StreamEvent,
} from '@browser-agent/core'

export type MessageHandler = (
  message: Envelope,
  sender: chrome.runtime.MessageSender,
) => Promise<Envelope> | Envelope

export type PortHandler = (message: Envelope, port: chrome.runtime.Port) => Promise<void> | void

const KEEPALIVE_ALARM = 'browser-agent.keepalive'
const KEEPALIVE_PERIOD_MINUTES = 1
const KEEPALIVE_HEARTBEAT_MS = 20_000

let keepaliveRefs = 0
let keepaliveTimer: ReturnType<typeof setInterval> | undefined

/** Keep the MV3 service worker alive (>30s idle timer) while any run is active. */
export function startKeepalive(): void {
  keepaliveRefs += 1
  if (keepaliveRefs === 1) {
    if (typeof chrome !== 'undefined' && chrome.alarms?.create) {
      void chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: KEEPALIVE_PERIOD_MINUTES })
    }
    if (!keepaliveTimer) {
      keepaliveTimer = setInterval(() => {
        if (typeof chrome !== 'undefined' && chrome.runtime?.getPlatformInfo) {
          try {
            chrome.runtime.getPlatformInfo(() => undefined)
          } catch {
            // ignore in tests
          }
        }
      }, KEEPALIVE_HEARTBEAT_MS)
    }
  }
}

export function stopKeepalive(): void {
  if (keepaliveRefs === 0) return
  keepaliveRefs -= 1
  if (keepaliveRefs === 0) {
    if (typeof chrome !== 'undefined' && chrome.alarms?.clear) {
      void chrome.alarms.clear(KEEPALIVE_ALARM)
    }
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer)
      keepaliveTimer = undefined
    }
  }
}

export function isKeepaliveActive(): boolean {
  return keepaliveRefs > 0
}

/** Test/reset helper — not for production paths. */
export function resetKeepaliveForTests(): void {
  keepaliveRefs = 0
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer)
    keepaliveTimer = undefined
  }
}

export class MessageBus {
  private readonly handlers = new Map<string, MessageHandler>()
  private readonly portHandlers = new Map<string, PortHandler>()
  private readonly streamPorts = new Set<chrome.runtime.Port>()
  private readonly sessionPorts = new Map<string, Set<chrome.runtime.Port>>()
  private listening = false

  on(type: MessageType, handler: MessageHandler): this {
    this.handlers.set(type, handler)
    return this
  }

  onPort(type: MessageType, handler: PortHandler): this {
    this.portHandlers.set(type, handler)
    return this
  }

  subscribePort(sessionId: string, port: chrome.runtime.Port): void {
    const set = this.sessionPorts.get(sessionId) ?? new Set()
    set.add(port)
    this.sessionPorts.set(sessionId, set)
  }

  unsubscribePort(sessionId: string, port: chrome.runtime.Port): void {
    const set = this.sessionPorts.get(sessionId)
    if (!set) return
    set.delete(port)
    if (set.size === 0) this.sessionPorts.delete(sessionId)
  }

  private detachPort(port: chrome.runtime.Port): void {
    this.streamPorts.delete(port)
    for (const [sessionId, ports] of [...this.sessionPorts.entries()]) {
      ports.delete(port)
      if (ports.size === 0) this.sessionPorts.delete(sessionId)
    }
  }

  private safePost(port: chrome.runtime.Port, envelope: Envelope): boolean {
    try {
      port.postMessage(envelope)
      return true
    } catch {
      this.detachPort(port)
      return false
    }
  }

  async dispatch(raw: unknown, sender: chrome.runtime.MessageSender): Promise<Envelope> {
    const parsed = parseEnvelope(raw)
    const handler = this.handlers.get(parsed.type)
    if (!handler) {
      return createErrorResponse(parsed, `Unhandled message type: ${parsed.type}`)
    }
    return handler(parsed, sender)
  }

  /** Push a stream event to subscribed session ports, a specific port, or all stream ports. */
  pushStreamEvent(
    event: StreamEvent,
    opts?: { port?: chrome.runtime.Port; sessionId?: string; id?: string; seq?: number },
  ): void {
    const envelope = createStreamEnvelope(event, {
      id: opts?.id,
      seq: opts?.seq,
      sessionId: opts?.sessionId,
    })

    if (opts?.sessionId) {
      const subscribers = this.sessionPorts.get(opts.sessionId)
      const targets = new Set<chrome.runtime.Port>(subscribers ?? [])
      if (opts.port) targets.add(opts.port)
      if (targets.size > 0) {
        for (const port of targets) this.safePost(port, envelope)
        return
      }
      // Fallback: broadcast to all connected stream ports so UI never misses unsolicited events
      for (const port of [...this.streamPorts]) this.safePost(port, envelope)
      return
    }

    if (opts?.port) {
      this.safePost(opts.port, envelope)
      return
    }
    for (const port of [...this.streamPorts]) {
      this.safePost(port, envelope)
    }
  }

  /** Emit events in order on a single port; starts/stops keepalive around the run. */
  async emitStreamInOrder(
    port: chrome.runtime.Port,
    events: StreamEvent[],
    opts?: { id?: string; delayMs?: number },
  ): Promise<void> {
    startKeepalive()
    try {
      let seq = 0
      for (const event of events) {
        this.pushStreamEvent(event, { port, id: opts?.id, seq })
        seq += 1
        if (opts?.delayMs && opts.delayMs > 0) {
          await delay(opts.delayMs)
        }
      }
    } finally {
      stopKeepalive()
    }
  }

  listen(): void {
    if (this.listening) return
    this.listening = true

    chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      void this.dispatch(message, sender)
        .then(sendResponse)
        .catch((err: unknown) => {
          const id =
            message && typeof message === 'object' && 'id' in message && typeof message.id === 'string'
              ? message.id
              : crypto.randomUUID()
          sendResponse(createErrorResponse({ id }, err instanceof Error ? err.message : String(err)))
        })
      return true
    })

    chrome.runtime.onConnect.addListener((port) => {
      if (port.name !== PORT_NAMES.STREAM) return
      this.streamPorts.add(port)
      port.onDisconnect.addListener(() => {
        this.detachPort(port)
      })
      port.onMessage.addListener((raw) => {
        void this.handlePortMessage(raw, port)
      })
    })

    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === KEEPALIVE_ALARM) {
        // Intentional no-op: alarm wake keeps the SW alive during agent runs.
      }
    })
  }

  private async handlePortMessage(raw: unknown, port: chrome.runtime.Port): Promise<void> {
    let message: Envelope
    try {
      message = parseEnvelope(raw)
    } catch (err) {
      port.postMessage(
        createErrorResponse(
          { id: crypto.randomUUID() },
          err instanceof Error ? err.message : 'Invalid port message',
        ),
      )
      return
    }

    const handler = this.portHandlers.get(message.type)
    if (!handler) {
      // Allow stream.event payloads to be ignored if echoed; otherwise error.
      if (message.type === 'stream.event') {
        parseStreamEvent(message.payload)
        return
      }
      port.postMessage(createErrorResponse(message, `Unhandled port message type: ${message.type}`))
      return
    }

    try {
      await handler(message, port)
    } catch (err) {
      port.postMessage(
        createErrorResponse(message, err instanceof Error ? err.message : String(err)),
      )
    }
  }
}

export function createMessageBus(): MessageBus {
  return new MessageBus()
}

/** Demo stream used to prove ordered port delivery (not a real LLM run). */
export async function runDemoStream(bus: MessageBus, port: chrome.runtime.Port, request: Envelope): Promise<void> {
  const events: StreamEvent[] = [
    { kind: 'text-delta', text: 'Hello' },
    { kind: 'text-delta', text: ' from' },
    { kind: 'text-delta', text: ' the message bus.' },
    { kind: 'done' },
  ]
  await bus.emitStreamInOrder(port, events, { id: request.id, delayMs: 10 })
  port.postMessage(createResponse(request, 'stream.demo', { ok: true, events: events.length }))
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
