import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ModelInfo, ProviderInfo } from '@browser-agent/core'

export type EnabledModelGroup = {
  provider: ProviderInfo
  models: ModelInfo[]
}

export type ModelPickerProps = {
  groups: EnabledModelGroup[]
  selectedModel: string
  selectedModelEnabled: boolean
  loading: boolean
  disabled?: boolean
  onSelect: (modelRef: string) => void
  onOpenSettings?: () => void
}

export function ModelPicker({
  groups,
  selectedModel,
  selectedModelEnabled,
  loading,
  disabled,
  onSelect,
  onOpenSettings,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const menuId = useId()

  const totalModels = useMemo(
    () => groups.reduce((sum, group) => sum + group.models.length, 0),
    [groups],
  )

  const selectedLabel = useMemo(() => {
    if (loading) return 'Loading…'
    if (!selectedModel) return totalModels === 0 ? 'No models' : 'Select model'
    for (const { provider, models } of groups) {
      const match = models.find((model) => `${provider.id}/${model.id}` === selectedModel)
      if (match) return match.name
    }
    const slash = selectedModel.indexOf('/')
    return slash >= 0 ? selectedModel.slice(slash + 1) : selectedModel
  }, [groups, loading, selectedModel, totalModels])

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return groups
    return groups
      .map((group) => ({
        provider: group.provider,
        models: group.models.filter(
          (model) =>
            model.name.toLowerCase().includes(q) ||
            model.id.toLowerCase().includes(q) ||
            group.provider.name.toLowerCase().includes(q),
        ),
      }))
      .filter((group) => group.models.length > 0)
  }, [groups, query])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (open) {
      setQuery('')
      if (totalModels >= 6) {
        requestAnimationFrame(() => searchRef.current?.focus())
      }
    }
  }, [open, totalModels])

  const isUnavailable = Boolean(selectedModel) && !selectedModelEnabled

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={`model-picker-trigger${isUnavailable ? ' model-picker-trigger-warn' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={disabled || loading}
        title={selectedModel || 'Choose model'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="model-picker-label">{selectedLabel}</span>
        <svg
          className={`model-picker-chevron${open ? ' is-open' : ''}`}
          width="11"
          height="11"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3 4.5L6 7.5L9 4.5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open ? (
        <div className="model-picker-menu" id={menuId} role="listbox" aria-label="Models">
          {totalModels >= 6 ? (
            <div className="model-picker-search-wrap">
              <input
                ref={searchRef}
                type="search"
                className="model-picker-search"
                placeholder="Search models…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          ) : null}

          <div className="model-picker-list">
            {filteredGroups.length === 0 ? (
              <div className="model-picker-empty">
                {totalModels === 0 ? 'No models enabled yet.' : `No models matching “${query}”.`}
              </div>
            ) : (
              filteredGroups.map(({ provider, models }) => (
                <div className="model-picker-group" key={provider.id}>
                  <div className="model-picker-group-label">{provider.name}</div>
                  {models.map((model) => {
                    const value = `${provider.id}/${model.id}`
                    const active = value === selectedModel
                    return (
                      <button
                        key={value}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`model-picker-option${active ? ' active' : ''}`}
                        onClick={() => {
                          setOpen(false)
                          onSelect(value)
                        }}
                      >
                        <span className="model-picker-option-name">{model.name}</span>
                        {active ? (
                          <svg
                            className="model-picker-check"
                            width="12"
                            height="12"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M2.5 6.25L4.8 8.5L9.5 3.75"
                              stroke="currentColor"
                              strokeWidth="1.4"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>

          {onOpenSettings ? (
            <div className="model-picker-footer">
              <button
                type="button"
                className="model-picker-settings"
                onClick={() => {
                  setOpen(false)
                  onOpenSettings()
                }}
              >
                Manage models
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
