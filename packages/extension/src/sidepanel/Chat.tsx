import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createRequest,
  listEnabledModelGroups,
  type AppConfigType,
  type ChatMessage,
  type Envelope,
  type PermissionReply,
  type ProviderInfo,
  type S2TaskSnapshot,
  type SessionRecord,
  type StreamEvent,
  type SubagentSnapshot,
} from '@browser-agent/core'
import { ActivityDock } from './ActivityDock.js'
import { sendRequest } from './client.js'
import { ErrorBanner } from './ErrorBanner.js'
import { MarkdownContent } from './markdown.js'
import { MessageErrorBoundary } from './MessageErrorBoundary.js'
import { ModelPicker } from './ModelPicker.js'
import { PermissionAskBanner, type PermissionAskRequest } from './PermissionAsk.js'
import { ThinkingDisclosure } from './ThinkingDisclosure.js'
import { ToolInspector } from './ToolInspector.js'
import { ManagedStreamConnection } from './stream-connection.js'
import { applyConnectionStatusToRun, reconcileLiveMessages } from './chat-stream.js'
import { AGENT_MODES, agentNameForMode, type AgentMode } from './modes.js'
import {
  assistantSegmentsText,
  groupRenderSegments,
  reduceAssistantSegments,
  transcriptToMessages,
  type TranscriptRow,
  type UiMessage,
} from './assistant-message.js'
import './Chat.css'

function createId(): string {
  return crypto.randomUUID()
}

function titleFromPrompt(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'New chat'
  return cleaned.length > 48 ? `${cleaned.slice(0, 45)}…` : cleaned
}

export type ChatViewProps = {
  agentMode: AgentMode
  onSelectMode: (mode: AgentMode) => void
  onOpenSettings?: () => void
  sessionId: string | null
  onSessionChange: (session: SessionRecord | null) => void
  onSessionsRefresh: () => void
}

