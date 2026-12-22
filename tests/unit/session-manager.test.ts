import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const {
  mockWriteSessionAtomic,
  mockWriteBlock,
  mockRemoveBlock,
  mockIsHelperRunning,
  mockHasActiveBlock,
} = vi.hoisted(() => ({
  mockWriteSessionAtomic: vi.fn(),
  mockWriteBlock: vi.fn().mockResolvedValue(undefined),
  mockRemoveBlock: vi.fn().mockResolvedValue(undefined),
  mockIsHelperRunning: vi.fn().mockResolvedValue(true),
  mockHasActiveBlock: vi.fn(() => false),
}))

vi.mock('../../apps/desktop/src/main/session/session-store.js', () => ({
  writeSessionAtomic: mockWriteSessionAtomic,
  readSession: vi.fn(() => null),
  deleteSession: vi.fn(),
}))

vi.mock('../../apps/desktop/src/main/hosts/hosts-manager.js', () => ({
  writeBlock: mockWriteBlock,
  removeBlock: mockRemoveBlock,
  hasActiveBlock: mockHasActiveBlock,
}))

vi.mock('../../apps/desktop/src/main/hosts/helper-client.js', () => ({
  isHelperRunning: mockIsHelperRunning,
  sendToHelper: vi.fn(),
}))

import { SessionManager } from '../../apps/desktop/src/main/session/session-manager.js'

