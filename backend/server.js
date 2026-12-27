// ─────────────────────────────────────────────
//  NexDown — server.js
//  Local Node.js backend (runs on localhost:7474)
//  Handles download requests for desktop app and web client
// ─────────────────────────────────────────────
//
//  HOW TO RUN:
//    npm install
//    node server.js
//
// ─────────────────────────────────────────────

const express = require('express');
const cors    = require('cors');
const path    = require('path');
const os      = require('os');

const downloader = require('./downloader');
const pkg        = require('./package.json');

const app  = express();
const PORT = 7474;

// ── Middleware ────────────────────────────────
app.use(cors({ origin: '*' })); // Allow local and web clients to connect
app.use(express.json());

// ── In-memory job tracker ────────────────────â”€
// Stores progress for each download job
const jobs = {}; // { [id]: { status, progress, downloaded, total, type, url, ... } }

// ── Queue Management ──────────────────────────
const downloadQueue = []; // Array of job IDs waiting to be downloaded
let activeCount = 0;
const MAX_CONCURRENT = 2; // Concurrency limit

function processNext() {
  if (activeCount >= MAX_CONCURRENT) return;
  if (downloadQueue.length === 0) return;

  const nextJobId = downloadQueue.shift();
  const jobParams = jobs[nextJobId];

  if (!jobParams || jobParams.status === 'canceled') {
    // Skip if job doesn't exist or was canceled
    processNext();
    return;
  }

  activeCount++;
  jobParams.status = 'downloading';
  jobParams.progress = 5; // progress started

  console.log(`[Queue] Starting Job ${nextJobId}. Active: ${activeCount}`);

  const downloadFn = jobParams.type === 'playlist' 
    ? downloader.downloadPlaylist 
    : downloader.downloadVideo;

  downloadFn({
    id: nextJobId,
    url: jobParams.url,
    format: jobParams.format,
    quality: jobParams.quality,
    embed: jobParams.embed,
    playlistItems: jobParams.playlistItems,
    downloadPath: jobParams.downloadPath,
    cookiesBrowser: jobParams.cookiesBrowser,
    cookiesFile: jobParams.cookiesFile
  }, (update) => {
    if (jobs[nextJobId]?.status === 'canceled') return;
    jobs[nextJobId] = { ...jobs[nextJobId], ...update };
  }).then(() => {
    if (jobs[nextJobId]?.status === 'canceled') return;
    jobs[nextJobId].status = 'done';
    jobs[nextJobId].progress = 100;
  }).catch((err) => {
    if (jobs[nextJobId]?.status === 'canceled') return;
    jobs[nextJobId].status = 'error';
    jobs[nextJobId].error = err.message;
    console.error(`[Job ${nextJobId}] Error:`, err.message);
  }).finally(() => {
    activeCount--;
    console.log(`[Queue] Job ${nextJobId} finished. Active: ${activeCount}`);
    processNext();
  });
}

// ── Routes ────────────────────────────────────

// Health check
app.get('/ping', (req, res) => {
  res.json({ ok: true, version: pkg.version });
});

