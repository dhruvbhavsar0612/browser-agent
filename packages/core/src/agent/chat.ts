import { streamText, type ModelMessage } from 'ai'
import type { AppConfig } from '../config/schema.js'
import type { ActorRole } from './lease.js'
import { getModel, type GetModelOptions } from '../provider/factory.js'

export type ChatRole = 'user' | 'assistant'

export type ChatMessage = {
  role: ChatRole
  content: string
}

export type ModelRef = {
  providerID: string
  modelID: string
}

export function parseModelRef(ref: string): ModelRef {
  const slash = ref.indexOf('/')
  if (slash <= 0 || slash === ref.length - 1) {
    throw new Error(`Invalid model ref "${ref}". Expected "providerID/modelID".`)
  }
  return {
    providerID: ref.slice(0, slash),
    modelID: ref.slice(slash + 1),
  }
}

/**
 * Resolve provider + model in session > agent override > global default order.
 * A session pin is user-selected and must remain stable if either global
 * setting changes later.
 */
export function resolveModelRef(
  config: AppConfig,
  agentName = 'browse',
  sessionModel?: string,
): ModelRef | undefined {
  if (sessionModel) {
    return parseModelRef(sessionModel)
  }
  const agentModel = config.agent[agentName]?.model
  if (agentModel) {
    return { providerID: agentModel.providerID, modelID: agentModel.modelID }
  }
  if (config.model) {
    return parseModelRef(config.model)
  }
  return undefined
}

/**
 * Role-aware model routing for the decoupled System-1 / System-2 / subagent architecture.
 * Prevents a fast System-1 session pin from overriding the System-2 orchestrator model.
 */
export function resolveRoleModelRef(
  config: AppConfig,
  role: ActorRole,
  opts?: { agentName?: string; sessionModel?: string },
): ModelRef | undefined {
  const agentModel = opts?.agentName ? config.agent[opts.agentName]?.model : undefined
  const fromAgent = agentModel
    ? { providerID: agentModel.providerID, modelID: agentModel.modelID }
    : undefined

  const first = (...candidates: Array<string | ModelRef | undefined>): ModelRef | undefined => {
    for (const candidate of candidates) {
      if (!candidate) continue
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed) return parseModelRef(trimmed)
      } else {
        return candidate
      }
    }
    return undefined
  }

  switch (role) {
    case 'system1':
      return first(
        opts?.sessionModel,
        config.routing?.system1Model,
        config.agent.system1?.model,
        fromAgent,
        config.model,
      )
    case 'system2':
      return first(
        config.routing?.system2Model,
        config.agent.system2?.model,
        fromAgent,
        opts?.sessionModel,
        config.model,
      )
    case 'reader':
      return first(
        config.routing?.researchModel,
        config.agent.reader?.model,
        fromAgent,
        config.small_model,
        config.routing?.system2Model,
        opts?.sessionModel,
        config.model,
      )
    case 'actor':
      return first(
        config.routing?.actorModel,
        config.agent.actor?.model,
        fromAgent,
        config.routing?.system2Model,
        opts?.sessionModel,
        config.model,
      )
  }
}

export function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content,
  }))
}

export type StreamChatOptions = {
  modelRef: ModelRef
  messages: ChatMessage[]
  apiKey?: string
  getModelOptions?: GetModelOptions
  abortSignal?: AbortSignal
  system?: string
}

/** Yield incremental assistant text from streamText. */
export async function* streamChatText(
  options: StreamChatOptions,
): AsyncGenerator<string, void, undefined> {
  const { providerID, modelID } = options.modelRef
  const model = await getModel(providerID, modelID, {
    ...options.getModelOptions,
    apiKey: options.apiKey ?? options.getModelOptions?.apiKey,
  })

  const result = streamText({
    model,
    messages: toModelMessages(options.messages),
    system: options.system,
    abortSignal: options.abortSignal,
  })

  for await (const chunk of result.textStream) {
    if (chunk) {
      yield chunk
    }
  }
}