describe('SessionManager', () => {
  let manager: SessionManager
  let stateChanges: Array<unknown>

  beforeEach(() => {
    vi.clearAllMocks()
    mockIsHelperRunning.mockResolvedValue(true)
    mockWriteBlock.mockResolvedValue(undefined)
    mockRemoveBlock.mockResolvedValue(undefined)
    mockHasActiveBlock.mockReturnValue(false)
    stateChanges = []
    manager = new SessionManager((s) => stateChanges.push(s), '/tmp/latch-test/session.json')
  })

  describe('startSession', () => {
    it('transitions idle → starting → active with write-ahead ordering', async () => {
      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 60_000 },
        ['reddit.com']
      )

      const writes = mockWriteSessionAtomic.mock.calls
      expect(writes[0][1]?.status).toBe('starting')
      expect(writes[0][1]?.intent).toBe('will_write_hosts')

      expect(mockWriteBlock).toHaveBeenCalledTimes(1)
      expect(mockWriteBlock.mock.calls[0][1]).toEqual(['reddit.com'])

      expect(writes[1][1]?.status).toBe('active')
      expect(writes[1][1]?.intent).toBeUndefined()

      expect(stateChanges).toHaveLength(2)

      expect(manager.isActive()).toBe(true)
      expect(manager.getSession()?.domains).toEqual(['reddit.com'])
    })

    it('indefinite session: sets durationMs=0, isIndefinite=true, skips timer', async () => {
      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 0, isIndefinite: true },
        ['reddit.com']
      )

      const activeSession = manager.getSession()!
      expect(activeSession.durationMs).toBe(0)
      expect(activeSession.isIndefinite).toBe(true)
      expect(manager.isActive()).toBe(true)

      const writes = mockWriteSessionAtomic.mock.calls
      expect(writes[1][1]?.durationMs).toBe(0)
      expect(writes[1][1]?.isIndefinite).toBe(true)
    })

    it('strict session: sends the session end as the helper lock', async () => {
      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 60_000, strict: true },
        ['reddit.com']
      )

      const session = manager.getSession()!
      expect(session.isStrict).toBe(true)
      expect(mockWriteBlock.mock.calls[0][2]).toBe(session.startedAt + 60_000)
    })

    it('non-strict session: sends no helper lock', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      expect(mockWriteBlock.mock.calls[0][2]).toBeUndefined()
    })

    it('rejects concurrent start when session already active', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      await expect(
        manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['twitter.com'])
      ).rejects.toThrow(/already active/i)
    })

    it('throws when helper is not running', async () => {
      mockIsHelperRunning.mockResolvedValueOnce(false)
      await expect(
        manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      ).rejects.toThrow(/helper/i)
      expect(manager.getSession()).toBeNull()
      expect(mockWriteSessionAtomic).not.toHaveBeenCalled()
    })

    it('returns to idle when a strict start fails to write the block', async () => {
      mockWriteBlock.mockRejectedValueOnce(new Error('disk full'))
      const opts = { blocklistId: 'list-1', durationMs: 60_000, strict: true }

      await expect(manager.startSession(opts, ['reddit.com'])).rejects.toThrow(/disk full/)

      expect(mockRemoveBlock).toHaveBeenCalledTimes(1)
      expect(mockWriteSessionAtomic.mock.lastCall?.[1]).toBeNull()
      expect(manager.getSession()).toBeNull()
      await manager.startSession(opts, ['reddit.com'])
      expect(manager.isActive()).toBe(true)
    })

    it('returns to idle when the write and the undo both fail and no block landed', async () => {
      mockWriteBlock.mockRejectedValueOnce(new Error('timed out'))
      mockRemoveBlock.mockRejectedValueOnce(new Error('helper down'))

      await expect(
        manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      ).rejects.toThrow(/timed out/)

      expect(manager.getSession()).toBeNull()
    })

    it('keeps the session when the write landed but its reply was lost and the block is locked', async () => {
      mockWriteBlock.mockRejectedValueOnce(new Error('timed out'))
      mockRemoveBlock.mockRejectedValueOnce(new Error('Session is locked'))
      mockHasActiveBlock.mockReturnValue(true)

      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 60_000, strict: true },
        ['reddit.com']
      )

      expect(manager.isActive()).toBe(true)
      expect(manager.isLocked()).toBe(true)
    })
  })

  describe('stopSession', () => {
    it('transitions active → stopping → idle with write-ahead ordering', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      stateChanges.length = 0
      mockWriteSessionAtomic.mockClear()

      await manager.stopSession()

      const writes = mockWriteSessionAtomic.mock.calls
      expect(writes[0][1]?.status).toBe('stopping')
      expect(writes[0][1]?.intent).toBe('will_remove_hosts')

      expect(mockRemoveBlock).toHaveBeenCalled()

      expect(writes[1][1]).toBeNull()

      const lastChange = stateChanges[stateChanges.length - 1]
      expect(lastChange).toBeNull()

      expect(manager.getSession()).toBeNull()
      expect(manager.isActive()).toBe(false)
    })

    it('refuses to stop a strict session before its end without touching the journal', async () => {
      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 60_000, strict: true },
        ['reddit.com']
      )
      stateChanges.length = 0
      mockWriteSessionAtomic.mockClear()

      await expect(manager.stopSession()).rejects.toThrow(/locked until/i)

      expect(mockRemoveBlock).not.toHaveBeenCalled()
      expect(mockWriteSessionAtomic).not.toHaveBeenCalled()
      expect(stateChanges).toEqual([])
      expect(manager.isActive()).toBe(true)
      expect(manager.isLocked()).toBe(true)
    })

    it('is a no-op when no active session', async () => {
      await manager.stopSession()
      expect(mockRemoveBlock).not.toHaveBeenCalled()
      expect(mockWriteSessionAtomic).not.toHaveBeenCalled()
    })

    it('preserves stopping journal state when helper remove_block fails', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      stateChanges.length = 0
      mockWriteSessionAtomic.mockClear()
      mockRemoveBlock.mockRejectedValueOnce(new Error('helper down'))

      await expect(manager.stopSession()).rejects.toThrow(/helper down/i)

      expect(mockWriteSessionAtomic).toHaveBeenCalledTimes(1)
      expect(mockWriteSessionAtomic).toHaveBeenCalledWith(
        '/tmp/latch-test/session.json',
        expect.objectContaining({
          status: 'stopping',
          intent: 'will_remove_hosts',
        }),
      )
      expect(manager.getSession()).toEqual(
        expect.objectContaining({
          status: 'stopping',
          intent: 'will_remove_hosts',
        }),
      )
      expect(stateChanges).toEqual([
        expect.objectContaining({
          status: 'stopping',
          intent: 'will_remove_hosts',
        }),
      ])
    })
  })

  describe('resumeSession', () => {
    it('resumes a valid session with time remaining', async () => {
      const session = {
        id: 'recovered-id',
        blocklistId: 'list-1',
        domains: ['reddit.com'],
        startedAt: Date.now() - 10_000,
        durationMs: 60_000,
        status: 'active' as const,
        intent: undefined,
      }

      await manager.resumeSession(session)

      expect(manager.isActive()).toBe(true)
      const s = manager.getSession()!
      expect(s.status).toBe('active')
      expect(s.intent).toBeUndefined()
    })

    it('indefinite session: skips remainingMs check and restores active without timer', async () => {
      const session = {
        id: 'indefinite-id',
        blocklistId: 'list-1',
        domains: ['reddit.com'],
        startedAt: Date.now() - 999_999_000,
        durationMs: 0,
        isIndefinite: true,
        status: 'active' as const,
        intent: undefined,
      }

      await manager.resumeSession(session)

      expect(manager.isActive()).toBe(true)
      const s = manager.getSession()!
      expect(s.isIndefinite).toBe(true)
      expect(s.durationMs).toBe(0)
    })

    it('stops immediately when session has expired', async () => {
      const session = {
        id: 'expired-id',
        blocklistId: 'list-1',
        domains: ['reddit.com'],
        startedAt: Date.now() - 120_000,
        durationMs: 60_000,
        status: 'active' as const,
        intent: undefined,
      }

      await manager.resumeSession(session)
      expect(manager.isActive()).toBe(false)
      expect(mockRemoveBlock).toHaveBeenCalledWith('expired-id')
      const writes = mockWriteSessionAtomic.mock.calls.map((call) => call[1])
      expect(writes).toEqual([
        expect.objectContaining({ status: 'stopping', intent: 'will_remove_hosts' }),
        null,
      ])
      expect(stateChanges[stateChanges.length - 1]).toBeNull()
    })

    it('keeps an expired session at stopping when the helper cannot remove the block', async () => {
      const session = {
        id: 'expired-id',
        blocklistId: 'list-1',
        domains: ['reddit.com'],
        startedAt: Date.now() - 120_000,
        durationMs: 60_000,
        isStrict: true,
        status: 'active' as const,
        intent: undefined,
      }
      mockRemoveBlock.mockRejectedValueOnce(new Error('helper down'))

      await expect(manager.resumeSession(session)).rejects.toThrow(/helper down/i)

      expect(mockWriteSessionAtomic).toHaveBeenCalledTimes(1)
      expect(mockWriteSessionAtomic).not.toHaveBeenCalledWith('/tmp/latch-test/session.json', null)
      expect(manager.getSession()).toEqual(
        expect.objectContaining({ status: 'stopping', intent: 'will_remove_hosts' }),
      )
    })
  })

  describe('state queries', () => {
    it('isActive() returns false initially', () => {
      expect(manager.isActive()).toBe(false)
    })

    it('getSession() returns null initially', () => {
      expect(manager.getSession()).toBeNull()
    })

    it('isActive() returns true during active session', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      expect(manager.isActive()).toBe(true)
    })
  })

  describe('countdown', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('publishes nothing while a timed session counts down', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])
      stateChanges.length = 0
      mockWriteSessionAtomic.mockClear()

      await vi.advanceTimersByTimeAsync(30_000)

      expect(stateChanges).toEqual([])
      expect(mockWriteSessionAtomic).not.toHaveBeenCalled()
      expect(manager.isActive()).toBe(true)
    })

    it('stops the session when the duration runs out', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60_000 }, ['reddit.com'])

      await vi.advanceTimersByTimeAsync(60_000)

      expect(mockRemoveBlock).toHaveBeenCalledTimes(1)
      expect(manager.getSession()).toBeNull()
      expect(stateChanges[stateChanges.length - 1]).toBeNull()
    })

    it('stops a session that ran out while the machine was asleep', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 60 * 60 * 1000 }, ['reddit.com'])

      vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000)
      await vi.advanceTimersByTimeAsync(60_000)

      expect(mockRemoveBlock).toHaveBeenCalledTimes(1)
      expect(manager.getSession()).toBeNull()
    })

    it('stops a strict session when its lock runs out', async () => {
      await manager.startSession(
        { blocklistId: 'list-1', durationMs: 60_000, strict: true },
        ['reddit.com']
      )

      await vi.advanceTimersByTimeAsync(60_000)

      expect(mockRemoveBlock).toHaveBeenCalledTimes(1)
      expect(manager.getSession()).toBeNull()
    })

    it('stops at once when the countdown starts already expired', async () => {
      await manager.startSession({ blocklistId: 'list-1', durationMs: 0 }, ['reddit.com'])
      await vi.advanceTimersByTimeAsync(0)

      expect(mockRemoveBlock).toHaveBeenCalledTimes(1)
      expect(manager.getSession()).toBeNull()
    })
  })
})
