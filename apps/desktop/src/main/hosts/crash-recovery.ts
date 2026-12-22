import type { SessionStatus, StaleSessionInfo } from '@latch/shared'
import { isBlockingStatus } from '@latch/shared'
import { hasActiveBlock } from './hosts-manager.js'
import { readSession } from '../session/session-store.js'

export type RecoveryPolicy =
  | { action: 'auto-clean'; requiresDialog: false }
  | { action: 'reset'; requiresDialog: false }
  | { action: 'dialog'; requiresDialog: true }
  | { action: 'none'; requiresDialog: false }

const AUTO_CLEAN = Object.freeze<RecoveryPolicy>({ action: 'auto-clean', requiresDialog: false })
const RESET = Object.freeze<RecoveryPolicy>({ action: 'reset', requiresDialog: false })
const DIALOG = Object.freeze<RecoveryPolicy>({ action: 'dialog', requiresDialog: true })
const NONE = Object.freeze<RecoveryPolicy>({ action: 'none', requiresDialog: false })

export interface StaleSessionDetection extends StaleSessionInfo {
  policy: RecoveryPolicy
}

export function detectStaleSession(sessionFilePath: string): StaleSessionDetection | null {
  const session = readSession(sessionFilePath)
  const hostsHasMarkers = hasActiveBlock()

  const status = session?.status ?? 'idle'

  if (!isBlockingStatus(status) && !hostsHasMarkers) return null

  return { session, hostsHasMarkers, policy: getRecoveryPolicy(status, hostsHasMarkers) }
}

export function getRecoveryPolicy(
  status: SessionStatus,
  hostsHasMarkers: boolean,
): RecoveryPolicy {
  switch (status) {
    case 'idle':
    case 'recovering':
    case 'helper_unavailable':
      return hostsHasMarkers ? AUTO_CLEAN : NONE

    case 'starting':
    case 'active':
      return hostsHasMarkers ? DIALOG : RESET

    case 'stopping':
      return hostsHasMarkers ? AUTO_CLEAN : RESET
  }
}
