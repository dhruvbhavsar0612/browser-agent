import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { z } from 'zod'

export interface SessionRecord {
  id: string
  title: string
  agent: string
  model?: string
  createdAt: number
  updatedAt: number
}

export interface MessageRecord {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  createdAt: number
}

export interface PartRecord {
  id: string
  messageId: string
  type: 'text' | 'tool-call' | 'tool-result' | 'reasoning'
  content: unknown
  createdAt: number
  /** Monotonic order within a message. Optional for pre-segmentation records. */
  order?: number
}

function compareParts(a: PartRecord, b: PartRecord): number {
  if (a.order !== undefined && b.order !== undefined) {
    return a.order - b.order
  }
  return a.createdAt - b.createdAt
}

export interface PermissionApprovalRecord {
  id: string
  sessionId: string
  permission: string
  pattern: string
  action: 'allow' | 'deny'
  createdAt: number
}

export interface CompactionRecord {
  id: string
  sessionId: string
  epoch: number
  summary: string
  compactedThroughMessageId: string
  sourceModel?: string
  estimatedTokensBefore: number
  estimatedTokensAfter: number
  createdAt: number
}

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface AgentRunRecord {
  id: string
  sessionId: string
  parentRunId?: string
  role: 'system1' | 'system2' | 'reader' | 'actor'
  status: AgentRunStatus
  goal: string
  modelRef?: string
  fencingToken?: number
  summary?: string
  error?: string
  createdAt: number
  updatedAt: number
  completedAt?: number
}

export interface RunEventRecord {
  id: string
  runId: string
  sessionId: string
  seq: number
  kind: string
  payload: unknown
  createdAt: number
}

export const SessionBackupBundleSchema = z
  .object({
    format: z.literal('browser-agent-chat-backup'),
    formatVersion: z.literal(1),
    exportedAt: z.string().datetime(),
    sessions: z
      .array(
        z.object({
          session: z.object({
            id: z.string().min(1),
            title: z.string(),
            agent: z.string(),
            model: z.string().optional(),
            createdAt: z.number().finite(),
            updatedAt: z.number().finite(),
          }),
          messages: z.array(
            z.object({
              id: z.string().min(1),
              sessionId: z.string().min(1),
              role: z.enum(['user', 'assistant', 'system', 'tool']),
              createdAt: z.number().finite(),
              parts: z.array(
                z.object({
                  id: z.string().min(1),
                  messageId: z.string().min(1),
                  type: z.enum(['text', 'tool-call', 'tool-result', 'reasoning']),
                  content: z.unknown(),
                  createdAt: z.number().finite(),
                  order: z.number().int().optional(),
                }),
              ),
            }),
          ),
          permissions: z.array(
            z.object({
              id: z.string().min(1),
              sessionId: z.string().min(1),
              permission: z.string(),
              pattern: z.string(),
              action: z.enum(['allow', 'deny']),
              createdAt: z.number().finite(),
            }),
          ),
          compactions: z.array(
            z.object({
              id: z.string().min(1),
              sessionId: z.string().min(1),
              epoch: z.number().int().positive(),
              summary: z.string(),
              compactedThroughMessageId: z.string(),
              sourceModel: z.string().optional(),
              estimatedTokensBefore: z.number().finite(),
              estimatedTokensAfter: z.number().finite(),
              createdAt: z.number().finite(),
            }),
          ),
        }),
      )
      .max(20_000),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    const sessionIds = new Set<string>()
    const messageIdsInBundle = new Set<string>()
    const partIdsInBundle = new Set<string>()
    const permissionIdsInBundle = new Set<string>()
    const compactionIdsInBundle = new Set<string>()
    for (const [sessionIndex, item] of bundle.sessions.entries()) {
      if (sessionIds.has(item.session.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['sessions', sessionIndex],
          message: 'Duplicate session ID',
        })
      }
      sessionIds.add(item.session.id)
      const messageIds = new Set(item.messages.map((message) => message.id))
      for (const [messageIndex, message] of item.messages.entries()) {
        if (messageIdsInBundle.has(message.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'messages', messageIndex, 'id'],
            message: 'Duplicate message ID',
          })
        }
        messageIdsInBundle.add(message.id)
        if (message.sessionId !== item.session.id) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'messages', messageIndex],
            message: 'Message session ID does not match its parent',
          })
        }
        for (const [partIndex, part] of message.parts.entries()) {
          if (partIdsInBundle.has(part.id)) {
            ctx.addIssue({
              code: 'custom',
              path: ['sessions', sessionIndex, 'messages', messageIndex, 'parts', partIndex, 'id'],
              message: 'Duplicate part ID',
            })
          }
          partIdsInBundle.add(part.id)
          if (!Object.hasOwn(part, 'content')) {
            ctx.addIssue({
              code: 'custom',
              path: ['sessions', sessionIndex, 'messages', messageIndex, 'parts', partIndex],
              message: 'Part content is missing',
            })
          }
          if (part.messageId !== message.id) {
            ctx.addIssue({
              code: 'custom',
              path: ['sessions', sessionIndex, 'messages', messageIndex, 'parts', partIndex],
              message: 'Part message ID does not match its parent',
            })
          }
        }
      }
      for (const [recordIndex, record] of [...item.permissions, ...item.compactions].entries()) {
        if (record.sessionId !== item.session.id) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'records', recordIndex],
            message: 'Record session ID does not match its parent',
          })
        }
      }
      for (const [recordIndex, permission] of item.permissions.entries()) {
        if (permissionIdsInBundle.has(permission.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'permissions', recordIndex, 'id'],
            message: 'Duplicate permission ID',
          })
        }
        permissionIdsInBundle.add(permission.id)
      }
      for (const [recordIndex, record] of item.compactions.entries()) {
        if (compactionIdsInBundle.has(record.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'compactions', recordIndex, 'id'],
            message: 'Duplicate compaction ID',
          })
        }
        compactionIdsInBundle.add(record.id)
        if (!messageIds.has(record.compactedThroughMessageId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sessions', sessionIndex, 'compactions', recordIndex],
            message: 'Compaction references a missing message',
          })
        }
      }
    }
  })

