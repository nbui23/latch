import * as fs from 'fs'
import type { Session } from '@latch/shared'
import { SessionSchema } from '@latch/shared'
import { writeFileAtomicSync } from '../fs/atomic-write.js'

export function writeSessionAtomic(filePath: string, data: Session | null): void {
  writeFileAtomicSync(filePath, JSON.stringify(data ?? null, null, 2))
}

export function readSession(filePath: string): Session | null {
  let parsed: unknown
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null) return null
  const result = SessionSchema.safeParse(parsed)
  if (!result.success) {
    console.warn(
      `[session-store] Discarding invalid session file at ${filePath}:`,
      result.error.message,
    )
    return null
  }
  return result.data
}
