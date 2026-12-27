// ─────────────────────────────────────────────────────────────────
//  NexDown v2.0 — dashboard.js
//  Pure IPC renderer (contextIsolation: true, zero localhost polling)
// ─────────────────────────────────────────────────────────────────

const api = window.nexdown;

// DOM refs
const enginePill        = document.getElementById('engine-pill');
const btnInstallFfmpeg  = document.getElementById('btn-install-ffmpeg');
const btnUpdateEngine   = document.getElementById('btn-update-engine');
const btnCheckUpdate    = document.getElementById('btn-check-update');
const btnOpenFolder     = document.getElementById('btn-open-folder');
const topBanner         = document.getElementById('top-banner');
const bannerText        = document.getElementById('banner-text');
const btnBannerAction   = document.getElementById('btn-banner-action');
const appVersionEl      = document.getElementById('app-version');

const urlInput          = document.getElementById('url-input');
const btnPaste          = document.getElementById('btn-paste');
const btnPreview        = document.getElementById('btn-preview');
const previewLoading    = document.getElementById('preview-loading');
const previewCard       = document.getElementById('preview-card');
const previewThumb      = document.getElementById('preview-thumb');
const previewDuration   = document.getElementById('preview-duration');
const previewTitle      = document.getElementById('preview-title');
const previewUploader   = document.getElementById('preview-uploader');
const previewBadge      = document.getElementById('preview-badge');

const playlistRangeRow   = document.getElementById('playlist-range-row');
const playlistRangeInput = document.getElementById('playlist-range-input');
const selFormat          = document.getElementById('sel-format');
const selQuality         = document.getElementById('sel-quality');
const selBitrate         = document.getElementById('sel-bitrate');
const chkEmbed           = document.getElementById('chk-embed');
const chkSubs            = document.getElementById('chk-subs');
const chkSponsor         = document.getElementById('chk-sponsor');

const pathInput          = document.getElementById('path-input');
const btnBrowseFolder    = document.getElementById('btn-browse-folder');
const selCookies         = document.getElementById('sel-cookies');
const cookiesFileRow     = document.getElementById('cookies-file-row');
const cookiesFileInput   = document.getElementById('cookies-file-input');
const btnBrowseCookies   = document.getElementById('btn-browse-cookies');
const authHint           = document.getElementById('auth-hint');

const btnDownload        = document.getElementById('btn-download');
const btnPlaylist        = document.getElementById('btn-playlist');
const msgBox             = document.getElementById('msg-box');

const queueCount         = document.getElementById('queue-count');
const queueList          = document.getElementById('queue-list');
const btnClearDone       = document.getElementById('btn-clear-done');
const btnClearAll        = document.getElementById('btn-clear-all');

let queue = [];
let currentPreview = null;
let previewDebounce = null;
let bannerTimer = null;

const BASE_QUALITY_LABELS = {
  best: 'Best Quality (Auto)',
  2160: '2160p (4K UHD)',
  1440: '1440p (2K QHD)',
  1080: '1080p (Full HD)',
  720:  '720p (HD)',
  480:  '480p (SD)',
  360:  '360p (Compact)',
};

const PLAYLIST_PATTERNS = [
  /[?&]list=[A-Za-z0-9_-]+/,
  /\/playlist\//i,
  /\/playlists\//i,
  /\/channel\/.*\/videos/i,
  /\/sets\//i,
  /\/album\//i,
  /[?&]collection=/i,
];

function isPlaylistUrl(url) {
  return PLAYLIST_PATTERNS.some((p) => p.test(url));
}

