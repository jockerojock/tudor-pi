import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

// Mock the runAgent and db modules to avoid actual LLM calls and DB writes.
vi.mock('../agent.js', () => ({
  runAgent: vi.fn(),
}))
vi.mock('../db.js', () => ({
  getMemoriesForChat: vi.fn(),
  searchMemories: vi.fn(),
  decayMemories: vi.fn(),
  saveMemory: vi.fn(),
}))
vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../prompt-safety.js', () => ({
  wrapUntrusted: (label: string, content: string) => `[${label}] ${content}`,
  UNTRUSTED_PREAMBLE: 'UNTRUSTED:',
}))

import { runAgent } from '../agent.js'
import { getMemoriesForChat, decayMemories, saveMemory } from '../db.js'
import {
  runDreamCycle,
  consolidateMemories,
  generateWeeklyReflection,
  archiveOldDigests,
  startDreamEngine,
} from '../dream-engine.js'

const mockRunAgent = vi.mocked(runAgent)
const mockGetMemories = vi.mocked(getMemoriesForChat)
const mockDecay = vi.mocked(decayMemories)
const mockSave = vi.mocked(saveMemory)

function makeMemory(overrides: { id: number; content: string; created_at: number; chat_id?: string; sector?: 'semantic' | 'episodic' }) {
  return {
    id: overrides.id,
    chat_id: overrides.chat_id ?? 'c1',
    topic_key: null,
    content: overrides.content,
    sector: overrides.sector ?? 'episodic',
    salience: 1,
    created_at: overrides.created_at,
    accessed_at: overrides.created_at,
    agent_id: 'a1',
    category: 'cold',
    auto_generated: 0,
    keywords: null,
    embedding: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('dream-engine', () => {
  describe('consolidateMemories', () => {
    it('returns null when there are too few memories', async () => {
      mockGetMemories.mockReturnValueOnce([
        makeMemory({ id: 1, content: 'short', created_at: Math.floor(Date.now() / 1000) - 100 }),
      ])
      const result = await consolidateMemories('c1')
      expect(result).toBeNull()
      expect(mockRunAgent).not.toHaveBeenCalled()
    })

    it('runs runAgent and saves the consolidation summary', async () => {
      const now = Math.floor(Date.now() / 1000)
      mockGetMemories.mockReturnValueOnce([
        makeMemory({ id: 1, content: 'memory 1', created_at: now - 100 }),
        makeMemory({ id: 2, content: 'memory 2', created_at: now - 200 }),
        makeMemory({ id: 3, content: 'memory 3', created_at: now - 300 }),
        makeMemory({ id: 4, content: 'memory 4', created_at: now - 400 }),
        makeMemory({ id: 5, content: 'memory 5', created_at: now - 500 }),
      ])
      mockRunAgent.mockResolvedValueOnce({ text: 'TEMA: Teszt\nOSSZEFOGLALO: Teszt osszefoglalo', newSessionId: 's1' })

      const result = await consolidateMemories('c1')
      expect(result).toBe('TEMA: Teszt\nOSSZEFOGLALO: Teszt osszefoglalo')
      expect(mockRunAgent).toHaveBeenCalledOnce()
      expect(mockSave).toHaveBeenCalledWith('c1', expect.stringContaining('[Het kozponti temak'), 'episodic')
    })

    it('returns null when runAgent returns null text', async () => {
      const now = Math.floor(Date.now() / 1000)
      mockGetMemories.mockReturnValueOnce(Array.from({ length: 5 }, (_, i) => ({
        ...makeMemory({ id: i + 1, content: `m${i}`, created_at: now - i * 100 }),
      })))
      mockRunAgent.mockResolvedValueOnce({ text: null, newSessionId: 's1' })
      const result = await consolidateMemories('c1')
      expect(result).toBeNull()
    })
  })

  describe('generateWeeklyReflection', () => {
    it('returns null when there are too few digests', async () => {
      mockGetMemories.mockReturnValueOnce([])
      const result = await generateWeeklyReflection('c1')
      expect(result).toBeNull()
      expect(mockRunAgent).not.toHaveBeenCalled()
    })

    it('runs runAgent and saves the weekly reflection', async () => {
      const now = Math.floor(Date.now() / 1000)
      mockGetMemories.mockReturnValueOnce([
        makeMemory({ id: 1, content: '[Napi naplo 2026-06-10] osszesitett naplo 1', created_at: now - 86400 }),
        makeMemory({ id: 2, content: '[Napi naplo 2026-06-11] osszesitett naplo 2', created_at: now - 86400 * 2 }),
      ])
      mockRunAgent.mockResolvedValueOnce({ text: 'Heti reflexio szoveg', newSessionId: 's1' })

      const result = await generateWeeklyReflection('c1')
      expect(result).toBe('Heti reflexio szoveg')
      expect(mockRunAgent).toHaveBeenCalledOnce()
      expect(mockSave).toHaveBeenCalledWith('c1', expect.stringContaining('[Heti reflexio'), 'episodic')
    })
  })

  describe('archiveOldDigests', () => {
    it('calls decayMemories', () => {
      archiveOldDigests()
      expect(mockDecay).toHaveBeenCalledOnce()
    })
  })

  describe('runDreamCycle', () => {
    it('runs consolidation, skips weekly reflection on non-Sunday, and archives', async () => {
      const now = Math.floor(Date.now() / 1000)
      mockGetMemories.mockReturnValueOnce(Array.from({ length: 5 }, (_, i) => ({
        ...makeMemory({ id: i + 1, content: `m${i}`, created_at: now - i * 100 }),
      })))
      mockRunAgent.mockResolvedValueOnce({ text: 'consolidated', newSessionId: 's1' })

      const result = await runDreamCycle('c1')
      expect(result.consolidation).toBe('consolidated')
      expect(result.weeklyReflection).toBeNull()
      expect(mockDecay).toHaveBeenCalledOnce()
    })

    it('runs weekly reflection on Sunday', async () => {
      // Use fake timers to make "today" a Sunday
      vi.useFakeTimers()
      const sunday = new Date('2026-06-14T10:00:00Z') // Sunday
      vi.setSystemTime(sunday)

      const now = Math.floor(sunday.getTime() / 1000)
      // First call: consolidation (5 memories)
      // Second call: weekly reflection (2 digests)
      mockGetMemories
        .mockReturnValueOnce(Array.from({ length: 5 }, (_, i) => ({
          ...makeMemory({ id: i + 1, content: `m${i}`, created_at: now - i * 100 }),
        })))
        .mockReturnValueOnce([
          { ...makeMemory({ id: 10, content: '[Napi naplo 2026-06-08] d1', created_at: now - 86400 * 6 }) },
          { ...makeMemory({ id: 11, content: '[Napi naplo 2026-06-09] d2', created_at: now - 86400 * 5 }) },
        ])
      mockRunAgent
        .mockResolvedValueOnce({ text: 'consolidated', newSessionId: 's1' })
        .mockResolvedValueOnce({ text: 'weekly reflection', newSessionId: 's2' })

      const result = await runDreamCycle('c1')
      expect(result.consolidation).toBe('consolidated')
      expect(result.weeklyReflection).toBe('weekly reflection')
      expect(mockDecay).toHaveBeenCalledOnce()
    })
  })

  describe('startDreamEngine', () => {
    it('returns a NodeJS.Timeout handle', () => {
      // We don't trigger the tick here -- the setInterval + fake timers +
      // async combination can cause infinite loops. The cron logic is
      // covered indirectly via runDreamCycle() tests above.
      const handle = startDreamEngine(() => ['c1'])
      expect(handle).toBeDefined()
      expect(typeof handle).toBe('object')
      clearInterval(handle)
    })
  })
})
