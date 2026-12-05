import {
  ActLeaseManager,
  AgentJobManager,
  CapabilityGuard,
  CredentialVault,
  MissingApiKeyError,
  PermissionEngine,
  ROLE_CAPABILITIES,
  buildHardRuleset,
  buildRunRuleset,
  appendBrowserToolSkill,
  activeMarketplaceSkillInstructions,
  compactStepMessagesIfNeeded,
  createMcpAiSdkTools,
  credentialSecretToApiKey,
  filterToolsByCapability,
  filterToolsByPermission,
  formatProviderErrorText,
  generateText,
  getAgent,
  getModel,
  isModelEnabled,
  listTools,
  parseModelRef,
  prepareSessionPrompt,
  resolveModelRef,
  resolveRoleModelRef,
  resolveProviderBaseURL,
  resolveReasoningProviderOptions,
  buildProviderRequestHeaders,
  runAgentLoop,
  toAiSdkTools,
  toModelMessages,
  type AppConfig,
  type ChatMessage,
  type CompactionStatus,
  type ConfigService,
  type Envelope,
  type ModelRef,
  type ModelsDevService,
  type PermissionAskEvent,
  type PermissionRequest,
  type RemoteMcpRegistry,
  type SessionStore,
  type StreamEvent,
  type TaskOutcome,
  COMPACTION_SUMMARY_SYSTEM_PROMPT,
  createResponse,
} from '@browser-agent/core'
import { createBrowserBridge } from '../browser/bridge.js'
import { BrowserCoordinator } from '../browser/coordinator.js'
import { detachAll } from '../browser/debugger.js'
import { acquireAgentIndicator, hideAllAgentIndicators } from '../browser/indicator.js'
import { bindSessionTab, getBoundTabId } from '../browser/session-tab.js'
import { createGroupForSession } from '../browser/tab-group.js'
import { startKeepalive, stopKeepalive, type MessageBus } from '../bus.js'
import { RunManager } from '../run-manager.js'

const browserBridge = createBrowserBridge()

export type AgentHandlerDeps = {
  config: ConfigService
  vault: CredentialVault
  sessions?: SessionStore
  models?: ModelsDevService
  permission?: PermissionEngine
  mcp?: RemoteMcpRegistry
}

export interface AgentRuntimeHandle {
  runManager: RunManager
  jobManager: AgentJobManager
  leaseManager: ActLeaseManager
  coordinator: BrowserCoordinator
  reconcileAfterRestart: () => Promise<string[]>
  onSuspend: () => Promise<void>
}

const activeRuns = new Map<string, AbortController>()

function systemWithSummary(
  system: string | undefined,
  summary: string | undefined,
): string | undefined {
  return (
    [
      system,
      summary
        ? `Durable summary of earlier conversation turns (original transcript remains stored):\n${summary}`
        : undefined,
    ]
      .filter(Boolean)
      .join('\n\n') || undefined
  )
}

function toPermissionAskEvent(request: PermissionRequest): PermissionAskEvent {
  return {
    kind: 'permission-ask',
    requestId: request.id,
    permission: request.permission,
    patterns: request.patterns,
    metadata: request.metadata,
    sessionId: request.sessionID,
    taskId: request.taskId,
    subagentId: request.subagentId,
    actorRole: request.actorRole,
    tabId: request.tabId,
    tabTitle: request.tabTitle,
    actionSummary: request.actionSummary,
  }
}

function attachMessageId(event: StreamEvent, messageId: string): StreamEvent {
  switch (event.kind) {
    case 'segment-start':
    case 'segment-end':
    case 'step-start':
    case 'step-end':
    case 'text-delta':
    case 'reasoning-delta':
    case 'tool-call':
    case 'tool-result':
    case 'error':
    case 'done':
      return { ...event, messageId }
    default:
      return event
  }
}

function isTaskActiveStatus(status: string): boolean {
  return (
    status === 'queued' ||
    status === 'planning' ||
    status === 'running' ||
    status === 'waiting_permission' ||
    status === 'handing_back'
  )
}

function buildHandbackPrompt(outcome: TaskOutcome): string {
  const statusLabel =
    outcome.status === 'completed'
      ? 'completed'
      : outcome.status === 'blocked'
        ? 'blocked / needs user input'
        : outcome.status === 'cancelled'
          ? 'cancelled'
          : 'failed'
  const lines = [
    `[Background System-2 Orchestrator update — task ${outcome.taskId} ${statusLabel}]`,
    `Original goal: ${outcome.goal}`,
    `Summary:\n${outcome.summary}`,
  ]
  if (outcome.error) {
    lines.push(`Error details: ${outcome.error}`)
  }
  if (outcome.subagentSummaries && outcome.subagentSummaries.length > 0) {
    lines.push(
      'Subagent results:\n' +
        outcome.subagentSummaries
          .map((s) => `- [${s.role}] ${s.label} (${s.status}): ${s.summary ?? 'no summary'}`)
          .join('\n'),
    )
  }
  lines.push(
    'Please report this outcome clearly and concisely to the user in your own voice. If it failed or is blocked, explain why and suggest the clearest next step.',
  )
  return lines.join('\n\n')
}

