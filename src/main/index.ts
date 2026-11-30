import { app, session } from 'electron'
import { APP_AUTHOR, APP_NAME } from '../shared/constants'
import { IPC_CHANNELS } from '../shared/ipc'
import { FloatingBarManager } from './floatingBar'
import { startGeminiBridgeServer, type GeminiBridgeServerHandle } from './geminiBridgeServer'
import { GEMINI_BRIDGE_PORT } from './providers/geminiBridge'
import { registerIpcHandlers } from './ipc'
import { PopoverManager } from './popover'
import { EnergyCoordinator } from './scheduler'
import { AppStore } from './store'
import { TrayManager } from './tray'

if (process.platform === 'win32') {
  // Matches electron-builder appId so Windows 10/11 toast notifications show "AI Energy Bar" cleanly
  app.setAppUserModelId('com.aienergybar.app')
}

function registerAppCspHeaders(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const isAppResource =
      details.url.startsWith('file://') ||
      details.url.startsWith('http://localhost:') ||
      details.url.startsWith('http://127.0.0.1:')
    if (!isAppResource) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }

    const csp = app.isPackaged
      ? "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
      : "default-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; script-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; style-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; img-src 'self' data: http://localhost:* http://127.0.0.1:*"

    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    })
  })
}

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  let popover: PopoverManager | null = null
  let tray: TrayManager | null = null
  let floatingBar: FloatingBarManager | null = null
  let coordinator: EnergyCoordinator | null = null
  let geminiBridgeServer: GeminiBridgeServerHandle | null = null

  app.on('second-instance', () => {
    popover?.show()
  })

  // Keep menu bar / tray app running even when all windows are closed
  app.on('window-all-closed', () => {
    // Intentionally do nothing so the resident tray icon stays active
  })

  app.whenReady().then(() => {
    app.setAboutPanelOptions({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      copyright: APP_AUTHOR.copyright,
      credits: `제작: ${APP_AUTHOR.name} (${APP_AUTHOR.email})`,
      authors: [`${APP_AUTHOR.name} <${APP_AUTHOR.email}>`],
      website: APP_AUTHOR.repositoryUrl
    })

    if (process.platform === 'darwin') {
      app.dock?.hide()
    }

    registerAppCspHeaders()

    const store = new AppStore()
    popover = new PopoverManager({
      onHide: () => floatingBar?.notifyPopoverClosed()
    })
    coordinator = new EnergyCoordinator(store, {
      onNotificationClick: () => popover?.show()
    })

    floatingBar = new FloatingBarManager(store, {
      onTogglePopover: (anchorBounds) => popover?.toggle(anchorBounds),
      onOpenPopover: (anchorBounds) => popover?.show(anchorBounds),
      onRefresh: () => {
        void coordinator?.refreshManual()
      },
      onHideFloatingBar: () => {
        coordinator?.updateSettings({ showFloatingBar: false })
      },
      isPopoverVisible: () => Boolean(popover?.getWindow()?.isVisible()),
      onDiagnostic: (level, message) => {
        coordinator?.recordSystemLog(level, message)
      }
    })

    tray = new TrayManager({
      onTogglePopover: () => popover?.toggle(),
      onOpenPopover: () => popover?.show(),
      onRefresh: () => {
        void coordinator?.refreshManual()
      },
      onToggleFloatingBar: (next) => {
        coordinator?.updateSettings({ showFloatingBar: next })
      },
      onResetFloatingBarPosition: () => {
        if (!coordinator?.getSnapshot().settings.showFloatingBar) {
          coordinator?.updateSettings({ showFloatingBar: true })
        }
        floatingBar?.resetPosition()
      }
    })

    popover.attachTray(tray.getTray())
    popover.createWindow()

    registerIpcHandlers(coordinator, popover, floatingBar)

    // Loopback receiver for the Gemini Chrome extension bridge (127.0.0.1 only)
    startGeminiBridgeServer({
      port: GEMINI_BRIDGE_PORT,
      onReport: (report) => coordinator?.receiveGeminiBridgeReport(report),
      getPollMinutes: () => coordinator?.getGeminiBridgePollMinutes() ?? 1
    })
      .then((handle) => {
        geminiBridgeServer = handle
        coordinator?.setGeminiBridgeServerStatus({ port: handle.port, listening: true, error: null })
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        coordinator?.setGeminiBridgeServerStatus({
          port: GEMINI_BRIDGE_PORT,
          listening: false,
          error: message
        })
      })

    const initial = coordinator.getSnapshot()
    tray.update(initial.traySummary, initial.settings)
    floatingBar.sync(initial)

    coordinator.subscribe((snapshot) => {
      tray?.update(snapshot.traySummary, snapshot.settings)
      floatingBar?.sync(snapshot)
      const win = popover?.getWindow()
      if (win && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.SNAPSHOT_UPDATED, snapshot)
      }
    })
  })

  app.on('before-quit', () => {
    void geminiBridgeServer?.close()
    coordinator?.dispose()
    floatingBar?.destroy()
    tray?.destroy()
  })
}
