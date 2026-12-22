export interface IpcSuccess<T> {
  ok: true
  data: T
}

export interface IpcFailure {
  ok: false
  error: string
}

export type IpcResult<T = undefined> = IpcSuccess<T> | IpcFailure

export function ipcOk(): IpcSuccess<undefined>
export function ipcOk<T>(data: T): IpcSuccess<T>
export function ipcOk(data?: unknown): IpcSuccess<unknown> {
  return { ok: true, data }
}

export function ipcFail(error: unknown): IpcFailure {
  return { ok: false, error: toErrorMessage(error) }
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error) {
    const { message } = error as { message: unknown }
    if (typeof message === 'string') return message
  }
  return String(error)
}
