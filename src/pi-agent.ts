/**
 * tudor-pi agent backend.
 *
 * Marveen `runAgent()`-tel kompatibilis wrapper a pi-coding-agent
 * `RpcClient` köré. A Marveen `query()` async-iterátorát egy
 * `RpcClient.promptAndWait()` hívásra cseréli, miközben a Marveen
 * által várt esemény típusokat (`system`, `result`) szimulálja.
 *
 * Phase A célja: a teljes Marveen kódbázis (agent, channel, kanban,
 * memory, dream, heartbeat) a megszokott `runAgent()` API-n keresztül
 * használja a pi agent-et, anélkül, hogy a hívók kódját átírnánk.
 *
 * Phase C: a vault rendszer integrációja. A Marveen `vault.ts`
 * (AES-256-GCM, Keychain, redaction) megmarad, és a `getSecretsForEnv()`
 * függvény segítségével a secret-eket a pi `RpcClient` indításakor
 * `env` paraméterként adjuk át. A shell `export` parancsok helyett
 * a pi natív env kezelését használjuk.
 */
import { RpcClient } from '@earendil-works/pi-coding-agent'
import { logger } from './logger.js'
import { PROJECT_ROOT } from './config.js'

const PI_AGENT_TIMEOUT_MS = Number(process.env.TUDOR_PI_AGENT_TIMEOUT_MS) || 20 * 60 * 1000

// Marveen `classifyAgentResult()`-mal kompatibilis kimenet:
// - text: a generált szöveg, vagy null ha blokkolva/hibás
// - blocked: true ha AUP/API hiba/stop
// - reason: loggolható indok
export interface PiAgentResultClassification {
  text: string | null
  blocked: boolean
  reason?: string
}

export interface PiAgentResult {
  text: string | null
  newSessionId?: string
  error?: string
  blockedReason?: string
}

interface PiClientEntry {
  client: RpcClient
  busy: boolean
  lastUsed: number
  env?: Record<string, string | undefined>
}

// Process-szintű RpcClient pool, agentId alapján.
// Az agent session per-agent izolált (saját cwd, env, identity).
const PI_POOL = new Map<string, PiClientEntry>()

function getOrCreateClient(agentId: string, options: { cwd?: string; env?: Record<string, string> } = {}): RpcClient {
  const existing = PI_POOL.get(agentId)
  if (existing && !existing.busy) {
    existing.lastUsed = Date.now()
    return existing.client
  }
  const client = new RpcClient({
    cwd: options.cwd ?? PROJECT_ROOT,
    env: options.env as Record<string, string>,
    provider: process.env.PI_PROVIDER || undefined,
    model: process.env.PI_MODEL || undefined,
  })
  PI_POOL.set(agentId, { client, busy: false, lastUsed: Date.now(), env: options.env })
  return client
}

async function shutdownClient(agentId: string): Promise<void> {
  const entry = PI_POOL.get(agentId)
  if (!entry) return
  try {
    await entry.client.stop()
  } catch (err) {
    logger.warn({ err, agentId }, 'pi-agent: client stop failed')
  }
  PI_POOL.delete(agentId)
}

// Eredmény klasszifikáció (kompatibilis a Marveen classifyAgentResult-tal).
// A pi RpcClient `agent_end` event-je és a `getLastAssistantText()` hívás
// adja a `text` értéket. Hibák észlelése az event.type === 'error' és
// agent_end event.is_error flag-ek alapján.
export function classifyPiResult(event: { type?: string; is_error?: boolean; reason?: string }): PiAgentResultClassification {
  if (event.type === 'error' || event.is_error === true) {
    return { text: null, blocked: true, reason: event.reason || 'pi agent error' }
  }
  return { text: null, blocked: false }
}

/**
 * runAgent — a Marveen `runAgent()` PI-natív megfelelője.
 *
 * A Marveen kódbázis (agent.ts, channel-coordinator, memory, dream,
 * kanban, heartbeat) ezen a függvényen keresztül hívja a pi agent-et.
 * A signature kompatibilis a Marveen `runAgent()`-tel.
 */
