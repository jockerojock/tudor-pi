import { statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  HEARTBEAT_START_HOUR,
  HEARTBEAT_END_HOUR,
  HEARTBEAT_CALENDAR_ID,
  STORE_DIR,
  DB_FILENAME,
  PROJECT_ROOT,
  OWNER_NAME,
} from './config.js'
import { getHeartbeatKanbanSummary, getActiveScheduledTaskCount } from './db.js'
import { getCalendarEvents, type CalendarEvent } from './google-api.js'
import { runAgent } from './agent.js'
import { notifyTelegram } from './notify.js'
import { logger } from './logger.js'
import { wrapUntrusted, UNTRUSTED_PREAMBLE } from './prompt-safety.js'

// Isolation cwd for the heartbeat sub-agent. Keep this OUT of PROJECT_ROOT
// so the pi SDK-spawned sub-agent does NOT load the parent project's
// config / session state -- a second pi process sharing the same project
// dir collides on the per-cwd session/lock state and drops the channels
// plugin every tick.
//
// agents/ is gitignored (per-install state), so this directory is built
// at runtime by ensureHeartbeatWorkerCwd() on every executeHeartbeat()
// call -- safe to delete by hand, will be recreated next tick.
const HEARTBEAT_AGENT_CWD = join(PROJECT_ROOT, 'agents', 'heartbeat-worker')

// Isolated PI_CODING_AGENT_DIR for the heartbeat sub-agent. The pi SDK
// recognises the PI_CODING_AGENT_DIR env var and reads ALL config
// (settings.json, sessions/, skills/, .mcp.json) from this path instead
// of the default ~/.pi/agent/. A fresh empty dir guarantees a clean
// session state, no inherited skills/plugins, and no leftover auth from
// the main agent.
//
// tudor-pi rationale: pi has no plugin map (Claude Code concept) and
// no macOS Keychain auth bridge. PI_CODING_AGENT_DIR isolation is the
// documented, native way to scope a pi sub-agent.
const HEARTBEAT_CONFIG_DIR = join(HEARTBEAT_AGENT_CWD, '.pi-config')

function ensureHeartbeatWorkerCwd(): void {
  try {
    if (!existsSync(HEARTBEAT_AGENT_CWD)) {
      mkdirSync(HEARTBEAT_AGENT_CWD, { recursive: true })
    }
    // Project-scope empty MCP list. The pi-mcp-adapter package reads
    // .mcp.json natively; an empty `mcpServers` map here means the
    // heartbeat sub-agent loads no MCP servers (it does not need Gmail,
    // Calendar MCPs in its isolated scope -- the data is already
    // collected by the parent process and passed in the prompt).
    const mcpPath = join(HEARTBEAT_AGENT_CWD, '.mcp.json')
    if (!existsSync(mcpPath)) {
      writeFileSync(mcpPath, '{"mcpServers":{}}\n')
    }

    // Fresh isolated config dir. Unlike the Claude version (which
    // symlinked auth and plugin marketplaces from ~/.claude/), the pi
    // sub-agent gets a completely clean dir: no inherited sessions, no
    // inherited skills, no inherited credentials. The session is fully
    // scoped to this worker.
    if (!existsSync(HEARTBEAT_CONFIG_DIR)) {
      mkdirSync(HEARTBEAT_CONFIG_DIR, { recursive: true })
    }

    // Dashboard-hide sentinel: the user asked that this technical
    // worker NOT show up as a real agent on the dashboard. listAgentNames()
    // filters out any subdir of agents/ that contains this sentinel file.
    const sentinelPath = join(HEARTBEAT_AGENT_CWD, '.hidden-from-dashboard')
    if (!existsSync(sentinelPath)) {
      writeFileSync(sentinelPath, '')
    }
  } catch (err) {
    logger.warn({ err, cwd: HEARTBEAT_AGENT_CWD }, 'Heartbeat: failed to ensure isolated worker cwd, falling back to PROJECT_ROOT')
  }
}

// --- Data types ---

interface SystemInfo {
  dbSizeMB: number
  dbWarning: boolean
}

interface HeartbeatData {
  timestamp: Date
  calendar: CalendarEvent[]
  kanban: { urgent: number; in_progress: number; waiting: number; urgentTitles: string[]; waitingTitles: string[] }
  system: SystemInfo
  tasks: { count: number; nextRun: number | null }
}

// --- Data collection ---

async function collectCalendar(): Promise<CalendarEvent[]> {
  try {
    const now = new Date()
    const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000)
    return await getCalendarEvents(HEARTBEAT_CALENDAR_ID, now, twoHoursLater)
  } catch (err) {
    logger.error({ err }, 'Heartbeat: calendar fetch failed')
    return []
  }
}

