const { app, dialog, ipcMain, BrowserWindow } = require('electron')

dialog.showMessageBox = async () => ({ response: 1 })

process.on('unhandledRejection', () => {})

require(process.env.LATCH_SMOKE_MAIN)

app.whenReady().then(() => {
  const deadline = Date.now() + 10_000

  const report = () => {
    const channels = [...(ipcMain._invokeHandlers?.keys() ?? [])]
    process.stdout.write(
      `\nLATCH_SMOKE ${JSON.stringify({ windows: BrowserWindow.getAllWindows().length, channels })}\n`,
    )
    app.exit(0)
  }

  const poll = () => {
    if (BrowserWindow.getAllWindows().length > 0 || Date.now() > deadline) return report()
    setTimeout(poll, 50)
  }
  poll()
})
