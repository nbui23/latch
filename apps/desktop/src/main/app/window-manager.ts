import { app, BrowserWindow } from 'electron'
import * as path from 'path'

export interface WindowManagerOptions {
  isMenuBarIconEnabled: () => boolean
  shouldKeepDockIconVisible: () => boolean
}

export class WindowManager {
  private window: BrowserWindow | null = null
  private quitting = false

  constructor(private readonly options: WindowManagerOptions) {}

  getWindow(): BrowserWindow | null {
    return this.window
  }

  private get liveWindow(): BrowserWindow | null {
    return this.window !== null && !this.window.isDestroyed() ? this.window : null
  }

  send(channel: string, payload: unknown): void {
    this.liveWindow?.webContents.send(channel, payload)
  }

  markQuitting(): void {
    this.quitting = true
  }

  show(): void {
    if (process.platform === 'darwin' && app.isReady()) {
      app.dock.show()
    }

    const win = this.liveWindow
    if (!win) {
      this.create()
      return
    }

    if (win.isMinimized()) {
      win.restore()
    }
    win.show()
    win.focus()
  }

  syncDockVisibility(): void {
    if (process.platform !== 'darwin' || !app.isReady() || this.quitting) return

    const hasVisibleWindow = this.liveWindow?.isVisible() === true
    const shouldShowDock =
      hasVisibleWindow ||
      !this.options.isMenuBarIconEnabled() ||
      this.options.shouldKeepDockIconVisible()

    if (shouldShowDock) {
      app.dock.show()
    } else {
      app.dock.hide()
    }
  }

  create(): BrowserWindow {
    const win = new BrowserWindow({
      width: 560,
      height: 640,
      minWidth: 400,
      minHeight: 500,
      title: 'Latch',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    })

    if (app.isPackaged) {
      void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
    } else {
      void win.loadURL('http://localhost:5173')
    }

    win.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault()
        win.hide()
      }
    })

    win.on('show', () => this.syncDockVisibility())
    win.on('hide', () => this.syncDockVisibility())
    win.on('closed', () => {
      if (this.window === win) {
        this.window = null
      }
      this.syncDockVisibility()
    })

    this.window = win
    return win
  }
}
