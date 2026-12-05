/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from 'vitest'
import { ALL_PAGE_IDS, SETTINGS_NAV_GROUPS, parseSettingsPageHash } from './types.js'

describe('Settings multi-page routing', () => {
  it('splits settings cleanly across 7 dedicated pages in 3 sidebar groups', () => {
    expect(SETTINGS_NAV_GROUPS.map((g) => g.label)).toEqual(['Workspace', 'Agent', 'Data'])
    expect(ALL_PAGE_IDS).toEqual([
      'general',
      'providers',
      'models',
      'permissions',
      'mcp',
      'context',
      'backup',
    ])
  })

  it('parses valid URL hashes and rejects unknown hashes', () => {
    expect(parseSettingsPageHash('#providers')).toBe('providers')
    expect(parseSettingsPageHash('#MODELS')).toBe('models')
    expect(parseSettingsPageHash('permissions')).toBe('permissions')
    expect(parseSettingsPageHash('#unknown')).toBeNull()
    expect(parseSettingsPageHash('')).toBeNull()
  })
})
