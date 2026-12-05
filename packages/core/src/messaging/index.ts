import { z } from 'zod'

/** Named chrome.runtime.Port channels */
export const PortName = z.enum(['browser-agent.stream'])
export type PortName = z.infer<typeof PortName>

export const PORT_NAMES = {
  STREAM: 'browser-agent.stream',
} as const satisfies Record<string, PortName>

export const MessageType = z.enum([
  'ping',
  'pong',
  'config.get',
  'config.set',
  'session.list',
  'session.get',
  'session.create',
  'session.update',
  'session.delete',
  'chat-backup.export',
  'chat-backup.import',
  'drive-backup.connect',
  'drive-backup.save',
  'drive-backup.restore',
  'drive-backup.disconnect',
  'vault.set',
  'vault.list',
  'vault.delete',
  'vault.clear',
  'oauth.connect',
  'oauth.complete',
  'oauth.disconnect',
  'models.list',
  'models.discover',
  'provider.test',
  'provider.connect',
  'model.test',
  'mcp.server.list',
  'mcp.server.create',
  'mcp.server.update',
  'mcp.server.delete',
  'mcp.server.test',
  'mcp.server.discover',
  'mcp.credential.set',
  'mcp.credential.delete',
  'mcp.oauth.connect',
  'mcp.oauth.complete',
  'mcp.oauth.disconnect',
  'mcp.resources.list',
  'mcp.resources.read',
  'mcp.marketplace.search',
  'mcp.marketplace.import',
  'mcp.github.test',
  'mcp.github.connect',
  'mcp.github.oauth.start',
  'mcp.github.oauth.poll',
  'mcp.github.oauth.cancel',
  'agent.prompt',
  'agent.stop',
  'orchestrator.stop',
  'session.subscribe',
  'session.unsubscribe',
  'permission.reply',
  'permission.list',
  'stream.event',
  /** Triggers a short fake stream over the stream port (infra demo only) */
  'stream.demo',
  'error',
])
export type MessageType = z.infer<typeof MessageType>

export const Envelope = z.object({
  id: z.string().min(1),
  type: MessageType,
  payload: z.unknown().optional(),
  /** Monotonic sequence for ordered stream.event delivery */
  seq: z.number().int().nonnegative().optional(),
  /** Optional session routing id for multiplexed background streams */
  sessionId: z.string().optional(),
})
export type Envelope = z.infer<typeof Envelope>

export type AssistantTextSegment = {
  id: string
  type: 'text'
  content: string
  status: 'streaming' | 'complete'
}

export type AssistantReasoningSegment = {
  id: string
  type: 'reasoning'
  content: string
  status: 'streaming' | 'complete'
}

export type AssistantToolSegment = {
  id: string
  type: 'tool'
  toolCallId: string
  toolName: string
  args?: unknown
  result?: unknown
  status: 'pending' | 'done' | 'error'
}

/** Ordered display unit shared by live streams and transcript reconstruction. */
export type AssistantMessageSegment =
  AssistantTextSegment | AssistantReasoningSegment | AssistantToolSegment

export const S2TaskSnapshot = z.object({
  taskId: z.string(),
  sessionId: z.string(),
  status: z.enum([
    'queued',
    'planning',
    'running',
    'waiting_permission',
    'handing_back',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
  ]),
  title: z.string(),
  summary: z.string().optional(),
  model: z.string().optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
})
export type S2TaskSnapshot = z.infer<typeof S2TaskSnapshot>

export const SubagentSnapshot = z.object({
  subagentId: z.string(),
  taskId: z.string(),
  sessionId: z.string(),
  role: z.enum(['reader', 'actor']),
  status: z.enum(['starting', 'running', 'waiting_permission', 'done', 'error', 'cancelled']),
  label: z.string(),
  tabId: z.number().int().optional(),
  tabTitle: z.string().optional(),
  tabUrl: z.string().optional(),
  activeTool: z
    .object({
      toolCallId: z.string(),
      toolName: z.string(),
      args: z.unknown().optional(),
    })
    .optional(),
  toolCount: z.number().int().nonnegative().optional(),
  resultSummary: z.string().optional(),
  error: z.string().optional(),
  updatedAt: z.number(),
})
export type SubagentSnapshot = z.infer<typeof SubagentSnapshot>

export const PermissionAskEvent = z.object({
  kind: z.literal('permission-ask'),
  requestId: z.string(),
  permission: z.string(),
  patterns: z.array(z.string()),
  metadata: z.unknown().optional(),
  sessionId: z.string().optional(),
  taskId: z.string().optional(),
  subagentId: z.string().optional(),
  actorRole: z.string().optional(),
  tabId: z.number().int().optional(),
  tabTitle: z.string().optional(),
  actionSummary: z.string().optional(),
})
export type PermissionAskEvent = z.infer<typeof PermissionAskEvent>

