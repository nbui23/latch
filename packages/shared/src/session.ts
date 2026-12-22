import type { Session, SessionStatus } from './types.js'

export const BLOCKING_SESSION_STATUSES = ['starting', 'active', 'stopping'] as const

export type BlockingSessionStatus = (typeof BLOCKING_SESSION_STATUSES)[number]

export function isBlockingStatus(
  status: SessionStatus | undefined,
): status is BlockingSessionStatus {
  return BLOCKING_SESSION_STATUSES.includes(status as BlockingSessionStatus)
}

export function isBlockingSession(session: Session | null): boolean {
  return session !== null && session.domains.length > 0 && isBlockingStatus(session.status)
}
