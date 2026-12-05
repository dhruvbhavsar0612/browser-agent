import { useId, useState } from 'react'

export type ToolStreamEvent =
  | { kind: 'tool-call'; toolCallId: string; toolName: string; args?: unknown }
  | { kind: 'tool-result'; toolCallId: string; result?: unknown }

export type ToolGroup = {
  toolCallId: string
  toolName: string
  args?: unknown
  result?: unknown
  status: 'pending' | 'done' | 'error'
}

function formatJson(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function summarizeArgs(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null
  const record = args as Record<string, unknown>
  const candidates = [
    record.url,
    record.query,
    record.pattern,
    record.text,
    record.selector,
    record.refId,
    record.tabId != null ? `tab ${String(record.tabId)}` : undefined,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const cleaned = candidate.replace(/^https?:\/\//, '').trim()
      return cleaned.length > 36 ? `${cleaned.slice(0, 33)}…` : cleaned
    }
  }
  return null
}

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className={`tool-chevron${expanded ? ' is-open' : ''}`}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.5 2.75L7.75 6L4.5 9.25"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function StatusGlyph({ status }: { status: 'pending' | 'done' | 'error' }) {
  if (status === 'pending') {
    return <span className="tool-spinner" aria-hidden="true" />
  }
  if (status === 'error') {
    return (
      <svg
        className="tool-glyph tool-glyph-error"
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="6" cy="6" r="4.5" stroke="currentColor" strokeWidth="1.25" />
        <path d="M6 3.75v2.6" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        <circle cx="6" cy="8.45" r="0.65" fill="currentColor" />
      </svg>
    )
  }
  return (
    <svg
      className="tool-glyph tool-glyph-done"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M2.75 6.25L5 8.5L9.25 3.75"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ToolRow({ tool, nested = false }: { tool: ToolGroup; nested?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const hasDetails = tool.args != null || tool.result != null
  const running = tool.status === 'pending'
  const argPreview = summarizeArgs(tool.args)

  return (
    <div
      className={`tool-row${nested ? ' tool-row-nested' : ''}${running ? ' tool-row-running' : ''}`}
      role="listitem"
      aria-busy={running}
    >
      <button
        type="button"
        className="tool-toggle"
        aria-expanded={expanded}
        aria-controls={hasDetails || running ? panelId : undefined}
        disabled={!hasDetails && !running}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <Chevron expanded={expanded} />
        <StatusGlyph status={tool.status} />
        <span className="tool-name">{tool.toolName}</span>
        {argPreview ? <span className="tool-arg-preview">{argPreview}</span> : null}
        {tool.status === 'error' ? <span className="tool-state-error">Failed</span> : null}
      </button>

      {expanded && (hasDetails || running) ? (
        <div id={panelId} className="tool-details">
          {running && tool.args == null && tool.result == null ? (
            <div className="tool-detail-block">
              <span className="tool-detail-label">Status</span>
              <pre className="tool-detail-code">Running…</pre>
            </div>
          ) : null}
          {tool.args != null ? (
            <div className="tool-detail-block">
              <span className="tool-detail-label">Input</span>
              <pre className="tool-detail-code">{formatJson(tool.args)}</pre>
            </div>
          ) : null}
          {tool.result != null ? (
            <div className="tool-detail-block">
              <span className="tool-detail-label">Output</span>
              <pre className="tool-detail-code">{formatJson(tool.result)}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function ToolInspector({ tools }: { tools: ToolGroup[] }) {
  const [groupExpanded, setGroupExpanded] = useState(false)
  const groupPanelId = useId()

  if (tools.length === 0) return null

  if (tools.length === 1) {
    return (
      <div className="tool-list" role="list">
        <ToolRow tool={tools[0]!} />
      </div>
    )
  }

  const runningTool = [...tools].reverse().find((tool) => tool.status === 'pending')
  const errorCount = tools.filter((tool) => tool.status === 'error').length
  const doneCount = tools.filter((tool) => tool.status !== 'pending').length
  const groupStatus: 'pending' | 'done' | 'error' = runningTool
    ? 'pending'
    : errorCount > 0
      ? 'error'
      : 'done'

  const uniqueNames = [...new Set(tools.map((tool) => tool.toolName))]
  const previewNames =
    uniqueNames.length > 3
      ? `${uniqueNames.slice(0, 3).join(', ')} +${uniqueNames.length - 3}`
      : uniqueNames.join(', ')

  const summaryText = runningTool
    ? `Running ${runningTool.toolName} (${Math.min(doneCount + 1, tools.length)}/${tools.length})`
    : errorCount > 0
      ? `Used ${tools.length} tools (${errorCount} failed)`
      : `Used ${tools.length} tools`

  return (
    <div
      className={`tool-group${groupStatus === 'pending' ? ' tool-group-running' : ''}`}
      aria-busy={groupStatus === 'pending'}
    >
      <button
        type="button"
        className="tool-group-toggle"
        aria-expanded={groupExpanded}
        aria-controls={groupPanelId}
        onClick={() => setGroupExpanded((prev) => !prev)}
      >
        <Chevron expanded={groupExpanded} />
        <StatusGlyph status={groupStatus} />
        <span className="tool-group-summary">{summaryText}</span>
        {!runningTool ? <span className="tool-group-preview">{previewNames}</span> : null}
      </button>

      {groupExpanded ? (
        <div id={groupPanelId} className="tool-group-body" role="list">
          {tools.map((tool) => (
            <ToolRow key={tool.toolCallId} tool={tool} nested />
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function groupToolEvents(events: ToolStreamEvent[]): ToolGroup[] {
  const map = new Map<string, ToolGroup>()

  for (const event of events) {
    if (event.kind === 'tool-call') {
      const existing = map.get(event.toolCallId)
      map.set(event.toolCallId, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
        result: existing?.result,
        status: existing?.result != null ? 'done' : 'pending',
      })
    } else {
      const existing = map.get(event.toolCallId)
      const isError =
        event.result != null &&
        typeof event.result === 'object' &&
        'error' in (event.result as object)
      map.set(event.toolCallId, {
        toolCallId: event.toolCallId,
        toolName: existing?.toolName ?? 'tool',
        args: existing?.args,
        result: event.result,
        status: isError ? 'error' : 'done',
      })
    }
  }

  return [...map.values()]
}
