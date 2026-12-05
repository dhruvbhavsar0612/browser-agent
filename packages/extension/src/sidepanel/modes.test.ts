import { describe, expect, it } from 'vitest'
import {
  AGENT_MODES,
  agentModeFromExecutionMode,
  agentNameForMode,
  executionModeForAgentMode,
  normalizeActPolicy,
} from './modes.js'

describe('Ask / Act modes', () => {
  it('exposes only Ask and Act modes', () => {
    expect(AGENT_MODES.map((m) => m.value)).toEqual(['ask', 'act'])
    expect(AGENT_MODES.map((m) => m.label)).toEqual(['Ask', 'Act'])
  })

  it('maps executionMode cleanly to Ask and Act', () => {
    expect(agentModeFromExecutionMode('plan')).toBe('ask')
    expect(agentModeFromExecutionMode('approval')).toBe('act')
    expect(agentModeFromExecutionMode('auto')).toBe('act')
    expect(agentModeFromExecutionMode(undefined)).toBe('act')
  })

  it('maps Ask and Act to backend agent names and execution modes', () => {
    expect(agentNameForMode('ask')).toBe('browse')
    expect(agentNameForMode('act')).toBe('act')

    expect(executionModeForAgentMode('ask', 'approval')).toBe('plan')
    expect(executionModeForAgentMode('ask', 'auto')).toBe('plan')
    expect(executionModeForAgentMode('act', 'approval')).toBe('approval')
    expect(executionModeForAgentMode('act', 'auto')).toBe('auto')
  })

  it('normalizes act policy safely', () => {
    expect(normalizeActPolicy('auto')).toBe('auto')
    expect(normalizeActPolicy('approval')).toBe('approval')
    expect(normalizeActPolicy('unknown')).toBe('approval')
  })
})
