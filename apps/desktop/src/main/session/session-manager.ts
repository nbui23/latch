import * as path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { app } from 'electron'
import type { Session, IpcSessionStart } from '@latch/shared'
import { writeSessionAtomic } from './session-store.js'
import { SessionTimer } from './timer.js'
import { writeBlock, removeBlock, hasActiveBlock } from '../hosts/hosts-manager.js'
import { isHelperRunning } from '../hosts/helper-client.js'

export type SessionEventHandler = (session: Session | null) => void

export class SessionManager {
  private sessionPath: string
  private currentSession: Session | null = null
  private timer: SessionTimer | null = null
  private onStateChange: SessionEventHandler

  constructor(onStateChange: SessionEventHandler, sessionPath?: string) {
    this.sessionPath = sessionPath ?? path.join(app.getPath('userData'), 'session.json')
    this.onStateChange = onStateChange
  }

  getSession(): Session | null {
    return this.currentSession
  }

  getSessionPath(): string {
    return this.sessionPath
  }

  isActive(): boolean {
    return this.currentSession?.status === 'active'
  }

  async startSession(opts: IpcSessionStart, domains: string[]): Promise<void> {
    if (this.currentSession !== null && this.currentSession.status !== 'idle') {
      throw new Error('A session is already active')
    }

    const helperOk = await isHelperRunning()
    if (!helperOk) {
      throw new Error(
        'Focus helper is not running. Restart Latch to restore it.'
      )
    }

    const session: Session = {
      id: uuidv4(),
      blocklistId: opts.blocklistId,
      domains,
      startedAt: Date.now(),
      durationMs: opts.isIndefinite ? 0 : opts.durationMs,
      isIndefinite: opts.isIndefinite ?? false,
      isStrict: opts.strict ?? false,
      status: 'starting',
      intent: 'will_write_hosts',
    }

    this.commit({ ...session })

    try {
      await writeBlock(
        session.id,
        domains,
        session.isStrict ? session.startedAt + session.durationMs : undefined,
      )
    } catch (err) {
      const undone = await removeBlock(session.id).then(() => true, () => false)
      if (undone || !hasActiveBlock()) {
        this.commit(null)
        throw err
      }
    }

    session.status = 'active'
    session.intent = undefined
    this.commit({ ...session })

    this.startCountdown(session)
  }

  async stopSession(): Promise<void> {
    if (!this.currentSession) return
    const session = { ...this.currentSession }
    if (this.isLocked()) {
      const lockedUntil = new Date(session.startedAt + session.durationMs)
      throw new Error(`Session is locked until ${lockedUntil.toLocaleTimeString()}`)
    }

    this.clearCountdown()

    session.status = 'stopping'
    session.intent = 'will_remove_hosts'
    this.commit(session)

    try {
      await removeBlock(session.id)
    } catch (err) {
      console.error('Helper remove_block failed:', err)
      throw err instanceof Error ? err : new Error(String(err))
    }

    this.commit(null)
  }

  async resumeSession(session: Session): Promise<void> {
    if (!session.isIndefinite && this.remainingMs(session) <= 0) {
      this.currentSession = session
      await this.stopSession()
      return
    }

    session.status = 'active'
    session.intent = undefined
    this.commit(session)

    this.startCountdown(session)
  }

  private commit(session: Session | null): void {
    writeSessionAtomic(this.sessionPath, session)
    this.currentSession = session
    this.onStateChange(session)
  }

  isLocked(): boolean {
    const session = this.currentSession
    return session?.isStrict === true && this.remainingMs(session) > 0
  }

  private remainingMs(session: Session): number {
    return session.startedAt + session.durationMs - Date.now()
  }

  private startCountdown(session: Session): void {
    if (session.isIndefinite) return

    this.timer = new SessionTimer(session.startedAt, session.durationMs)
    this.timer.start(() => {
      this.stopSession().catch((err: unknown) => {
        console.error('Automatic stop at end of session failed:', err)
      })
    })
  }

  private clearCountdown(): void {
    this.timer?.stop()
    this.timer = null
  }
}