// ── Open downloads folder ──────────────────────
app.post('/open-folder', (req, res) => {
  const { downloadPath } = req.body;
  try {
    downloader.openDownloadsFolder(downloadPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Get playlist info (title + video count) ───
app.post('/playlist-info', async (req, res) => {
  const { url, cookiesBrowser, cookiesFile } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  try {
    const info = await downloader.getPlaylistInfo(url, { cookiesBrowser, cookiesFile });
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Download single video ─────────────────────
app.post('/download', (req, res) => {
  const { id, url, format, quality, embed, downloadPath, cookiesBrowser, cookiesFile } = req.body;
  if (!id || !url) return res.status(400).json({ error: 'id and url are required' });

  // Initialize job tracker with queued status
  jobs[id] = {
    id,
    type: 'video',
    url,
    format,
    quality,
    embed,
    downloadPath,
    cookiesBrowser,
    cookiesFile,
    status: 'queued',
    progress: 0,
    downloaded: 0,
    speed: null,
    total: null
  };

  downloadQueue.push(id);
  res.json({ ok: true, id });

  processNext();
});

// ── Download full playlist ────────────────────
app.post('/download-playlist', (req, res) => {
  const { id, url, format, quality, embed, playlistItems, downloadPath, cookiesBrowser, cookiesFile } = req.body;
  if (!id || !url) return res.status(400).json({ error: 'id and url are required' });

  jobs[id] = {
    id,
    type: 'playlist',
    url,
    format,
    quality,
    embed,
    playlistItems,
    downloadPath,
    cookiesBrowser,
    cookiesFile,
    status: 'queued',
    progress: 0,
    downloaded: 0,
    speed: null,
    total: null
  };

  downloadQueue.push(id);
  res.json({ ok: true, id });

  processNext();
});

// ── Cancel a running download ────────────────â”€
app.post('/cancel/:id', (req, res) => {
  const { id } = req.params;
  const job = jobs[id];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  if (job.status === 'downloading') {
    downloader.cancelDownload(id);
  } else {
    // Remove from wait queue if not yet active
    const qIndex = downloadQueue.indexOf(id);
    if (qIndex > -1) {
      downloadQueue.splice(qIndex, 1);
    }
  }

  jobs[id] = { ...job, status: 'canceled', speed: null };
  res.json({ ok: true, id });
});

// ── Pause a running download ──────────────────
app.post('/pause/:id', (req, res) => {
  const { id } = req.params;
  const job = jobs[id];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  if (job.status === 'downloading') {
    downloader.cancelDownload(id);
  } else {
    // Remove from wait queue if not yet active
    const qIndex = downloadQueue.indexOf(id);
    if (qIndex > -1) {
      downloadQueue.splice(qIndex, 1);
    }
  }

  jobs[id] = { ...job, status: 'paused', speed: null };
  res.json({ ok: true, id });
});

// ── Resume a paused download ──────────────────
app.post('/resume/:id', (req, res) => {
  const { id } = req.params;
  const job = jobs[id];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  if (job.status !== 'paused' && job.status !== 'canceled') {
    return res.status(400).json({ error: 'Job is not paused or canceled' });
  }

  // Put back in queue
  jobs[id] = { ...job, status: 'queued', speed: null, error: null };
  downloadQueue.push(id);
  res.json({ ok: true, id });

  processNext();
});

// ── Get progress for a job ────────────────────
app.get('/progress/:id', (req, res) => {
  const job = jobs[req.params.id];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

// ── List all active jobs ──────────────────────
app.get('/jobs', (req, res) => {
  res.json(jobs);
});

// ── Retry a failed/canceled job with latest auth settings ──
app.post('/retry/:id', (req, res) => {
  const { id } = req.params;
  const job = jobs[id];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const { cookiesBrowser, cookiesFile, downloadPath } = req.body || {};
  jobs[id] = {
    ...job,
    cookiesBrowser: cookiesBrowser !== undefined ? cookiesBrowser : job.cookiesBrowser,
    cookiesFile: cookiesFile !== undefined ? cookiesFile : job.cookiesFile,
    downloadPath: downloadPath !== undefined ? downloadPath : job.downloadPath,
    status: 'queued',
    progress: 0,
    speed: null,
    error: null,
  };
  downloadQueue.push(id);
  res.json({ ok: true, id });

  processNext();
});

// ── Start server ──────────────────────────────
app.listen(PORT, () => {
  console.log('');
  console.log('  â”Œ──────────────────────────────────────â”');
  console.log('  │   NexDown Backend  v1.0.0         │');
  console.log(`  │   Running on http://localhost:${PORT}   │`);
  console.log('  │   Downloads → ' + path.join(os.homedir(), 'Downloads').padEnd(22) + '│');
  console.log('  â””──────────────────────────────────────â”˜');
  console.log('');
});