function isValidUrl(url) {
  return /^https?:\/\/[^\s]+/i.test(url);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showMsg(text, type = 'info') {
  msgBox.textContent = text;
  msgBox.className = type;
  clearTimeout(msgBox._t);
  if (type !== 'error') {
    msgBox._t = setTimeout(() => { msgBox.className = ''; }, 4500);
  }
}

function showBanner(text, { showAction = false, autoHideMs = 0 } = {}) {
  clearTimeout(bannerTimer);
  bannerText.textContent = text;
  btnBannerAction.style.display = showAction ? 'inline-block' : 'none';
  topBanner.classList.add('show');
  if (autoHideMs > 0) {
    bannerTimer = setTimeout(() => topBanner.classList.remove('show'), autoHideMs);
  }
}

function hideBanner() {
  clearTimeout(bannerTimer);
  topBanner.classList.remove('show');
}

// ── Engine Status UI ──────────────────────────────────────────────
function renderEngineStatus(status) {
  if (!status) return;
  const ver = status.ytDlpVersion ? `yt-dlp ${status.ytDlpVersion}` : 'yt-dlp ready';

  if (status.ffmpegAvailable) {
    enginePill.className = 'engine-pill';
    enginePill.textContent = `${ver} • FFmpeg ✓`;
    enginePill.title = 'Download engine and FFmpeg are ready';
    btnInstallFfmpeg.classList.add('hidden');
  } else {
    enginePill.className = 'engine-pill warn';
    enginePill.textContent = `${ver} • FFmpeg Missing`;
    enginePill.title = 'Click Install FFmpeg for 1080p/4K MP4 merging and MP3 conversion';
    btnInstallFfmpeg.classList.remove('hidden');
  }

  if (!pathInput.value && status.defaultDownloadDir) {
    pathInput.placeholder = `Default: ${status.defaultDownloadDir}`;
  }
}

async function handleInstallFfmpeg() {
  btnInstallFfmpeg.disabled = true;
  btnInstallFfmpeg.textContent = 'Installing...';
  showBanner('Starting FFmpeg download...');

  const res = await api.installFfmpeg();
  if (res.ok) {
    renderEngineStatus(res.status);
    showBanner('FFmpeg installed successfully! HD merging and MP3 conversion are now ready.', { autoHideMs: 4500 });
  } else {
    hideBanner();
    showMsg(`FFmpeg install failed: ${res.error}`, 'error');
    btnInstallFfmpeg.disabled = false;
    btnInstallFfmpeg.innerHTML = '&#x2699; Install FFmpeg';
  }
}

btnInstallFfmpeg.addEventListener('click', handleInstallFfmpeg);
enginePill.addEventListener('click', () => {
  if (enginePill.classList.contains('warn') && !btnInstallFfmpeg.disabled) {
    handleInstallFfmpeg();
  }
});

btnUpdateEngine.addEventListener('click', async () => {
  btnUpdateEngine.disabled = true;
  btnUpdateEngine.textContent = 'Updating...';
  showBanner('Checking for yt-dlp engine updates...');

  const res = await api.updateEngine();
  btnUpdateEngine.disabled = false;
  btnUpdateEngine.innerHTML = '&#x26A1; Update Engine';

  if (res.ok) {
    renderEngineStatus(res.status);
    showBanner(res.message, { autoHideMs: 4000 });
  } else {
    hideBanner();
    showMsg(`Engine update failed: ${res.error}`, 'error');
  }
});

// ── App Auto-Updater Events ───────────────────────────────────────
api.onUpdateStatus((data) => {
  if (data.status === 'checking') {
    showBanner(data.text || 'Checking for app updates...');
    btnCheckUpdate.disabled = true;
    btnCheckUpdate.textContent = 'Checking...';
  } else if (data.status === 'available' || data.status === 'downloading') {
    showBanner(data.text);
    btnCheckUpdate.disabled = true;
    btnCheckUpdate.textContent = 'Downloading...';
  } else if (data.status === 'downloaded') {
    showBanner(data.text || 'Update ready to install!', { showAction: true });
    btnCheckUpdate.disabled = false;
    btnCheckUpdate.innerHTML = '&#x21BB; App Updates';
  } else if (data.status === 'up-to-date' || data.status === 'info') {
    showBanner(data.text, { autoHideMs: 4000 });
    btnCheckUpdate.disabled = false;
    btnCheckUpdate.innerHTML = '&#x21BB; App Updates';
  } else {
    hideBanner();
    btnCheckUpdate.disabled = false;
    btnCheckUpdate.innerHTML = '&#x21BB; App Updates';
  }
});

api.onEngineProgress((prog) => {
  if (prog?.message) {
    showBanner(prog.message);
  }
});

btnCheckUpdate.addEventListener('click', () => api.checkForUpdates());
btnBannerAction.addEventListener('click', () => api.installUpdate());

// ── Preferences Persistence ───────────────────────────────────────
function loadPreferences() {
  const savedPath = localStorage.getItem('downloadPath');
  if (savedPath) pathInput.value = savedPath;

  const savedCookiesBrowser = localStorage.getItem('cookiesBrowser');
  if (savedCookiesBrowser) selCookies.value = savedCookiesBrowser;

  const savedCookiesFile = localStorage.getItem('cookiesFile');
  if (savedCookiesFile) cookiesFileInput.value = savedCookiesFile;

  const savedFormat = localStorage.getItem('format');
  if (savedFormat) selFormat.value = savedFormat;

  const savedBitrate = localStorage.getItem('audioBitrate');
  if (savedBitrate) selBitrate.value = savedBitrate;

  if (localStorage.getItem('embed') !== null) chkEmbed.checked = localStorage.getItem('embed') === 'true';
  if (localStorage.getItem('subtitles') !== null) chkSubs.checked = localStorage.getItem('subtitles') === 'true';
  if (localStorage.getItem('sponsorBlock') !== null) chkSponsor.checked = localStorage.getItem('sponsorBlock') === 'true';
}

function getAuthPayload() {
  return {
    cookiesBrowser: selCookies.value,
    cookiesFile: cookiesFileInput.value.trim(),
  };
}

function updateFormatUi() {
  const isAudio = selFormat.value === 'mp3';
  selQuality.classList.toggle('hidden', isAudio);
  selBitrate.classList.toggle('hidden', !isAudio);
}

function updateCookiesUi() {
  const mode = selCookies.value;
  cookiesFileRow.classList.toggle('show', mode === 'file');

  if (mode === 'file') {
    authHint.textContent = 'Tip: Export cookies from YouTube in Chrome/Edge using "Get cookies.txt LOCALLY", then click Browse.';
    authHint.classList.add('show');
  } else if (['chrome', 'edge', 'brave', 'opera'].includes(mode)) {
    authHint.textContent = 'Note: Newer Chrome/Edge on Windows uses App-Bound Encryption. If it fails, switch to Firefox or "cookies.txt File".';
    authHint.classList.add('show');
  } else if (mode === 'firefox') {
    authHint.textContent = 'Sign in to YouTube inside Firefox. Works directly on Windows without encryption blocks.';
    authHint.classList.add('show');
  } else {
    authHint.textContent = '';
    authHint.classList.remove('show');
  }
}

function updateRangeInputVisibility() {
  playlistRangeRow.classList.toggle('show', isPlaylistUrl(urlInput.value.trim()));
}

function resetQualityLabels() {
  for (const opt of selQuality.options) {
    if (BASE_QUALITY_LABELS[opt.value]) {
      opt.textContent = BASE_QUALITY_LABELS[opt.value];
    }
  }
}

// ── Live Media Preview ────────────────────────────────────────────
function clearPreview() {
  currentPreview = null;
  previewCard.classList.remove('show');
  previewLoading.classList.remove('show');
  resetQualityLabels();
}

async function runPreview() {
  const url = urlInput.value.trim();
  if (!isValidUrl(url)) {
    clearPreview();
    return;
  }

  previewLoading.classList.add('show');
  btnPreview.disabled = true;

  const res = await api.fetchMediaInfo({ url, ...getAuthPayload() });
  previewLoading.classList.remove('show');
  btnPreview.disabled = false;

  // Ignore stale response if URL changed while loading
  if (urlInput.value.trim() !== url) return;

  if (!res.ok) {
    clearPreview();
    if (/sign in|cookies/i.test(res.error || '')) {
      showMsg(res.error, 'error');
    }
    return;
  }

  const info = res.data;
  currentPreview = info;

  previewTitle.textContent = info.title || url;
  previewUploader.textContent = info.uploader || '';
  if (info.thumbnail) {
    previewThumb.src = info.thumbnail;
    previewThumb.style.display = 'block';
  } else {
    previewThumb.style.display = 'none';
  }

  if (info.isPlaylist) {
    previewDuration.textContent = `${info.count || '?'} videos`;
    previewBadge.textContent = 'Playlist';
    previewBadge.classList.remove('hidden');
    resetQualityLabels();
  } else {
    previewDuration.textContent = info.durationString || '';
    previewBadge.textContent = info.availableHeights?.length ? `Up to ${info.availableHeights[0]}p` : 'Video';
    previewBadge.classList.remove('hidden');

    // Annotate quality dropdown with approximate file sizes
    resetQualityLabels();
    if (info.qualitySizes) {
      for (const opt of selQuality.options) {
        const h = Number(opt.value);
        if (h && Object.prototype.hasOwnProperty.call(info.qualitySizes, h)) {
          const mb = info.qualitySizes[h];
          opt.textContent = mb ? `${BASE_QUALITY_LABELS[opt.value]} (~${mb} MB)` : BASE_QUALITY_LABELS[opt.value];
        }
      }
    }
  }

  previewCard.classList.add('show');
}

urlInput.addEventListener('input', () => {
  updateRangeInputVisibility();
  clearTimeout(previewDebounce);
  const val = urlInput.value.trim();
  if (!val) {
    clearPreview();
    return;
  }
  if (isValidUrl(val)) {
    previewDebounce = setTimeout(runPreview, 650);
  }
});

btnPreview.addEventListener('click', runPreview);

btnPaste.addEventListener('click', async () => {
  const text = await api.readClipboard();
  if (!text) {
    showMsg('Clipboard is empty.', 'info');
    return;
  }
  urlInput.value = text;
  updateRangeInputVisibility();
  if (isValidUrl(text)) {
    runPreview();
  }
});

// ── Preferences Listeners ─────────────────────────────────────────
selFormat.addEventListener('change', () => {
  localStorage.setItem('format', selFormat.value);
  updateFormatUi();
});
selBitrate.addEventListener('change', () => localStorage.setItem('audioBitrate', selBitrate.value));
chkEmbed.addEventListener('change', () => localStorage.setItem('embed', String(chkEmbed.checked)));
chkSubs.addEventListener('change', () => localStorage.setItem('subtitles', String(chkSubs.checked)));
chkSponsor.addEventListener('change', () => localStorage.setItem('sponsorBlock', String(chkSponsor.checked)));

pathInput.addEventListener('input', () => localStorage.setItem('downloadPath', pathInput.value.trim()));
btnBrowseFolder.addEventListener('click', async () => {
  const selected = await api.selectDownloadFolder();
  if (selected) {
    pathInput.value = selected;
    localStorage.setItem('downloadPath', selected);
  }
});

selCookies.addEventListener('change', () => {
  localStorage.setItem('cookiesBrowser', selCookies.value);
  updateCookiesUi();
});
cookiesFileInput.addEventListener('input', () => localStorage.setItem('cookiesFile', cookiesFileInput.value.trim()));
btnBrowseCookies.addEventListener('click', async () => {
  const selected = await api.selectCookiesFile();
  if (selected) {
    cookiesFileInput.value = selected;
    localStorage.setItem('cookiesFile', selected);
  }
});

btnOpenFolder.addEventListener('click', async () => {
  await api.openFolder(pathInput.value.trim());
});

// ── Start Downloads ───────────────────────────────────────────────
btnDownload.addEventListener('click', async () => {
  const url = urlInput.value.trim();
  if (!url) {
    showMsg('Please paste a video URL first.', 'error');
    return;
  }

  const hasMatchingPreview = currentPreview && currentPreview.url === url && !currentPreview.isPlaylist;
  await api.startDownload({
    url,
    type: 'video',
    title: hasMatchingPreview ? currentPreview.title : url,
    thumbnail: hasMatchingPreview ? currentPreview.thumbnail : null,
    format: selFormat.value,
    quality: selQuality.value,
    audioBitrate: selBitrate.value,
    embed: chkEmbed.checked,
    subtitles: chkSubs.checked,
    sponsorBlock: chkSponsor.checked,
    downloadPath: pathInput.value.trim(),
    ...getAuthPayload(),
  });

  showMsg(`Added to queue: ${hasMatchingPreview ? currentPreview.title : 'Video'}`, 'success');
});

btnPlaylist.addEventListener('click', async () => {
  const url = urlInput.value.trim();
  if (!url) {
    showMsg('Please paste a playlist URL first.', 'error');
    return;
  }

  const playlistItems = playlistRangeInput.value.trim();
  if (playlistItems && !/^[0-9\s,-]+$/.test(playlistItems)) {
    showMsg('Invalid items range. Use formats like: 1-5, 8, 12-', 'error');
    return;
  }

  btnPlaylist.disabled = true;
  btnPlaylist.textContent = 'Fetching...';
  showMsg('Fetching playlist info...', 'info');

  const res = await api.getPlaylistInfo({ url, ...getAuthPayload() });
  btnPlaylist.disabled = false;
  btnPlaylist.innerHTML = '&#x25B6;&#x25B6; Full Playlist';

  if (!res.ok) {
    showMsg(res.error || 'Failed to fetch playlist info.', 'error');
    return;
  }

  const { title, count } = res.data;
  await api.startDownload({
    url,
    type: 'playlist',
    title,
    count,
    thumbnail: currentPreview?.url === url ? currentPreview.thumbnail : null,
    format: selFormat.value,
    quality: selQuality.value,
    audioBitrate: selBitrate.value,
    embed: chkEmbed.checked,
    subtitles: chkSubs.checked,
    sponsorBlock: chkSponsor.checked,
    playlistItems: playlistItems || null,
    downloadPath: pathInput.value.trim(),
    ...getAuthPayload(),
  });

  showMsg(`Found ${count} videos in "${title}". Added to queue!`, 'success');
});

// ── Queue Actions & Real-Time Rendering ───────────────────────────
queueList.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;

  const { action, id, path: filePath } = btn.dataset;
  if (action === 'pause') {
    await api.pauseJob(id);
  } else if (action === 'resume' || action === 'retry') {
    await api.resumeJob(id, { ...getAuthPayload(), downloadPath: pathInput.value.trim() });
  } else if (action === 'remove') {
    await api.removeJob(id);
  } else if (action === 'locate') {
    await api.showInFolder(filePath);
  } else if (action === 'play') {
    const res = await api.openFile(filePath);
    if (!res.ok) showMsg(res.error || 'File not found.', 'error');
  }
});