export async function runAgent(
  message: string,
  agentId: string = 'default',
  options: {
    sessionId?: string
    cwd?: string
    env?: Record<string, string | undefined>
    allowTools?: boolean
    onTyping?: () => void
    timeoutMs?: number
    // Phase C: vault integráció. A `vaultEnvMap` egy key→vaultId map,
    // ami alapján a `getSecretsForEnv()` függvény a vault-ból kikeresi
    // a secret-eket, és hozzáadja az `env`-hez. A secret-ek a pi
    // process indításakor kerülnek átadásra.
    vaultEnvMap?: Record<string, string>
  } = {},
): Promise<PiAgentResult> {
  // Phase C: vault secret-ek feloldása. A `getSecretsForEnv()` a
  // Marveen `vault.ts`-ból származik, és a vault-ból kikeresi a
  // secret-eket a `vaultEnvMap` alapján.
  let resolvedEnv: Record<string, string | undefined> | undefined = options.env
  if (options.vaultEnvMap) {
    try {
      const { getSecretsForEnv } = await import('./web/vault.js')
      const vaultSecrets = getSecretsForEnv(options.vaultEnvMap)
      resolvedEnv = { ...options.env, ...vaultSecrets }
      logger.debug({ agentId, vaultEnvMap: options.vaultEnvMap, resolvedKeys: Object.keys(vaultSecrets) }, 'pi-agent: vault secrets resolved')
    } catch (err) {
      logger.warn({ err, agentId }, 'pi-agent: vault secret resolution failed (continuing without vault secrets)')
    }
  }

  const client = getOrCreateClient(agentId, {
    cwd: options.cwd,
    env: resolvedEnv as Record<string, string> | undefined,
  })
  const entry = PI_POOL.get(agentId)!
  entry.busy = true

  const typingInterval = options.onTyping ? setInterval(options.onTyping, 4000) : undefined
  const timeoutMs = options.timeoutMs ?? PI_AGENT_TIMEOUT_MS

  try {
    if (!PI_POOL.get(agentId) || PI_POOL.get(agentId)!.client !== client) {
      // Client-et lecserélték, miközben vártunk.
      return { text: null, error: 'client replaced' }
    }

    await client.start()
    const events = await client.promptAndWait(message, [], timeoutMs)

    let newSessionId: string | undefined
    let resultText: string | null = null
    let blockedReason: string | undefined

    for (const event of events) {
      const evt = event as { type?: string; sessionId?: string; is_error?: boolean; reason?: string }
      if (evt.type === 'session' && typeof evt.sessionId === 'string') {
        newSessionId = evt.sessionId
      }
      if (evt.type === 'agent_end') {
        const c = classifyPiResult(evt)
        if (c.blocked) {
          blockedReason = c.reason
          resultText = null
          logger.error({ reason: c.reason, agentId }, 'pi-agent: agent_end blocked/errored')
        } else {
          // Sikeres befejezés: lekérdezzük az utolsó asszisztens szöveget.
          try {
            resultText = await client.getLastAssistantText()
          } catch (err) {
            logger.warn({ err, agentId }, 'pi-agent: getLastAssistantText failed')
            resultText = null
          }
        }
      }
    }

    return { text: resultText, newSessionId, error: blockedReason }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    if (errMsg.includes('abort') || errMsg.includes('AbortError')) {
      const mins = Math.round(timeoutMs / 60000)
      return {
        text: `A feldolgozas tullepte a ${mins} perces idokorlatot. Probald rovidebben megfogalmazni, vagy bontsd tobb lepesre.`,
      }
    }
    logger.error({ err, agentId }, 'pi-agent: hiba')
    await shutdownClient(agentId)
    return { text: null, error: errMsg }
  } finally {
    if (typingInterval) clearInterval(typingInterval)
    const e = PI_POOL.get(agentId)
    if (e) e.busy = false
  }
}

/**
 * Shutdown minden RpcClient-et. A process leállásakor hívandó.
 */
export async function shutdownAllPiClients(): Promise<void> {
  const ids = Array.from(PI_POOL.keys())
  await Promise.allSettled(ids.map((id) => shutdownClient(id)))
}
