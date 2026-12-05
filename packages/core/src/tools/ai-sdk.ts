import { tool, type ToolSet } from 'ai'
import { capToolValue } from '../agent/context.js'
import type { ToolCapability } from '../agent/lease.js'
import { evaluate, type PermissionRuleEntry } from '../permission/index.js'
import type { ToolContext, ToolDefinition } from './index.js'

const DEFAULT_LIVE_TOOL_RESULT_MAX_CHARS = 12_000

type ScreenshotPayload = {
  mimeType: string
  dataBase64: string
  byteLength?: number
  truncatedNote?: string
}

function isScreenshotPayload(value: unknown): value is ScreenshotPayload {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.mimeType === 'string' &&
    record.mimeType.startsWith('image/') &&
    typeof record.dataBase64 === 'string' &&
    record.dataBase64.length > 0
  )
}

function formatToolModelOutput(output: unknown, maxResultChars: number) {
  if (isScreenshotPayload(output)) {
    const sizeText =
      typeof output.byteLength === 'number'
        ? `${Math.round(output.byteLength / 1024)} KB`
        : `${Math.round((output.dataBase64.length * 3) / 4 / 1024)} KB`
    const note = output.truncatedNote ? ` ${output.truncatedNote}` : ''
    return {
      type: 'content' as const,
      value: [
        {
          type: 'text' as const,
          text: `Captured viewport screenshot (${output.mimeType}, ~${sizeText}).${note}`,
        },
        {
          type: 'image-data' as const,
          data: output.dataBase64,
          mediaType: output.mimeType,
        },
      ],
    }
  }

  const capped = capToolValue(output, maxResultChars)
  if (typeof capped === 'string') {
    return { type: 'text' as const, value: capped }
  }
  try {
    return { type: 'json' as const, value: JSON.parse(JSON.stringify(capped ?? null)) }
  } catch {
    return { type: 'text' as const, value: String(capped) }
  }
}

/** True when the tool is not denied by permission rules (ask/allow both pass). */
export function isToolAvailable(
  def: ToolDefinition,
  ruleset: PermissionRuleEntry[],
  sessionApproved: PermissionRuleEntry[] = [],
  hardRuleset: PermissionRuleEntry[] = [],
): boolean {
  const rule = evaluate(def.permission, '*', ruleset, sessionApproved, hardRuleset)
  return rule.action !== 'deny'
}

export function filterToolsByCapability(
  tools: ToolDefinition[],
  allowedCapabilities: ReadonlySet<ToolCapability>,
): ToolDefinition[] {
  return tools.filter((def) => allowedCapabilities.has(def.capability))
}

export function filterToolsByPermission(
  tools: ToolDefinition[],
  ruleset: PermissionRuleEntry[],
  sessionApproved: PermissionRuleEntry[] = [],
  hardRuleset: PermissionRuleEntry[] = [],
): ToolDefinition[] {
  return tools.filter((def) => isToolAvailable(def, ruleset, sessionApproved, hardRuleset))
}

export type ToAiSdkToolsOptions = {
  /** Cap live tool output characters sent to the model (default 12,000). */
  maxResultChars?: number
}

export function toAiSdkTools(
  tools: ToolDefinition[],
  ctx: ToolContext,
  options: ToAiSdkToolsOptions = {},
): ToolSet {
  const maxResultChars = options.maxResultChars ?? DEFAULT_LIVE_TOOL_RESULT_MAX_CHARS
  const record: ToolSet = {}

  for (const def of tools) {
    record[def.id] = tool({
      description: def.description,
      inputSchema: def.parameters,
      execute: async (args) => {
        if (ctx.guard && ctx.actorId && ctx.actorRole) {
          ctx.guard.assertAllowed({
            actorId: ctx.actorId,
            actorRole: ctx.actorRole,
            allowedCapabilities: ctx.allowedCapabilities,
            toolId: def.id,
            capability: def.capability,
            leaseScope: ctx.leaseScope,
            leaseToken: ctx.getLeaseToken ? ctx.getLeaseToken() : ctx.leaseToken,
          })
        }
        const patterns = await Promise.resolve(def.permissionPatterns(args, ctx))
        await ctx.ask({
          permission: def.permission,
          patterns,
          metadata: { tool: def.id, args },
        })
        return def.execute(args, ctx)
      },
      toModelOutput: ({ output }) => formatToolModelOutput(output, maxResultChars),
    })
  }

  return record
}
