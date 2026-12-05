import type { ModelDiscoverySource, ModelInfo, VaultListEntry } from '@browser-agent/core'

export type SettingsPageId =
  | 'general'
  | 'providers'
  | 'models'
  | 'permissions'
  | 'mcp'
  | 'context'
  | 'backup'

export type SettingsNavGroup = {
  label: string
  items: readonly { id: SettingsPageId; label: string }[]
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'general', label: 'General' },
      { id: 'providers', label: 'Providers' },
      { id: 'models', label: 'Models' },
    ],
  },
  {
    label: 'Agent',
    items: [
      { id: 'permissions', label: 'Permissions' },
      { id: 'mcp', label: 'MCP & Connectors' },
      { id: 'context', label: 'Context' },
    ],
  },
  {
    label: 'Data',
    items: [{ id: 'backup', label: 'Backup & Storage' }],
  },
] as const

export const ALL_PAGE_IDS: readonly SettingsPageId[] = SETTINGS_NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => item.id),
)

export function parseSettingsPageHash(hash: string): SettingsPageId | null {
  const cleaned = hash.replace(/^#/, '').trim().toLowerCase()
  return ALL_PAGE_IDS.includes(cleaned as SettingsPageId) ? (cleaned as SettingsPageId) : null
}

export type BuiltInProviderMeta = {
  id: string
  label: string
  keyHint: string
  keyLink?: string
  keyLinkLabel?: string
  placeholder: string
  authNote?: string
}

export const KEY_PROVIDERS: readonly BuiltInProviderMeta[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    keyHint: 'Create an API key in Anthropic Console.',
    keyLink: 'https://console.anthropic.com/settings/keys',
    keyLinkLabel: 'console.anthropic.com',
    placeholder: 'sk-ant-api…',
    authNote:
      'Uses Anthropic API keys directly. Claude Pro/Max web subscriptions do not provide third-party OAuth API access.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    keyHint: 'Create an API key in the OpenAI Platform dashboard.',
    keyLink: 'https://platform.openai.com/api-keys',
    keyLinkLabel: 'platform.openai.com',
    placeholder: 'sk-proj-…',
    authNote:
      'Uses OpenAI Platform API keys. Consumer ChatGPT Plus/Pro web logins cannot call api.openai.com directly.',
  },
  {
    id: 'google',
    label: 'Google AI Studio',
    keyHint: 'Create a Gemini API key in Google AI Studio.',
    keyLink: 'https://aistudio.google.com/apikey',
    keyLinkLabel: 'aistudio.google.com',
    placeholder: 'AIza…',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    keyHint: 'Access Claude, GPT, Gemini, and open models with one key.',
    keyLink: 'https://openrouter.ai/keys',
    keyLinkLabel: 'openrouter.ai',
    placeholder: 'sk-or-…',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    keyHint: 'Low-cost open coding models. Subscribe at opencode.ai, then paste your API key.',
    keyLink: 'https://opencode.ai/docs/go',
    keyLinkLabel: 'opencode.ai/docs/go',
    placeholder: 'sk-…',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    keyHint: 'OpenCode Zen models. Get an API key from the OpenCode console.',
    keyLink: 'https://opencode.ai/docs/zen',
    keyLinkLabel: 'opencode.ai/docs/zen',
    placeholder: 'sk-…',
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    keyHint: 'Connect Ollama, LM Studio, vLLM, or any OpenAI-compatible HTTP endpoint.',
    placeholder: 'Optional for local servers',
  },
] as const

export const RECOMMENDED_MODEL_PATTERNS: Record<string, RegExp[]> = {
  anthropic: [/^claude-sonnet-4-[56]$/i, /^claude-haiku-4-5/i, /^claude-opus-4-[567]$/i],
  openai: [/^gpt-4o-mini$/i, /^gpt-4\.1$/i, /^gpt-4\.1-mini$/i, /^gpt-4o$/i, /^gpt-5-mini$/i],
  google: [/^gemini-2\.5-flash$/i, /^gemini-2\.5-pro$/i, /^gemini-2\.0-flash$/i],
  openrouter: [
    /^anthropic\/claude-sonnet/i,
    /^openai\/gpt-4o-mini/i,
    /^google\/gemini-2\.5-flash/i,
  ],
}

export type DiscoveryStatus = {
  fetchedAt: number
  source: ModelDiscoverySource
  offline: boolean
  error?: string
}

export type TestState = 'idle' | 'testing' | 'ok' | 'error'

export function hasKey(
  entries: VaultListEntry[],
  providerId: string,
  type: 'api' | 'oauth' = 'api',
): boolean {
  return entries.some((entry) => entry.providerId === providerId && entry.type === type)
}

export function hasAnyCredential(entries: VaultListEntry[], providerId: string): boolean {
  return entries.some((entry) => entry.providerId === providerId)
}

export function modelLabel(model: {
  name: string
  toolCall: boolean
  vision: boolean
  context: number
}): string {
  const tags: string[] = []
  if (model.toolCall) tags.push('tools')
  if (model.vision) tags.push('vision')
  if (model.context > 0) tags.push(`${Math.round(model.context / 1000)}k ctx`)
  return tags.length > 0 ? `${model.name} (${tags.join(', ')})` : model.name
}

export function pickRecommendedModels(providerId: string, models: ModelInfo[]): ModelInfo[] {
  const patterns = RECOMMENDED_MODEL_PATTERNS[providerId]
  if (patterns) {
    const picked: ModelInfo[] = []
    for (const pattern of patterns) {
      const match = models.find((m) => pattern.test(m.id) && !picked.some((p) => p.id === m.id))
      if (match) picked.push(match)
      if (picked.length >= 3) break
    }
    if (picked.length > 0) return picked
  }
  const toolCapable = models.filter((m) => m.toolCall)
  return (toolCapable.length > 0 ? toolCapable : models).slice(0, 3)
}

export function readHeaderDraft(raw: string): Record<string, string> {
  if (!raw.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(
      'Invalid JSON in Request headers.\nCheck for missing quotes or trailing commas.\nHow to fix: Enter a JSON object like {"X-Custom-Header": "value"}, or clear the field.',
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request headers must be a JSON object with string values.')
  }
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string') throw new Error(`Header “${name}” must be a string.`)
    if (/^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token)$/i.test(name)) {
      throw new Error(`Store secret header “${name}” in the API key field instead.`)
    }
    headers[name] = value
  }
  return headers
}
