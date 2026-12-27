// ─────────────────────────────────────────────────────────────────
//  NexDown v2.0 — downloader.js
//  Production yt-dlp engine wrapper with:
//    • Writable userData yt-dlp binary + in-app `yt-dlp -U` updater
//    • Smart FFmpeg discovery + one-click in-app FFmpeg installer
//    • Video/Playlist metadata preview (thumbnail, title, sizes)
//    • Real-time progress (%, speed, size, ETA, merging phase)
//    • Final filepath capture for Play / Show in Folder
//    • Browser & cookies.txt authentication + clean shutdown
// ─────────────────────────────────────────────────────────────────

const { spawn, spawnSync } = require('child_process');
const fs    = require('fs');
const path  = require('path');
const os    = require('os');
const https = require('https');
const http  = require('http');

const DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads', 'NexDown');

let userBinDir   = null;
let ytDlpBin     = null;
let ffmpegBinDir = null;
let aria2cAvailable = false;

const activeJobs = new Map();

// ── Path helpers ──────────────────────────────────────────────────
function addToPath(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  process.env.PATH = process.env.PATH || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  const parts = process.env.PATH.split(sep);
  if (!parts.includes(dir)) {
    process.env.PATH = `${dir}${sep}${process.env.PATH}`;
  }
}

function findFirstDir(parent, prefix) {
  if (!parent || !fs.existsSync(parent)) return null;
  try {
    const entry = fs.readdirSync(parent, { withFileTypes: true })
      .find((item) => item.isDirectory() && item.name.startsWith(prefix));
    return entry ? path.join(parent, entry.name) : null;
  } catch {
    return null;
  }
}

function findFileRecursive(root, fileName, maxDepth = 4) {
  if (!root || !fs.existsSync(root) || maxDepth < 0) return null;
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(root, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) return full;
      if (entry.isDirectory()) {
        const found = findFileRecursive(full, fileName, maxDepth - 1);
        if (found) return found;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function findBundledYtDlp() {
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const isPackaged = __dirname.includes('app.asar');
  const candidates = isPackaged
    ? [
        path.join(process.resourcesPath, exeName),
        path.join(process.resourcesPath, 'bin', exeName),
      ]
    : [
        path.join(__dirname, exeName),
        path.join(__dirname, 'bin', exeName),
      ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function discoverFfmpegDir() {
  if (process.env.FFMPEG_LOCATION && fs.existsSync(process.env.FFMPEG_LOCATION)) {
    return process.env.FFMPEG_LOCATION;
  }

  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

  // 1. User-managed bin directory (from in-app installer)
  if (userBinDir && fs.existsSync(path.join(userBinDir, exeName))) {
    return userBinDir;
  }

  // 2. Bundled resources
  const isPackaged = __dirname.includes('app.asar');
  const bundledDir = isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, 'bin');
  if (fs.existsSync(path.join(bundledDir, exeName))) {
    return bundledDir;
  }

  // 3. System PATH check
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(whichCmd, [exeName], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (firstLine && fs.existsSync(firstLine)) {
        return path.dirname(firstLine);
      }
    }
  } catch {}

  // 4. Windows WinGet Links & Packages
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const wingetLinks = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
    if (fs.existsSync(path.join(wingetLinks, 'ffmpeg.exe'))) {
      return wingetLinks;
    }

    const wingetPkgs = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPkgs)) {
      for (const prefix of ['yt-dlp.FFmpeg_', 'Gyan.FFmpeg_']) {
        const root = findFirstDir(wingetPkgs, prefix);
        if (root) {
          const ff = findFileRecursive(root, 'ffmpeg.exe', 4);
          if (ff) return path.dirname(ff);
        }
      }
    }
  }

  return null;
}

