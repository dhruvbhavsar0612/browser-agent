import { Fragment, useMemo, useState } from 'react'
import './ErrorBanner.css'

type ParsedError = {
  title: string
  summary?: string
  fix?: string
  details?: string
}

function parseErrorMessage(raw: string): ParsedError {
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (lines.length <= 1) {
    return { title: lines[0] ?? 'Something went wrong.' }
  }

  let fix: string | undefined
  let details: string | undefined
  const bodyLines: string[] = []

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (/^How to fix:/i.test(line)) {
      fix = line.replace(/^How to fix:\s*/i, '').trim()
    } else if (/^Details:/i.test(line)) {
      details = line.replace(/^Details:\s*/i, '').trim()
    } else {
      bodyLines.push(line)
    }
  }

  return {
    title: lines[0]!,
    summary: bodyLines.join(' ') || undefined,
    fix,
    details,
  }
}

const URL_PATTERN = /(https?:\/\/[^\s)]+)/g

function renderLinkedText(text: string) {
  const parts = text.split(URL_PATTERN)
  return parts.map((part, index) => {
    if (/^https?:\/\//.test(part)) {
      const cleaned = part.replace(/[.,;:!?]+$/, '')
      const trailing = part.slice(cleaned.length)
      const label = cleaned.replace(/^https?:\/\//, '')
      return (
        <Fragment key={`${cleaned}-${index}`}>
          <a href={cleaned} target="_blank" rel="noreferrer" className="error-banner-link">
            {label}
          </a>
          {trailing}
        </Fragment>
      )
    }
    return <Fragment key={index}>{part}</Fragment>
  })
}

export type ErrorBannerProps = {
  message: string
  onDismiss?: () => void
  onOpenSettings?: () => void
  compact?: boolean
}

export function ErrorBanner({ message, onDismiss, onOpenSettings, compact }: ErrorBannerProps) {
  const [copied, setCopied] = useState(false)
  const parsed = useMemo(() => parseErrorMessage(message), [message])

  const shouldOfferSettings = useMemo(() => {
    if (!onOpenSettings) return false
    return /Settings|API key|OAuth|model is disabled|No model selected|credits|billing/i.test(
      message,
    )
  }, [message, onOpenSettings])

  const copyDetails = () => {
    const text = parsed.details
      ? `${parsed.title}\n${parsed.summary ?? ''}\n${parsed.details}`.trim()
      : message
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => undefined)
  }

  return (
    <div
      className={`error-banner${compact ? ' error-banner-compact' : ''}`}
      role="alert"
    >
      <div className="error-banner-head">
        <span className="error-banner-icon" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6.75" stroke="currentColor" strokeWidth="1.4" />
            <path d="M8 4.6v4.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="8" cy="11.4" r="0.9" fill="currentColor" />
          </svg>
        </span>
        <div className="error-banner-title">{renderLinkedText(parsed.title)}</div>
        {onDismiss ? (
          <button
            type="button"
            className="error-banner-dismiss"
            aria-label="Dismiss error"
            onClick={onDismiss}
          >
            ×
          </button>
        ) : null}
      </div>

      {parsed.summary ? (
        <p className="error-banner-summary">{renderLinkedText(parsed.summary)}</p>
      ) : null}

      {parsed.fix ? (
        <div className="error-banner-fix">
          <strong>What to do:</strong> {renderLinkedText(parsed.fix)}
        </div>
      ) : null}

      {(shouldOfferSettings || parsed.details) ? (
        <div className="error-banner-footer">
          {shouldOfferSettings ? (
            <button
              type="button"
              className="error-banner-action"
              onClick={onOpenSettings}
            >
              Open Settings
            </button>
          ) : null}

          {parsed.details ? (
            <details className="error-banner-details">
              <summary>Technical details</summary>
              <div className="error-banner-details-body">
                <code>{parsed.details}</code>
                <button
                  type="button"
                  className="error-banner-copy"
                  onClick={copyDetails}
                >
                  {copied ? 'Copied' : 'Copy details'}
                </button>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
