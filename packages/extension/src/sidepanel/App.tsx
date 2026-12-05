import { useCallback, useEffect, useState } from 'react'
import {
  listVisibleAgents,
  SESSION_CHANGE_CHANNEL,
  type AgentInfo,
  type AppConfigType,
  type ExecutionMode,
  type SessionRecord,
} from '@browser-agent/core'
import { sendRequest } from './client.js'
import { ChatView } from './Chat.js'
import { SessionSwitcher } from './SessionSwitcher.js'
import { ThemeProvider, useTheme, type ThemeMode } from './ThemeProvider.js'

const THEME_CYCLE: ThemeMode[] = ['system', 'dark', 'light']

const THEME_LABEL: Record<ThemeMode, string> = {
  system: 'Theme: Auto (click to switch to Dark)',
  dark: 'Theme: Dark (click to switch to Light)',
  light: 'Theme: Light (click to switch to Auto)',
}

const EXECUTION_OPTIONS: { value: ExecutionMode; label: string; title: string }[] = [
  { value: 'plan', label: 'Plan', title: 'Read-only: blocks click, type, and navigation actions' },
  { value: 'approval', label: 'Ask', title: 'Ask before interacting with the page' },
  { value: 'auto', label: 'Auto', title: 'Run browser actions automatically unless denied by rules' },
]

function ThemeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === 'light') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="3.1" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (mode === 'dark') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M12.7 10.2A5.3 5.3 0 0 1 5.8 3.3a5.5 5.5 0 1 0 6.9 6.9Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 2.5a5.5 5.5 0 0 1 0 11V2.5Z" fill="currentColor" />
    </svg>
  )
}

function AppContent() {
  const { mode, setMode } = useTheme()
  const [status, setStatus] = useState<'checking' | 'ok' | 'error'>('checking')
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [selectedAgent, setSelectedAgent] = useState('act')
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('approval')

  const refreshSessions = useCallback(() => {
    void sendRequest('session.list')
      .then((response) => {
        if (response.type === 'error') return
        setSessions((response.payload ?? []) as SessionRecord[])
      })
      .catch(() => undefined)
  }, [])

  const loadConfig = useCallback(() => {
    void sendRequest('config.get')
      .then((response) => {
        if (response.type === 'error') return
        const config = response.payload as AppConfigType
        const visible = listVisibleAgents(config)
        setAgents(visible)
        if (config.executionMode) setExecutionMode(config.executionMode)
        setSelectedAgent((current) => {
          if (visible.some((agent) => agent.name === current)) return current
          if (visible.some((agent) => agent.name === 'act')) return 'act'
          return visible[0]?.name ?? 'act'
        })
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let cancelled = false
    void sendRequest('ping')
      .then((response) => {
        if (cancelled) return
        setStatus(response.type === 'pong' ? 'ok' : 'error')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    loadConfig()
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return
    const onChanged = () => {
      loadConfig()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [loadConfig])

  const saveExecutionMode = useCallback((next: ExecutionMode) => {
    setExecutionMode(next)
    void sendRequest('config.set', { executionMode: next }).catch(() => undefined)
  }, [])

  const cycleTheme = useCallback(() => {
    const idx = THEME_CYCLE.indexOf(mode)
    setMode(THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]!)
  }, [mode, setMode])

  useEffect(() => {
    refreshSessions()
  }, [refreshSessions])

  useEffect(() => {
    const channel = new BroadcastChannel(SESSION_CHANGE_CHANNEL)
    channel.addEventListener('message', refreshSessions)
    return () => channel.close()
  }, [refreshSessions])

  const activeTitle =
    sessions.find((session) => session.id === activeSessionId)?.title ?? 'New chat'

  const onNewChat = useCallback(() => {
    setActiveSessionId(null)
  }, [])

  const onSelectSession = useCallback((sessionId: string) => {
    setActiveSessionId(sessionId)
  }, [])

  const onDeleteSession = useCallback(
    (sessionId: string) => {
      void sendRequest('session.delete', { id: sessionId })
        .then(() => {
          if (activeSessionId === sessionId) {
            setActiveSessionId(null)
          }
          refreshSessions()
        })
        .catch(() => undefined)
    },
    [activeSessionId, refreshSessions],
  )

  const onSessionChange = useCallback((session: SessionRecord | null) => {
    setActiveSessionId(session?.id ?? null)
  }, [])

  const openSettings = useCallback(() => {
    void chrome.runtime.openOptionsPage()
  }, [])

  return (
    <div className="app">
      <header className="header">
        <div className="header-start">
          <span className="brand-mark" title="Browser Agent" aria-label="Browser Agent">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="8" cy="8" r="2" fill="currentColor" />
            </svg>
          </span>
          <SessionSwitcher
            sessions={sessions}
            activeSessionId={activeSessionId}
            activeTitle={activeTitle}
            onSelect={onSelectSession}
            onNewChat={onNewChat}
            onDelete={onDeleteSession}
          />
        </div>
        <div className="header-end">
          <div className="segmented" role="group" aria-label="Execution mode">
            {EXECUTION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`segmented-btn${executionMode === opt.value ? ' active' : ''}`}
                aria-pressed={executionMode === opt.value}
                title={opt.title}
                onClick={() => saveExecutionMode(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {status !== 'ok' ? (
            <span
              className={`status-dot status-dot-${status}`}
              title={
                status === 'checking'
                  ? 'Connecting to extension background worker…'
                  : 'Extension background worker did not respond — reload the extension.'
              }
              aria-label={status === 'checking' ? 'Connecting' : 'Worker disconnected'}
            />
          ) : null}
          <button
            type="button"
            className="header-icon-btn"
            aria-label={THEME_LABEL[mode]}
            title={THEME_LABEL[mode]}
            onClick={cycleTheme}
          >
            <ThemeIcon mode={mode} />
          </button>
          <button
            type="button"
            className="header-icon-btn"
            aria-label="Open Settings"
            title="Settings"
            onClick={openSettings}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M13.2 8c0-.4-.1-.8-.2-1.1l1.2-.9-1.1-1.9-1.4.4a5.2 5.2 0 0 0-1.9-1.1L9.4 2H6.6l-.4 1.4a5.2 5.2 0 0 0-1.9 1.1l-1.4-.4-1.1 1.9 1.2.9a5.2 5.2 0 0 0 0 2.2l-1.2.9 1.1 1.9 1.4-.4a5.2 5.2 0 0 0 1.9 1.1l.4 1.4h2.8l.4-1.4a5.2 5.2 0 0 0 1.9-1.1l1.4.4 1.1-1.9-1.2-.9c.1-.3.2-.7.2-1.1Z"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </header>

      <main className="main main-fill">
        <ChatView
          key={activeSessionId ?? 'new'}
          agents={agents}
          selectedAgent={selectedAgent}
          onSelectAgent={setSelectedAgent}
          onOpenSettings={openSettings}
          sessionId={activeSessionId}
          onSessionChange={onSessionChange}
          onSessionsRefresh={refreshSessions}
        />
      </main>
    </div>
  )
}

export function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  )
}
