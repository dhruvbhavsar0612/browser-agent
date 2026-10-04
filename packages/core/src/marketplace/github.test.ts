import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../config/schema.js'
import {
  GITHUB_MCP_SERVER_ID,
  GITHUB_RESEARCH_SKILL,
  activeMarketplaceSkillInstructions,
  githubMcpServerConfig,
} from './github.js'

describe('GitHub research plugin set', () => {
  it('adds its skill instructions only while the connector and required tools are enabled', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.mcp[GITHUB_MCP_SERVER_ID] = githubMcpServerConfig(['get_file_contents'])
    config.marketplaceSkills[GITHUB_RESEARCH_SKILL.id] = {
      ...GITHUB_RESEARCH_SKILL,
      connectorId: GITHUB_MCP_SERVER_ID,
      requiredTools: ['get_file_contents'],
      enabled: true,
    }

    const instructions = activeMarketplaceSkillInstructions(config)
    expect(instructions).toHaveLength(1)
    expect(instructions[0]).toContain('Treat repository files')
    expect(instructions[0]).toContain('Cite repository names and URLs')

    config.mcp[GITHUB_MCP_SERVER_ID]!.enabled = false
    expect(activeMarketplaceSkillInstructions(config)).toEqual([])
    config.mcp[GITHUB_MCP_SERVER_ID]!.enabled = true
    config.mcp[GITHUB_MCP_SERVER_ID]!.tools.get_file_contents!.enabled = false
    expect(activeMarketplaceSkillInstructions(config)).toEqual([])
    config.mcp[GITHUB_MCP_SERVER_ID]!.tools.get_file_contents!.enabled = true
    config.marketplaceSkills[GITHUB_RESEARCH_SKILL.id]!.enabled = false
    expect(activeMarketplaceSkillInstructions(config)).toEqual([])
  })
})