export interface SessionBackupBundle {
  format: 'browser-agent-chat-backup'
  formatVersion: 1
  exportedAt: string
  sessions: Array<{
    session: SessionRecord
    messages: Array<MessageRecord & { parts: PartRecord[] }>
    permissions: PermissionApprovalRecord[]
    compactions: CompactionRecord[]
  }>
}
export type SessionBackupImportResult = { importedSessions: number; skippedSessions: number }

interface BrowserAgentDB extends DBSchema {
  sessions: {
    key: string
    value: SessionRecord
    indexes: { 'by-updated': number }
  }
  messages: {
    key: string
    value: MessageRecord
    indexes: { 'by-session': string }
  }
  parts: {
    key: string
    value: PartRecord
    indexes: { 'by-message': string }
  }
  permissions: {
    key: string
    value: PermissionApprovalRecord
    indexes: { 'by-session': string }
  }
  compactions: {
    key: string
    value: CompactionRecord
    indexes: { 'by-session': string }
  }
  runs: {
    key: string
    value: AgentRunRecord
    indexes: { 'by-session': string; 'by-parent': string }
  }
  runEvents: {
    key: string
    value: RunEventRecord
    indexes: { 'by-run': string; 'by-session': string }
  }
}

const DB_NAME = 'browser-agent'
const DB_VERSION = 3
export const SESSION_CHANGE_CHANNEL = 'browser-agent:sessions'

