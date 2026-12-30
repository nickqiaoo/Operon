const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      webSecurity: false,
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  // Mirror the Operon main window's srcdoc navigation guard.
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && event.frame?.url === 'about:srcdoc' && event.url !== 'about:srcdoc')
      event.preventDefault()
  })
  win.loadURL(process.argv.at(-1))
})
