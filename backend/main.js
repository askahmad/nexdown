const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron');
const path = require('path');

let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
} catch (err) {
  console.warn('[AutoUpdater] Failed to load autoUpdater:', err);
}

// 1. Start the Express server in the background
try {
  require('./server');
  console.log('[Electron] Background Express server started successfully.');
} catch (err) {
  console.error('[Electron] Failed to start Express server:', err);
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 880,
    height: 720,
    minWidth: 720,
    minHeight: 560,
    title: 'NexDown Desktop',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false, // Since this is a simple local app with local server
    },
    autoHideMenuBar: true, // Clean native UI window
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Open external links (like folders or browser URLs) in user's default browser/explorer
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // ── Native File Picker for cookies.txt ──
  ipcMain.removeHandler('select-cookies-file');
  ipcMain.handle('select-cookies-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Netscape cookies.txt File',
      properties: ['openFile'],
      filters: [
        { name: 'Cookies File (*.txt)', extensions: ['txt'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  // ── Auto-Updater Events ──
  if (autoUpdater) {
    autoUpdater.logger = console;

    autoUpdater.on('checking-for-update', () => {
      console.log('[AutoUpdater] Checking for updates...');
    });

    autoUpdater.on('update-available', (info) => {
      console.log('[AutoUpdater] Update available:', info?.version);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update_status', {
          status: 'available',
          text: `Update available (${info?.version || 'new version'}). Downloading...`
        });
      }
    });

    autoUpdater.on('update-not-available', (info) => {
      console.log('[AutoUpdater] App is up to date.');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update_status', {
          status: 'up-to-date',
          text: `NexDown is up to date (v${app.getVersion()})!`
        });
      }
    });

    autoUpdater.on('error', (err) => {
      // Background startup update checks fail silently
      console.warn('[AutoUpdater] Background update check failed (silent):', err ? (err.message || err) : err);
    });

    autoUpdater.on('download-progress', (progressObj) => {
      const percent = Math.round(progressObj.percent);
      console.log(`[AutoUpdater] Download: ${percent}%`);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update_status', {
          status: 'downloading',
          text: `Downloading update: ${percent}%`
        });
      }
    });

    autoUpdater.on('update-downloaded', (info) => {
      console.log('[AutoUpdater] Update downloaded:', info?.version);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update_status', {
          status: 'downloaded',
          text: `Update ready to install!`
        });
      }
    });

    ipcMain.on('install-update', () => {
      autoUpdater.quitAndInstall();
    });

    // Handle manual update check from dashboard UI
    ipcMain.on('check-update-manual', () => {
      if (!app.isPackaged) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('update_status', {
            status: 'info',
            text: `Dev Mode (v${app.getVersion()}): Auto-updates run in packaged production build.`
          });
        }
        return;
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update_status', {
          status: 'checking',
          text: 'Checking for updates...'
        });
      }

      autoUpdater.checkForUpdates().then((result) => {
        if (!result || !result.updateInfo || result.updateInfo.version === app.getVersion()) {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update_status', {
              status: 'up-to-date',
              text: `NexDown is up to date (v${app.getVersion()})!`
            });
          }
        }
      }).catch((err) => {
        console.warn('[AutoUpdater] Manual check notice:', err?.message || err);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('update_status', {
            status: 'up-to-date',
            text: `NexDown is up to date (v${app.getVersion()})!`
          });
        }
      });
    });
  }
}

app.whenReady().then(() => {
  createWindow();

  // Check for updates shortly after app opens (only in packaged production environment)
  setTimeout(() => {
    if (app.isPackaged && autoUpdater) {
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    }
  }, 2000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
