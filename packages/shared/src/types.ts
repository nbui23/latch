import type { z } from 'zod'
import type {
  AppConfigSchema,
  AppPreferencesSchema,
  BlockListSchema,
  HelperCommandSchema,
  HelperResponseSchema,
  IpcSessionStartSchema,
  NativeMessageFromElectronSchema,
  NativeMessageToElectronSchema,
  RecoveryActionSchema,
  SessionIntentSchema,
  SessionSchema,
  SessionStatusSchema,
} from './schema.js'

export type SessionStatus = z.infer<typeof SessionStatusSchema>
export type SessionIntent = z.infer<typeof SessionIntentSchema>
export type Session = z.infer<typeof SessionSchema>
export type BlockList = z.infer<typeof BlockListSchema>

export type HelperCommand = z.infer<typeof HelperCommandSchema>
export type HelperResponse = z.infer<typeof HelperResponseSchema>

export type NativeMessageToElectron = z.infer<typeof NativeMessageToElectronSchema>
export type NativeMessageFromElectron = z.infer<typeof NativeMessageFromElectronSchema>
export type NativeMessage = NativeMessageToElectron | NativeMessageFromElectron

export type IpcSessionStart = z.infer<typeof IpcSessionStartSchema>
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>

export type AppPreferences = z.infer<typeof AppPreferencesSchema>
export type AppConfig = z.infer<typeof AppConfigSchema>

export type DomainValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; error: string }

export interface StaleSessionInfo {
  session: Session | null
  hostsHasMarkers: boolean
}