export function ChatView({
  agentMode,
  onSelectMode,
  onOpenSettings,
  sessionId,
  onSessionChange,
  onSessionsRefresh,
}: ChatViewProps) {
  const agent = agentNameForMode(agentMode)
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [loadingSession, setLoadingSession] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [permissionQueue, setPermissionQueue] = useState<PermissionAskRequest[]>([])
  const [permissionBusy, setPermissionBusy] = useState(false)
  const [config, setConfig] = useState<AppConfigType | null>(null)
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [loadingModels, setLoadingModels] = useState(true)
  const [compactionStatus, setCompactionStatus] = useState<string | null>(null)
  const [s2Task, setS2Task] = useState<S2TaskSnapshot | null>(null)
  const [subagents, setSubagents] = useState<SubagentSnapshot[]>([])
  const [connectionStatus, setConnectionStatus] = useState<
    'connected' | 'disconnected' | 'reconnecting'
  >('connected')

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const streamRef = useRef<ManagedStreamConnection | null>(null)
  const activeRequestIdRef = useRef<string | null>(null)
  const activeMessageIdRef = useRef<string | null>(null)
  const s2TaskRef = useRef<S2TaskSnapshot | null>(null)
  const streamingRef = useRef(false)
  const sessionIdRef = useRef(sessionId)

  const isDecoupled = Boolean(config?.decoupledMode)
  const isS2Active = Boolean(
    s2Task &&
      (s2Task.status === 'queued' ||
        s2Task.status === 'planning' ||
        s2Task.status === 'running' ||
        s2Task.status === 'waiting_permission' ||
        s2Task.status === 'handing_back'),
  )

  const enabledModels = useMemo(() => {
    if (!config) return []
    return listEnabledModelGroups(config, providers)
  }, [config, providers])

  const selectedModelEnabled = useMemo(
    () =>
      Boolean(selectedModel) &&
      enabledModels.some(({ provider, models }) =>
        models.some((model) => `${provider.id}/${model.id}` === selectedModel),
      ),
    [enabledModels, selectedModel],
  )

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [])

  useEffect(() => {
    scrollToBottom()
  }, [messages, scrollToBottom])

  useEffect(() => {
    streamingRef.current = streaming
  }, [streaming])

  useEffect(() => {
    sessionIdRef.current = sessionId
  }, [sessionId])

  useEffect(() => {
    s2TaskRef.current = s2Task
  }, [s2Task])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [input])

  const loadModelsAndConfig = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoadingModels(true)
      try {
        const [configResponse, modelsResponse, sessionsResponse] = await Promise.all([
          sendRequest('config.get'),
          sendRequest('models.list'),
          sendRequest('session.list'),
        ])
        if (configResponse.type === 'error' || modelsResponse.type === 'error') {
          throw new Error(
            'Could not load enabled models from the extension background worker.\nHow to fix: Reload Browser Agent in chrome://extensions if this persists.',
          )
        }
        const nextConfig = configResponse.payload as AppConfigType
        const nextProviders =
          (modelsResponse.payload as { providers?: ProviderInfo[] })?.providers ?? []
        const sessions = (sessionsResponse.payload ?? []) as SessionRecord[]
        const activeSession = sessionId
          ? (sessions.find((item) => item.id === sessionId) ?? null)
          : null
        setConfig(nextConfig)
        setProviders(nextProviders)

        const groups = listEnabledModelGroups(nextConfig, nextProviders)
        const firstAvailable = groups[0]?.models[0]
          ? `${groups[0].provider.id}/${groups[0].models[0].id}`
          : ''

        const agentModel = nextConfig.agent[agent]?.model
        const fallback = agentModel
          ? `${agentModel.providerID}/${agentModel.modelID}`
          : (nextConfig.model ?? '')
        const sessionModel = activeSession?.model?.trim()
        const defaultForNewChat = nextConfig.model?.trim() ?? ''

        setSelectedModel((prev) => {
          const prevStillEnabled =
            Boolean(prev) &&
            groups.some(({ provider, models }) =>
              models.some((model) => `${provider.id}/${model.id}` === prev),
            )
          if (opts?.silent && prevStillEnabled) return prev
          const preferred =
            sessionModel ||
            (!sessionId ? defaultForNewChat : fallback.trim() || defaultForNewChat)
          if (preferred) return preferred
          return firstAvailable
        })
      } catch (err: unknown) {
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!opts?.silent) setLoadingModels(false)
      }
    },
    [agent, sessionId],
  )

  useEffect(() => {
    void loadModelsAndConfig()
  }, [loadModelsAndConfig])

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return
    const onChanged = () => {
      void loadModelsAndConfig({ silent: true })
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [loadModelsAndConfig])

  const appendAssistantEvent = useCallback((event: StreamEvent, explicitMessageId?: string) => {
    const targetId =
      explicitMessageId ??
      ('messageId' in event && typeof event.messageId === 'string'
        ? event.messageId
        : undefined)

    setMessages((prev) => {
      const next = [...prev]
      let targetIdx = targetId ? next.findIndex((msg) => msg.id === targetId) : -1
      if (targetIdx < 0 && !targetId) {
        const last = next[next.length - 1]
        if (last?.role === 'assistant') targetIdx = next.length - 1
      }

      if (targetIdx < 0) {
        const segments = reduceAssistantSegments([], event)
        next.push({
          id: targetId ?? createId(),
          role: 'assistant',
          content: assistantSegmentsText(segments),
          segments,
        })
        return next
      }

      const target = next[targetIdx]!
      const segments = reduceAssistantSegments(target.segments ?? [], event)
      next[targetIdx] = {
        ...target,
        content: assistantSegmentsText(segments),
        segments,
      }
      return next
    })
  }, [])

  const reconcileFromSession = useCallback(async () => {
    const id = sessionIdRef.current
    if (!id) return
    try {
      const response = await sendRequest('session.get', { id })
      if (response.type === 'error') return
      const rows = (response.payload ?? []) as TranscriptRow[]
      const persisted = transcriptToMessages(rows)
      setMessages((live) => reconcileLiveMessages(live, persisted))
    } catch {
      // Keep the live transcript if catch-up fails; the stream may still deliver events.
    }
  }, [])

  const handleStreamEvent = useCallback(
    (event: StreamEvent, envelope: Envelope) => {
      try {
        const envelopeId = envelope.id
        const currentSession = sessionIdRef.current
        const matchesSession = Boolean(
          envelope.sessionId && currentSession && envelope.sessionId === currentSession,
        )
        const requestId = activeRequestIdRef.current
        const matchesRequest = Boolean(requestId && envelopeId === requestId)

        if (event.kind === 'runtime-snapshot') {
          if (currentSession && event.sessionId !== currentSession) return
          const latestTask = event.tasks[0] ?? null
          setS2Task(latestTask)
          setSubagents(event.subagents)
          setPermissionQueue(
            event.pendingPermissions.map((item) => ({
              requestId: item.requestId,
              permission: item.permission,
              patterns: item.patterns,
              metadata: item.metadata,
              taskId: item.taskId,
              subagentId: item.subagentId,
              actorRole: item.actorRole,
              tabId: item.tabId,
              tabTitle: item.tabTitle,
              actionSummary: item.actionSummary,
            })),
          )
          if (event.activeSystem1RequestId) {
            activeRequestIdRef.current = event.activeSystem1RequestId
            activeMessageIdRef.current = event.activeSystem1MessageId
            setStreaming(true)
          }
          return
        }

        if (event.kind === 's2-task-update') {
          if (currentSession && event.task.sessionId !== currentSession) return
          setS2Task(event.task)
          return
        }

        if (event.kind === 'subagent-update') {
          if (currentSession && event.subagent.sessionId !== currentSession) return
          setSubagents((prev) => {
            const idx = prev.findIndex((s) => s.subagentId === event.subagent.subagentId)
            if (idx < 0) return [...prev, event.subagent]
            const next = [...prev]
            next[idx] = event.subagent
            return next
          })
          return
        }

        if (event.kind === 'handback') {
          if (currentSession && event.sessionId !== currentSession) return
          setS2Task((prev) =>
            prev && prev.taskId === event.taskId
              ? {
                  ...prev,
                  status: event.status === 'needs_input' ? 'failed' : event.status,
                  summary: event.summary,
                  updatedAt: Date.now(),
                }
              : prev,
          )
          return
        }

        if (event.kind === 'permission-resolved') {
          setPermissionQueue((prev) => prev.filter((item) => item.requestId !== event.requestId))
          return
        }

        if (event.kind === 'assistant-turn-start') {
          if (currentSession && event.sessionId !== currentSession) return
          activeMessageIdRef.current = event.messageId
          activeRequestIdRef.current = event.requestId ?? envelopeId
          setStreaming(true)
          setMessages((prev) => {
            if (prev.some((m) => m.id === event.messageId)) return prev
            if (event.source === 'system1') {
              const last = prev[prev.length - 1]
              if (
                last &&
                last.role === 'assistant' &&
                !last.content &&
                (last.segments?.length ?? 0) === 0
              ) {
                const next = [...prev]
                next[next.length - 1] = { ...last, id: event.messageId }
                return next
              }
            }
            return [
              ...prev,
              { id: event.messageId, role: 'assistant', content: '', segments: [] },
            ]
          })
          return
        }

        if (event.kind === 'permission-ask') {
          if (!matchesSession && !matchesRequest) return
          setPermissionQueue((prev) => {
            if (prev.some((item) => item.requestId === event.requestId)) return prev
            return [
              ...prev,
              {
                requestId: event.requestId,
                permission: event.permission,
                patterns: event.patterns,
                metadata: event.metadata,
                taskId: event.taskId,
                subagentId: event.subagentId,
                actorRole: event.actorRole,
                tabId: event.tabId,
                tabTitle: event.tabTitle,
                actionSummary: event.actionSummary,
              },
            ]
          })
          return
        }

        if (!matchesSession && !matchesRequest) return

        if (
          event.kind === 'segment-start' ||
          event.kind === 'segment-end' ||
          event.kind === 'step-start' ||
          event.kind === 'step-end' ||
          event.kind === 'text-delta' ||
          event.kind === 'reasoning-delta' ||
          event.kind === 'tool-call' ||
          event.kind === 'tool-result'
        ) {
          appendAssistantEvent(event)
          return
        }

        if (event.kind === 'compaction') {
          setCompactionStatus(event.message)
          return
        }

        const s2StillActive = Boolean(
          s2TaskRef.current &&
            (s2TaskRef.current.status === 'queued' ||
              s2TaskRef.current.status === 'planning' ||
              s2TaskRef.current.status === 'running' ||
              s2TaskRef.current.status === 'waiting_permission' ||
              s2TaskRef.current.status === 'handing_back'),
        )

        if (event.kind === 'error') {
          appendAssistantEvent(event)
          setError(event.message)
          setStreaming(false)
          activeRequestIdRef.current = null
          activeMessageIdRef.current = null
          if (!s2StillActive) setPermissionQueue([])
          return
        }

        if (event.kind === 'done') {
          appendAssistantEvent(event)
          setStreaming(false)
          activeRequestIdRef.current = null
          activeMessageIdRef.current = null
          if (!s2StillActive) setPermissionQueue([])
          onSessionsRefresh()
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    },
    [appendAssistantEvent, onSessionsRefresh],
  )

  useEffect(() => {
    const connection = new ManagedStreamConnection({
      onEvent: (event, envelope) => handleStreamEvent(event, envelope),
      onStatus: (status) => {
        setConnectionStatus(status)
        if (status === 'disconnected' && streamingRef.current) {
          setError(
            applyConnectionStatusToRun(
              {
                streaming: true,
                requestId: activeRequestIdRef.current,
                error: null,
              },
              'disconnected',
            ).error,
          )
        }
        if (status === 'connected') {
          if (sessionIdRef.current) {
            try {
              connection.postMessage(
                createRequest('session.subscribe', { sessionId: sessionIdRef.current }),
              )
            } catch {
              // ignore reconnect race
            }
          }
          setError((prev) =>
            applyConnectionStatusToRun(
              {
                streaming: streamingRef.current,
                requestId: activeRequestIdRef.current,
                error: prev,
              },
              'connected',
            ).error,
          )
          if (streamingRef.current) {
            void reconcileFromSession()
          }
        }
      },
    })
    streamRef.current = connection
    return () => {
      connection.dispose()
      streamRef.current = null
    }
  }, [handleStreamEvent, reconcileFromSession])

  useEffect(() => {
    const stream = streamRef.current
    if (!sessionId || !stream) return
    try {
      stream.postMessage(createRequest('session.subscribe', { sessionId }))
    } catch {
      // reconnect will re-subscribe automatically
    }
    return () => {
      try {
        stream.postMessage(createRequest('session.unsubscribe', { sessionId }))
      } catch {
        // port may already be disposed
      }
    }
  }, [sessionId])

  useEffect(() => {
    let cancelled = false

    if (!sessionId) {
      setMessages([])
      setCompactionStatus(null)
      setS2Task(null)
      setSubagents([])
      setPermissionQueue([])
      setLoadingSession(false)
      setError(null)
      return
    }

    setLoadingSession(true)
    setError(null)
    setCompactionStatus(null)
    setS2Task(null)
    setSubagents([])

    void sendRequest('session.get', { id: sessionId })
      .then((response) => {
        if (cancelled) return
        if (response.type === 'error') {
          setError(
            typeof response.payload === 'object' &&
              response.payload &&
              'message' in response.payload
              ? String((response.payload as { message: string }).message)
              : 'Failed to load chat transcript.',
          )
          setMessages([])
          return
        }
        const rows = (response.payload ?? []) as TranscriptRow[]
        setMessages(transcriptToMessages(rows))
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setMessages([])
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false)
      })

    return () => {
      cancelled = true
    }
  }, [sessionId])

  const ensureSession = useCallback(
    async (firstMessage: string): Promise<SessionRecord> => {
      const existingId = sessionIdRef.current
      if (existingId) {
        const listed = await sendRequest('session.list')
        const sessions = (listed.payload ?? []) as SessionRecord[]
        const found = sessions.find((item) => item.id === existingId)
        if (found) {
          return found
        }
      }

      const created = await sendRequest('session.create', {
        agent,
        title: titleFromPrompt(firstMessage),
        model: selectedModel || undefined,
      })
      if (created.type === 'error' || !created.payload) {
        const detail =
          created.type === 'error' &&
          created.payload &&
          typeof created.payload === 'object' &&
          'message' in created.payload
            ? String((created.payload as { message: string }).message)
            : 'Could not create chat session.'
        throw new Error(detail)
      }
      const nextSession = created.payload as SessionRecord
      sessionIdRef.current = nextSession.id
      setSelectedModel(nextSession.model ?? '')
      onSessionChange(nextSession)
      onSessionsRefresh()
      return nextSession
    },
    [agent, onSessionChange, onSessionsRefresh, selectedModel],
  )

  const send = useCallback(() => {
    const text = input.trim()
    if (
      !text ||
      streaming ||
      loadingSession ||
      loadingModels ||
      !selectedModel ||
      !selectedModelEnabled
    )
      return

    const userMessage: UiMessage = { id: createId(), role: 'user', content: text }
    const assistantMessage: UiMessage = {
      id: createId(),
      role: 'assistant',
      content: '',
      segments: [],
    }

    void (async () => {
      try {
        const stream = streamRef.current
        if (!stream) {
          setError('Stream connection unavailable. Reconnecting…')
          return
        }

        const activeSession = await ensureSession(text)

        let tabId: number | undefined
        try {
          const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
          tabId = active?.id
        } catch {
          tabId = undefined
        }

        const request = createRequest('agent.prompt', {
          messages: [{ role: 'user', content: text }] satisfies ChatMessage[],
          agent,
          sessionId: activeSession.id,
          tabId,
        })
        activeRequestIdRef.current = request.id

        setMessages((prev) => [...prev, userMessage, assistantMessage])
        setInput('')
        setError(null)
        setCompactionStatus(null)
        setStreaming(true)
        stream.postMessage(request)

        if (activeSession.title === 'New session' || activeSession.title === 'New chat') {
          void sendRequest('session.update', {
            id: activeSession.id,
            title: titleFromPrompt(text),
          }).then(() => onSessionsRefresh())
        }
      } catch (err) {
        setStreaming(false)
        activeRequestIdRef.current = null
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
  }, [
    agent,
    ensureSession,
    input,
    loadingSession,
    loadingModels,
    onSessionsRefresh,
    selectedModel,
    selectedModelEnabled,
    streaming,
  ])

  const replyPermission = useCallback(
    async (response: PermissionReply) => {
      const current = permissionQueue[0]
      if (!current || permissionBusy) return
      setPermissionBusy(true)
      try {
        const result = await sendRequest('permission.reply', {
          id: current.requestId,
          response,
        })
        if (result.type === 'error') {
          setError(
            typeof result.payload === 'object' && result.payload && 'message' in result.payload
              ? String((result.payload as { message: string }).message)
              : 'Permission reply failed.',
          )
        }
        setPermissionQueue((prev) => prev.filter((item) => item.requestId !== current.requestId))
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setPermissionBusy(false)
      }
    },
    [permissionBusy, permissionQueue],
  )

  const stop = useCallback(() => {
    const requestId = activeRequestIdRef.current
    if (!requestId) return
    if (isDecoupled && sessionIdRef.current) {
      void sendRequest('orchestrator.stop', {
        sessionId: sessionIdRef.current,
        scope: 'system1',
        requestId,
      }).catch(() => undefined)
    } else {
      void sendRequest('agent.stop', { id: requestId }).catch(() => undefined)
      if (!isS2Active) setPermissionQueue([])
    }
    setStreaming(false)
    activeRequestIdRef.current = null
    activeMessageIdRef.current = null
  }, [isDecoupled, isS2Active])

  const stopS2Task = useCallback((taskId: string) => {
    const sid = sessionIdRef.current
    if (!sid) return
    void sendRequest('orchestrator.stop', {
      sessionId: sid,
      scope: 'system2',
      taskId,
    }).catch(() => undefined)
  }, [])

  const stopSubagent = useCallback((subagentId: string) => {
    const sid = sessionIdRef.current
    if (!sid) return
    void sendRequest('orchestrator.stop', {
      sessionId: sid,
      scope: 'subagent',
      subagentId,
    }).catch(() => undefined)
  }, [])

  const switchModel = useCallback(
    async (model: string) => {
      if (!model || streaming) return
      setError(null)
      if (!sessionIdRef.current) {
        setSelectedModel(model)
        return
      }
      const response = await sendRequest('session.update', {
        id: sessionIdRef.current,
        model,
      })
      if (response.type === 'error' || !response.payload) {
        throw new Error('Could not update this chat’s model.')
      }
      const updated = response.payload as SessionRecord
      setSelectedModel(updated.model ?? model)
      onSessionChange(updated)
      onSessionsRefresh()
    },
    [onSessionChange, onSessionsRefresh, streaming],
  )

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const canSend =
    Boolean(input.trim()) &&
    !loadingSession &&
    !loadingModels &&
    Boolean(selectedModel) &&
    selectedModelEnabled

  return (
    <div className="chat">
      {selectedModel && !selectedModelEnabled ? (
        <div className="chat-banner-warn" role="status">
          <span>Selected model is disabled or disconnected.</span>
          {onOpenSettings ? (
            <button type="button" className="chat-inline-link" onClick={onOpenSettings}>
              Open Settings
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="chat-messages" aria-live="polite">
        {loadingSession ? (
          <div className="chat-empty">
            <p className="chat-empty-muted">Loading conversation…</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-empty">
            {enabledModels.length > 0 ? (
              <>
                <h2>{agentMode === 'ask' ? 'Ask about this page' : 'What should I do?'}</h2>
                <p>
                  {agentMode === 'ask'
                    ? 'Read, compare, and summarize open tabs without modifying the page.'
                    : 'Navigate, click, fill forms, and complete tasks on your active tab.'}
                </p>
              </>
            ) : (
              <>
                <h2>Connect a model</h2>
                <p>Add an API key in Settings and enable a model to start chatting.</p>
                {onOpenSettings ? (
                  <button
                    type="button"
                    className="chat-empty-cta"
                    onClick={onOpenSettings}
                  >
                    Open Settings
                  </button>
                ) : null}
              </>
            )}
          </div>
        ) : (
          messages.map((message, index) => {
            const isStreamingAssistant =
              streaming && index === messages.length - 1 && message.role === 'assistant'
            const renderSegments =
              message.role === 'assistant' ? groupRenderSegments(message.segments ?? []) : []
            const hasVisibleSegment = renderSegments.length > 0

            return (
              <MessageErrorBoundary key={message.id}>
                <div className={`chat-message chat-message-${message.role}`}>
                  {message.role === 'assistant'
                    ? renderSegments.map((segment) => {
                        if (segment.kind === 'text') {
                          return (
                            <div
                              key={segment.id}
                              className={`chat-prose${
                                isStreamingAssistant && segment.status === 'streaming'
                                  ? ' chat-prose-streaming'
                                  : ''
                              }`}
                            >
                              <MarkdownContent source={segment.content} />
                            </div>
                          )
                        }
                        if (segment.kind === 'reasoning') {
                          return (
                            <ThinkingDisclosure
                              key={segment.id}
                              content={segment.content}
                              isLive={isStreamingAssistant && segment.status === 'streaming'}
                            />
                          )
                        }
                        return <ToolInspector key={segment.id} tools={segment.tools} />
                      })
                    : null}

                  {message.role === 'assistant' &&
                  renderSegments.length === 0 &&
                  message.content ? (
                    <div className="chat-prose">
                      <MarkdownContent source={message.content} />
                    </div>
                  ) : null}

                  {message.role === 'user' ? (
                    <div className="chat-bubble-user">{message.content}</div>
                  ) : null}

                  {isStreamingAssistant && !hasVisibleSegment ? (
                    <div className="chat-thinking-placeholder" aria-label="Working">
                      <span className="tool-spinner" aria-hidden="true" />
                      <span>Working…</span>
                    </div>
                  ) : null}
                </div>
              </MessageErrorBoundary>
            )
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {connectionStatus !== 'connected' ? (
        <div className="chat-notice" role="status">
          {connectionStatus === 'reconnecting'
            ? 'Reconnecting to extension background…'
            : 'Background connection lost — retrying automatically.'}
        </div>
      ) : null}

      {compactionStatus ? (
        <div className="chat-notice" role="status">
          {compactionStatus}
        </div>
      ) : null}

      <ActivityDock
        task={s2Task}
        subagents={subagents}
        onStopTask={stopS2Task}
        onStopSubagent={stopSubagent}
        onDismiss={() => {
          setS2Task(null)
          setSubagents([])
        }}
      />

      {permissionQueue[0] ? (
        <PermissionAskBanner
          request={permissionQueue[0]}
          busy={permissionBusy}
          onReply={(response) => {
            void replyPermission(response)
          }}
        />
      ) : null}

      {error ? (
        <div className="chat-error-wrap">
          <ErrorBanner
            message={error}
            onDismiss={() => setError(null)}
            onOpenSettings={onOpenSettings}
            compact
          />
        </div>
      ) : null}

      <div className="chat-composer">
        <div className="chat-composer-inner">
          <textarea
            ref={inputRef}
            className="chat-input"
            rows={1}
            placeholder={
              enabledModels.length === 0
                ? 'Enable a model in Settings to start…'
                : isS2Active
                  ? 'Keep chatting or steer the background task…'
                  : agentMode === 'ask'
                    ? 'Ask about this page…'
                    : 'Tell the agent what to do…'
            }
            value={input}
            disabled={loadingSession}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="chat-composer-bar">
            <div className="chat-composer-controls">
              <div className="mode-pill" role="group" aria-label="Agent mode">
                {AGENT_MODES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`mode-pill-btn${agentMode === item.value ? ' active' : ''}`}
                    aria-pressed={agentMode === item.value}
                    disabled={streaming}
                    title={item.description}
                    onClick={() => onSelectMode(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <ModelPicker
                groups={enabledModels}
                selectedModel={selectedModel}
                selectedModelEnabled={selectedModelEnabled}
                loading={loadingModels}
                disabled={streaming}
                onSelect={(modelRef) =>
                  void switchModel(modelRef).catch((err) =>
                    setError(err instanceof Error ? err.message : String(err)),
                  )
                }
                onOpenSettings={onOpenSettings}
              />
            </div>

            {streaming ? (
              <button
                type="button"
                className="composer-submit composer-submit-stop"
                aria-label={isDecoupled && isS2Active ? 'Stop reply' : 'Stop'}
                title={
                  isDecoupled && isS2Active
                    ? 'Stop reply (keeps background task running)'
                    : 'Stop generating'
                }
                onClick={stop}
              >
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <rect x="2.25" y="2.25" width="7.5" height="7.5" rx="1.5" fill="currentColor" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                className="composer-submit"
                aria-label="Send message"
                title="Send (Enter)"
                disabled={!canSend}
                onClick={send}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M8 12.5V3.5M8 3.5L4.25 7.25M8 3.5L11.75 7.25"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
