// ─────────────────────────────────────────────────────────────────
//  NexDown v2.0 — main.js
//  Secure Electron Main Process:
//    • Zero open HTTP ports (native IPC via contextBridge)
//    • Single-instance lock
//    • System Tray + minimize-to-tray while downloading
//    • Native completion notifications
//    • Writable yt-dlp engine updater + one-click FFmpeg setup
//    • Clean child-process shutdown on quit
// ─────────────────────────────────────────────────────────────────

const {
  app,
  BrowserWindow,
  shell,
  ipcMain,
  dialog,
  clipboard,
  Tray,
  Menu,
  Notification,
  nativeImage,
} = require('electron');
const path = require('path');
const fs   = require('fs');

const downloader   = require('./downloader');
const QueueManager = require('./queueManager');

let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
} catch (err) {
  console.warn('[AutoUpdater] Failed to load autoUpdater:', err);
}

// ── Single Instance Lock ──────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow   = null;
let tray         = null;
let queueManager = null;
let isQuitting   = false;

const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');

function sendToWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function showNotification(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return;
    const notif = new Notification({
      title,
      body,
      icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    });
    if (onClick) notif.on('click', onClick);
    notif.show();
  } catch (err) {
    console.warn('[Notification] Failed:', err.message);
  }
}

// ── System Tray ───────────────────────────────────────────────────
function createTray() {
  if (tray) return;
  try {
    const img = fs.existsSync(ICON_PATH)
      ? nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 })
      : nativeImage.createEmpty();

    tray = new Tray(img);
    tray.setToolTip(`NexDown Desktop v${app.getVersion()}`);

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open NexDown',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: 'Open Downloads Folder',
        click: () => {
          const dir = downloader.DOWNLOAD_DIR;
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          shell.openPath(dir);
        },
      },
      { type: 'separator' },
      {
        label: 'Quit NexDown',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    console.warn('[Tray] Could not create tray:', err.message);
  }
}

