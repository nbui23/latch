# Wall-clock session timer and push-only state

The remaining time of a session is a pure function of `startedAt + durationMs`. Every consumer (renderer, tray, extension) already holds both values, so the app publishes only real state transitions and never a countdown tick. Each consumer computes the countdown itself. The renderer interval depends on the timing fields only, so an unrelated push does not rebuild it. The tray refreshes its countdown at most once a minute, and only while a tray exists.

The session timer sleeps to the deadline and re-reads the wall clock on each wake. It does not count ticks. macOS stops the monotonic clock during sleep, so a timer armed for one hour fires after one hour of awake time. To bound the overrun after a wake, the timer re-checks at most every 60 seconds (`MAX_DELAY_MS`).
