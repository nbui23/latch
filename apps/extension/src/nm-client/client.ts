import {
  NativeMessageFromElectronSchema,
  NativeMessageToElectronSchema,
  type NativeMessageFromElectron,
  type NativeMessageToElectron,
} from '@latch/shared'

export const NM_HOST_ID = 'app.latch'

export type NMOutboundMessage = NativeMessageToElectron
export type NMInboundMessage = NativeMessageFromElectron

export function parseNMMessage(msg: unknown): NMInboundMessage | null {
  const parsed = NativeMessageFromElectronSchema.safeParse(msg)
  return parsed.success ? parsed.data : null
}

export function parseNMOutboundMessage(msg: unknown): NMOutboundMessage | null {
  const parsed = NativeMessageToElectronSchema.safeParse(msg)
  return parsed.success ? parsed.data : null
}
