import { describe, expect, it, vi, beforeEach } from 'vitest'

// Mock dependencies to avoid actual LLM calls and DB writes.
vi.mock('../agent.js', () => ({
  runAgent: vi.fn(),
}))
vi.mock('../db.js', () => ({
  getMemoriesForChat: vi.fn(),
  createKanbanCard: vi.fn(),
}))
vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { runAgent } from '../agent.js'
import { getMemoriesForChat, createKanbanCard } from '../db.js'
import { suggestKanbanCardsFromReflection } from '../dream-engine-kanban.js'

const mockRunAgent = vi.mocked(runAgent)
const mockGetMemories = vi.mocked(getMemoriesForChat)
const mockCreateCard = vi.mocked(createKanbanCard)

beforeEach(() => {
  vi.clearAllMocks()
})

function makeMemory(overrides: { id: number; content: string; created_at: number }) {
  return {
    id: overrides.id,
    chat_id: 'c1',
    topic_key: null,
    content: overrides.content,
    sector: 'episodic' as const,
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

describe('dream-engine-kanban', () => {
  it('returns empty array when there is no weekly reflection', async () => {
    mockGetMemories.mockReturnValueOnce([])
    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toEqual([])
    expect(mockRunAgent).not.toHaveBeenCalled()
    expect(mockCreateCard).not.toHaveBeenCalled()
  })

  it('extracts suggestions and creates kanban cards', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Napi naplo 2026-06-10] d1', created_at: now - 86400 * 3 }),
      makeMemory({ id: 2, content: '[Heti reflexio 2026-06-14] reflexio szoveg', created_at: now - 86400 }),
      makeMemory({ id: 3, content: '[Heti reflexio 2026-06-07] regi reflexio', created_at: now - 86400 * 8 }),
    ])
    mockRunAgent.mockResolvedValueOnce({
      text: JSON.stringify([
        { title: 'Task 1', description: 'desc 1', priority: 'normal' },
        { title: 'Task 2', description: 'desc 2', priority: 'high' },
      ]),
      newSessionId: 's1',
    })

    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toHaveLength(2)
    expect(mockCreateCard).toHaveBeenCalledTimes(2)
    expect(mockCreateCard).toHaveBeenNthCalledWith(1, expect.objectContaining({
      title: 'Task 1',
      description: 'desc 1',
      priority: 'normal',
    }))
    expect(mockCreateCard).toHaveBeenNthCalledWith(2, expect.objectContaining({
      title: 'Task 2',
      description: 'desc 2',
      priority: 'high',
    }))
  })

  it('uses the most recent reflection when multiple exist', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-07] regi', created_at: now - 86400 * 8 }),
      makeMemory({ id: 2, content: '[Heti reflexio 2026-06-14] legujabb', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({ text: '[]', newSessionId: 's1' })

    await suggestKanbanCardsFromReflection('c1')
    // The prompt should include the most recent reflection's content
    const promptArg = mockRunAgent.mock.calls[0][0] as string
    expect(promptArg).toContain('legujabb')
    expect(promptArg).not.toContain('regi')
  })

  it('returns empty array when LLM returns no actionable items', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] semmi actionable', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({ text: '[]', newSessionId: 's1' })

    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toEqual([])
    expect(mockCreateCard).not.toHaveBeenCalled()
  })

  it('returns empty array when LLM returns empty text', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] reflexio', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({ text: '', newSessionId: 's1' })

    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toEqual([])
    expect(mockCreateCard).not.toHaveBeenCalled()
  })

  it('returns empty array when LLM returns invalid JSON', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] reflexio', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({ text: 'not json at all', newSessionId: 's1' })

    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toEqual([])
    expect(mockCreateCard).not.toHaveBeenCalled()
  })

  it('strips markdown code fences from LLM output', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] r', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({
      text: '```json\n[{"title": "T", "description": "D", "priority": "normal"}]\n```',
      newSessionId: 's1',
    })

    const ids = await suggestKanbanCardsFromReflection('c1')
    expect(ids).toHaveLength(1)
    expect(mockCreateCard).toHaveBeenCalledWith(expect.objectContaining({ title: 'T' }))
  })

  it('falls back to normal priority for invalid priority values', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] r', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({
      text: JSON.stringify([{ title: 'T', description: 'D', priority: 'bogus' }]),
      newSessionId: 's1',
    })

    await suggestKanbanCardsFromReflection('c1')
    expect(mockCreateCard).toHaveBeenCalledWith(expect.objectContaining({ priority: 'normal' }))
  })

  it('isolates the sub-agent with its own cwd and config dir', async () => {
    const now = Math.floor(Date.now() / 1000)
    mockGetMemories.mockReturnValueOnce([
      makeMemory({ id: 1, content: '[Heti reflexio 2026-06-14] r', created_at: now - 86400 }),
    ])
    mockRunAgent.mockResolvedValueOnce({ text: '[]', newSessionId: 's1' })

    await suggestKanbanCardsFromReflection('c1')
    // runAgent signature: (message, agentId, extra, interactive, cwd, env, vaultEnvMap)
    const callArgs = mockRunAgent.mock.calls[0]
    expect(callArgs[4]).toMatch(/tudor-pi-suggestion/) // cwd
    expect((callArgs[5] as Record<string, string>).PI_CODING_AGENT_DIR).toMatch(/tudor-pi-suggestion-config/)
  })
})
