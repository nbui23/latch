import { app, dialog } from 'electron'
import { SessionManager } from './session/session-manager.js'
import { ConfigStore } from './config/config-store.js'
import { registerIpcHandlers } from './ipc/handlers.js'
import { broadcastUISessionState, startUISocket } from './ui-ipc/ui-socket.js'
import { ensureNMHostRegistered } from './native-messaging/register.js'
import { detectStaleSession } from './hosts/crash-recovery.js'
import { removeBlock } from './hosts/hosts-manager.js'
import { writeSessionAtomic } from './session/session-store.js'
import { installMacHelper, getHelperState } from './hosts/elevation.js'
import { TrayController } from './app/tray-controller.js'
import { WindowManager } from './app/window-manager.js'
import { toErrorMessage } from '@latch/shared'
import type { NativeMessageFromElectron } from '@latch/shared'

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const QUIT_TIMEOUT_MS = 8000

const configStore = new ConfigStore()

function isMenuBarIconEnabled(): boolean {
  return process.platform === 'darwin' && configStore.getPreferences().showMenuBarIcon
}

const windowManager = new WindowManager({
  isMenuBarIconEnabled,
  shouldKeepDockIconVisible: () => configStore.getPreferences().showDockIconWhenMenuBarEnabled,
})

const tray = new TrayController({
  openApp: () => windowManager.show(),
  stopSession: () => {
    sessionManager.stopSession().catch((err: unknown) => {
      console.error('Could not end session:', toErrorMessage(err))
    })
  },
  enableAlwaysBlock: () => {
    enableAlwaysBlock().catch((err: unknown) => {
      console.error('Could not enable always-on blocking:', toErrorMessage(err))
    })
  },
  quit: () => { app.quit() },
})

const sessionManager = new SessionManager((session) => {
  windowManager.send('session:state', session)
  broadcastUISessionState(session)
  tray.update(session)
})

async function enableAlwaysBlock(): Promise<void> {
  const firstUsable = configStore.getAllBlocklists().find((blocklist) => blocklist.domains.length > 0)
  if (!firstUsable) {
    windowManager.show()
    return
  }

  await sessionManager.startSession(
    { blocklistId: firstUsable.id, durationMs: 0, isIndefinite: true },
    firstUsable.domains,
  )
}

function syncTrayVisibility(): void {
  tray.sync(sessionManager.getSession(), isMenuBarIconEnabled())
  windowManager.syncDockVisibility()
}

async function promptHelperInstall(isUpdate: boolean): Promise<void> {
  const result = await dialog.showMessageBox({
    type: 'info',
    title: 'Latch Setup',
    message: isUpdate
      ? 'Latch needs admin access to update the blocking helper.'
      : 'Latch needs one-time admin access to set up the blocking helper.',
    detail: 'You will be prompted for your password once. This helper enables blocking without repeated password prompts.',
    buttons: [isUpdate ? 'Update Helper' : 'Install Helper', 'Cancel'],
  })
  if (result.response !== 0) return

  try {
    installMacHelper()
  } catch (err) {
    await dialog.showMessageBox({
      type: 'error',
      title: 'Setup Failed',
      message: 'Could not install the blocking helper.',
      detail: toErrorMessage(err),
    })
  }
}

async function recoverStaleSession() {
  const stale = detectStaleSession(sessionManager.getSessionPath())
  if (!stale || stale.policy.requiresDialog) return stale

  if (stale.hostsHasMarkers) {
    try {
      await removeBlock('recovery')
    } catch {}
  }
  writeSessionAtomic(sessionManager.getSessionPath(), null)
  return stale
}

app.on('second-instance', () => {
  windowManager.show()
})

app.on('before-quit', (event) => {
  windowManager.markQuitting()
  if (!sessionManager.isActive() || sessionManager.isLocked()) return
  event.preventDefault()

  const timeout = setTimeout(() => {
    console.error('Helper unresponsive during quit — forcing exit')
    app.exit(1)
  }, QUIT_TIMEOUT_MS)

  sessionManager
    .stopSession()
    .then(() => {
      clearTimeout(timeout)
      app.exit(0)
    })
    .catch(() => {
      clearTimeout(timeout)
      app.exit(1)
    })
})

app.on('window-all-closed', () => {})

app.on('activate', () => {
  windowManager.show()
})

app.whenReady().then(async () => {
  ensureNMHostRegistered()

  const helperState = getHelperState()
  if (helperState !== 'current') {
    await promptHelperInstall(helperState === 'outdated')
  }

  startUISocket(async (): Promise<NativeMessageFromElectron> => ({
    type: 'session_state',
    payload: sessionManager.getSession(),
  }))

  const stale = await recoverStaleSession()

  registerIpcHandlers(sessionManager, configStore, stale?.session ?? null, syncTrayVisibility)

  const window = windowManager.create()
  syncTrayVisibility()

  if (stale?.policy.requiresDialog) {
    window.webContents.on('did-finish-load', () => {
      windowManager.send('recovery:detected', {
        session: stale.session,
        hostsHasMarkers: stale.hostsHasMarkers,
      })
    })
  }
})
