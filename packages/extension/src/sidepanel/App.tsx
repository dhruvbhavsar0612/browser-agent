import { useCallback, useEffect, useState } from 'react'
import {
  SESSION_CHANGE_CHANNEL,
  type AppConfigType,
  type SessionRecord,
} from '@browser-agent/core'
import { sendRequest } from './client.js'
import { ChatView } from './Chat.js'
import { SessionSwitcher } from './SessionSwitcher.js'
import { ThemeProvider } from './ThemeProvider.js'
import {
  ACT_POLICY_STORAGE_KEY,
  agentModeFromExecutionMode,
  executionModeForAgentMode,
  normalizeActPolicy,
  type ActPolicy,
  type AgentMode,
} from './modes.js'

function AppContent() {
  const [status, setStatus] = useState<'checking' | 'ok' | 'error'>('checking')
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [agentMode, setAgentMode] = useState<AgentMode>('act')
  const [actPolicy, setActPolicy] = useState<ActPolicy>('approval')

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
        const nextMode = agentModeFromExecutionMode(config.executionMode)
        setAgentMode(nextMode)
        if (config.executionMode === 'approval' || config.executionMode === 'auto') {
          setActPolicy(config.executionMode)
        }
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return
    void chrome.storage.local
      .get(ACT_POLICY_STORAGE_KEY)
      .then((stored) => {
        if (stored[ACT_POLICY_STORAGE_KEY]) {
          setActPolicy(normalizeActPolicy(stored[ACT_POLICY_STORAGE_KEY]))
        }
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
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (ACT_POLICY_STORAGE_KEY in changes) {
        setActPolicy(normalizeActPolicy(changes[ACT_POLICY_STORAGE_KEY]?.newValue))
      }
      loadConfig()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [loadConfig])

  const selectAgentMode = useCallback(
    (next: AgentMode) => {
      setAgentMode(next)
      const executionMode = executionModeForAgentMode(next, actPolicy)
      void sendRequest('config.set', { executionMode }).catch(() => undefined)
    },
    [actPolicy],
  )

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
            aria-label="New chat"
            title="New chat"
            onClick={onNewChat}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 3.25v9.5M3.25 8h9.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="header-icon-btn"
            aria-label="Open Settings"
            title="Settings"
            onClick={openSettings}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.35" />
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
          agentMode={agentMode}
          onSelectMode={selectAgentMode}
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
