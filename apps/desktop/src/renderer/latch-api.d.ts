import type { LatchApi } from '../main/preload.js'

declare global {
  interface Window {
    latch: LatchApi
  }
}

export {}