btnClearDone.addEventListener('click', () => api.clearQueue('done'));
btnClearAll.addEventListener('click', () => api.clearQueue('all'));

function badgeText(item) {
  if (item.status === 'downloading') return item.phase || 'Downloading';
  if (item.status === 'done')        return '✓ Done';
  if (item.status === 'error')       return '✗ Error';
  if (item.status === 'canceled')    return 'Canceled';
  if (item.status === 'paused')      return 'Paused';
  return 'Queued';
}

function renderQueue() {
  queueCount.textContent = `${queue.length} item${queue.length !== 1 ? 's' : ''}`;

  if (queue.length === 0) {
    queueList.innerHTML = `
      <div class="queue-empty">
        <span class="queue-empty-icon">&#x1F4C2;</span>
        Paste a link to start downloading
      </div>`;
    return;
  }

  queueList.innerHTML = queue.map((item) => {
    const isAudio = item.format === 'mp3';
    const icon = isAudio ? '🎵' : '🎬';
    const fmtLabel = isAudio
      ? `MP3 • ${item.audioBitrate || '320'}kbps`
      : `${(item.format || 'mp4').toUpperCase()} • ${item.quality === 'best' ? 'Best' : `${item.quality}p`}`;

    const statsParts = [];
    if (item.type === 'playlist' && item.total) {
      statsParts.push(`${item.downloaded || 0}/${item.total} videos`);
    }
    if (item.totalSize) statsParts.push(item.totalSize);
    if (Number.isFinite(item.speed) && item.speed > 0) statsParts.push(`${item.speed.toFixed(2)} MB/s`);
    if (item.eta) statsParts.push(`ETA ${item.eta}`);
    const leftStats = statsParts.join(' • ');

    let actionBtns = '';
    if (item.status === 'downloading' || item.status === 'queued') {
      actionBtns += `<button class="q-btn" data-action="pause" data-id="${escapeHtml(item.id)}" title="Pause">⏸</button>`;
    } else if (item.status === 'paused') {
      actionBtns += `<button class="q-btn success" data-action="resume" data-id="${escapeHtml(item.id)}" title="Resume">▶</button>`;
    } else if (item.status === 'error' || item.status === 'canceled') {
      actionBtns += `<button class="q-btn" data-action="retry" data-id="${escapeHtml(item.id)}" title="Retry with current settings">↻</button>`;
    } else if (item.status === 'done') {
      const target = item.filePath || item.downloadDir || '';
      if (item.type !== 'playlist' && item.filePath) {
        actionBtns += `<button class="q-btn success" data-action="play" data-path="${escapeHtml(target)}" title="Play file">▶</button>`;
      }
      actionBtns += `<button class="q-btn" data-action="locate" data-path="${escapeHtml(target)}" title="Show in folder">📂</button>`;
    }

    const thumbHtml = item.thumbnail
      ? `<img class="q-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />`
      : `<span class="q-icon">${icon}</span>`;

    return `
      <div class="q-item">
        <div class="q-top">
          ${thumbHtml}
          <div class="q-info">
            <div class="q-name" title="${escapeHtml(item.title || item.url)}">${escapeHtml(item.title || item.url)}</div>
            <div class="q-meta-line">${escapeHtml(fmtLabel)}</div>
          </div>
          <span class="q-badge ${escapeHtml(item.status)}">${escapeHtml(badgeText(item))}</span>
          <div class="q-controls">
            ${actionBtns}
            <button class="q-btn danger" data-action="remove" data-id="${escapeHtml(item.id)}" title="Remove">✕</button>
          </div>
        </div>
        ${['downloading', 'done', 'paused', 'canceled'].includes(item.status) ? `
          <div class="q-progress-wrap">
            <div class="q-progress-bar ${item.status === 'done' ? 'done' : ''}" style="width:${item.progress || 0}%"></div>
          </div>
          <div class="q-sub">
            <span>${escapeHtml(leftStats || (item.status === 'done' ? 'Saved' : ''))}</span>
            <span>${item.progress || 0}%</span>
          </div>` : ''}
        ${item.status === 'error' ? `
          <div class="q-error">⚠ ${escapeHtml(item.error || 'Download failed')}</div>` : ''}
      </div>
    `;
  }).join('');
}

api.onQueueUpdate((items) => {
  queue = Array.isArray(items) ? items : [];
  renderQueue();
});

// ── Boot ──────────────────────────────────────────────────────────
async function init() {
  loadPreferences();
  updateFormatUi();
  updateCookiesUi();
  updateRangeInputVisibility();

  const [appInfo, engineStatus, savedQueue] = await Promise.all([
    api.getAppInfo(),
    api.getEngineStatus(),
    api.getQueue(),
  ]);

  if (appInfo?.version) {
    appVersionEl.textContent = `v${appInfo.version}`;
  }
  renderEngineStatus(engineStatus);
  queue = Array.isArray(savedQueue) ? savedQueue : [];
  renderQueue();
}

init();
