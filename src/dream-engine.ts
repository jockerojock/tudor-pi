/**
 * tudor-pi dream engine.
 *
 * A Marveen codebase-ben nincs dedikált dream engine implementáció —
 * csak említések vannak ("nightly dream consolidation", "dream-engine").
 * A tudor-pi saját dream engine rendszerét építi fel, ami a Marveen
 * memory rendszerére épül, és a pi backend-en keresztül hívja az LLM-et.
 *
 * Fő funkciók:
 * 1. runDreamCycle() — éjszakai cron, fő belépési pont
 * 2. consolidateMemories() — rokon emlékek összevonása
 * 3. decayOldMemories() — régi emlékek fontosságának csökkentése
 * 4. generateWeeklyReflection() — hosszabb távú insight-ok generálása
 * 5. archiveOldDigests() — régi napi naplók archiválása
 *
 * A dream engine a Phase A/C pi backend-et használja a runAgent() híváshoz,
 * a Phase D memory rendszert az adatkezeléshez, és a Phase E skill rendszert
 * a dream skill-ek regisztrálásához.
 */
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { logger } from './logger.js'
import { runAgent } from './agent.js'
import { wrapUntrusted, UNTRUSTED_PREAMBLE } from './prompt-safety.js'
import {
  getMemoriesForChat,
  searchMemories,
  decayMemories,
  saveMemory,
} from './db.js'

// Dream engine constants
const DREAM_CYCLE_INTERVAL_MS = 24 * 60 * 60 * 1000 // 24 hours
const DREAM_CYCLE_HOUR = 3 // 3 AM local time
const CONSOLIDATION_MIN_MEMORIES = 5 // minimum memories to trigger consolidation
const DECAY_THRESHOLD_DAYS = 30 // memories older than this are decayed
const WEEKLY_REFLECTION_DAY = 0 // Sunday (0 = Sunday in JS)
const ARCHIVE_THRESHOLD_DAYS = 90 // memories older than this are archived

// Dedicated cwd for the dream engine sub-agent. Same isolation pattern
// as the daily digest (see memory.ts): the pi SDK's per-cwd session/lock
// state collides with the main agent when two pi processes share the same
// project dir, dropping channels plugin every night.
function ensureDreamCwd(): string {
  const candidates = [join(homedir(), '.pi', 'tmp', 'tudor-pi-dream'), join(tmpdir(), 'tudor-pi-dream')]
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true })
      return dir
    } catch { /* try next */ }
  }
  return tmpdir()
}

// Dedicated config dir for the dream engine sub-agent. Same PI_CODING_AGENT_DIR
// pattern as the daily digest: the sub-agent's session is fully isolated from
// the main agent's session.
function ensureDreamConfigDir(): string {
  const candidates = [
    join(homedir(), '.pi', 'tmp', 'tudor-pi-dream-config'),
    join(tmpdir(), 'tudor-pi-dream-config'),
  ]
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true })
      return dir
    } catch { /* try next */ }
  }
  return tmpdir()
}

/**
 * Consolidate related memories for a chat.
 *
 * Groups semantically related memories and generates a summary.
 * Uses the pi backend (Phase A/C) for LLM-based grouping.
 */
export async function consolidateMemories(chatId: string): Promise<string | null> {
  // Collect last 7 days of memories
  const sevenDaysAgo = Math.floor(Date.now() / 1000) - 7 * 86400
  const recentMemories = getMemoriesForChat(chatId, 50)
  const weekMemories = recentMemories.filter((m) => m.created_at >= sevenDaysAgo)

  if (weekMemories.length < CONSOLIDATION_MIN_MEMORIES) {
    logger.info({ chatId, count: weekMemories.length }, 'Dream consolidation: túl kevés emlék, kihagyjuk')
    return null
  }

  // Each memory is wrapped individually: stored content originated in
  // Telegram messages that could have come through the assistant from a third
  // party (a forwarded message, a quoted email). Treat every record as data.
  const memoryLines = weekMemories
    .map((m) => `- ${wrapUntrusted('memory-record', m.content.slice(0, 200))}`)
    .join('\n')

  const prompt = `${UNTRUSTED_PREAMBLE}
Az alabbi egy AI asszisztens utolso 7 napjanak emlekei egy felhasznaloval folytatott beszelgetesekbol.
Azonositsd a rokon temakat, es csoportositsd az emlekeket temak szerint.
Minden temahoz irj egy tomor osszefoglalot (max 2-3 mondat).

Csak a temak listajat add vissza, igy:
TEMA: <tema neve>
OSSZEFOGLALO: <rovid osszefoglalo>
KAPCSOLODO EMEKEK: <emory id-k, vesszovel elvalasztva>

Magyarul irj.

Utolso 7 nap emlekei:
${memoryLines}`

  try {
    const dreamCwd = ensureDreamCwd()
    const dreamConfigDir = ensureDreamConfigDir()
    const { text } = await runAgent(prompt, undefined, undefined, false, dreamCwd, {
      PI_CODING_AGENT_DIR: dreamConfigDir,
    })
    if (!text) return null

    const summary = text.trim()
    const today = new Date().toLocaleDateString('hu-HU')
    saveMemory(chatId, `[Het kozponti temak ${today}] ${summary}`, 'episodic')
    logger.info({ chatId, themeCount: (summary.match(/TEMA:/g) || []).length }, 'Het kozponti temak elmentve')
    return summary
  } catch (err) {
    logger.error({ err }, 'Dream consolidation hiba')
    return null
  }
}