// ── Engine Initialization ─────────────────────────────────────────
function initEngine(userDataDir) {
  const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const bundledYtDlp = findBundledYtDlp();

  if (userDataDir) {
    userBinDir = path.join(userDataDir, 'bin');
    try {
      if (!fs.existsSync(userBinDir)) {
        fs.mkdirSync(userBinDir, { recursive: true });
      }
      const writableYtDlp = path.join(userBinDir, exeName);

      // Copy bundled yt-dlp to writable userData/bin if missing (allows `yt-dlp -U` without admin rights)
      if (!fs.existsSync(writableYtDlp) && bundledYtDlp) {
        fs.copyFileSync(bundledYtDlp, writableYtDlp);
        if (process.platform !== 'win32') {
          fs.chmodSync(writableYtDlp, 0o755);
        }
      } else if (fs.existsSync(writableYtDlp) && bundledYtDlp) {
        // If bundled binary is newer than user copy (e.g. after app upgrade), update it
        try {
          const srcStat = fs.statSync(bundledYtDlp);
          const dstStat = fs.statSync(writableYtDlp);
          if (srcStat.mtimeMs > dstStat.mtimeMs + 60_000) {
            fs.copyFileSync(bundledYtDlp, writableYtDlp);
          }
        } catch {}
      }

      if (fs.existsSync(writableYtDlp)) {
        ytDlpBin = writableYtDlp;
      }
    } catch (err) {
      console.warn('[Engine] Could not prepare writable yt-dlp copy:', err.message);
    }
  }

  if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
    ytDlpBin = process.env.YTDLP_PATH;
  } else if (!ytDlpBin && bundledYtDlp) {
    ytDlpBin = bundledYtDlp;
  }

  // Fallback to WinGet if neither userData nor bundled yt-dlp exists
  if (!ytDlpBin && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const wingetLinks = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
    const linkExe = path.join(wingetLinks, 'yt-dlp.exe');
    if (fs.existsSync(linkExe)) {
      ytDlpBin = linkExe;
    } else {
      const wingetPkgs = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
      const root = findFirstDir(wingetPkgs, 'yt-dlp.yt-dlp_');
      if (root) ytDlpBin = findFileRecursive(root, 'yt-dlp.exe', 4);
    }
  }

  ffmpegBinDir = discoverFfmpegDir();
  if (ffmpegBinDir) addToPath(ffmpegBinDir);
  if (ytDlpBin) addToPath(path.dirname(ytDlpBin));

  try {
    const res = spawnSync('aria2c', ['--version'], { stdio: 'ignore', windowsHide: true });
    aria2cAvailable = res.status === 0;
  } catch {
    aria2cAvailable = false;
  }

  return getEngineStatus();
}

function getYtDlpVersion() {
  try {
    const bin = ytDlpBin || 'yt-dlp';
    const res = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (res.status === 0 && res.stdout) {
      return res.stdout.trim();
    }
  } catch {}
  return null;
}

function getEngineStatus() {
  ffmpegBinDir = discoverFfmpegDir();
  return {
    ytDlpAvailable: Boolean(ytDlpBin),
    ytDlpPath: ytDlpBin,
    ytDlpVersion: getYtDlpVersion(),
    ffmpegAvailable: Boolean(ffmpegBinDir),
    ffmpegDir: ffmpegBinDir,
    defaultDownloadDir: DOWNLOAD_DIR,
  };
}

// ── In-App `yt-dlp -U` Engine Updater ─────────────────────────────
function updateYtDlp(onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const bin = ytDlpBin || 'yt-dlp';
    onProgress({ stage: 'ytdlp', message: 'Checking for yt-dlp engine updates...' });

    const proc = spawn(bin, ['-U'], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });

    let output = '';
    proc.stdout.on('data', (d) => {
      const text = d.toString('utf8');
      output += text;
      const line = text.trim().split(/\r?\n/).pop();
      if (line) onProgress({ stage: 'ytdlp', message: line });
    });
    proc.stderr.on('data', (d) => {
      output += d.toString('utf8');
    });

    proc.on('close', (code) => {
      const version = getYtDlpVersion();
      if (code === 0) {
        const upToDate = /is up to date/i.test(output);
        resolve({
          ok: true,
          updated: !upToDate,
          version,
          message: upToDate
            ? `yt-dlp engine is up to date (${version || 'latest'}).`
            : `yt-dlp engine updated to ${version || 'latest'}!`,
        });
      } else {
        reject(new Error(output.trim() || `yt-dlp update failed (exit code ${code})`));
      }
    });

    proc.on('error', (err) => reject(err));
  });
}

