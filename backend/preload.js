// ─────────────────────────────────────────────────────────────────
//  NexDown v2.0 — preload.js
//  Secure contextBridge API (contextIsolation: true, nodeIntegration: false)
// ─────────────────────────────────────────────────────────────────

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('nexdown', {
  // App & Engine
  getAppInfo:        ()        => ipcRenderer.invoke('app:info'),
  getEngineStatus:   ()        => ipcRenderer.invoke('engine:status'),
  updateEngine:      ()        => ipcRenderer.invoke('engine:update-ytdlp'),
  installFfmpeg:     ()        => ipcRenderer.invoke('engine:install-ffmpeg'),

  // Media Preview & Playlist Info
  fetchMediaInfo:    (payload) => ipcRenderer.invoke('media:info', payload),
  getPlaylistInfo:   (payload) => ipcRenderer.invoke('media:playlist-info', payload),

  // Download Queue (Direct IPC — no localhost HTTP server)
  getQueue:          ()        => ipcRenderer.invoke('queue:list'),
  startDownload:     (job)     => ipcRenderer.invoke('queue:add', job),
  pauseJob:          (id)      => ipcRenderer.invoke('queue:pause', id),
  resumeJob:         (id, ov)  => ipcRenderer.invoke('queue:resume', id, ov),
  cancelJob:         (id)      => ipcRenderer.invoke('queue:cancel', id),
  removeJob:         (id)      => ipcRenderer.invoke('queue:remove', id),
  clearQueue:        (mode)    => ipcRenderer.invoke('queue:clear', mode),

  // Native OS Actions
  selectDownloadFolder: ()     => ipcRenderer.invoke('dialog:select-folder'),
  selectCookiesFile:    ()     => ipcRenderer.invoke('dialog:select-cookies'),
  openFolder:           (dir)  => ipcRenderer.invoke('shell:open-folder', dir),
  showInFolder:         (fp)   => ipcRenderer.invoke('shell:show-in-folder', fp),
  openFile:             (fp)   => ipcRenderer.invoke('shell:open-file', fp),
  readClipboard:        ()     => ipcRenderer.invoke('clipboard:read'),

  // App Auto-Updater
  checkForUpdates:   ()        => ipcRenderer.send('update:check-manual'),
  installUpdate:     ()        => ipcRenderer.send('update:install'),

  // Real-time Main -> Renderer Push Events
  onQueueUpdate:     (cb)      => subscribe('queue:updated', cb),
  onUpdateStatus:    (cb)      => subscribe('update:status', cb),
  onEngineProgress:  (cb)      => subscribe('engine:progress', cb),
});
