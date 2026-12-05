import { useId, useState } from 'react'

export function ThinkingDisclosure({
  content,
  isLive,
}: {
  content: string
  isLive?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()

  if (!content && !isLive) return null

  const label = isLive ? 'Thinking…' : 'Thought'

  return (
    <div className={`thinking-disclosure${isLive ? ' thinking-live' : ''}`}>
      <button
        type="button"
        className="thinking-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <svg
          className={`thinking-chevron${expanded ? ' is-open' : ''}`}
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
        {isLive ? <span className="tool-spinner" aria-hidden="true" /> : null}
        <span>{label}</span>
      </button>
      {expanded ? (
        <div id={panelId} className="thinking-body">
          {content || '…'}
        </div>
      ) : null}
    </div>
  )
}