// ── In-App One-Click FFmpeg Installer (Windows) ───────────────────
function downloadFileWithProgress(url, destPath, onProgress, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 8) return reject(new Error('Too many redirects downloading FFmpeg.'));
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { headers: { 'User-Agent': 'NexDown/2.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadFileWithProgress(res.headers.location, destPath, onProgress, redirectCount + 1)
          .then(resolve)
          .catch(reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`FFmpeg download failed (HTTP ${res.statusCode})`));
      }

      const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
      let receivedBytes = 0;
      const fileStream = fs.createWriteStream(destPath);

      res.on('data', (chunk) => {
        receivedBytes += chunk.length;
        if (totalBytes > 0) {
          const pct = Math.min(95, Math.round((receivedBytes / totalBytes) * 100));
          const mbDone = (receivedBytes / (1024 * 1024)).toFixed(1);
          const mbTotal = (totalBytes / (1024 * 1024)).toFixed(1);
          onProgress({ stage: 'ffmpeg', percent: pct, message: `Downloading FFmpeg: ${mbDone} / ${mbTotal} MB (${pct}%)` });
        }
      });

      res.pipe(fileStream);
      fileStream.on('finish', () => fileStream.close(() => resolve(destPath)));
      fileStream.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
    });

    req.on('error', reject);
  });
}