async function openDatabase(): Promise<IDBPDatabase<BrowserAgentDB>> {
  return openDB<BrowserAgentDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const sessions = db.createObjectStore('sessions', { keyPath: 'id' })
        sessions.createIndex('by-updated', 'updatedAt')

        const messages = db.createObjectStore('messages', { keyPath: 'id' })
        messages.createIndex('by-session', 'sessionId')

        const parts = db.createObjectStore('parts', { keyPath: 'id' })
        parts.createIndex('by-message', 'messageId')

        const permissions = db.createObjectStore('permissions', { keyPath: 'id' })
        permissions.createIndex('by-session', 'sessionId')
      }

      if (oldVersion < 2) {
        const compactions = db.createObjectStore('compactions', { keyPath: 'id' })
        compactions.createIndex('by-session', 'sessionId')
      }

      if (oldVersion < 3) {
        const runs = db.createObjectStore('runs', { keyPath: 'id' })
        runs.createIndex('by-session', 'sessionId')
        runs.createIndex('by-parent', 'parentRunId')

        const runEvents = db.createObjectStore('runEvents', { keyPath: 'id' })
        runEvents.createIndex('by-run', 'runId')
        runEvents.createIndex('by-session', 'sessionId')
      }
    },
  })
}

export interface SessionStore {
  createSession(input: { title?: string; agent: string; model?: string }): Promise<SessionRecord>
  listSessions(): Promise<SessionRecord[]>
  getSession(id: string): Promise<SessionRecord | null>
  updateSession(
    id: string,
    patch: { title?: string; agent?: string; model?: string },
  ): Promise<SessionRecord | null>
  appendMessage(
    input: Omit<MessageRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<MessageRecord>
  appendPart(input: Omit<PartRecord, 'id' | 'createdAt'> & { id?: string }): Promise<PartRecord>
  listMessages(sessionId: string): Promise<MessageRecord[]>
  listParts(messageId: string): Promise<PartRecord[]>
  getTranscript(sessionId: string): Promise<Array<MessageRecord & { parts: PartRecord[] }>>
  saveCompaction(
    input: Omit<CompactionRecord, 'id' | 'epoch' | 'createdAt'>,
  ): Promise<CompactionRecord>
  getLatestCompaction(sessionId: string): Promise<CompactionRecord | null>
  listCompactions(sessionId: string): Promise<CompactionRecord[]>
  createRun(
    input: Omit<AgentRunRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): Promise<AgentRunRecord>
  updateRun(
    id: string,
    patch: Partial<
      Pick<AgentRunRecord, 'status' | 'summary' | 'error' | 'fencingToken' | 'completedAt' | 'modelRef'>
    >,
  ): Promise<AgentRunRecord | null>
  getRun(id: string): Promise<AgentRunRecord | null>
  listRuns(sessionId: string): Promise<AgentRunRecord[]>
  listChildRuns(parentRunId: string): Promise<AgentRunRecord[]>
  appendRunEvent(
    input: Omit<RunEventRecord, 'id' | 'createdAt' | 'seq'> & { id?: string; seq?: number },
  ): Promise<RunEventRecord>
  listRunEvents(runId: string): Promise<RunEventRecord[]>
  deleteSession(id: string): Promise<void>
  exportBackup(): Promise<SessionBackupBundle>
  importBackup(input: unknown): Promise<SessionBackupImportResult>
}

export class IndexedDbSessionStore implements SessionStore {
  private dbPromise = openDatabase()
  private lastCreatedAt = 0

  private async db() {
    return this.dbPromise
  }

  private nextCreatedAt(): number {
    this.lastCreatedAt = Math.max(Date.now(), this.lastCreatedAt + 1)
    return this.lastCreatedAt
  }

  async createSession(input: {
    title?: string
    agent: string
    model?: string
  }): Promise<SessionRecord> {
    const now = Date.now()
    const record: SessionRecord = {
      id: crypto.randomUUID(),
      title: input.title?.trim() || 'New session',
      agent: input.agent,
      model: input.model,
      createdAt: now,
      updatedAt: now,
    }
    await (await this.db()).put('sessions', record)
    return record
  }

  async listSessions(): Promise<SessionRecord[]> {
    const all = await (await this.db()).getAllFromIndex('sessions', 'by-updated')
    return all.reverse()
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    return (await (await this.db()).get('sessions', id)) ?? null
  }