export function registerAgentHandlers(
  bus: MessageBus,
  deps: AgentHandlerDeps,
): AgentRuntimeHandle {
  const permission = deps.permission ?? new PermissionEngine()
  const leaseManager = new ActLeaseManager()
  const guard = new CapabilityGuard(leaseManager)
  const coordinator = new BrowserCoordinator(browserBridge, leaseManager)
  const runManager = new RunManager()

  const subscribedSessions = new Set<string>()
  const activeS1Sessions = new Set<string>()
  const pendingHandbacks = new Map<string, TaskOutcome[]>()
  const activeKeepaliveTasks = new Set<string>()

  const ensureSessionPermissionListener = (sessionId: string, fallbackPort?: chrome.runtime.Port) => {
    if (subscribedSessions.has(sessionId)) return
    subscribedSessions.add(sessionId)
    permission.addSessionListener(sessionId, {
      onAsk: (request) => {
        bus.pushStreamEvent(toPermissionAskEvent(request), {
          sessionId,
          port: fallbackPort,
        })
      },
      onResolved: (info) => {
        bus.pushStreamEvent(
          {
            kind: 'permission-resolved',
            requestId: info.requestId,
            sessionId: info.sessionID,
            resolution: info.resolution,
          },
          { sessionId, port: fallbackPort },
        )
      },
    })
  }

  async function resolveRuntimeModel(
    appConfig: AppConfig,
    modelRef: ModelRef,
    sessionId: string,
    requestId: string,
  ) {
    const credential = await deps.vault.get(modelRef.providerID)
    const providerConfig = appConfig.provider[modelRef.providerID]
    const baseURL = resolveProviderBaseURL(modelRef.providerID, providerConfig?.api)
    const errorContext = {
      providerId: modelRef.providerID,
      providerName: providerConfig?.name ?? modelRef.providerID,
      modelId: modelRef.modelID,
      baseURL,
      credentialType: credential?.type,
    }
    const requestHeaders = buildProviderRequestHeaders({
      providerID: modelRef.providerID,
      baseURL,
      sessionID: sessionId,
      requestID: requestId,
      headers: providerConfig?.options?.headers,
    })
    const model = await getModel(modelRef.providerID, modelRef.modelID, {
      apiKey: credential
        ? credentialSecretToApiKey(credential.secret, credential.type)
        : undefined,
      baseURL,
      headers: providerConfig?.options?.headers,
      name: providerConfig?.name ?? modelRef.providerID,
      sessionID: sessionId,
      requestID: requestId,
    })
    const modelConfig = providerConfig?.models[modelRef.modelID]
    const providerOptions = resolveReasoningProviderOptions(modelRef.providerID, modelConfig, {
      modelID: modelRef.modelID,
      baseURL,
      sessionID: sessionId,
    })
    return { model, requestHeaders, providerOptions, errorContext }
  }

  async function runSystem1HandbackTurn(outcome: TaskOutcome): Promise<void> {
    const sessionId = outcome.sessionId
    if (activeS1Sessions.has(sessionId)) {
      const queue = pendingHandbacks.get(sessionId) ?? []
      queue.unshift(outcome)
      pendingHandbacks.set(sessionId, queue)
      return
    }

    const requestId = crypto.randomUUID()
    const messageId = crypto.randomUUID()
    const controller = new AbortController()
    activeRuns.set(requestId, controller)
    activeS1Sessions.add(sessionId)
    runManager.registerSystem1({ requestId, messageId, sessionId, controller })

    let seq = 0
    const push = (event: StreamEvent) => {
      bus.pushStreamEvent(attachMessageId(event, messageId), {
        sessionId,
        id: requestId,
        seq,
      })
      seq += 1
    }

    startKeepalive()
    try {
      const appConfig = await deps.config.get()
      const session = deps.sessions ? await deps.sessions.getSession(sessionId) : null
      const modelRef = resolveRoleModelRef(appConfig, 'system1', {
        sessionModel: session?.model,
      })
      if (!modelRef || !isModelEnabled(appConfig, modelRef.providerID, modelRef.modelID)) {
        return
      }

      const triggeredBy =
        outcome.status === 'completed'
          ? 'system2-completion'
          : outcome.status === 'blocked'
            ? 'system2-question'
            : 'system2-error'

      bus.pushStreamEvent(
        {
          kind: 'assistant-turn-start',
          sessionId,
          messageId,
          requestId,
          source: 'system1-handback',
          taskId: outcome.taskId,
          triggeredBy,
        },
        { sessionId, id: requestId, seq: seq++ },
      )

      const { model, requestHeaders, providerOptions, errorContext } = await resolveRuntimeModel(
        appConfig,
        modelRef,
        sessionId,
        requestId,
      )

      const agentInfo = getAgent('system1', appConfig)
      const ruleset = buildRunRuleset({
        executionMode: appConfig.executionMode,
        agentRules: agentInfo?.permission,
        userPermission: appConfig.permission,
      })
      const hardRuleset = buildHardRuleset({
        executionMode: appConfig.executionMode,
        allowedCapabilities: ROLE_CAPABILITIES.system1,
      })
      const boundTabId = getBoundTabId(sessionId)
      const scopedBridge = coordinator.createScopedBridge({
        actorId: requestId,
        actorRole: 'system1',
        mode: 'readonly',
        signal: controller.signal,
      })

      const readTools = filterToolsByPermission(
        filterToolsByCapability(listTools(), ROLE_CAPABILITIES.system1),
        ruleset,
        [],
        hardRuleset,
      )
      const browserTools = toAiSdkTools(
        readTools,
        {
          sessionId,
          boundTabId,
          browser: scopedBridge,
          signal: controller.signal,
          actorId: requestId,
          actorRole: 'system1',
          allowedCapabilities: ROLE_CAPABILITIES.system1,
          guard,
          ask: (input) =>
            permission.ask({
              sessionID: sessionId,
              ruleset,
              hardRuleset,
              permission: input.permission,
              patterns: input.patterns,
              metadata: input.metadata,
              signal: controller.signal,
              runId: requestId,
              actorRole: 'system1',
            }),
        },
        { maxResultChars: appConfig.compaction.maxToolResultChars },
      )
      const controlTools = jobManager.createSystem1ControlTools(sessionId, {
        boundTabId,
        allowActDefault: appConfig.executionMode !== 'plan',
      })

      const systemPrompt =
        [agentInfo?.prompt, ...activeMarketplaceSkillInstructions(appConfig)]
          .filter((part): part is string => Boolean(part))
          .join('\n\n') || undefined

      const handbackPrompt = buildHandbackPrompt(outcome)
      let promptMessages = toModelMessages([{ role: 'user', content: handbackPrompt }])
      let promptSystem = systemPrompt

      if (deps.sessions) {
        const prepared = await prepareSessionPrompt({
          store: deps.sessions,
          sessionId,
          newestUserMessage: handbackPrompt,
          config: appConfig.compaction,
          system: systemPrompt,
          sourceModel: `${modelRef.providerID}/${modelRef.modelID}`,
          summarize: async (input) =>
            (
              await generateText({
                model,
                system: COMPACTION_SUMMARY_SYSTEM_PROMPT,
                prompt: input,
              })
            ).text,
        })
        promptMessages = prepared.messages
        promptSystem = systemWithSummary(systemPrompt, prepared.summary)
      }

      await runAgentLoop({
        model,
        messages: promptMessages,
        system: promptSystem,
        tools: { ...browserTools, ...controlTools },
        steps: agentInfo?.steps ?? 6,
        abortSignal: controller.signal,
        providerOptions: providerOptions as Parameters<typeof runAgentLoop>[0]['providerOptions'],
        headers: requestHeaders,
        formatError: (err) => formatProviderErrorText(err, errorContext),
        onEvent: push,
        session: deps.sessions
          ? {
              store: deps.sessions,
              sessionId,
              skipPersistUserMessage: true,
              assistantMessageId: messageId,
            }
          : undefined,
      })
    } catch (err) {
      push({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      activeRuns.delete(requestId)
      activeS1Sessions.delete(sessionId)
      runManager.clearSystem1(sessionId, requestId)
      await coordinator.cleanupRun(requestId)
      stopKeepalive()
      void drainHandbacks(sessionId)
    }
  }

  async function drainHandbacks(sessionId: string): Promise<void> {
    if (activeS1Sessions.has(sessionId)) return
    const queue = pendingHandbacks.get(sessionId)
    if (!queue || queue.length === 0) return
    const next = queue.shift()!
    if (queue.length === 0) pendingHandbacks.delete(sessionId)
    await runSystem1HandbackTurn(next)
  }

  const jobManager = new AgentJobManager({
    leaseManager,
    guard,
    sessions: deps.sessions,
    defaultLeaseScope: 'browser',
    resolveRoleEnv: async (input) => {
      const appConfig = await deps.config.get()
      const session = deps.sessions ? await deps.sessions.getSession(input.sessionId) : null
      const modelRef = resolveRoleModelRef(appConfig, input.role, {
        sessionModel: session?.model,
      })
      if (!modelRef) {
        throw new Error(`No enabled model configured for role "${input.role}".`)
      }
      if (!isModelEnabled(appConfig, modelRef.providerID, modelRef.modelID)) {
        throw new Error(
          `Model "${modelRef.providerID}/${modelRef.modelID}" for role "${input.role}" is disabled.`,
        )
      }

      const { model, requestHeaders, providerOptions, errorContext } = await resolveRuntimeModel(
        appConfig,
        modelRef,
        input.sessionId,
        input.runId,
      )

      const agentInfo = getAgent(input.role, appConfig)
      const ruleset = buildRunRuleset({
        executionMode: appConfig.executionMode,
        agentRules: agentInfo?.permission,
        userPermission: appConfig.permission,
      })
      const hardRuleset = buildHardRuleset({
        executionMode: appConfig.executionMode,
        allowedCapabilities: input.allowedCapabilities,
      })

      ensureSessionPermissionListener(input.sessionId)

      const scopedBridge = coordinator.createScopedBridge({
        actorId: input.runId,
        actorRole: input.role,
        mode: input.role === 'reader' || !input.allowedCapabilities.has('act') ? 'readonly' : 'actor',
        leaseScope: input.leaseScope,
        leaseToken: input.leaseToken,
        getLeaseToken: input.getLeaseToken,
        signal: input.signal,
      })

      const boundTabId = input.boundTabId ?? getBoundTabId(input.sessionId)
      const tabInfo = boundTabId != null ? await scopedBridge.tabsGet(boundTabId).catch(() => null) : null

      const availableTools = filterToolsByPermission(
        filterToolsByCapability(listTools(), input.allowedCapabilities),
        ruleset,
        [],
        hardRuleset,
      )

      const browserTools = toAiSdkTools(
        availableTools,
        {
          sessionId: input.sessionId,
          tabId: input.boundTabId,
          boundTabId,
          browser: scopedBridge,
          signal: input.signal,
          actorId: input.runId,
          actorRole: input.role,
          allowedCapabilities: input.allowedCapabilities,
          leaseScope: input.leaseScope,
          leaseToken: input.leaseToken,
          getLeaseToken: input.getLeaseToken,
          guard,
          ask: (askInput) =>
            permission.ask({
              sessionID: input.sessionId,
              ruleset,
              hardRuleset,
              permission: askInput.permission,
              patterns: askInput.patterns,
              metadata: askInput.metadata,
              signal: input.signal,
              runId: input.runId,
              taskId: input.role === 'system2' ? input.runId : input.parentRunId,
              subagentId: input.role === 'system2' ? undefined : input.runId,
              actorRole: input.role,
              tabId: boundTabId,
              tabTitle: tabInfo?.title,
              actionSummary: `${askInput.permission}${askInput.patterns.length ? ` (${askInput.patterns.join(', ')})` : ''}`,
            }),
        },
        { maxResultChars: appConfig.compaction.maxToolResultChars },
      )

      const remoteTools = deps.mcp
        ? await createMcpAiSdkTools({
            registry: deps.mcp,
            appConfig,
            permission,
            ruleset,
            hardRuleset,
            sessionId: input.sessionId,
            signal: input.signal,
            maxResultChars: appConfig.compaction.maxToolResultChars,
            occupiedNames: Object.keys(browserTools),
            allowedCapabilities: input.allowedCapabilities,
            actorId: input.runId,
            actorRole: input.role,
            leaseScope: input.leaseScope,
            leaseToken: input.leaseToken,
            getLeaseToken: input.getLeaseToken,
            guard,
          })
        : { tools: {}, metadata: {}, errors: [] }

      let systemPrompt =
        [
          input.role === 'reader'
            ? agentInfo?.prompt
            : appendBrowserToolSkill(agentInfo?.prompt, input.role),
          ...activeMarketplaceSkillInstructions(appConfig),
        ]
          .filter((part): part is string => Boolean(part))
          .join('\n\n') || undefined

      if (tabInfo) {
        systemPrompt =
          `${systemPrompt ?? ''}\n\nActive tab: "${tabInfo.title}" — ${tabInfo.url} (tabId ${tabInfo.id})`.trim()
      }

      return {
        model,
        modelRef: `${modelRef.providerID}/${modelRef.modelID}`,
        system: systemPrompt,
        tools: { ...browserTools, ...remoteTools.tools },
        steps: agentInfo?.steps ?? (input.role === 'system2' ? 16 : input.role === 'actor' ? 10 : 6),
        providerOptions: providerOptions as Parameters<typeof runAgentLoop>[0]['providerOptions'],
        headers: requestHeaders,
        formatError: (err) => formatProviderErrorText(err, errorContext),
        cleanup: async () => {
          permission.cancelPending({ runId: input.runId })
          await coordinator.cleanupRun(input.runId)
        },
      }
    },
    onTaskUpdate: (sessionId, task) => {
      runManager.upsertTask(task)
      if (isTaskActiveStatus(task.status)) {
        if (!activeKeepaliveTasks.has(task.taskId)) {
          activeKeepaliveTasks.add(task.taskId)
          startKeepalive()
        }
      } else if (activeKeepaliveTasks.delete(task.taskId)) {
        stopKeepalive()
      }
      bus.pushStreamEvent({ kind: 's2-task-update', task }, { sessionId })
    },
    onSubagentUpdate: (sessionId, subagent) => {
      runManager.upsertSubagent(subagent)
      bus.pushStreamEvent({ kind: 'subagent-update', subagent }, { sessionId })
    },
    onHandback: (outcome) => {
      bus.pushStreamEvent(
        {
          kind: 'handback',
          sessionId: outcome.sessionId,
          taskId: outcome.taskId,
          status: outcome.status === 'blocked' ? 'needs_input' : outcome.status,
          summary: outcome.summary,
        },
        { sessionId: outcome.sessionId },
      )
    },
    onJobSettled: (outcome) => {
      const queue = pendingHandbacks.get(outcome.sessionId) ?? []
      queue.push(outcome)
      pendingHandbacks.set(outcome.sessionId, queue)
      void drainHandbacks(outcome.sessionId)
    },
  })

  bus.onPort('session.subscribe', (message, port) => {
    const payload = (message.payload ?? {}) as { sessionId?: string }
    const sessionId = payload.sessionId
    if (!sessionId) {
      port.postMessage(
        createResponse(message, 'session.subscribe', { ok: false, error: 'Missing sessionId' }),
      )
      return
    }
    bus.subscribePort(sessionId, port)
    ensureSessionPermissionListener(sessionId, port)
    const activeS1 = runManager.getActiveSystem1(sessionId)
    bus.pushStreamEvent(
      {
        kind: 'runtime-snapshot',
        sessionId,
        activeSystem1RequestId: activeS1?.requestId ?? null,
        activeSystem1MessageId: activeS1?.messageId ?? null,
        tasks: runManager.listTasks(sessionId),
        subagents: runManager.listSubagents(sessionId),
        pendingPermissions: permission.listPending(sessionId).map(toPermissionAskEvent),
      },
      { port, sessionId },
    )
    port.postMessage(createResponse(message, 'session.subscribe', { ok: true }))
  })

  bus.onPort('session.unsubscribe', (message, port) => {
    const payload = (message.payload ?? {}) as { sessionId?: string }
    if (payload.sessionId) {
      bus.unsubscribePort(payload.sessionId, port)
    }
    port.postMessage(createResponse(message, 'session.unsubscribe', { ok: true }))
  })

  bus.on('agent.stop', (message) => {
    const payload = (message.payload ?? {}) as { id?: string }
    const runId = payload.id ?? message.id
    activeRuns.get(runId)?.abort()
    activeRuns.delete(runId)
    permission.cancelPending({ runId })
    void coordinator.cleanupRun(runId)
    if (activeRuns.size === 0 && !runManager.hasAnyActiveRun()) {
      void detachAll()
      void hideAllAgentIndicators()
    }
    return createResponse(message, 'agent.stop', { ok: true })
  })

  bus.on('orchestrator.stop', (message) => {
    const payload = (message.payload ?? {}) as {
      sessionId?: string
      scope?: 'system1' | 'system2' | 'subagent' | 'all'
      requestId?: string
      taskId?: string
      subagentId?: string
    }
    const scope = payload.scope ?? 'all'
    const sessionId = payload.sessionId

    if ((scope === 'system1' || scope === 'all') && sessionId) {
      runManager.abortSystem1(sessionId, payload.requestId)
    }
    if (payload.requestId && (scope === 'system1' || scope === 'all')) {
      activeRuns.get(payload.requestId)?.abort()
      activeRuns.delete(payload.requestId)
    }
    if (scope === 'subagent' && sessionId && payload.subagentId) {
      jobManager.cancelSubagent(sessionId, payload.subagentId)
      permission.cancelPending({ runId: payload.subagentId })
    }
    if ((scope === 'system2' || scope === 'all') && sessionId) {
      jobManager.cancelJob(sessionId, payload.taskId)
      permission.cancelPending({ sessionID: sessionId })
    }
    return createResponse(message, 'orchestrator.stop', { ok: true })
  })

  bus.on('permission.list', (message) => {
    const payload = (message.payload ?? {}) as { sessionId?: string }
    return createResponse(
      message,
      'permission.list',
      permission.listPending(payload.sessionId).map(toPermissionAskEvent),
    )
  })

  bus.on('permission.reply', (message) => {
    const payload = (message.payload ?? {}) as {
      id?: string
      response?: 'once' | 'always' | 'reject'
    }
    if (!payload.id || !payload.response) {
      return createResponse(message, 'permission.reply', {
        ok: false,
        error: 'Missing permission reply id or response',
      })
    }
    try {
      permission.reply({ id: payload.id, response: payload.response })
      return createResponse(message, 'permission.reply', { ok: true })
    } catch (err) {
      return createResponse(message, 'permission.reply', {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })

  bus.onPort('agent.prompt', async (message: Envelope, port) => {
    const payload = (message.payload ?? {}) as {
      messages?: ChatMessage[]
      agent?: string
      sessionId?: string
      tabId?: number
    }
    const requestId = message.id
    const messageId = crypto.randomUUID()
    const controller = new AbortController()
    activeRuns.set(requestId, controller)

    let seq = 0
    let sessionIdForCleanup: string | undefined
    let isDecoupledRun = false

    const push = (event: StreamEvent) => {
      const tagged = isDecoupledRun ? attachMessageId(event, messageId) : event
      bus.pushStreamEvent(tagged, {
        port,
        sessionId: isDecoupledRun ? sessionIdForCleanup : undefined,
        id: requestId,
        seq,
      })
      seq += 1
    }

    let activeErrorContext: {
      providerId?: string
      providerName?: string
      modelId?: string
      baseURL?: string
      credentialType?: 'api' | 'oauth'
    } = {}

    startKeepalive()
    try {
      const appConfig = await deps.config.get()
      const requestedAgent = payload.agent ?? (appConfig.decoupledMode ? 'system1' : 'act')
      isDecoupledRun = appConfig.decoupledMode || requestedAgent === 'system1'
      const agentName = isDecoupledRun ? 'system1' : requestedAgent
      const agentInfo = getAgent(agentName, appConfig)
      const session =
        payload.sessionId && deps.sessions
          ? await deps.sessions.getSession(payload.sessionId)
          : null

      const modelRef = isDecoupledRun
        ? resolveRoleModelRef(appConfig, 'system1', { sessionModel: session?.model })
        : resolveModelRef(appConfig, agentName, session?.model)

      if (!modelRef) {
        push({
          kind: 'error',
          message: 'No model selected. Choose a default model in Settings.',
        })
        port.postMessage(createResponse(message, 'agent.prompt', { ok: false }))
        return
      }
      if (!isModelEnabled(appConfig, modelRef.providerID, modelRef.modelID)) {
        push({
          kind: 'error',
          message: `The selected model "${modelRef.providerID}/${modelRef.modelID}" is disabled. Enable it in Settings or choose another model for this chat.`,
        })
        port.postMessage(createResponse(message, 'agent.prompt', { ok: false }))
        return
      }

      const messages = payload.messages ?? []
      const newestUserMessage = [...messages]
        .reverse()
        .find((item) => item.role === 'user')
        ?.content.trim()
      if (!newestUserMessage) {
        push({ kind: 'error', message: 'No messages to send.' })
        port.postMessage(createResponse(message, 'agent.prompt', { ok: false }))
        return
      }

      const sessionId = payload.sessionId ?? requestId
      sessionIdForCleanup = sessionId

      if (isDecoupledRun) {
        activeS1Sessions.add(sessionId)
        runManager.registerSystem1({ requestId, messageId, sessionId, controller })
        bus.subscribePort(sessionId, port)
        ensureSessionPermissionListener(sessionId, port)
        bus.pushStreamEvent(
          {
            kind: 'assistant-turn-start',
            sessionId,
            messageId,
            requestId,
            source: 'system1',
            triggeredBy: 'user',
          },
          { port, sessionId, id: requestId, seq: seq++ },
        )
      }

      const { model, requestHeaders, providerOptions, errorContext } = await resolveRuntimeModel(
        appConfig,
        modelRef,
        sessionId,
        requestId,
      )
      activeErrorContext = errorContext

      const ruleset = buildRunRuleset({
        executionMode: appConfig.executionMode,
        agentRules: agentInfo?.permission,
        userPermission: appConfig.permission,
      })
      const allowedCapabilities = isDecoupledRun ? ROLE_CAPABILITIES.system1 : undefined
      const hardRuleset = buildHardRuleset({
        executionMode: appConfig.executionMode,
        allowedCapabilities,
      })

      if (!isDecoupledRun) {
        permission.onAsk((request) => {
          push(toPermissionAskEvent(request))
        })
      }

      if (payload.tabId != null) {
        bindSessionTab(sessionId, payload.tabId)
        void createGroupForSession(sessionId, payload.tabId)
        if (!isDecoupledRun) void acquireAgentIndicator(payload.tabId, requestId)
      }
      const boundTabId = payload.tabId ?? getBoundTabId(sessionId)
      if (!isDecoupledRun && boundTabId != null && payload.tabId == null) {
        void acquireAgentIndicator(boundTabId, requestId)
      }

      const activeBridge = isDecoupledRun
        ? coordinator.createScopedBridge({
            actorId: requestId,
            actorRole: 'system1',
            mode: 'readonly',
            signal: controller.signal,
          })
        : browserBridge

      const capabilityFiltered = allowedCapabilities
        ? filterToolsByCapability(listTools(), allowedCapabilities)
        : listTools()
      const availableTools = filterToolsByPermission(capabilityFiltered, ruleset, [], hardRuleset)

      let systemPrompt =
        [
          isDecoupledRun
            ? agentInfo?.prompt
            : appendBrowserToolSkill(agentInfo?.prompt, agentName),
          ...activeMarketplaceSkillInstructions(appConfig),
        ]
          .filter((part): part is string => Boolean(part))
          .join('\n\n') || undefined

      if (boundTabId != null) {
        const tab = await activeBridge.tabsGet(boundTabId)
        if (tab) {
          systemPrompt =
            `${systemPrompt ?? ''}\n\nActive tab: "${tab.title}" — ${tab.url} (tabId ${tab.id})`.trim()
        }
      }

      if (isDecoupledRun) {
        const activeJob = jobManager.getActiveJob(sessionId)
        if (activeJob) {
          systemPrompt =
            `${systemPrompt ?? ''}\n\nCurrently active System-2 background task: ${activeJob.taskId} ("${activeJob.title}", status: ${activeJob.status}). Use task_status, task_steer, or task_cancel if the user asks about or changes this work.`.trim()
        }
      }

      const browserTools = toAiSdkTools(
        availableTools,
        {
          sessionId,
          tabId: payload.tabId,
          boundTabId,
          browser: activeBridge,
          signal: controller.signal,
          ...(isDecoupledRun
            ? {
                actorId: requestId,
                actorRole: 'system1' as const,
                allowedCapabilities: ROLE_CAPABILITIES.system1,
                guard,
              }
            : {}),
          ask: (input) =>
            permission.ask({
              sessionID: sessionId,
              ruleset,
              hardRuleset,
              permission: input.permission,
              patterns: input.patterns,
              metadata: input.metadata,
              signal: controller.signal,
              runId: requestId,
              actorRole: isDecoupledRun ? 'system1' : undefined,
            }),
        },
        { maxResultChars: appConfig.compaction.maxToolResultChars },
      )
      const remoteTools = deps.mcp
        ? await createMcpAiSdkTools({
            registry: deps.mcp,
            appConfig,
            permission,
            ruleset,
            hardRuleset,
            sessionId,
            signal: controller.signal,
            maxResultChars: appConfig.compaction.maxToolResultChars,
            occupiedNames: Object.keys(browserTools),
            ...(isDecoupledRun
              ? {
                  allowedCapabilities: ROLE_CAPABILITIES.system1,
                  actorId: requestId,
                  actorRole: 'system1' as const,
                  guard,
                }
              : {}),
          })
        : { tools: {}, metadata: {}, errors: [] }

      const controlTools = isDecoupledRun
        ? jobManager.createSystem1ControlTools(sessionId, {
            boundTabId,
            allowActDefault: appConfig.executionMode !== 'plan',
          })
        : {}

      const tools = { ...browserTools, ...remoteTools.tools, ...controlTools }
      if (remoteTools.errors.length) {
        console.warn('[browser-agent] unavailable MCP servers', remoteTools.errors)
      }

      let promptMessages = toModelMessages(messages)
      let promptSystem = systemPrompt
      const activeModelRef = `${modelRef.providerID}/${modelRef.modelID}`
      let discoveredContext: number | undefined
      try {
        discoveredContext = (
          await deps.models?.getCachedProvider(modelRef.providerID)
        )?.provider.models.find((item) => item.id === modelRef.modelID)?.context
      } catch {
        discoveredContext = undefined
      }

      const summarize = async (input: string): Promise<string> => {
        const compactAgentPrompt =
          getAgent('compact', appConfig)?.prompt ?? COMPACTION_SUMMARY_SYSTEM_PROMPT
        const system = `${COMPACTION_SUMMARY_SYSTEM_PROMPT}\n\n${compactAgentPrompt}`
        let summaryModel = model

        if (appConfig.small_model) {
          try {
            const smallRef = parseModelRef(appConfig.small_model)
            if (!isModelEnabled(appConfig, smallRef.providerID, smallRef.modelID)) {
              throw new Error('Configured small model is not enabled')
            }
            const smallCredential = await deps.vault.get(smallRef.providerID)
            const smallProvider = appConfig.provider[smallRef.providerID]
            const smallBaseURL = resolveProviderBaseURL(smallRef.providerID, smallProvider?.api)
            summaryModel = await getModel(smallRef.providerID, smallRef.modelID, {
              apiKey: smallCredential
                ? credentialSecretToApiKey(smallCredential.secret, smallCredential.type)
                : undefined,
              baseURL: smallBaseURL,
              headers: smallProvider?.options?.headers,
              name: smallProvider?.name ?? smallRef.providerID,
              sessionID: sessionId,
              requestID: requestId,
            })
          } catch {
            summaryModel = model
          }
        }

        try {
          return (await generateText({ model: summaryModel, system, prompt: input })).text
        } catch (error) {
          if (summaryModel === model) throw error
          return (await generateText({ model, system, prompt: input })).text
        }
      }

      const reportCompaction = (status: CompactionStatus) => {
        push({
          kind: 'compaction',
          status: status.status,
          message:
            status.status === 'started'
              ? 'Compacting earlier conversation turns…'
              : status.status === 'completed'
                ? `Compacted ${status.compactedMessages} older messages.`
                : `Compaction failed; continuing with existing context: ${status.message}`,
          epoch: status.status === 'completed' ? status.epoch : undefined,
        })
      }

      if (payload.sessionId) {
        if (!deps.sessions) {
          throw new Error('Session transcript store is unavailable.')
        }
        const prepared = await prepareSessionPrompt({
          store: deps.sessions,
          sessionId: payload.sessionId,
          newestUserMessage,
          discoveredContext,
          config: appConfig.compaction,
          system: systemPrompt,
          sourceModel: activeModelRef,
          summarize,
          onCompaction: reportCompaction,
        })
        promptMessages = prepared.messages
        promptSystem = systemWithSummary(systemPrompt, prepared.summary)
        await deps.sessions.updateSession(payload.sessionId, { model: activeModelRef })
      }

      await runAgentLoop({
        model,
        messages: promptMessages,
        system: promptSystem,
        tools,
        steps: agentInfo?.steps ?? 5,
        abortSignal: controller.signal,
        providerOptions: providerOptions as Parameters<typeof runAgentLoop>[0]['providerOptions'],
        headers: requestHeaders,
        formatError: (err) => formatProviderErrorText(err, activeErrorContext),
        prepareStep: async ({ stepNumber, messages: stepMessages }) => {
          if (stepNumber === 0) return {}
          return compactStepMessagesIfNeeded({
            messages: stepMessages,
            system: promptSystem,
            discoveredContext,
            config: appConfig.compaction,
            summarize,
            onCompaction: reportCompaction,
          })
        },
        onEvent: push,
        session:
          payload.sessionId && deps.sessions
            ? {
                store: deps.sessions,
                sessionId: payload.sessionId,
                ...(isDecoupledRun ? { assistantMessageId: messageId } : {}),
              }
            : undefined,
        onContextOverflow:
          payload.sessionId && deps.sessions
            ? async () => {
                push({
                  kind: 'compaction',
                  status: 'retrying',
                  message: 'Context limit reached. Compacting and retrying once…',
                })
                const retry = await prepareSessionPrompt({
                  store: deps.sessions!,
                  sessionId: payload.sessionId!,
                  discoveredContext,
                  config: appConfig.compaction,
                  system: systemPrompt,
                  sourceModel: activeModelRef,
                  force: true,
                  summarize,
                  onCompaction: reportCompaction,
                })
                if (!retry.compacted) return null
                return {
                  messages: retry.messages,
                  system: systemWithSummary(systemPrompt, retry.summary),
                }
              }
            : undefined,
        doomLoop: {
          threshold: 3,
          onDetect: async (info) => {
            try {
              await permission.ask({
                sessionID: sessionId,
                ruleset,
                hardRuleset,
                permission: 'doom_loop',
                patterns: ['*'],
                metadata: info,
                signal: controller.signal,
                runId: requestId,
              })
              return 'continue'
            } catch {
              return 'stop'
            }
          },
        },
      })

      port.postMessage(createResponse(message, 'agent.prompt', { ok: true }))
    } catch (err) {
      const messageText =
        err instanceof MissingApiKeyError
          ? err.message
          : formatProviderErrorText(err, activeErrorContext)
      push({ kind: 'error', message: messageText })
      port.postMessage(createResponse(message, 'agent.prompt', { ok: false, error: messageText }))
    } finally {
      activeRuns.delete(requestId)
      if (isDecoupledRun && sessionIdForCleanup) {
        activeS1Sessions.delete(sessionIdForCleanup)
        runManager.clearSystem1(sessionIdForCleanup, requestId)
      }
      await coordinator.cleanupRun(requestId)
      stopKeepalive()
      if (isDecoupledRun && sessionIdForCleanup) {
        void drainHandbacks(sessionIdForCleanup)
      }
    }
  })

  return {
    runManager,
    jobManager,
    leaseManager,
    coordinator,
    reconcileAfterRestart: () => runManager.reconcileAfterRestart(),
    onSuspend: async () => {
      jobManager.cancelAll()
      await runManager.onSuspend()
    },
  }
}

/** Test helper — clear in-flight abort controllers. */
export function resetAgentRunsForTests(): void {
  for (const controller of activeRuns.values()) {
    controller.abort()
  }
  activeRuns.clear()
}
