import { describe, expect, it } from 'vitest'
import { diagnoseProviderError, formatProviderErrorText } from './errors.js'

describe('provider error diagnostics', () => {
  it('diagnoses Anthropic CORS browser-access errors', () => {
    const err = Object.assign(new Error('CORS requests are not allowed for this Organization'), {
      statusCode: 401,
      url: 'https://api.anthropic.com/v1/messages',
      responseBody: JSON.stringify({
        type: 'error',
        error: {
          type: 'authentication_error',
          message: 'CORS requests are not allowed for this Organization',
        },
      }),
    })

    const diag = diagnoseProviderError(err, {
      providerId: 'anthropic',
      providerName: 'Anthropic',
      modelId: 'claude-haiku-4-5-20251001',
    })
    expect(diag.category).toBe('cors')
    expect(diag.title).toContain('Anthropic')
    expect(diag.fix).toContain('browser-access')
    expect(diag.details).toContain('HTTP 401')
  })

  it('diagnoses Anthropic insufficient credits separately from invalid keys', () => {
    const err = Object.assign(new Error('Bad Request'), {
      statusCode: 400,
      url: 'https://api.anthropic.com/v1/messages',
      responseBody: JSON.stringify({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'Your credit balance is too low to access the Anthropic API.',
        },
      }),
    })

    const diag = diagnoseProviderError(err, { providerId: 'anthropic' })
    expect(diag.category).toBe('billing')
    expect(diag.summary).toContain('credit balance is too low')
    expect(diag.fix).toContain('console.anthropic.com/settings/billing')
    expect(diag.fix).toContain('Claude Pro/Max')
  })

  it('explains why ChatGPT OAuth tokens fail against api.openai.com', () => {
    const err = Object.assign(new Error('Unauthorized'), {
      statusCode: 401,
      url: 'https://api.openai.com/v1/responses',
      responseBody: JSON.stringify({
        error: {
          message: 'You have insufficient permissions for this operation. Missing scopes: model.request.',
          type: 'invalid_request_error',
        },
      }),
    })

    const diag = diagnoseProviderError(err, {
      providerId: 'openai',
      credentialType: 'oauth',
    })
    expect(diag.category).toBe('auth')
    expect(diag.title).toContain('OAuth')
    expect(diag.fix).toContain('Disconnect OAuth')
    expect(diag.fix).toContain('platform.openai.com/api-keys')
  })

  it('unwraps RetryError and redacts API keys from technical details', () => {
    const inner = Object.assign(new Error('Invalid key sk-ant-api03-secretvalue123456'), {
      statusCode: 401,
      url: 'https://api.anthropic.com/v1/messages',
    })
    const retryErr = Object.assign(new Error('Failed after 3 attempts'), {
      lastError: inner,
    })

    const text = formatProviderErrorText(retryErr, {
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    })
    expect(text).toContain('Invalid API key for Anthropic')
    expect(text).toContain('How to fix:')
    expect(text).toContain('Details:')
    expect(text).not.toContain('secretvalue123456')
    expect(text).toContain('sk-***')
  })

  it('explains localhost connection failures for local servers', () => {
    const err = new TypeError('Failed to fetch')
    const diag = diagnoseProviderError(err, {
      providerId: 'ollama',
      providerName: 'Local Ollama',
      baseURL: 'http://127.0.0.1:11434/v1',
    })
    expect(diag.category).toBe('network')
    expect(diag.title).toContain('local server')
    expect(diag.fix).toContain('OLLAMA_ORIGINS')
  })
})
