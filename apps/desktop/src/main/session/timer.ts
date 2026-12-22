const MAX_DELAY_MS = 60_000

export class SessionTimer {
  private startedAt: number
  private durationMs: number
  private timeoutId?: ReturnType<typeof setTimeout>

  constructor(startedAt: number, durationMs: number) {
    this.startedAt = startedAt
    this.durationMs = durationMs
  }

  getRemainingMs(): number {
    return Math.max(0, this.startedAt + this.durationMs - Date.now())
  }

  isExpired(): boolean {
    return this.getRemainingMs() === 0
  }

  start(onEnd: () => void): void {
    const check = () => {
      const remaining = this.getRemainingMs()
      if (remaining === 0) {
        this.stop()
        onEnd()
        return
      }
      this.timeoutId = setTimeout(check, Math.min(remaining, MAX_DELAY_MS))
    }

    check()
  }

  stop(): void {
    if (this.timeoutId) {
      clearTimeout(this.timeoutId)
      this.timeoutId = undefined
    }
  }
}