// ── Main Window ───────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 780,
    minHeight: 600,
    title: 'NexDown Desktop',
    backgroundColor: '#0d0f17',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    autoHideMenuBar: true,
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // Keep active downloads running in system tray if user clicks Close
  mainWindow.on('close', (event) => {
    if (!isQuitting && queueManager && queueManager.hasActive()) {
      event.preventDefault();
      mainWindow.hide();
      showNotification(
        'NexDown is running in the background',
        'Active downloads will continue. Right-click the tray icon to quit.',
        () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      );
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ── IPC Handlers ──────────────────────────────────────────────────
function registerIpcHandlers() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    defaultDownloadDir: downloader.DOWNLOAD_DIR,
  }));

  ipcMain.handle('engine:status', () => downloader.getEngineStatus());

  ipcMain.handle('engine:update-ytdlp', async () => {
    try {
      const result = await downloader.updateYtDlp((progress) => {
        sendToWindow('engine:progress', progress);
      });
      return { ...result, status: downloader.getEngineStatus() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('engine:install-ffmpeg', async () => {
    try {
      const status = await downloader.installFfmpeg((progress) => {
        sendToWindow('engine:progress', progress);
      });
      return { ok: true, status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('media:info', async (_event, payload) => {
    try {
      const data = await downloader.fetchMediaInfo(payload.url, {
        cookiesBrowser: payload.cookiesBrowser,
        cookiesFile: payload.cookiesFile,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('media:playlist-info', async (_event, payload) => {
    try {
      const data = await downloader.getPlaylistInfo(payload.url, {
        cookiesBrowser: payload.cookiesBrowser,
        cookiesFile: payload.cookiesFile,
      });
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Queue operations
  ipcMain.handle('queue:list', () => queueManager.getAll());
  ipcMain.handle('queue:add', (_e, job) => ({ ok: true, item: queueManager.addJob(job) }));
  ipcMain.handle('queue:pause', (_e, id) => ({ ok: queueManager.pauseJob(id) }));
  ipcMain.handle('queue:resume', (_e, id, overrides) => ({ ok: queueManager.resumeJob(id, overrides || {}) }));
  ipcMain.handle('queue:cancel', (_e, id) => ({ ok: queueManager.cancelJob(id) }));
  ipcMain.handle('queue:remove', (_e, id) => ({ ok: queueManager.removeJob(id) }));
  ipcMain.handle('queue:clear', (_e, mode) => ({ ok: queueManager.clearQueue(mode) }));

  // Dialogs & Shell
  ipcMain.handle('dialog:select-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Download Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('dialog:select-cookies', async () => {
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

  ipcMain.handle('shell:open-folder', async (_e, customDir) => {
    const targetDir = customDir && customDir.trim() ? customDir.trim() : downloader.DOWNLOAD_DIR;
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    await shell.openPath(targetDir);
    return { ok: true };
  });

  ipcMain.handle('shell:show-in-folder', (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        shell.openPath(filePath);
      } else {
        shell.showItemInFolder(filePath);
      }
      return { ok: true };
    }
    shell.openPath(downloader.DOWNLOAD_DIR);
    return { ok: false };
  });

  ipcMain.handle('shell:open-file', async (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      await shell.openPath(filePath);
      return { ok: true };
    }
    return { ok: false, error: 'File not found on disk.' };
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText().trim());
}

// ── Auto-Updater Events ───────────────────────────────────────────
function registerAutoUpdater() {
  if (!autoUpdater) return;
  autoUpdater.logger = console;

  autoUpdater.on('update-available', (info) => {
    sendToWindow('update:status', {
      status: 'available',
      text: `Update available (v${info?.version || 'new'}). Downloading...`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    sendToWindow('update:status', {
      status: 'up-to-date',
      text: `NexDown is up to date (v${app.getVersion()})!`,
    });
  });

  autoUpdater.on('error', (err) => {
    console.warn('[AutoUpdater] Background check failed (silent):', err?.message || err);
  });

  autoUpdater.on('download-progress', (progressObj) => {
    const percent = Math.round(progressObj.percent);
    sendToWindow('update:status', {
      status: 'downloading',
      text: `Downloading update: ${percent}%`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendToWindow('update:status', {
      status: 'downloaded',
      text: `Update v${info?.version || ''} ready to install!`,
    });
  });

  ipcMain.on('update:install', () => {
    isQuitting = true;
    autoUpdater.quitAndInstall();
  });

  ipcMain.on('update:check-manual', () => {
    if (!app.isPackaged) {
      sendToWindow('update:status', {
        status: 'info',
        text: `Dev Mode (v${app.getVersion()}): App auto-updates run in packaged builds.`,
      });
      return;
    }

    sendToWindow('update:status', {
      status: 'checking',
      text: 'Checking for app updates...',
    });

    autoUpdater.checkForUpdates().then((result) => {
      if (!result || !result.updateInfo || result.updateInfo.version === app.getVersion()) {
        sendToWindow('update:status', {
          status: 'up-to-date',
          text: `NexDown is up to date (v${app.getVersion()})!`,
        });
      }
    }).catch(() => {
      sendToWindow('update:status', {
        status: 'up-to-date',
        text: `NexDown is up to date (v${app.getVersion()})!`,
      });
    });
  });
}

// ── App Lifecycle ─────────────────────────────────────────────────
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.nexdown.desktop');
  }

  const userDataDir = app.getPath('userData');
  downloader.initEngine(userDataDir);

  queueManager = new QueueManager(userDataDir);
  queueManager.on('update', (items) => {
    sendToWindow('queue:updated', items);
  });
  queueManager.on('complete', (item) => {
    showNotification(
      'Download Complete',
      item.title || 'Media saved successfully',
      () => {
        if (item.filePath && fs.existsSync(item.filePath)) {
          shell.showItemInFolder(item.filePath);
        }
      }
    );
  });

  registerIpcHandlers();
  registerAutoUpdater();
  createTray();
  createWindow();

  // Check for app updates in background (packaged production builds only)
  setTimeout(() => {
    if (app.isPackaged && autoUpdater) {
      autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    }
  }, 3000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  downloader.cancelAllDownloads();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