function collectKanban(): HeartbeatData['kanban'] {
  try {
    const summary = getHeartbeatKanbanSummary()
    return {
      urgent: summary.urgent.length,
      in_progress: summary.in_progress.length,
      waiting: summary.waiting.length,
      urgentTitles: summary.urgent.map((c) => c.title),
      waitingTitles: summary.waiting.map((c) => c.title),
    }
  } catch (err) {
    logger.error({ err }, 'Heartbeat: kanban fetch failed')
    return { urgent: 0, in_progress: 0, waiting: 0, urgentTitles: [], waitingTitles: [] }
  }
}

function collectSystem(): SystemInfo {
  try {
    const dbPath = join(STORE_DIR, DB_FILENAME)
    const dbSize = statSync(dbPath).size / (1024 * 1024)
    return { dbSizeMB: Math.round(dbSize * 10) / 10, dbWarning: dbSize > 100 }
  } catch {
    return { dbSizeMB: 0, dbWarning: false }
  }
}

async function collectData(): Promise<HeartbeatData> {
  const [calendar, kanban, system] = await Promise.all([
    collectCalendar(),
    Promise.resolve(collectKanban()),
    Promise.resolve(collectSystem()),
  ])
  const tasks = getActiveScheduledTaskCount()
  return { timestamp: new Date(), calendar, kanban, system, tasks }
}

// --- Notification filter ---

function shouldNotify(data: HeartbeatData): boolean {
  const hour = data.timestamp.getHours()
  const dayOfWeek = data.timestamp.getDay()
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6

  if (data.system.dbWarning) return true

  // 22:00 utan csendes ablak -- csak igazi rendszer-vesz (dbWarning, fent
  // mar return-olt) lephet at. Stale urgent kanban-kartyak este nem zavarjak
  // a felhasznalot.
  if (hour >= 22) return false

  if (hour >= 21) {
    return data.kanban.urgent > 0
  }

  if (isWeekend) {
    return data.kanban.urgent > 0
  }

  if (data.calendar.length > 0) return true
  if (data.kanban.urgent > 0) return true
  if (data.kanban.waiting > 2) return true

  return false
}

// --- Agent prompt ---

function buildAgentPrompt(data: HeartbeatData): string {
  const timeStr = data.timestamp.toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })

  // Preamble first so the <untrusted> tag convention is established before any
  // attacker-controlled strings (calendar/kanban/email titles) appear.
  let prompt = UNTRUSTED_PREAMBLE + '\n'
  prompt += `Heartbeat ellenorzes -- ${timeStr}\n\n`
  prompt += `Az alabbi adatokat gyujtottem nativ modon (API/DB). Fogalmazz tomor, emberi osszefoglalot ${OWNER_NAME} szamara.\n`
  prompt += `FONTOS: Nezd meg az emaileket is MCP-n keresztul (search_emails, utolso 2 ora, olvasatlanok).\n`
  prompt += `Hasznald a HEARTBEAT.md formatumot.\n\n`

  // Calendar -- event summaries and attendee names come from whoever sent the
  // invite, so every one is wrapped individually as untrusted data.
  prompt += `## Naptar (kovetkezo 2 ora)\n`
  if (data.calendar.length === 0) {
    prompt += `Nincs kozelgo esemeny.\n\n`
  } else {
    for (const ev of data.calendar) {
      const start = ev.start?.dateTime
        ? new Date(ev.start.dateTime).toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Budapest' })
        : 'egesz napos'
      const attendeesRaw = ev.attendees?.map((a) => a.displayName || a.email).join(', ') || '-'
      const summaryWrapped = wrapUntrusted('gcal-event-summary', ev.summary ?? '(cim nelkul)')
      const attendeesWrapped = wrapUntrusted('gcal-event-attendees', attendeesRaw)
      prompt += `- @ ${start}\n  summary: ${summaryWrapped}\n  attendees: ${attendeesWrapped}\n`
    }
    prompt += '\n'
  }

  // Kanban -- card titles are operator-authored today, but a future Kanban-sync
  // integration could bring them from third parties. Wrap defensively.
  prompt += `## Kanban\n`
  prompt += `- In Progress: ${data.kanban.in_progress}\n`
  prompt += `- Urgent: ${data.kanban.urgent}`
  if (data.kanban.urgentTitles.length > 0) {
    prompt += ` ${wrapUntrusted('kanban-urgent-titles', data.kanban.urgentTitles.join(', '))}`
  }
  prompt += '\n'
  prompt += `- Waiting: ${data.kanban.waiting}`
  if (data.kanban.waitingTitles.length > 0) {
    prompt += ` ${wrapUntrusted('kanban-waiting-titles', data.kanban.waitingTitles.join(', '))}`
  }
  prompt += '\n\n'

  // System -- trusted (our own metrics, no external input).
  prompt += `## Rendszer\n`
  prompt += `- DB meret: ${data.system.dbSizeMB} MB${data.system.dbWarning ? ' WARNING >100MB!' : ''}\n`
  prompt += `- Aktiv utemezett feladatok: ${data.tasks.count}\n`
  if (data.tasks.nextRun) {
    const nextDate = new Date(data.tasks.nextRun * 1000)
    prompt += `- Kovetkezo feladat: ${nextDate.toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })}\n`
  }

  return prompt
}

