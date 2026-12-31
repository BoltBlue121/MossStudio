import type { AiToolResult } from '../ai'
import { toWireName } from './wire'

/**
 * Unified Capability Result & Multimodal Content Contract.
 *
 * Shared by Moss Bot (OMP RPC) and External Agents (MCP JSON-RPC) so both
 * runtimes return identical structured data, errors, follow-up hints and
 * multimodal image blocks without per-action special casing in transport code.
 */

export type CapabilityTextBlock = {
  type: 'text'
  text: string
}

export type CapabilityImageBlock = {
  type: 'image'
  data: string
  mimeType: string
  width?: number
  height?: number
  path?: string
  bytes?: number
}

export type CapabilityBlock = CapabilityTextBlock | CapabilityImageBlock

export interface CapabilityErrorInfo {
  code: string
  message: string
  retryable: boolean
  suggestion: string
}

export interface CapabilityHandoffHint {
  actionId: string
  wireName: string
  args?: Record<string, unknown>
  reason: string
}

export interface CapabilityResult {
  ok: boolean
  actionId?: string
  data?: Record<string, unknown>
  content: CapabilityBlock[]
  error?: CapabilityErrorInfo
  handoff?: CapabilityHandoffHint[]
  proposed?: boolean
}

const DEFAULT_ERROR_SUGGESTIONS: Readonly<Record<string, string>> = {
  E_FEATURE_OFF: 'Enable the required feature toggle in Settings › Features and retry.',
  E_MOSS_BOT_BUSY: 'Poll bot__agent__status and retry after the active task finishes.',
  E_UNATTENDED_APPROVAL: 'Use an unattended-safe tool or complete the approval in the desktop app.',
  E_TIMEOUT: 'Check active jobs or status before starting another task.',
  E_BODY_TOO_LARGE: 'Reduce the request size and retry.',
  E_AGENT_PATH: 'Use an accessible local image in a supported format.',
  E_PROJECT_REQUIRED: 'Bind or specify an authorized Studio project before accessing project-scoped data.',
  E_PROJECT_UNBOUND: 'Bind the session to an authorized Studio project before continuing.',
  E_PROJECT_CHANGED: 'The active project changed; re-verify the target project before retrying.',
  E_STAGE_CONFLICT: 'Inspect the stage again before editing with the latest revision.',
  E_IDEMPOTENCY_CONFLICT: 'Reuse the original capture arguments or supply a new requestId.',
  E_SHOT_NOT_FOUND: 'Inspect the stage and choose an existing shotId.',
  E_ALREADY_EXISTS: 'The target already exists; use the edit/update operation if you intend to overwrite it.',
  E_MEMORY_CONFLICT: 'The memory entry changed concurrently; re-read the latest revision and retry.',
  E_MEMORY_CAPACITY: 'Memory capacity reached; archive or consolidate older entries before adding new ones.',
  E_GATEWAY_CHANNEL: 'Call this operation through the gateway channel matching its risk tier.',
  E_IMAGE_RETURN_UNSUPPORTED: 'This runtime does not accept inline image blocks in tool results.',
  E_PACK_DISABLED: 'Enable the required tool domain before calling this action.',
  E_POLICY_DENIED: 'This action is disallowed under the current permission mode or domain policy.',
}

const RETRYABLE_ERROR_CODES = new Set(['E_MOSS_BOT_BUSY', 'E_TIMEOUT', 'E_MEMORY_CONFLICT'])

export function structuredToolError(code: string, message: string, suggestionOverride?: string): CapabilityErrorInfo {
  const normalizedCode = code.trim() || 'E_TOOL_FAILED'
  return {
    code: normalizedCode,
    message,
    retryable: RETRYABLE_ERROR_CODES.has(normalizedCode),
    suggestion:
      suggestionOverride ??
      DEFAULT_ERROR_SUGGESTIONS[normalizedCode] ??
      'Check the error details, arguments and available tools before retrying.',
  }
}

export function capabilityOk(
  data: Record<string, unknown>,
  options?: {
    handoff?: CapabilityHandoffHint[]
    proposed?: boolean
    images?: readonly CapabilityImageBlock[]
  },
): CapabilityResult {
  const payload: Record<string, unknown> = options?.handoff?.length ? { hints: options.handoff.map((h) => h.wireName), ...data } : data
  const content: CapabilityBlock[] = [...(options?.images ?? []), { type: 'text', text: JSON.stringify(payload) }]
  return {
    ok: true,
    data,
    content,
    ...(options?.handoff?.length ? { handoff: options.handoff } : {}),
    ...(options?.proposed ? { proposed: true } : {}),
  }
}

export function capabilityFail(
  code: string,
  message: string,
  extra?: Record<string, unknown>,
  suggestionOverride?: string,
): CapabilityResult {
  const error = structuredToolError(code, message, suggestionOverride)
  const payload: Record<string, unknown> = {
    ok: false,
    error: error.message,
    code: error.code,
    retryable: error.retryable,
    suggestion: error.suggestion,
    hints: [error.suggestion],
    ...extra,
  }
  return {
    ok: false,
    data: payload,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    error,
  }
}

