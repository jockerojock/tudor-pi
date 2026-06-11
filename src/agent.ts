/**
 * tudor-pi — Marveen-kompatibilis `runAgent` és result-klasszifikáció.
 *
 * Phase A: a `@anthropic-ai/claude-agent-sdk` `query()` hívását a
 * `pi-coding-agent` `RpcClient`-jére cseréltük (lásd ./pi-agent.ts).
 * A `runAgent()` és `classifyAgentResult()` API-k kompatibilisek
 * maradnak, hogy a Marveen kódbázis (channel, memory, dream, kanban,
 * heartbeat) forráskód-változtatás nélkül használhassa.
 */
import { logger } from './logger.js'
import { runAgent as runAgentPi, classifyPiResult, type PiAgentResult, type PiAgentResultClassification } from './pi-agent.js'

// Backward-compat: a Marveen kódbázis ezt a nevet használja.
export type AgentResultClassification = PiAgentResultClassification

export function classifyAgentResult(event: {
  subtype?: string
  is_error?: boolean
  api_error_status?: number | null
  result?: unknown
  errors?: string[]
  stop_reason?: string | null
}): PiAgentResultClassification {
  // A Marveen-stílusú event-formátumot a PI-stílusúra képezzük le.
  const isError = event.is_error === true
  const isSuccess = event.subtype === 'success' && !isError && (event.api_error_status == null)
  if (isSuccess) {
    if (typeof event.result === 'string') {
      return { text: event.result, blocked: false }
    }
    return { text: null, blocked: false }
  }
  const bits: string[] = []
  if (event.subtype && event.subtype !== 'success') bits.push(`subtype=${event.subtype}`)
  if (isError) bits.push('is_error=true')
  if (event.api_error_status != null) bits.push(`api_error_status=${event.api_error_status}`)
  if (event.stop_reason) bits.push(`stop_reason=${event.stop_reason}`)
  if (Array.isArray(event.errors) && event.errors.length) {
    bits.push(`errors=${event.errors.slice(0, 3).join('; ').slice(0, 300)}`)
  }
  if (typeof event.result === 'string' && event.result.trim()) {
    bits.push(`resultSnippet=${event.result.trim().slice(0, 200)}`)
  }
  return { text: null, blocked: true, reason: bits.join(' ') || 'unknown error result' }
}

// A Marveen eredeti `runAgent()` signature-je:
//   (message, sessionId?, onTyping?, allowTools?, cwd?, env?) => Promise<{text, newSessionId, error}>
// A pi-agent.runAgent() új signature-t használ, ezért itt egy kompatibilis
// adaptert adunk, ami a régi hívókat kiszolgálja.
// Phase C: a 7. pozíciós `vaultEnvMap` opció a vault integrációhoz.
// A Marveen kódbázis (agent-process.ts, agent-scaffold.ts, stb.) ezen a
// paraméteren keresztül adja át a vault secret-eket a pi-nek.
export async function runAgent(
  message: string,
  sessionId?: string,
  onTyping?: () => void,
  allowTools = false,
  cwd?: string,
  env?: Record<string, string | undefined>,
  vaultEnvMap?: Record<string, string>,
): Promise<{ text: string | null; newSessionId?: string; error?: string }> {
  // A Marveen a sessionId-t használta resume kulcsként; a pi RpcClient
  // session-jét az agentId-n keresztül kezeljük. A sessionId-t itt
  // warning-ként logoljuk, de a pi saját session management-jére bízunk.
  if (sessionId) {
    logger.warn({ sessionId }, 'runAgent: resume/sessionId legacy parameter ignored on pi backend')
  }
  const result = await runAgentPi(message, 'default', {
    cwd,
    env,
    onTyping,
    allowTools,
    vaultEnvMap,
  })
  return {
    text: result.text,
    newSessionId: result.newSessionId,
    error: result.error,
  }
}

// Shutdown minden PI RpcClient-et. A process leállásakor hívandó.
export { shutdownAllPiClients } from './pi-agent.js'
