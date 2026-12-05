export type ProviderErrorCategory =
  | 'auth'
  | 'billing'
  | 'cors'
  | 'permission'
  | 'not-found'
  | 'rate-limit'
  | 'context'
  | 'network'
  | 'overloaded'
  | 'validation'
  | 'unknown'

export type ProviderErrorContext = {
  providerId?: string
  providerName?: string
  modelId?: string
  baseURL?: string
  credentialType?: 'api' | 'oauth'
}

export type ProviderErrorDiagnostic = {
  category: ProviderErrorCategory
  title: string
  summary: string
  fix: string
  details: string
  statusCode?: number
}

const PROVIDER_KEY_URLS: Record<string, { label: string; url: string; prefixHint?: string }> = {
  anthropic: {
    label: 'Anthropic Console',
    url: 'https://console.anthropic.com/settings/keys',
    prefixHint: 'Anthropic API keys start with sk-ant-api.',
  },
  openai: {
    label: 'OpenAI Platform',
    url: 'https://platform.openai.com/api-keys',
    prefixHint: 'OpenAI API keys start with sk- or sk-proj-.',
  },
  google: {
    label: 'Google AI Studio',
    url: 'https://aistudio.google.com/apikey',
    prefixHint: 'Gemini API keys start with AIza.',
  },
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/keys',
    prefixHint: 'OpenRouter API keys start with sk-or-.',
  },
  'opencode-go': {
    label: 'OpenCode Go',
    url: 'https://opencode.ai/docs/go',
  },
  opencode: {
    label: 'OpenCode Zen',
    url: 'https://opencode.ai/docs/zen',
  },
}

const PROVIDER_BILLING_URLS: Record<string, string> = {
  anthropic: 'https://console.anthropic.com/settings/billing',
  openai: 'https://platform.openai.com/settings/organization/billing/overview',
  google: 'https://aistudio.google.com',
  openrouter: 'https://openrouter.ai/settings/credits',
  'opencode-go': 'https://opencode.ai/docs/go',
  opencode: 'https://opencode.ai/docs/zen',
}

function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,})\b/g, 'sk-***')
    .replace(/\b(AIza[0-9A-Za-z_-]{12,})\b/g, 'AIza***')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***')
}

type UnwrappedError = {
  message: string
  statusCode?: number
  url?: string
  responseBody?: string
  apiErrorType?: string
  apiErrorCode?: string
  apiErrorMessage?: string
}

function parseApiBody(raw?: string): {
  type?: string
  code?: string
  message?: string
} {
  if (!raw?.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const err =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : parsed
    return {
      type: typeof err.type === 'string' ? err.type : typeof err.status === 'string' ? err.status : undefined,
      code:
        typeof err.code === 'string'
          ? err.code
          : typeof err.code === 'number'
            ? String(err.code)
            : undefined,
      message:
        typeof err.message === 'string'
          ? err.message
          : typeof parsed.message === 'string'
            ? parsed.message
            : typeof parsed.detail === 'string'
              ? parsed.detail
              : undefined,
    }
  } catch {
    return {}
  }
}