export function capabilityImageResult(
  image: CapabilityImageBlock,
  meta: Record<string, unknown> = {},
  handoff?: CapabilityHandoffHint[],
): CapabilityResult {
  const sanitizedMeta: Record<string, unknown> = {
    ...meta,
    mime: image.mimeType,
    ...(image.path ? { path: image.path } : {}),
    ...(image.bytes !== undefined ? { bytes: image.bytes } : {}),
    ...(image.width !== undefined ? { width: image.width } : {}),
    ...(image.height !== undefined ? { height: image.height } : {}),
  }
  return capabilityOk(sanitizedMeta, { images: [image], handoff })
}

/**
 * Convert a legacy `AiToolResult` (stringified JSON, optionally containing an
 * inline `base64` + `mime` image payload) into a unified `CapabilityResult`.
 */
export function fromLegacyAiToolResult(actionId: string, result: AiToolResult): CapabilityResult {
  let parsed: Record<string, unknown> | undefined
  try {
    const raw = JSON.parse(result.content) as unknown
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>
    }
  } catch {
    parsed = undefined
  }

  if (!result.ok) {
    const message = typeof parsed?.error === 'string' ? parsed.error : typeof parsed?.message === 'string' ? parsed.message : result.content
    const detectedCode = (typeof parsed?.code === 'string' && parsed.code) || message.match(/\bE_[A-Z0-9_]+\b/)?.[0] || 'E_TOOL_FAILED'
    return capabilityFail(detectedCode, message, parsed)
  }

  if (
    parsed &&
    typeof parsed.base64 === 'string' &&
    parsed.base64.length > 0 &&
    typeof parsed.mime === 'string' &&
    parsed.mime.startsWith('image/')
  ) {
    const { base64, mime, ...rest } = parsed
    const imageBlock: CapabilityImageBlock = {
      type: 'image',
      data: base64,
      mimeType: mime,
      ...(typeof rest.path === 'string' ? { path: rest.path } : {}),
      ...(typeof rest.bytes === 'number' ? { bytes: rest.bytes } : {}),
      ...(typeof rest.width === 'number' ? { width: rest.width } : {}),
      ...(typeof rest.height === 'number' ? { height: rest.height } : {}),
    }
    return capabilityImageResult(imageBlock, {
      ...rest,
      hints: ['Inspect the image block; no board changes were made.'],
    })
  }

  const proposed = Boolean(parsed?.proposed)
  return {
    ok: true,
    ...(actionId ? { actionId } : {}),
    ...(parsed ? { data: parsed } : {}),
    content: [{ type: 'text', text: result.content }],
    ...(proposed ? { proposed: true } : {}),
  }
}

/** Format a unified `CapabilityResult` for MCP JSON-RPC `tools/call`. */
export function toMcpToolCallResult(result: CapabilityResult): {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>
  isError: boolean
} {
  return {
    content: result.content.map((block) =>
      block.type === 'image'
        ? { type: 'image' as const, data: block.data, mimeType: block.mimeType }
        : { type: 'text' as const, text: block.text },
    ),
    isError: !result.ok,
  }
}

/**
 * Format a unified `CapabilityResult` for OMP `host_tool_result`.
 * When `supportsImages` is false and the result contains an image block,
 * explicitly fail with `E_IMAGE_RETURN_UNSUPPORTED` rather than faking vision
 * with raw base64 or a bare path string.
 */
export function toOmpToolResult(
  result: CapabilityResult,
  options?: { supportsImages?: boolean },
): {
  content: string | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>
  isError: boolean
} {
  const hasImage = result.content.some((block) => block.type === 'image')
  if (!hasImage) {
    const text = result.content
      .filter((block): block is CapabilityTextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    return { content: text, isError: !result.ok }
  }
  if (options?.supportsImages === false) {
    const err = capabilityFail('E_IMAGE_RETURN_UNSUPPORTED', '当前 OMP 运行时不支持在工具结果中直接回传图像块，无法完成视觉检查')
    const text = err.content[0]?.type === 'text' ? err.content[0].text : 'E_IMAGE_RETURN_UNSUPPORTED'
    return { content: text, isError: true }
  }
  return {
    content: result.content.map((block) =>
      block.type === 'image'
        ? { type: 'image' as const, data: block.data, mimeType: block.mimeType }
        : { type: 'text' as const, text: block.text },
    ),
    isError: !result.ok,
  }
}

/** Helper to construct a typed handoff hint from a canonical action id. */
export function makeHandoffHint(actionId: string, reason: string, args?: Record<string, unknown>): CapabilityHandoffHint {
  return {
    actionId,
    wireName: toWireName(actionId),
    reason,
    ...(args ? { args } : {}),
  }
}