export const StreamEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('assistant-turn-start'),
    sessionId: z.string(),
    messageId: z.string(),
    requestId: z.string().optional(),
    source: z.enum(['system1', 'system1-handback']),
    taskId: z.string().optional(),
    triggeredBy: z.enum(['user', 'system2-completion', 'system2-error', 'system2-question']),
  }),
  z.object({
    kind: z.literal('segment-start'),
    segmentId: z.string().min(1),
    segmentType: z.enum(['text', 'reasoning']),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('segment-end'),
    segmentId: z.string().min(1),
    segmentType: z.enum(['text', 'reasoning']),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('step-start'),
    stepId: z.string().min(1),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('step-end'),
    stepId: z.string().min(1),
    finishReason: z.string().optional(),
    messageId: z.string().optional(),
  }),
  // segmentId remains optional so in-flight events from an older background
  // worker can still be consumed after an extension update.
  z.object({
    kind: z.literal('text-delta'),
    text: z.string(),
    segmentId: z.string().optional(),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('reasoning-delta'),
    text: z.string(),
    segmentId: z.string().optional(),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('tool-call'),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.unknown(),
    segmentId: z.string().optional(),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('tool-result'),
    toolCallId: z.string(),
    result: z.unknown(),
    segmentId: z.string().optional(),
    isError: z.boolean().optional(),
    messageId: z.string().optional(),
  }),
  PermissionAskEvent,
  z.object({
    kind: z.literal('permission-resolved'),
    requestId: z.string(),
    sessionId: z.string().optional(),
    resolution: z.enum(['once', 'always', 'reject', 'cancelled']),
  }),
  z.object({
    kind: z.literal('s2-task-update'),
    task: S2TaskSnapshot,
  }),
  z.object({
    kind: z.literal('subagent-update'),
    subagent: SubagentSnapshot,
  }),
  z.object({
    kind: z.literal('handback'),
    sessionId: z.string(),
    taskId: z.string(),
    status: z.enum(['completed', 'failed', 'cancelled', 'needs_input']),
    summary: z.string(),
    durationMs: z.number().int().nonnegative().optional(),
    messageId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('runtime-snapshot'),
    sessionId: z.string(),
    activeSystem1RequestId: z.string().nullable(),
    activeSystem1MessageId: z.string().nullable(),
    tasks: z.array(S2TaskSnapshot),
    subagents: z.array(SubagentSnapshot),
    pendingPermissions: z.array(PermissionAskEvent),
  }),
  z.object({
    kind: z.literal('compaction'),
    status: z.enum(['started', 'completed', 'failed', 'retrying']),
    message: z.string(),
    epoch: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal('error'), message: z.string(), messageId: z.string().optional() }),
  z.object({ kind: z.literal('done'), messageId: z.string().optional() }),
])
export type StreamEvent = z.infer<typeof StreamEvent>

export function createEnvelope(type: MessageType, payload?: unknown, id?: string): Envelope {
  return { id: id ?? crypto.randomUUID(), type, payload }
}

/** Alias for outbound request envelopes (new correlation id). */
export function createRequest(type: MessageType, payload?: unknown): Envelope {
  return createEnvelope(type, payload)
}

/** Response that reuses the request's correlation id. */
export function createResponse(
  request: Pick<Envelope, 'id'>,
  type: MessageType,
  payload?: unknown,
): Envelope {
  return createEnvelope(type, payload, request.id)
}

export function createErrorResponse(request: Pick<Envelope, 'id'>, message: string): Envelope {
  return createResponse(request, 'error', { message })
}

export function createStreamEnvelope(
  event: StreamEvent,
  opts?: { id?: string; seq?: number; sessionId?: string },
): Envelope {
  const envelope = createEnvelope('stream.event', event, opts?.id)
  if (opts?.seq !== undefined) {
    envelope.seq = opts.seq
  }
  if (opts?.sessionId) {
    envelope.sessionId = opts.sessionId
  }
  return envelope
}

export function parseEnvelope(data: unknown): Envelope {
  return Envelope.parse(data)
}

export function safeParseEnvelope(data: unknown) {
  return Envelope.safeParse(data)
}

export function parseStreamEvent(data: unknown): StreamEvent {
  return StreamEvent.parse(data)
}

export function safeParseStreamEvent(data: unknown) {
  return StreamEvent.safeParse(data)
}

export function isStreamEventEnvelope(envelope: Envelope): boolean {
  return envelope.type === 'stream.event'
}
