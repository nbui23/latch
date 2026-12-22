import * as fs from 'fs'
import * as path from 'path'

export interface AtomicWriteOptions {
  mode?: number
}

export function writeFileAtomicSync(
  filePath: string,
  contents: string,
  options: AtomicWriteOptions = {},
): void {
  const tmp = filePath + '.tmp'

  try {
    const fd = fs.openSync(tmp, 'w', options.mode)
    try {
      if (options.mode !== undefined) {
        fs.fchmodSync(fd, options.mode)
      }
      fs.writeSync(fd, contents)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }

    fs.renameSync(tmp, filePath)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {}
    throw error
  }

  try {
    const dirFd = fs.openSync(path.dirname(filePath), 'r')
    try {
      fs.fsyncSync(dirFd)
    } finally {
      fs.closeSync(dirFd)
    }
  } catch {}
}
