/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { ToolInspector } from './ToolInspector.js'

describe('ToolInspector collapsible behavior', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('keeps a single tool call collapsed by default and toggles input/output details', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(
        createElement(ToolInspector, {
          tools: [
            {
              toolCallId: 'call-1',
              toolName: 'page_read',
              args: { tabId: 4 },
              result: { title: 'Linear' },
              status: 'done',
            },
          ],
        }),
      )
    })

    const toggle = host.querySelector('.tool-toggle') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.tool-details')).toBeNull()

    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(host.textContent).toContain('Linear')

    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('.tool-details')).toBeNull()

    root.unmount()
  })

  it('groups sequential tool calls into a single collapsed summary and expands nested collapsible rows', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(
        createElement(ToolInspector, {
          tools: [
            {
              toolCallId: 'c1',
              toolName: 'tabs_list',
              args: {},
              result: [{ id: 1 }],
              status: 'done',
            },
            {
              toolCallId: 'c2',
              toolName: 'page_read',
              args: { tabId: 1 },
              result: { ok: true },
              status: 'done',
            },
            {
              toolCallId: 'c3',
              toolName: 'click',
              args: { refId: 'ref_4' },
              result: { clicked: true },
              status: 'done',
            },
          ],
        }),
      )
    })

    const groupToggle = host.querySelector('.tool-group-toggle') as HTMLButtonElement
    expect(groupToggle).not.toBeNull()
    expect(groupToggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).toContain('Used 3 tools')
    expect(host.querySelector('.tool-group-body')).toBeNull()

    // Expand sequential group
    await act(async () => {
      groupToggle.click()
    })
    expect(groupToggle.getAttribute('aria-expanded')).toBe('true')
    const nestedToggles = host.querySelectorAll<HTMLButtonElement>('.tool-row-nested .tool-toggle')
    expect(nestedToggles.length).toBe(3)
    expect(nestedToggles[2]!.getAttribute('aria-expanded')).toBe('false')

    // Expand third tool inside the group
    await act(async () => {
      nestedToggles[2]!.click()
    })
    expect(nestedToggles[2]!.getAttribute('aria-expanded')).toBe('true')
    expect(host.textContent).toContain('ref_4')

    root.unmount()
  })

  it('stays collapsed while a sequential tool run is in progress and shows active step', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(
        createElement(ToolInspector, {
          tools: [
            {
              toolCallId: 'c1',
              toolName: 'page_read',
              status: 'done',
              result: { ok: true },
            },
            {
              toolCallId: 'c2',
              toolName: 'click',
              status: 'pending',
              args: { refId: 'ref_9' },
            },
          ],
        }),
      )
    })

    const groupToggle = host.querySelector('.tool-group-toggle') as HTMLButtonElement
    expect(groupToggle.getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).toContain('Running click (2/2)')
    root.unmount()
  })
})