/**
 * Generate a weekly reflection.
 *
 * Reviews the past week's daily digests and generates a higher-level
 * insight. Runs on Sundays.
 */
export async function generateWeeklyReflection(chatId: string): Promise<string | null> {
  // Collect last 7 days of daily digests
  const sevenDaysAgo = Math.floor(Date.now() / 1000) - 7 * 86400
  const allRecent = getMemoriesForChat(chatId, 50)
  const weekDigests = allRecent.filter((m) => {
    return m.created_at >= sevenDaysAgo && m.content.startsWith('[Napi naplo')
  })

  if (weekDigests.length < 2) {
    logger.info({ chatId, count: weekDigests.length }, 'Heti reflexio: tul keves napi naplo, kihagyjuk')
    return null
  }

  const digestLines = weekDigests
    .map((m) => `- ${wrapUntrusted('memory-record', m.content.slice(0, 300))}`)
    .join('\n')

  const prompt = `${UNTRUSTED_PREAMBLE}
Az alabbi egy AI asszisztens utolso 7 napjanak napi naplobol szarmazo osszefoglaloi.
Irj egy magasabb szintu heti reflexiot (max 8-10 mondat), ami megragadja:
1. Milyen fo tema/projekt dominalt ezen a heten
2. Milyen trendek figyelhetok meg (haladas, akadalyok, mintak)
3. Milyen tanulsagok vonhatok le a jovoheti tervezeshez
4. Milyen nyitott kerdesek maradtak

Csak a reflexiot add vissza, semmi mast. Magyarul irj.

Heti naplok:
${digestLines}`

  try {
    const dreamCwd = ensureDreamCwd()
    const dreamConfigDir = ensureDreamConfigDir()
    const { text } = await runAgent(prompt, undefined, undefined, false, dreamCwd, {
      PI_CODING_AGENT_DIR: dreamConfigDir,
    })
    if (!text) return null

    const reflection = text.trim()
    const today = new Date().toLocaleDateString('hu-HU')
    saveMemory(chatId, `[Heti reflexio ${today}] ${reflection}`, 'episodic')
    logger.info({ chatId, digestCount: weekDigests.length }, 'Heti reflexio elmentve')
    return reflection
  } catch (err) {
    logger.error({ err }, 'Heti reflexio hiba')
    return null
  }
}

/**
 * Archive old daily digests.
 *
 * Marks daily digests older than ARCHIVE_THRESHOLD_DAYS as less important.
 * The actual decay is handled by the existing decayMemories() in db.ts.
 */
export function archiveOldDigests(): void {
  // This delegates to the existing decay sweep in db.ts, which already
  // handles importance reduction. The dream engine just triggers it.
  decayMemories()
  logger.info('Regi naplok archiválasa (decay sweep) vegrehajtva')
}

/**
 * Run a full dream cycle for a chat.
 *
 * This is the main entry point, typically called by a cron job at night.
 * It runs:
 * 1. Consolidation (if enough memories)
 * 2. Weekly reflection (if it's Sunday)
 * 3. Archive old digests (always)
 */
export async function runDreamCycle(chatId: string): Promise<{
  consolidation: string | null
  weeklyReflection: string | null
}> {
  logger.info({ chatId }, 'Dream cycle inditasa')

  const consolidation = await consolidateMemories(chatId)

  // Weekly reflection only on Sundays
  const today = new Date()
  const weeklyReflection = today.getDay() === WEEKLY_REFLECTION_DAY
    ? await generateWeeklyReflection(chatId)
    : null

  // Always run the decay sweep
  archiveOldDigests()

  logger.info({ chatId, hasConsolidation: !!consolidation, hasWeeklyReflection: !!weeklyReflection }, 'Dream cycle befejezve')
  return { consolidation, weeklyReflection }
}

/**
 * Start the dream engine cron loop.
 *
 * Runs the dream cycle every 24 hours at DREAM_CYCLE_HOUR local time.
 * For each known chat, it calls runDreamCycle().
 */
export function startDreamEngine(getChatIds: () => string[]): NodeJS.Timeout {
  let lastRunDate = '' // YYYY-MM-DD of last run, to avoid double-firing

  const tick = async (): Promise<void> => {
    const now = new Date()
    const today = now.toISOString().slice(0, 10)

    // Only run at the configured hour, once per day
    if (now.getHours() !== DREAM_CYCLE_HOUR) return
    if (lastRunDate === today) return

    lastRunDate = today
    logger.info({ date: today }, 'Dream engine cron tick')

    const chatIds = getChatIds()
    for (const chatId of chatIds) {
      try {
        await runDreamCycle(chatId)
      } catch (err) {
        logger.error({ err, chatId }, 'Dream cycle hiba egy chat-re')
      }
    }
  }

  // Check every hour
  return setInterval(() => { void tick() }, 60 * 60 * 1000)
}