// --- Scheduling ---

function msUntilNextHeartbeat(): number {
  const now = new Date()
  const currentHour = now.getHours()

  let targetHour: number

  if (currentHour < HEARTBEAT_START_HOUR) {
    targetHour = HEARTBEAT_START_HOUR
  } else if (currentHour >= HEARTBEAT_END_HOUR) {
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    tomorrow.setHours(HEARTBEAT_START_HOUR, 0, 0, 0)
    return tomorrow.getTime() - now.getTime()
  } else {
    targetHour = currentHour + 1
    if (targetHour === 8) targetHour = HEARTBEAT_START_HOUR
    if (targetHour >= HEARTBEAT_END_HOUR) {
      const tomorrow = new Date(now)
      tomorrow.setDate(tomorrow.getDate() + 1)
      tomorrow.setHours(HEARTBEAT_START_HOUR, 0, 0, 0)
      return tomorrow.getTime() - now.getTime()
    }
  }

  const target = new Date(now)
  target.setHours(targetHour, 0, 0, 0)
  if (target <= now) target.setDate(target.getDate() + 1)
  return target.getTime() - now.getTime()
}

async function executeHeartbeat(): Promise<void> {
  const hour = new Date().getHours()
  if (hour < HEARTBEAT_START_HOUR || hour >= HEARTBEAT_END_HOUR) {
    logger.debug('Heartbeat: outside active window, skipping')
    return
  }

  logger.info('Heartbeat ellenorzes indul...')
  const data = await collectData()

  if (!shouldNotify(data)) {
    logger.info('Heartbeat ellenorzes kesz -- nincs ertesitendo')
    return
  }

  logger.info('Heartbeat: van tennivalo, agent indul...')
  const prompt = buildAgentPrompt(data)
  ensureHeartbeatWorkerCwd()

  try {
    // CRITICAL: run the sub-agent in an isolated cwd + config dir that
    // does NOT load the main project's config / sessions / skills. The
    // default cwd=PROJECT_ROOT would make the pi SDK-spawned sub-agent
    // inherit the main agent's session/lock state, causing channel plugin
    // drops on every hourly tick. PI_CODING_AGENT_DIR repoints the
    // sub-agent to the isolated config root we just built -- a clean
    // empty dir with no inherited skills, no inherited credentials.
    // The empty .mcp.json means the pi-mcp-adapter loads zero MCP servers
    // (the data is already collected by the parent process and passed in
    // the prompt).
    const { text } = await runAgent(prompt, undefined, undefined, false, HEARTBEAT_AGENT_CWD, {
      PI_CODING_AGENT_DIR: HEARTBEAT_CONFIG_DIR,
    })
    if (text) {
      await notifyTelegram(text)
      logger.info('Heartbeat ertesites elkuldve')
    }
  } catch (err) {
    logger.error({ err }, 'Heartbeat agent hiba')
  }
}


// --- Public API ---

let heartbeatTimeout: ReturnType<typeof setTimeout> | null = null
let stopped = false

function scheduleNext(delayMs: number): void {
  heartbeatTimeout = setTimeout(async () => {
    await executeHeartbeat().catch((err) => logger.error({ err }, 'Heartbeat hiba'))

    if (stopped) return

    const nextDelayMs = msUntilNextHeartbeat()
    const nextRun = new Date(Date.now() + nextDelayMs)
    logger.info(
      { nextRun: nextRun.toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' }) },
      `Heartbeat kovetkezo: ${nextRun.toLocaleTimeString('hu-HU', { timeZone: 'Europe/Budapest' })}`
    )
    scheduleNext(nextDelayMs)
  }, delayMs)
}

export function initHeartbeat(): void {
  const delayMs = msUntilNextHeartbeat()
  const nextRun = new Date(Date.now() + delayMs)
  logger.info(
    { nextRun: nextRun.toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' }) },
    `Heartbeat utemezve (kovetkezo: ${nextRun.toLocaleTimeString('hu-HU', { timeZone: 'Europe/Budapest' })})`
  )
  scheduleNext(delayMs)
}

export function stopHeartbeat(): void {
  stopped = true
  if (heartbeatTimeout) clearTimeout(heartbeatTimeout)
  logger.info('Heartbeat leallitva')
}

// For manual testing
export { collectData, shouldNotify, buildAgentPrompt, executeHeartbeat }