function unwrapError(error: unknown, depth = 0): UnwrappedError {
  if (depth > 4) {
    return { message: String(error) }
  }
  if (typeof error === 'string') {
    return { message: error }
  }
  if (!error || typeof error !== 'object') {
    return { message: String(error ?? 'Unknown error') }
  }

  const obj = error as Record<string, unknown>

  // Unwrap AI SDK RetryError to inspect the actual underlying HTTP error
  if (obj.lastError) {
    return unwrapError(obj.lastError, depth + 1)
  }
  if (Array.isArray(obj.errors) && obj.errors.length > 0) {
    return unwrapError(obj.errors[obj.errors.length - 1], depth + 1)
  }

  const statusCode =
    typeof obj.statusCode === 'number'
      ? obj.statusCode
      : typeof obj.status === 'number'
        ? obj.status
        : undefined
  const url = typeof obj.url === 'string' ? obj.url : undefined
  const responseBody =
    typeof obj.responseBody === 'string'
      ? obj.responseBody
      : obj.data && typeof obj.data === 'object'
        ? JSON.stringify(obj.data)
        : undefined
  const message =
    typeof obj.message === 'string' && obj.message.trim()
      ? obj.message.trim()
      : error instanceof Error
        ? error.message
        : String(error)

  // If no HTTP details on this wrapper, inspect cause
  if (statusCode == null && !responseBody && obj.cause && obj.cause !== error) {
    const inner = unwrapError(obj.cause, depth + 1)
    if (inner.statusCode != null || inner.responseBody || inner.apiErrorMessage) {
      return {
        ...inner,
        message: inner.message || message,
        url: inner.url ?? url,
      }
    }
  }

  const bodyInfo = parseApiBody(responseBody)
  const inferredStatus =
    statusCode ??
    (() => {
      const match = /\bHTTP\s+(\d{3})\b|\bstatus(?:\s+code)?[:\s]+(\d{3})\b/i.exec(message)
      const code = match?.[1] ?? match?.[2]
      return code ? Number(code) : undefined
    })()

  return {
    message,
    statusCode: inferredStatus,
    url,
    responseBody,
    apiErrorType: bodyInfo.type,
    apiErrorCode: bodyInfo.code,
    apiErrorMessage: bodyInfo.message,
  }
}

function providerLabel(context?: ProviderErrorContext): string {
  if (context?.providerName?.trim()) return context.providerName.trim()
  if (context?.providerId === 'anthropic') return 'Anthropic'
  if (context?.providerId === 'openai') return 'OpenAI'
  if (context?.providerId === 'google') return 'Google AI Studio'
  if (context?.providerId === 'openrouter') return 'OpenRouter'
  if (context?.providerId === 'opencode-go') return 'OpenCode Go'
  if (context?.providerId === 'opencode') return 'OpenCode Zen'
  return context?.providerId?.trim() || 'Provider'
}

function buildDetails(unwrapped: UnwrappedError, context?: ProviderErrorContext): string {
  const parts: string[] = []
  if (unwrapped.statusCode != null) parts.push(`HTTP ${unwrapped.statusCode}`)
  if (context?.providerId) parts.push(`provider=${context.providerId}`)
  if (context?.modelId) parts.push(`model=${context.modelId}`)
  if (unwrapped.url || context?.baseURL) {
    parts.push(`endpoint=${unwrapped.url ?? context?.baseURL}`)
  }
  const codeTag = [unwrapped.apiErrorType, unwrapped.apiErrorCode].filter(Boolean).join('/')
  const rawReason = unwrapped.apiErrorMessage || unwrapped.message
  if (codeTag && rawReason && !rawReason.includes(codeTag)) {
    parts.push(`${codeTag}: ${rawReason}`)
  } else if (rawReason) {
    parts.push(rawReason)
  }
  return redactSecrets(parts.join(' | ')).slice(0, 500)
}

