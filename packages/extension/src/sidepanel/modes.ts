import type { ExecutionMode } from '@browser-agent/core'

export type AgentMode = 'ask' | 'act'
export type ActPolicy = 'approval' | 'auto'

export const ACT_POLICY_STORAGE_KEY = 'browser-agent.act-policy'

export const AGENT_MODES: readonly {
  value: AgentMode
  label: string
  description: string
}[] = [
  {
    value: 'ask',
    label: 'Ask',
    description: 'Read-only: inspect pages and answer questions without modifying the browser',
  },
  {
    value: 'act',
    label: 'Act',
    description: 'Browser automation: read, navigate, click, type, and interact with pages',
  },
] as const

export function agentModeFromExecutionMode(executionMode?: ExecutionMode): AgentMode {
  return executionMode === 'plan' ? 'ask' : 'act'
}

export function agentNameForMode(mode: AgentMode): 'browse' | 'act' {
  return mode === 'ask' ? 'browse' : 'act'
}

export function executionModeForAgentMode(
  mode: AgentMode,
  actPolicy: ActPolicy = 'approval',
): ExecutionMode {
  return mode === 'ask' ? 'plan' : actPolicy
}

export function normalizeActPolicy(value: unknown): ActPolicy {
  return value === 'auto' ? 'auto' : 'approval'
}
