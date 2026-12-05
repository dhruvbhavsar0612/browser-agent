import { useState } from 'react'
import type { S2TaskSnapshot, SubagentSnapshot } from '@browser-agent/core'
import './ActivityDock.css'

export type ActivityDockProps = {
  task: S2TaskSnapshot | null
  subagents: SubagentSnapshot[]
  onStopTask: (taskId: string) => void
  onStopSubagent: (subagentId: string) => void
  onDismiss?: () => void
}

function isTaskActive(status: S2TaskSnapshot['status']): boolean {
  return (
    status === 'queued' ||
    status === 'planning' ||
    status === 'running' ||
    status === 'waiting_permission' ||
    status === 'handing_back'
  )
}

function isSubagentActive(status: SubagentSnapshot['status']): boolean {
  return status === 'starting' || status === 'running' || status === 'waiting_permission'
}

function taskStatusLabel(status: S2TaskSnapshot['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'planning':
      return 'Planning'
    case 'running':
      return 'Working'
    case 'waiting_permission':
      return 'Waiting for approval'
    case 'handing_back':
      return 'Handing back'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Stopped with error'
    case 'cancelled':
      return 'Cancelled'
    case 'interrupted':
      return 'Interrupted'
  }
}

export function ActivityDock({
  task,
  subagents,
  onStopTask,
  onStopSubagent,
  onDismiss,
}: ActivityDockProps) {
  const [expanded, setExpanded] = useState(false)

  if (!task && subagents.length === 0) return null

  const active = task ? isTaskActive(task.status) : subagents.some((s) => isSubagentActive(s.status))
  const actor =
    subagents.find((s) => s.role === 'actor' && isSubagentActive(s.status)) ??
    subagents.find((s) => s.role === 'actor')
  const readers = subagents.filter((s) => s.role === 'reader')
  const activeReadersCount = readers.filter((s) => isSubagentActive(s.status)).length

  const summaryParts: string[] = ['Orchestrator']
  if (actor && isSubagentActive(actor.status)) {
    summaryParts.push('1 actor')
  }
  if (activeReadersCount > 0) {
    summaryParts.push(`${activeReadersCount} ${activeReadersCount === 1 ? 'reader' : 'readers'}`)
  } else if (task) {
    summaryParts.push(taskStatusLabel(task.status))
  }

  const dotClass = active
    ? 'activity-dock-dot activity-dock-dot-live'
    : task?.status === 'completed'
      ? 'activity-dock-dot activity-dock-dot-ok'
      : 'activity-dock-dot activity-dock-dot-warn'

  return (
    <section className="activity-dock" aria-label="Background orchestrator activity">
      <div className="activity-dock-bar">
        <button
          type="button"
          className="activity-dock-summary-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className={dotClass} aria-hidden="true" />
          <span className="activity-dock-summary-text">{summaryParts.join(' · ')}</span>
          <span className="activity-dock-chevron" aria-hidden="true">
            {expanded ? '▴' : '▾'}
          </span>
        </button>

        <div className="activity-dock-actions">
          {active && task ? (
            <button
              type="button"
              className="activity-dock-stop"
              onClick={() => onStopTask(task.taskId)}
              title="Stop background orchestrator task (keeps chat open)"
            >
              Stop
            </button>
          ) : onDismiss ? (
            <button
              type="button"
              className="activity-dock-dismiss"
              onClick={onDismiss}
              aria-label="Dismiss completed background task"
              title="Dismiss"
            >
              ×
            </button>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div className="activity-dock-drawer">
          {task ? (
            <div className="activity-dock-task">
              <div className="activity-dock-task-head">
                <span className="activity-dock-task-title">{task.title}</span>
                {task.model ? <span className="activity-dock-model">{task.model}</span> : null}
              </div>
              {task.summary ? <p className="activity-dock-task-summary">{task.summary}</p> : null}
            </div>
          ) : null}

          {actor ? (
            <div className="activity-dock-actor">
              <div className="activity-dock-row-head">
                <span className="activity-dock-badge activity-dock-badge-actor">Actor</span>
                <span className="activity-dock-row-label">{actor.label}</span>
                {isSubagentActive(actor.status) ? (
                  <button
                    type="button"
                    className="activity-dock-mini-stop"
                    onClick={() => onStopSubagent(actor.subagentId)}
                  >
                    Stop
                  </button>
                ) : (
                  <span className="activity-dock-row-state">{actor.status}</span>
                )}
              </div>
              <div className="activity-dock-row-meta">
                {actor.activeTool ? (
                  <span>Running {actor.activeTool.toolName}…</span>
                ) : actor.error ? (
                  <span className="activity-dock-row-err">{actor.error}</span>
                ) : actor.resultSummary ? (
                  <span>{actor.resultSummary}</span>
                ) : (
                  <span>Exclusive page lock</span>
                )}
              </div>
            </div>
          ) : null}

          {readers.length > 0 ? (
            <ul className="activity-dock-readers">
              {readers.map((reader) => (
                <li key={reader.subagentId} className="activity-dock-reader-row">
                  <span className="activity-dock-badge activity-dock-badge-read">Read</span>
                  <span className="activity-dock-row-label" title={reader.label}>
                    {reader.label}
                  </span>
                  {reader.activeTool ? (
                    <span className="activity-dock-row-tool">{reader.activeTool.toolName}</span>
                  ) : (
                    <span className="activity-dock-row-state">{reader.status}</span>
                  )}
                  {isSubagentActive(reader.status) ? (
                    <button
                      type="button"
                      className="activity-dock-mini-stop"
                      onClick={() => onStopSubagent(reader.subagentId)}
                      aria-label={`Stop reader ${reader.label}`}
                    >
                      ×
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