export function diagnoseProviderError(
  error: unknown,
  context?: ProviderErrorContext,
): ProviderErrorDiagnostic {
  const unwrapped = unwrapError(error)
  const label = providerLabel(context)
  const providerId = context?.providerId?.toLowerCase() ?? ''
  const combined = [
    unwrapped.message,
    unwrapped.apiErrorType,
    unwrapped.apiErrorCode,
    unwrapped.apiErrorMessage,
    unwrapped.responseBody,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  const details = buildDetails(unwrapped, context)
  const keyInfo = PROVIDER_KEY_URLS[providerId]
  const billingUrl = PROVIDER_BILLING_URLS[providerId]
  const apiSnippet = unwrapped.apiErrorMessage
    ? ` (${redactSecrets(unwrapped.apiErrorMessage)})`
    : ''

  // 1. CORS / browser origin rejection (especially Anthropic)
  if (
    combined.includes('cors requests are not allowed') ||
    combined.includes('anthropic-dangerous-direct-browser-access')
  ) {
    return {
      category: 'cors',
      title: `${label} blocked browser-origin requests`,
      summary: `${label} rejected this request because it came from a browser extension origin${apiSnippet}.`,
      fix:
        providerId === 'anthropic'
          ? 'Reload the extension so the latest browser-access header is active. If your Anthropic organization disables browser access by policy, use an OpenRouter key or a personal Anthropic Console key.'
          : 'Check whether this endpoint allows requests from Chrome extensions (CORS / allowed origins).',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 2. Billing / credit balance / quota exhausted
  if (
    unwrapped.statusCode === 402 ||
    combined.includes('credit balance is too low') ||
    combined.includes('insufficient_quota') ||
    combined.includes('exceeded your current quota') ||
    combined.includes('billing') ||
    combined.includes('out of credits') ||
    combined.includes('payment required')
  ) {
    const subscriptionNote =
      providerId === 'anthropic'
        ? ' Note: Claude Pro/Max web subscriptions are separate from Anthropic API credits.'
        : providerId === 'openai'
          ? ' Note: ChatGPT Plus/Pro web subscriptions are separate from OpenAI Platform API billing.'
          : ''
    return {
      category: 'billing',
      title: `No API credits remaining on ${label}`,
      summary: `${label} accepted your key, but the account does not have active API billing or enough credit${apiSnippet}.`,
      fix: `${billingUrl ? `Add API credits at ${billingUrl}` : `Check your ${label} billing page`} and try again.${subscriptionNote}`,
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 3. Authentication / invalid key / ChatGPT or Claude OAuth mismatch
  if (
    unwrapped.statusCode === 401 ||
    combined.includes('invalid x-api-key') ||
    combined.includes('invalid_api_key') ||
    combined.includes('incorrect api key') ||
    combined.includes('authentication_error') ||
    combined.includes('unauthorized') ||
    combined.includes('missing scopes') ||
    combined.includes('api_key_invalid') ||
    combined.includes('api key not valid') ||
    combined.includes('missing api key')
  ) {
    if (
      context?.credentialType === 'oauth' ||
      combined.includes('missing scopes') ||
      combined.includes('oauth')
    ) {
      return {
        category: 'auth',
        title: `${label} OAuth session cannot access the API`,
        summary: `The stored OAuth token for ${label} was rejected by the API endpoint${apiSnippet}. Consumer ChatGPT / Claude web logins do not grant direct API access.`,
        fix: `Disconnect OAuth in Settings → Providers → ${label}, then create and paste an API key${keyInfo ? ` from ${keyInfo.url}` : ''}.`,
        details,
        statusCode: unwrapped.statusCode,
      }
    }

    return {
      category: 'auth',
      title: `Invalid API key for ${label}`,
      summary: `${label} rejected the API key${apiSnippet}.`,
      fix: keyInfo
        ? `Verify or create a key at ${keyInfo.url} and paste it with no extra spaces.${keyInfo.prefixHint ? ` ${keyInfo.prefixHint}` : ''}`
        : `Verify your API key for ${label} and paste it without extra spaces or line breaks.`,
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 4. Forbidden / permission / org verification
  if (unwrapped.statusCode === 403 || combined.includes('permission_error') || combined.includes('forbidden')) {
    return {
      category: 'permission',
      title: `${label} denied access to this request`,
      summary: `Your credentials worked, but ${label} denied permission${context?.modelId ? ` for model "${context.modelId}"` : ''}${apiSnippet}.`,
      fix:
        providerId === 'openai'
          ? 'Some OpenAI models (such as o3 or reasoning models) require organization verification or a higher API tier. Try enabling gpt-4o-mini or gpt-4.1 instead.'
          : `Check your API key permissions, workspace role, or region availability in ${keyInfo?.label ?? label}.`,
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 5. Model or endpoint not found (404)
  if (
    unwrapped.statusCode === 404 ||
    combined.includes('model_not_found') ||
    combined.includes('not_found_error') ||
    combined.includes('does not exist')
  ) {
    const isCustom = !PROVIDER_KEY_URLS[providerId]
    return {
      category: 'not-found',
      title: isCustom
        ? `Endpoint or model not found on ${label}`
        : `Model not available on ${label}`,
      summary: context?.modelId
        ? `${label} reported that "${context.modelId}" or the requested route does not exist${apiSnippet}.`
        : `${label} returned HTTP 404 for this endpoint${apiSnippet}.`,
      fix: isCustom
        ? 'Make sure the Base URL ends with /v1 (for example, http://127.0.0.1:11434/v1 for Ollama) and supports OpenAI-compatible /models and /chat/completions.'
        : `Click "Refresh models" in Settings → Providers → ${label} and select a model available to your account.`,
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 6. Rate limits (429)
  if (unwrapped.statusCode === 429 || combined.includes('rate_limit') || combined.includes('too many requests')) {
    return {
      category: 'rate-limit',
      title: `${label} rate limit reached`,
      summary: `Too many requests or tokens were sent to ${label} in a short period${apiSnippet}.`,
      fix: 'Wait a few seconds and retry, or switch to a faster/lighter model with higher rate limits.',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 7. Context length overflow
  if (
    combined.includes('context_length_exceeded') ||
    combined.includes('prompt is too long') ||
    combined.includes('maximum context length') ||
    combined.includes('too many tokens')
  ) {
    return {
      category: 'context',
      title: 'Conversation exceeds model context limit',
      summary: `This prompt and page context are larger than ${context?.modelId ?? 'the selected model'} allows${apiSnippet}.`,
      fix: 'Start a new chat, switch to a model with a larger context window, or lower "Max tool result chars" in Settings → Agent.',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 8. Overloaded / 5xx server errors
  if (
    unwrapped.statusCode === 529 ||
    (unwrapped.statusCode != null && unwrapped.statusCode >= 500) ||
    combined.includes('overloaded_error') ||
    combined.includes('service unavailable')
  ) {
    return {
      category: 'overloaded',
      title: `${label} is temporarily unavailable`,
      summary: `${label} returned a server error${unwrapped.statusCode ? ` (HTTP ${unwrapped.statusCode})` : ''}${apiSnippet}.`,
      fix: 'This is on the provider’s side. Wait a moment and try again, or switch to another enabled model.',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 9. Network / Failed to fetch / localhost unreachable
  if (
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('econnrefused') ||
    combined.includes('err_connection_refused') ||
    combined.includes('load failed') ||
    combined.includes('timed out') ||
    combined.includes('timeout')
  ) {
    const targetUrl = unwrapped.url ?? context?.baseURL ?? ''
    const isLocal = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/i.test(targetUrl)
    return {
      category: 'network',
      title: isLocal ? `Could not reach local server (${label})` : `Could not reach ${label}`,
      summary: isLocal
        ? `The browser could not connect to ${targetUrl || 'your local endpoint'}.`
        : `The network request to ${label} failed before receiving a response.`,
      fix: isLocal
        ? 'Confirm your local model server (Ollama, LM Studio, vLLM) is running on that port and allows extension origins (for Ollama, set OLLAMA_ORIGINS=*).'
        : 'Check your internet connection, VPN, proxy, or firewall, and verify the endpoint URL.',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // 10. Bad request / validation (400)
  if (unwrapped.statusCode === 400 || combined.includes('invalid_request_error')) {
    return {
      category: 'validation',
      title: `${label} rejected the request`,
      summary: unwrapped.apiErrorMessage
        ? redactSecrets(unwrapped.apiErrorMessage)
        : redactSecrets(unwrapped.message),
      fix: context?.modelId
        ? `Try testing a different model on ${label}, or check any custom headers in Advanced options.`
        : 'Check your provider configuration and custom headers, then test again.',
      details,
      statusCode: unwrapped.statusCode,
    }
  }

  // Fallback: preserve exact message while still adding structured details
  const cleanMessage = redactSecrets(unwrapped.apiErrorMessage || unwrapped.message || 'Request failed')
  return {
    category: 'unknown',
    title: `${label} request failed`,
    summary: cleanMessage,
    fix: 'Inspect the technical details below, verify your API key and selected model, and try again.',
    details,
    statusCode: unwrapped.statusCode,
  }
}

/**
 * Formats a provider/API error into a structured, human-readable multi-line message.
 * Parsed by `<ErrorBanner />` into title, summary, actionable fix, and collapsible technical details.
 */
export function formatProviderErrorText(
  error: unknown,
  context?: ProviderErrorContext,
): string {
  const diagnostic = diagnoseProviderError(error, context)
  return [
    diagnostic.title,
    diagnostic.summary,
    `How to fix: ${diagnostic.fix}`,
    `Details: ${diagnostic.details}`,
  ].join('\n')
}