async function installFfmpeg(onProgress = () => {}) {
  if (process.platform !== 'win32') {
    throw new Error('Automatic FFmpeg install is supported on Windows. On macOS/Linux install via brew/apt.');
  }
  if (!userBinDir) {
    throw new Error('Engine directory not initialized.');
  }

  const zipUrl = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';
  const tempDir = path.join(os.tmpdir(), `nexdown-ffmpeg-${Date.now()}`);
  const zipPath = path.join(tempDir, 'ffmpeg.zip');

  fs.mkdirSync(tempDir, { recursive: true });

  try {
    onProgress({ stage: 'ffmpeg', percent: 5, message: 'Connecting to FFmpeg builds...' });
    await downloadFileWithProgress(zipUrl, zipPath, onProgress);

    onProgress({ stage: 'ffmpeg', percent: 96, message: 'Extracting ffmpeg.exe & ffprobe.exe...' });
    await new Promise((resolve, reject) => {
      const ps = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${tempDir.replace(/'/g, "''")}' -Force`,
        ],
        { windowsHide: true }
      );
      let stderr = '';
      ps.stderr.on('data', (d) => { stderr += d.toString(); });
      ps.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `Extraction failed (code ${code})`));
      });
      ps.on('error', reject);
    });

    const ffmpegFound  = findFileRecursive(tempDir, 'ffmpeg.exe', 4);
    const ffprobeFound = findFileRecursive(tempDir, 'ffprobe.exe', 4);
    if (!ffmpegFound) {
      throw new Error('ffmpeg.exe not found inside downloaded archive.');
    }

    fs.mkdirSync(userBinDir, { recursive: true });
    fs.copyFileSync(ffmpegFound, path.join(userBinDir, 'ffmpeg.exe'));
    if (ffprobeFound) {
      fs.copyFileSync(ffprobeFound, path.join(userBinDir, 'ffprobe.exe'));
    }

    ffmpegBinDir = userBinDir;
    addToPath(ffmpegBinDir);

    onProgress({ stage: 'ffmpeg', percent: 100, message: 'FFmpeg installed successfully!' });
    return getEngineStatus();
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  }
}

// ── yt-dlp Process Helpers ────────────────────────────────────────
function spawnYtDlp(args) {
  const bin = ytDlpBin || 'yt-dlp';
  return spawn(bin, args, {
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
}

function withFfmpeg(args) {
  return ffmpegBinDir ? ['--ffmpeg-location', ffmpegBinDir, ...args] : args;
}

const CONCURRENT_FRAGMENTS = Number.parseInt(process.env.YTDLP_CONCURRENT_FRAGMENTS || '4', 10);
const CONCURRENT_ARGS = Number.isFinite(CONCURRENT_FRAGMENTS) && CONCURRENT_FRAGMENTS > 1
  ? ['--concurrent-fragments', String(CONCURRENT_FRAGMENTS)]
  : [];

const VALID_COOKIE_BROWSERS = new Set([
  'firefox', 'chrome', 'edge', 'brave', 'opera', 'vivaldi', 'chromium', 'safari',
]);

function buildAuthArgs({ cookiesBrowser = 'none', cookiesFile = '' } = {}) {
  const mode = (cookiesBrowser || 'none').trim().toLowerCase();
  if (mode === 'file') {
    const filePath = (cookiesFile || '').trim();
    if (!filePath) {
      throw new Error('Please select a cookies.txt file under YouTube Auth, or change the auth mode.');
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`Cookies file not found: ${filePath}`);
    }
    return ['--cookies', filePath];
  }
  if (VALID_COOKIE_BROWSERS.has(mode)) {
    return ['--cookies-from-browser', mode];
  }
  return [];
}

function buildProArgs({ embed = false, subtitles = false, sponsorBlock = false } = {}) {
  const args = [];
  if (embed) {
    args.push('--embed-metadata', '--embed-thumbnail');
  }
  if (subtitles) {
    args.push('--write-subs', '--write-auto-subs', '--sub-lang', 'en.*', '--embed-subs');
  }
  if (sponsorBlock) {
    args.push('--sponsorblock-remove', 'sponsor');
  }
  return args;
}

function formatYtDlpError(rawError, { cookiesBrowser = 'none' } = {}) {
  const msg = (rawError || '').trim();
  if (!msg) return '';

  if (/sign in to confirm/i.test(msg)) {
    return 'YouTube requires sign-in verification. Under "YouTube Auth / Cookies", select Firefox (recommended) or a cookies.txt file, then retry.';
  }
  if (/could not copy .* cookie database|dpapi|app-bound|failed to decrypt/i.test(msg)) {
    return `Could not read cookies from ${cookiesBrowser || 'browser'} (Windows Chrome/Edge blocks external cookie access). Select "Firefox" or "cookies.txt File" under YouTube Auth instead.`;
  }
  if (/could not find .* cookies database/i.test(msg)) {
    return `No ${cookiesBrowser || 'browser'} profile/cookies found on this PC. Make sure you are signed into YouTube in that browser, or use a cookies.txt file.`;
  }
  if (/ffmpeg.*not found|ffprobe.*not found|postprocessing/i.test(msg) && !ffmpegBinDir) {
    return 'FFmpeg is required to merge HD video/audio or convert to MP3. Click "Install FFmpeg" in the top bar and retry.';
  }
  return msg;
}

function speedToMBps(value, unit) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  const u = unit.toLowerCase();
  if (u === 'b')   return num / 1_000_000;
  if (u === 'kb')  return (num * 1000) / 1_000_000;
  if (u === 'kib') return (num * 1024) / 1_000_000;
  if (u === 'mb')  return num;
  if (u === 'mib') return (num * 1024 * 1024) / 1_000_000;
  if (u === 'gb')  return (num * 1_000_000_000) / 1_000_000;
  if (u === 'gib') return (num * 1024 * 1024 * 1024) / 1_000_000;
  return null;
}

function parseProgressLine(line) {
  // Example: [download]  45.3% of ~120.50MiB at  8.24MiB/s ETA 00:09
  const pctMatch = line.match(/\[download\]\s+([\d.]+)%/);
  if (!pctMatch) return null;

  const percent = Math.min(100, Math.round(parseFloat(pctMatch[1])));
  const sizeMatch = line.match(/\bof\s+(~?[\d.]+\s*[KMG]?i?B)/i);
  const speedMatch = line.match(/\bat\s+([\d.]+)\s*([KMG]?i?B)\/s/i);
  const etaMatch = line.match(/\bETA\s+([\d:]+)/i);

  let speed = null;
  if (speedMatch) {
    const mbps = speedToMBps(speedMatch[1], speedMatch[2]);
    if (Number.isFinite(mbps)) speed = Math.round(mbps * 100) / 100;
  }

  return {
    percent,
    totalSize: sizeMatch ? sizeMatch[1].replace(/\s+/g, '') : null,
    speed,
    eta: etaMatch ? etaMatch[1] : null,
  };
}

function splitLines(chunk) {
  return chunk.toString('utf8').split(/\r?\n/);
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function buildFormatArg(format, quality, audioBitrate = '320') {
  if (format === 'mp3') {
    const bitrate = ['320', '192', '128'].includes(String(audioBitrate)) ? `${audioBitrate}K` : '0';
    return ['--extract-audio', '--audio-format', 'mp3', '--audio-quality', bitrate];
  }

  const qualityMap = {
    best: 'bestvideo+bestaudio/best',
    2160: 'bestvideo[height<=2160]+bestaudio/best[height<=2160]',
    1440: 'bestvideo[height<=1440]+bestaudio/best[height<=1440]',
    1080: 'bestvideo[height<=1080]+bestaudio/best[height<=1080]',
    720:  'bestvideo[height<=720]+bestaudio/best[height<=720]',
    480:  'bestvideo[height<=480]+bestaudio/best[height<=480]',
    360:  'bestvideo[height<=360]+bestaudio/best[height<=360]',
  };

  const fmt = qualityMap[quality] || qualityMap.best;
  const ext = format === 'webm' ? 'webm' : format === 'mkv' ? 'mkv' : 'mp4';

  return ['--format', fmt, '--merge-output-format', ext];
}

// ── Media / Video / Playlist Preview ──────────────────────────────
function fetchMediaInfo(url, { cookiesBrowser = 'none', cookiesFile = '' } = {}) {
  return new Promise((resolve, reject) => {
    let authArgs = [];
    try {
      authArgs = buildAuthArgs({ cookiesBrowser, cookiesFile });
    } catch (err) {
      return reject(err);
    }

    const isLikelyPlaylist = /[?&]list=[A-Za-z0-9_-]+|\/playlist\//i.test(url) && !/[?&]v=/i.test(url);
    const args = withFfmpeg([
      ...(isLikelyPlaylist ? ['--flat-playlist'] : ['--no-playlist']),
      ...authArgs,
      '--no-warnings',
      '--no-download',
      '-J',
      url,
    ]);

    const proc = spawnYtDlp(args);
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill(); } catch {}
        reject(new Error('Preview timed out. You can still click Download directly.'));
      }
    }, 25000);

    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;

      if (code !== 0) {
        const cleanErr = formatYtDlpError(stderr.trim(), { cookiesBrowser });
        return reject(new Error(cleanErr || 'Failed to fetch media info'));
      }

      try {
        const data = JSON.parse(stdout);
        if (data._type === 'playlist' || Array.isArray(data.entries)) {
          const entries = data.entries || [];
          const firstThumb = data.thumbnails?.[data.thumbnails.length - 1]?.url
            || entries[0]?.thumbnails?.[0]?.url
            || null;
          return resolve({
            isPlaylist: true,
            title: data.title || data.playlist_title || 'Playlist',
            uploader: data.uploader || data.channel || '',
            count: entries.length || data.playlist_count || 0,
            thumbnail: firstThumb,
            url,
          });
        }

        // Compute best audio size + per-resolution approximate size
        const formats = Array.isArray(data.formats) ? data.formats : [];
        let bestAudioBytes = 0;
        for (const f of formats) {
          if (f.vcodec === 'none' && f.acodec && f.acodec !== 'none') {
            const sz = f.filesize || f.filesize_approx || 0;
            if (sz > bestAudioBytes) bestAudioBytes = sz;
          }
        }

        const standardHeights = [2160, 1440, 1080, 720, 480, 360];
        const qualitySizes = {};
        for (const h of standardHeights) {
          const matching = formats.filter((f) => f.height && f.height <= h && f.height > (h === 360 ? 0 : h - 360) && f.vcodec && f.vcodec !== 'none');
          if (matching.length > 0) {
            // Pick highest bitrate/size representative
            matching.sort((a, b) => (b.height - a.height) || ((b.tbr || 0) - (a.tbr || 0)));
            const top = matching[0];
            const vBytes = top.filesize || top.filesize_approx || (top.tbr && data.duration ? (top.tbr * 1000 / 8) * data.duration : 0);
            const hasAudio = top.acodec && top.acodec !== 'none';
            const totalBytes = vBytes > 0 ? (vBytes + (hasAudio ? 0 : bestAudioBytes)) : 0;
            qualitySizes[h] = totalBytes > 0 ? Math.max(1, Math.round(totalBytes / (1024 * 1024))) : null;
          }
        }

        const availableHeights = standardHeights.filter((h) => Object.prototype.hasOwnProperty.call(qualitySizes, h));

        resolve({
          isPlaylist: false,
          id: data.id,
          title: data.title || 'Untitled Video',
          uploader: data.uploader || data.channel || '',
          duration: data.duration || 0,
          durationString: data.duration_string || formatDuration(data.duration),
          thumbnail: data.thumbnail || data.thumbnails?.[data.thumbnails.length - 1]?.url || null,
          availableHeights,
          qualitySizes,
          url,
        });
      } catch {
        reject(new Error('Failed to parse media info from yt-dlp'));
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err.code === 'ENOENT' ? new Error('yt-dlp not found.') : err);
    });
  });
}

function getPlaylistInfo(url, auth = {}) {
  return new Promise((resolve, reject) => {
    let authArgs = [];
    try {
      authArgs = buildAuthArgs(auth);
    } catch (err) {
      return reject(err);
    }

    const args = withFfmpeg([
      '--flat-playlist',
      ...authArgs,
      '--no-warnings',
      '--no-download',
      '-J',
      url,
    ]);

    const proc = spawnYtDlp(args);
    let stdout = '';
    let stderr = '';
    let settled = false;

    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (code !== 0) {
        const cleanErr = formatYtDlpError(stderr.trim(), auth);
        return reject(new Error(cleanErr || 'yt-dlp failed to fetch playlist info'));
      }
      try {
        const data  = JSON.parse(stdout);
        const title = data.title || data.playlist_title || 'Playlist';
        const count = data.entries ? data.entries.length : (data.playlist_count || 0);
        resolve({ title, count });
      } catch {
        reject(new Error('Failed to parse playlist info from yt-dlp'));
      }
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err.code === 'ENOENT' ? new Error('yt-dlp not found.') : err);
    });
  });
}

// ── Download Single Video ─────────────────────────────────────────
function downloadVideo({
  id,
  url,
  format = 'mp4',
  quality = 'best',
  audioBitrate = '320',
  embed = false,
  subtitles = false,
  sponsorBlock = false,
  downloadPath = null,
  cookiesBrowser = 'none',
  cookiesFile = '',
}, onProgress) {
  return new Promise((resolve, reject) => {
    let authArgs = [];
    try {
      authArgs = buildAuthArgs({ cookiesBrowser, cookiesFile });
    } catch (err) {
      return reject(err);
    }

    const formatArgs = buildFormatArg(format, quality, audioBitrate);
    const proArgs    = buildProArgs({ embed, subtitles, sponsorBlock });
    const targetDir  = downloadPath && downloadPath.trim() ? downloadPath.trim() : DOWNLOAD_DIR;
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const aria2Args = aria2cAvailable
      ? ['--downloader', 'aria2c', '--downloader-args', 'aria2c:-x8 -s8 -k1M']
      : [];

    const args = withFfmpeg([
      ...formatArgs,
      ...proArgs,
      ...authArgs,
      ...CONCURRENT_ARGS,
      ...aria2Args,
      '--no-playlist',
      '--continue',
      '--retries', '10',
      '--fragment-retries', '10',
      '--no-cache-dir',
      '--no-warnings',
      '--newline',
      '--print', 'after_move:NEXDOWN_FILE:%(filepath)s',
      '-o', path.join(targetDir, '%(title)s.%(ext)s'),
      url,
    ]);

    console.log(`[Job ${id}] Starting yt-dlp`);
    const proc = spawnYtDlp(args);
    activeJobs.set(id, proc);

    let progressVal = 0;
    let lastSpeed   = null;
    let lastEta     = null;
    let totalSize   = null;
    let lastError   = '';
    let finalFile   = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;

      if (trimmed.startsWith('NEXDOWN_FILE:')) {
        finalFile = trimmed.slice('NEXDOWN_FILE:'.length).trim();
        return true;
      }

      const mergeMatch = trimmed.match(/\[Merger\] Merging formats into "(.+)"/);
      if (mergeMatch) {
        finalFile = mergeMatch[1];
        onProgress({ status: 'downloading', phase: 'Merging', progress: 99, speed: null, eta: null });
        return true;
      }

      const extractMatch = trimmed.match(/\[ExtractAudio\] Destination:\s*(.+)/);
      if (extractMatch) {
        finalFile = extractMatch[1].trim();
        onProgress({ status: 'downloading', phase: 'Converting', progress: 99, speed: null, eta: null });
        return true;
      }

      const destMatch = trimmed.match(/\[download\] Destination:\s*(.+)/);
      if (destMatch && !finalFile) {
        finalFile = destMatch[1].trim();
      }

      const alreadyMatch = trimmed.match(/\[download\] (.+) has already been downloaded/);
      if (alreadyMatch) {
        finalFile = alreadyMatch[1].trim();
        progressVal = 100;
        onProgress({ status: 'downloading', phase: 'Already downloaded', progress: 100, filePath: finalFile });
        return true;
      }

      const errMatch = trimmed.match(/ERROR:\s*(?:\[[^\]]+\])?\s*(.*)/i);
      if (errMatch && errMatch[1]) {
        lastError = errMatch[1].trim();
        return true;
      }

      const prog = parseProgressLine(trimmed);
      if (prog) {
        progressVal = prog.percent;
        if (prog.speed !== null) lastSpeed = prog.speed;
        if (prog.eta) lastEta = prog.eta;
        if (prog.totalSize) totalSize = prog.totalSize;
        onProgress({
          status: 'downloading',
          phase: 'Downloading',
          progress: progressVal,
          speed: lastSpeed,
          eta: lastEta,
          totalSize,
        });
        return true;
      }

      return false;
    };

    proc.stdout.on('data', (data) => {
      for (const line of splitLines(data)) handleLine(line);
    });

    proc.stderr.on('data', (data) => {
      for (const line of splitLines(data)) {
        const handled = handleLine(line);
        if (!handled && line.trim()) {
          console.error(`[Job ${id}] stderr:`, line.trim());
        }
      }
    });

    proc.on('close', (code) => {
      activeJobs.delete(id);
      if (code === 0 || (code === 1 && progressVal >= 99 && finalFile)) {
        onProgress({
          status: 'done',
          phase: 'Completed',
          progress: 100,
          speed: null,
          eta: null,
          filePath: finalFile,
          downloadDir: targetDir,
        });
        resolve({ filePath: finalFile, downloadDir: targetDir });
      } else {
        const cleanErr = formatYtDlpError(lastError, { cookiesBrowser });
        reject(new Error(cleanErr || `Download failed (exit code ${code})`));
      }
    });

    proc.on('error', (err) => {
      activeJobs.delete(id);
      reject(err.code === 'ENOENT' ? new Error('yt-dlp not found.') : err);
    });
  });
}

// ── Download Full Playlist ────────────────────────────────────────
function downloadPlaylist({
  id,
  url,
  format = 'mp4',
  quality = 'best',
  audioBitrate = '320',
  embed = false,
  subtitles = false,
  sponsorBlock = false,
  playlistItems = null,
  downloadPath = null,
  cookiesBrowser = 'none',
  cookiesFile = '',
}, onProgress) {
  return new Promise((resolve, reject) => {
    let authArgs = [];
    try {
      authArgs = buildAuthArgs({ cookiesBrowser, cookiesFile });
    } catch (err) {
      return reject(err);
    }

    const formatArgs       = buildFormatArg(format, quality, audioBitrate);
    const proArgs          = buildProArgs({ embed, subtitles, sponsorBlock });
    const playlistItemsArg = playlistItems ? ['--playlist-items', playlistItems] : [];
    const targetDir        = downloadPath && downloadPath.trim() ? downloadPath.trim() : DOWNLOAD_DIR;
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const outputTemplate = path.join(
      targetDir,
      '%(playlist_title)s',
      '%(playlist_index)02d - %(title)s.%(ext)s'
    );

    const args = withFfmpeg([
      ...formatArgs,
      ...proArgs,
      ...authArgs,
      ...CONCURRENT_ARGS,
      '--continue',
      '--retries', '10',
      '--fragment-retries', '10',
      '--no-cache-dir',
      ...playlistItemsArg,
      '--yes-playlist',
      '--ignore-errors',
      '--no-warnings',
      '--newline',
      '--print', 'after_move:NEXDOWN_FILE:%(filepath)s',
      '-o', outputTemplate,
      url,
    ]);

    console.log(`[Playlist Job ${id}] Starting yt-dlp`);
    const proc = spawnYtDlp(args);
    activeJobs.set(id, proc);

    let totalVideos    = 0;
    let currentIndex   = 0;
    let completedCount = 0;
    let lastSpeed      = null;
    let lastEta        = null;
    let lastVideoPct   = 0;
    let lastError      = '';
    let playlistFolder = targetDir;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;

      if (trimmed.startsWith('NEXDOWN_FILE:')) {
        const fp = trimmed.slice('NEXDOWN_FILE:'.length).trim();
        if (fp) playlistFolder = path.dirname(fp);
        return true;
      }

      const errMatch = trimmed.match(/ERROR:\s*(?:\[[^\]]+\])?\s*(.*)/i);
      if (errMatch && errMatch[1]) {
        lastError = errMatch[1].trim();
        return true;
      }

      const videoMatch = trimmed.match(/Downloading (?:video|item)\s+(\d+)\s+of\s+(\d+)/i);
      if (videoMatch) {
        currentIndex   = parseInt(videoMatch[1], 10);
        totalVideos    = parseInt(videoMatch[2], 10);
        completedCount = Math.max(currentIndex - 1, completedCount);
        lastVideoPct   = 0;

        const overall = totalVideos > 0 ? Math.round((completedCount / totalVideos) * 100) : 0;
        onProgress({
          status: 'downloading',
          phase: `Item ${currentIndex}/${totalVideos}`,
          progress: Math.min(overall, 99),
          downloaded: completedCount,
          total: totalVideos,
          speed: lastSpeed,
          eta: lastEta,
        });
        return true;
      }

      const prog = parseProgressLine(trimmed);
      if (prog) {
        lastVideoPct = prog.percent;
        if (prog.speed !== null) lastSpeed = prog.speed;
        if (prog.eta) lastEta = prog.eta;

        if (totalVideos > 0) {
          const overall = Math.round(((completedCount + lastVideoPct / 100) / totalVideos) * 100);
          onProgress({
            status: 'downloading',
            phase: `Item ${currentIndex || 1}/${totalVideos}`,
            progress: Math.min(overall, 99),
            downloaded: completedCount,
            total: totalVideos,
            speed: lastSpeed,
            eta: lastEta,
          });
        }
        return true;
      }

      return false;
    };

    proc.stdout.on('data', (data) => {
      for (const line of splitLines(data)) handleLine(line);
    });

    proc.stderr.on('data', (data) => {
      for (const line of splitLines(data)) {
        const handled = handleLine(line);
        if (!handled && line.trim()) {
          console.error(`[Playlist Job ${id}] stderr:`, line.trim());
        }
      }
    });

    proc.on('close', (code) => {
      activeJobs.delete(id);
      if (code === 0 || (code === 1 && completedCount > 0)) {
        const finalTotal = totalVideos || completedCount;
        onProgress({
          status: 'done',
          phase: 'Completed',
          progress: 100,
          downloaded: finalTotal,
          total: finalTotal,
          speed: null,
          eta: null,
          filePath: playlistFolder,
          downloadDir: playlistFolder,
        });
        resolve({ filePath: playlistFolder, downloadDir: playlistFolder });
      } else {
        const cleanErr = formatYtDlpError(lastError, { cookiesBrowser });
        reject(new Error(cleanErr || `Playlist download failed (exit code ${code})`));
      }
    });

    proc.on('error', (err) => {
      activeJobs.delete(id);
      reject(err.code === 'ENOENT' ? new Error('yt-dlp not found.') : err);
    });
  });
}

function cancelDownload(id) {
  const proc = activeJobs.get(id);
  if (!proc) return false;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {}
  activeJobs.delete(id);
  return true;
}

function cancelAllDownloads() {
  for (const id of Array.from(activeJobs.keys())) {
    cancelDownload(id);
  }
}

function hasActiveDownloads() {
  return activeJobs.size > 0;
}

module.exports = {
  DOWNLOAD_DIR,
  initEngine,
  getEngineStatus,
  updateYtDlp,
  installFfmpeg,
  fetchMediaInfo,
  getPlaylistInfo,
  downloadVideo,
  downloadPlaylist,
  cancelDownload,
  cancelAllDownloads,
  hasActiveDownloads,
};
