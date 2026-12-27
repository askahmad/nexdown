// ─────────────────────────────────────────────────────────────────
//  NexDown v2.0 — queueManager.js
//  Persistent download queue with concurrency control & live IPC push
// ─────────────────────────────────────────────────────────────────

const fs   = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const downloader = require('./downloader');

class QueueManager extends EventEmitter {
  constructor(userDataDir) {
    super();
    this.storePath = userDataDir ? path.join(userDataDir, 'queue.json') : null;
    this.maxConcurrent = 2;
    this.activeCount = 0;
    this.waitQueue = [];
    this.items = [];
    this._saveTimer = null;

    this._loadFromDisk();
  }

  _loadFromDisk() {
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Any previously active/queued items become paused on cold restart so user can resume cleanly
        this.items = parsed.map((item) => {
          if (item.status === 'downloading' || item.status === 'queued') {
            return { ...item, status: 'paused', speed: null, eta: null, phase: 'Paused' };
          }
          return item;
        });
      }
    } catch (err) {
      console.warn('[Queue] Failed to load saved queue:', err.message);
      this.items = [];
    }
  }

  _scheduleSave() {
    if (!this.storePath) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try {
        fs.writeFileSync(this.storePath, JSON.stringify(this.items.slice(-100), null, 2), 'utf8');
      } catch (err) {
        console.warn('[Queue] Failed to save queue:', err.message);
      }
    }, 250);
  }

  _emitUpdate() {
    this._scheduleSave();
    this.emit('update', this.getAll());
  }

  getAll() {
    return this.items.map((item) => ({ ...item }));
  }

  hasActive() {
    return this.activeCount > 0 || this.waitQueue.length > 0;
  }

  addJob(jobInput) {
    const id = String(Date.now()) + '-' + Math.floor(Math.random() * 1000);
    const item = {
      id,
      type: jobInput.type === 'playlist' ? 'playlist' : 'video',
      url: jobInput.url,
      title: jobInput.title || jobInput.url,
      thumbnail: jobInput.thumbnail || null,
      format: jobInput.format || 'mp4',
      quality: jobInput.quality || 'best',
      audioBitrate: jobInput.audioBitrate || '320',
      embed: Boolean(jobInput.embed),
      subtitles: Boolean(jobInput.subtitles),
      sponsorBlock: Boolean(jobInput.sponsorBlock),
      playlistItems: jobInput.playlistItems || null,
      downloadPath: jobInput.downloadPath || '',
      cookiesBrowser: jobInput.cookiesBrowser || 'none',
      cookiesFile: jobInput.cookiesFile || '',
      status: 'queued',
      phase: 'Queued',
      progress: 0,
      speed: null,
      eta: null,
      totalSize: null,
      downloaded: 0,
      total: jobInput.count || null,
      filePath: null,
      downloadDir: jobInput.downloadPath || downloader.DOWNLOAD_DIR,
      error: null,
      createdAt: Date.now(),
    };

    this.items.unshift(item);
    this.waitQueue.push(id);
    this._emitUpdate();
    this._processNext();
    return item;
  }

  _findItem(id) {
    return this.items.find((i) => i.id === id);
  }

  _processNext() {
    if (this.activeCount >= this.maxConcurrent) return;
    if (this.waitQueue.length === 0) return;

    const nextId = this.waitQueue.shift();
    const item = this._findItem(nextId);
    if (!item || item.status === 'canceled' || item.status === 'paused') {
      this._processNext();
      return;
    }

    this.activeCount++;
    item.status = 'downloading';
    item.phase = 'Starting';
    item.error = null;
    this._emitUpdate();

    const downloadFn = item.type === 'playlist'
      ? downloader.downloadPlaylist
      : downloader.downloadVideo;

    downloadFn(
      {
        id: item.id,
        url: item.url,
        format: item.format,
        quality: item.quality,
        audioBitrate: item.audioBitrate,
        embed: item.embed,
        subtitles: item.subtitles,
        sponsorBlock: item.sponsorBlock,
        playlistItems: item.playlistItems,
        downloadPath: item.downloadPath,
        cookiesBrowser: item.cookiesBrowser,
        cookiesFile: item.cookiesFile,
      },
      (update) => {
        if (item.status === 'canceled' || item.status === 'paused') return;
        Object.assign(item, update);
        this._emitUpdate();
      }
    )
      .then((result) => {
        if (item.status === 'canceled' || item.status === 'paused') return;
        item.status = 'done';
        item.phase = 'Completed';
        item.progress = 100;
        item.speed = null;
        item.eta = null;
        if (result?.filePath) item.filePath = result.filePath;
        if (result?.downloadDir) item.downloadDir = result.downloadDir;
        this._emitUpdate();
        this.emit('complete', { ...item });
      })
      .catch((err) => {
        if (item.status === 'canceled' || item.status === 'paused') return;
        item.status = 'error';
        item.phase = 'Error';
        item.speed = null;
        item.eta = null;
        item.error = err.message || 'Download failed';
        this._emitUpdate();
      })
      .finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this._processNext();
      });
  }

  pauseJob(id) {
    const item = this._findItem(id);
    if (!item) return false;

    if (item.status === 'downloading') {
      downloader.cancelDownload(id);
    } else {
      this.waitQueue = this.waitQueue.filter((qId) => qId !== id);
    }

    item.status = 'paused';
    item.phase = 'Paused';
    item.speed = null;
    item.eta = null;
    this._emitUpdate();
    return true;
  }

  resumeJob(id, overrides = {}) {
    const item = this._findItem(id);
    if (!item) return false;
    if (item.status !== 'paused' && item.status !== 'canceled' && item.status !== 'error') {
      return false;
    }

    if (overrides.cookiesBrowser !== undefined) item.cookiesBrowser = overrides.cookiesBrowser;
    if (overrides.cookiesFile !== undefined) item.cookiesFile = overrides.cookiesFile;
    if (overrides.downloadPath !== undefined) item.downloadPath = overrides.downloadPath;

    item.status = 'queued';
    item.phase = 'Queued';
    item.speed = null;
    item.eta = null;
    item.error = null;
    if (!this.waitQueue.includes(id)) {
      this.waitQueue.push(id);
    }
    this._emitUpdate();
    this._processNext();
    return true;
  }

  cancelJob(id) {
    const item = this._findItem(id);
    if (!item) return false;

    if (item.status === 'downloading') {
      downloader.cancelDownload(id);
    } else {
      this.waitQueue = this.waitQueue.filter((qId) => qId !== id);
    }

    item.status = 'canceled';
    item.phase = 'Canceled';
    item.speed = null;
    item.eta = null;
    this._emitUpdate();
    return true;
  }

  removeJob(id) {
    const item = this._findItem(id);
    if (!item) return false;

    if (item.status === 'downloading' || item.status === 'queued') {
      this.cancelJob(id);
      return true;
    }

    this.items = this.items.filter((i) => i.id !== id);
    this._emitUpdate();
    return true;
  }

  clearQueue(mode = 'all') {
    if (mode === 'done') {
      this.items = this.items.filter((i) => i.status !== 'done');
    } else {
      // Only clear non-active items; cancel active ones first
      for (const item of this.items) {
        if (item.status === 'downloading') {
          downloader.cancelDownload(item.id);
        }
      }
      this.waitQueue = [];
      this.items = [];
    }
    this._emitUpdate();
    return true;
  }
}

module.exports = QueueManager;