  async updateSession(
    id: string,
    patch: { title?: string; agent?: string; model?: string },
  ): Promise<SessionRecord | null> {
    const db = await this.db()
    const existing = await db.get('sessions', id)
    if (!existing) return null
    const next: SessionRecord = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
      agent: patch.agent ?? existing.agent,
      model: patch.model !== undefined ? patch.model : existing.model,
      updatedAt: Date.now(),
    }
    await db.put('sessions', next)
    return next
  }

  async appendMessage(
    input: Omit<MessageRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<MessageRecord> {
    const record: MessageRecord = {
      id: input.id ?? crypto.randomUUID(),
      sessionId: input.sessionId,
      role: input.role,
      createdAt: this.nextCreatedAt(),
    }
    const db = await this.db()
    const tx = db.transaction(['messages', 'sessions'], 'readwrite')
    await tx.objectStore('messages').put(record)
    const session = await tx.objectStore('sessions').get(input.sessionId)
    if (session) {
      await tx.objectStore('sessions').put({ ...session, updatedAt: Date.now() })
    }
    await tx.done
    return record
  }

  async appendPart(
    input: Omit<PartRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<PartRecord> {
    const db = await this.db()
    const existing = await db.getAllFromIndex('parts', 'by-message', input.messageId)
    const nextOrder = existing.reduce((max, part) => Math.max(max, part.order ?? -1), -1) + 1
    const record: PartRecord = {
      id: input.id ?? crypto.randomUUID(),
      messageId: input.messageId,
      type: input.type,
      content: input.content,
      createdAt: this.nextCreatedAt(),
      order: input.order ?? nextOrder,
    }
    await db.put('parts', record)
    return record
  }

  async listMessages(sessionId: string): Promise<MessageRecord[]> {
    const messages = await (await this.db()).getAllFromIndex('messages', 'by-session', sessionId)
    return messages.sort((a, b) => a.createdAt - b.createdAt)
  }

  async listParts(messageId: string): Promise<PartRecord[]> {
    const parts = await (await this.db()).getAllFromIndex('parts', 'by-message', messageId)
    return parts.sort(compareParts)
  }

  async getTranscript(sessionId: string): Promise<Array<MessageRecord & { parts: PartRecord[] }>> {
    const messages = await this.listMessages(sessionId)
    return Promise.all(
      messages.map(async (message) => ({
        ...message,
        parts: await this.listParts(message.id),
      })),
    )
  }

  async saveCompaction(
    input: Omit<CompactionRecord, 'id' | 'epoch' | 'createdAt'>,
  ): Promise<CompactionRecord> {
    const db = await this.db()
    const existing = await db.getAllFromIndex('compactions', 'by-session', input.sessionId)
    const record: CompactionRecord = {
      ...input,
      id: crypto.randomUUID(),
      epoch: existing.reduce((max, item) => Math.max(max, item.epoch), 0) + 1,
      createdAt: this.nextCreatedAt(),
    }
    await db.put('compactions', record)
    return record
  }

  async getLatestCompaction(sessionId: string): Promise<CompactionRecord | null> {
    return (await this.listCompactions(sessionId)).at(-1) ?? null
  }

  async listCompactions(sessionId: string): Promise<CompactionRecord[]> {
    const records = await (await this.db()).getAllFromIndex('compactions', 'by-session', sessionId)
    return records.sort((a, b) => a.epoch - b.epoch)
  }

  async createRun(
    input: Omit<AgentRunRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): Promise<AgentRunRecord> {
    const now = this.nextCreatedAt()
    const record: AgentRunRecord = {
      ...input,
      id: input.id ?? crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    }
    await (await this.db()).put('runs', record)
    return record
  }

  async updateRun(
    id: string,
    patch: Partial<
      Pick<AgentRunRecord, 'status' | 'summary' | 'error' | 'fencingToken' | 'completedAt' | 'modelRef'>
    >,
  ): Promise<AgentRunRecord | null> {
    const db = await this.db()
    const existing = await db.get('runs', id)
    if (!existing) return null
    const next: AgentRunRecord = {
      ...existing,
      ...patch,
      updatedAt: this.nextCreatedAt(),
    }
    await db.put('runs', next)
    return next
  }

  async getRun(id: string): Promise<AgentRunRecord | null> {
    return (await (await this.db()).get('runs', id)) ?? null
  }

  async listRuns(sessionId: string): Promise<AgentRunRecord[]> {
    const records = await (await this.db()).getAllFromIndex('runs', 'by-session', sessionId)
    return records.sort((a, b) => a.createdAt - b.createdAt)
  }

  async listChildRuns(parentRunId: string): Promise<AgentRunRecord[]> {
    const records = await (await this.db()).getAllFromIndex('runs', 'by-parent', parentRunId)
    return records.sort((a, b) => a.createdAt - b.createdAt)
  }

  async appendRunEvent(
    input: Omit<RunEventRecord, 'id' | 'createdAt' | 'seq'> & { id?: string; seq?: number },
  ): Promise<RunEventRecord> {
    const db = await this.db()
    const existing =
      input.seq === undefined ? await db.getAllFromIndex('runEvents', 'by-run', input.runId) : []
    const nextSeq =
      input.seq ?? existing.reduce((max, item) => Math.max(max, item.seq), -1) + 1
    const record: RunEventRecord = {
      id: input.id ?? crypto.randomUUID(),
      runId: input.runId,
      sessionId: input.sessionId,
      seq: nextSeq,
      kind: input.kind,
      payload: input.payload,
      createdAt: this.nextCreatedAt(),
    }
    await db.put('runEvents', record)
    return record
  }

  async listRunEvents(runId: string): Promise<RunEventRecord[]> {
    const records = await (await this.db()).getAllFromIndex('runEvents', 'by-run', runId)
    return records.sort((a, b) => a.seq - b.seq)
  }

  async deleteSession(id: string): Promise<void> {
    const db = await this.db()
    const messages = await db.getAllFromIndex('messages', 'by-session', id)
    const partIds = (
      await Promise.all(
        messages.map(async (message) =>
          (await db.getAllFromIndex('parts', 'by-message', message.id)).map((part) => part.id),
        ),
      )
    ).flat()
    const perms = await db.getAllFromIndex('permissions', 'by-session', id)
    const compactions = await db.getAllFromIndex('compactions', 'by-session', id)
    const runs = await db.getAllFromIndex('runs', 'by-session', id)
    const runEvents = await db.getAllFromIndex('runEvents', 'by-session', id)
    const tx = db.transaction(
      ['sessions', 'messages', 'parts', 'permissions', 'compactions', 'runs', 'runEvents'],
      'readwrite',
    )
    await tx.objectStore('sessions').delete(id)
    for (const message of messages) {
      await tx.objectStore('messages').delete(message.id)
    }
    for (const partId of partIds) {
      await tx.objectStore('parts').delete(partId)
    }
    for (const perm of perms) {
      await tx.objectStore('permissions').delete(perm.id)
    }
    for (const compaction of compactions) {
      await tx.objectStore('compactions').delete(compaction.id)
    }
    for (const run of runs) {
      await tx.objectStore('runs').delete(run.id)
    }
    for (const event of runEvents) {
      await tx.objectStore('runEvents').delete(event.id)
    }
    await tx.done
  }

  async exportBackup(): Promise<SessionBackupBundle> {
    const db = await this.db()
    const sessions = await db.getAll('sessions')
    const records = await Promise.all(
      sessions.map(async (session) => {
        const messages = await db.getAllFromIndex('messages', 'by-session', session.id)
        const [permissions, compactions] = await Promise.all([
          db.getAllFromIndex('permissions', 'by-session', session.id),
          db.getAllFromIndex('compactions', 'by-session', session.id),
        ])
        const withParts = await Promise.all(
          messages.map(async (message) => ({
            ...message,
            parts: await db.getAllFromIndex('parts', 'by-message', message.id),
          })),
        )
        return {
          session,
          messages: withParts.sort((a, b) => a.createdAt - b.createdAt),
          permissions,
          compactions: compactions.sort((a, b) => a.epoch - b.epoch),
        }
      }),
    )
    return {
      format: 'browser-agent-chat-backup',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      sessions: records.sort((a, b) => a.session.createdAt - b.session.createdAt),
    }
  }

  async importBackup(input: unknown): Promise<SessionBackupImportResult> {
    const backup = SessionBackupBundleSchema.parse(input) as SessionBackupBundle
    const db = await this.db()
    const existingSessionIds = new Set((await db.getAllKeys('sessions')).map(String))
    const candidates = backup.sessions.filter((item) => !existingSessionIds.has(item.session.id))
    for (const item of candidates) {
      for (const message of item.messages) {
        if (await db.get('messages', message.id)) {
          throw new Error(`Backup message ID conflicts with existing data: ${message.id}`)
        }
        for (const part of message.parts) {
          if (await db.get('parts', part.id)) {
            throw new Error(`Backup part ID conflicts with existing data: ${part.id}`)
          }
        }
      }
      for (const permission of item.permissions) {
        if (await db.get('permissions', permission.id)) {
          throw new Error(`Backup permission ID conflicts with existing data: ${permission.id}`)
        }
      }
      for (const compaction of item.compactions) {
        if (await db.get('compactions', compaction.id)) {
          throw new Error(`Backup compaction ID conflicts with existing data: ${compaction.id}`)
        }
      }
    }
    let importedSessions = 0
    let skippedSessions = 0
    for (const item of backup.sessions) {
      if (await db.get('sessions', item.session.id)) {
        skippedSessions += 1
        continue
      }
      const tx = db.transaction(
        ['sessions', 'messages', 'parts', 'permissions', 'compactions'],
        'readwrite',
      )
      await tx.objectStore('sessions').put(item.session)
      for (const message of item.messages) {
        const { parts, ...record } = message
        await tx.objectStore('messages').put(record)
        for (const part of parts) await tx.objectStore('parts').put(part)
      }
      for (const permission of item.permissions) await tx.objectStore('permissions').put(permission)
      for (const compaction of item.compactions) await tx.objectStore('compactions').put(compaction)
      await tx.done
      importedSessions += 1
    }
    return { importedSessions, skippedSessions }
  }
}

/** In-memory store for Node/unit tests */
export class MemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>()
  private messages = new Map<string, MessageRecord>()
  private parts = new Map<string, PartRecord>()
  private permissions = new Map<string, PermissionApprovalRecord>()
  private compactions = new Map<string, CompactionRecord>()
  private runs = new Map<string, AgentRunRecord>()
  private runEvents = new Map<string, RunEventRecord>()
  private lastCreatedAt = 0

  private nextCreatedAt(): number {
    this.lastCreatedAt = Math.max(Date.now(), this.lastCreatedAt + 1)
    return this.lastCreatedAt
  }

  async createSession(input: {
    title?: string
    agent: string
    model?: string
  }): Promise<SessionRecord> {
    const now = Date.now()
    const record: SessionRecord = {
      id: crypto.randomUUID(),
      title: input.title?.trim() || 'New session',
      agent: input.agent,
      model: input.model,
      createdAt: now,
      updatedAt: now,
    }
    this.sessions.set(record.id, record)
    return record
  }

  async listSessions(): Promise<SessionRecord[]> {
    return [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    return this.sessions.get(id) ?? null
  }

  async updateSession(
    id: string,
    patch: { title?: string; agent?: string; model?: string },
  ): Promise<SessionRecord | null> {
    const existing = this.sessions.get(id)
    if (!existing) return null
    const next: SessionRecord = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
      agent: patch.agent ?? existing.agent,
      model: patch.model !== undefined ? patch.model : existing.model,
      updatedAt: Date.now(),
    }
    this.sessions.set(id, next)
    return next
  }

  async appendMessage(
    input: Omit<MessageRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<MessageRecord> {
    const record: MessageRecord = {
      id: input.id ?? crypto.randomUUID(),
      sessionId: input.sessionId,
      role: input.role,
      createdAt: this.nextCreatedAt(),
    }
    this.messages.set(record.id, record)
    const session = this.sessions.get(input.sessionId)
    if (session) this.sessions.set(session.id, { ...session, updatedAt: Date.now() })
    return record
  }

  async appendPart(
    input: Omit<PartRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<PartRecord> {
    const nextOrder =
      [...this.parts.values()]
        .filter((part) => part.messageId === input.messageId)
        .reduce((max, part) => Math.max(max, part.order ?? -1), -1) + 1
    const record: PartRecord = {
      id: input.id ?? crypto.randomUUID(),
      messageId: input.messageId,
      type: input.type,
      content: input.content,
      createdAt: this.nextCreatedAt(),
      order: input.order ?? nextOrder,
    }
    this.parts.set(record.id, record)
    return record
  }

  async listMessages(sessionId: string): Promise<MessageRecord[]> {
    return [...this.messages.values()]
      .filter((m) => m.sessionId === sessionId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async listParts(messageId: string): Promise<PartRecord[]> {
    return [...this.parts.values()].filter((p) => p.messageId === messageId).sort(compareParts)
  }

  async getTranscript(sessionId: string): Promise<Array<MessageRecord & { parts: PartRecord[] }>> {
    const messages = await this.listMessages(sessionId)
    return Promise.all(
      messages.map(async (message) => ({
        ...message,
        parts: await this.listParts(message.id),
      })),
    )
  }

  async saveCompaction(
    input: Omit<CompactionRecord, 'id' | 'epoch' | 'createdAt'>,
  ): Promise<CompactionRecord> {
    const existing = await this.listCompactions(input.sessionId)
    const record: CompactionRecord = {
      ...input,
      id: crypto.randomUUID(),
      epoch: (existing.at(-1)?.epoch ?? 0) + 1,
      createdAt: this.nextCreatedAt(),
    }
    this.compactions.set(record.id, record)
    return record
  }

  async getLatestCompaction(sessionId: string): Promise<CompactionRecord | null> {
    return (await this.listCompactions(sessionId)).at(-1) ?? null
  }

  async listCompactions(sessionId: string): Promise<CompactionRecord[]> {
    return [...this.compactions.values()]
      .filter((record) => record.sessionId === sessionId)
      .sort((a, b) => a.epoch - b.epoch)
  }

  async createRun(
    input: Omit<AgentRunRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): Promise<AgentRunRecord> {
    const now = this.nextCreatedAt()
    const record: AgentRunRecord = {
      ...input,
      id: input.id ?? crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    }
    this.runs.set(record.id, record)
    return record
  }

  async updateRun(
    id: string,
    patch: Partial<
      Pick<AgentRunRecord, 'status' | 'summary' | 'error' | 'fencingToken' | 'completedAt' | 'modelRef'>
    >,
  ): Promise<AgentRunRecord | null> {
    const existing = this.runs.get(id)
    if (!existing) return null
    const next: AgentRunRecord = {
      ...existing,
      ...patch,
      updatedAt: this.nextCreatedAt(),
    }
    this.runs.set(id, next)
    return next
  }

  async getRun(id: string): Promise<AgentRunRecord | null> {
    return this.runs.get(id) ?? null
  }

  async listRuns(sessionId: string): Promise<AgentRunRecord[]> {
    return [...this.runs.values()]
      .filter((record) => record.sessionId === sessionId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async listChildRuns(parentRunId: string): Promise<AgentRunRecord[]> {
    return [...this.runs.values()]
      .filter((record) => record.parentRunId === parentRunId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async appendRunEvent(
    input: Omit<RunEventRecord, 'id' | 'createdAt' | 'seq'> & { id?: string; seq?: number },
  ): Promise<RunEventRecord> {
    const nextSeq =
      input.seq ??
      [...this.runEvents.values()]
        .filter((item) => item.runId === input.runId)
        .reduce((max, item) => Math.max(max, item.seq), -1) + 1
    const record: RunEventRecord = {
      id: input.id ?? crypto.randomUUID(),
      runId: input.runId,
      sessionId: input.sessionId,
      seq: nextSeq,
      kind: input.kind,
      payload: input.payload,
      createdAt: this.nextCreatedAt(),
    }
    this.runEvents.set(record.id, record)
    return record
  }

  async listRunEvents(runId: string): Promise<RunEventRecord[]> {
    return [...this.runEvents.values()]
      .filter((item) => item.runId === runId)
      .sort((a, b) => a.seq - b.seq)
  }

  async deleteSession(id: string): Promise<void> {
    this.sessions.delete(id)
    for (const [mid, message] of this.messages) {
      if (message.sessionId !== id) continue
      this.messages.delete(mid)
      for (const [pid, part] of this.parts) {
        if (part.messageId === mid) this.parts.delete(pid)
      }
    }
    for (const [compactionId, compaction] of this.compactions) {
      if (compaction.sessionId === id) this.compactions.delete(compactionId)
    }
    for (const [permissionId, permission] of this.permissions) {
      if (permission.sessionId === id) this.permissions.delete(permissionId)
    }
    for (const [runId, run] of this.runs) {
      if (run.sessionId === id) this.runs.delete(runId)
    }
    for (const [eventId, event] of this.runEvents) {
      if (event.sessionId === id) this.runEvents.delete(eventId)
    }
  }

  async exportBackup(): Promise<SessionBackupBundle> {
    const sessions = [...this.sessions.values()]
    return {
      format: 'browser-agent-chat-backup',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      sessions: await Promise.all(
        sessions.map(async (session) => ({
          session,
          messages: await this.getTranscript(session.id),
          permissions: [...this.permissions.values()].filter(
            (permission) => permission.sessionId === session.id,
          ),
          compactions: await this.listCompactions(session.id),
        })),
      ),
    }
  }

  async importBackup(input: unknown): Promise<SessionBackupImportResult> {
    const backup = SessionBackupBundleSchema.parse(input) as SessionBackupBundle
    const candidates = backup.sessions.filter((item) => !this.sessions.has(item.session.id))
    for (const item of candidates) {
      for (const message of item.messages) {
        if (this.messages.has(message.id)) {
          throw new Error(`Backup message ID conflicts with existing data: ${message.id}`)
        }
        for (const part of message.parts) {
          if (this.parts.has(part.id)) {
            throw new Error(`Backup part ID conflicts with existing data: ${part.id}`)
          }
        }
      }
      for (const permission of item.permissions) {
        if (this.permissions.has(permission.id)) {
          throw new Error(`Backup permission ID conflicts with existing data: ${permission.id}`)
        }
      }
      for (const compaction of item.compactions) {
        if (this.compactions.has(compaction.id)) {
          throw new Error(`Backup compaction ID conflicts with existing data: ${compaction.id}`)
        }
      }
    }
    let importedSessions = 0
    let skippedSessions = 0
    for (const item of backup.sessions) {
      if (this.sessions.has(item.session.id)) {
        skippedSessions += 1
        continue
      }
      this.sessions.set(item.session.id, item.session)
      for (const message of item.messages) {
        const { parts, ...record } = message
        this.messages.set(record.id, record)
        for (const part of parts) this.parts.set(part.id, part)
      }
      for (const permission of item.permissions) this.permissions.set(permission.id, permission)
      for (const compaction of item.compactions) this.compactions.set(compaction.id, compaction)
      importedSessions += 1
    }
    return { importedSessions, skippedSessions }
  }
}
