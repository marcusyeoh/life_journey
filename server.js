const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { URL } = require('url');
const r2 = require('./r2-storage');

const PORT = Number(process.env.PORT) || 8082;
const SERVER_STARTED_AT = new Date().toISOString();

// Robust crash protection process listeners
process.on('uncaughtException', (err) => {
  console.error('🔥 Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('🔥 Unhandled Rejection at:', promise, 'reason:', reason);
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
};

// Zero-dependency .env parser
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach(line => {
      // Ignore comments and empty lines
      if (!line || line.trim().startsWith('#')) return;
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (match) {
        const key = match[1];
        let value = match[2] || '';
        // Strip quotes if present
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        } else if (value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        }
        process.env[key] = value.trim();
      }
    });
    console.log("🔒 Loaded environment credentials from .env file successfully.");
  }
} catch (err) {
  console.warn("⚠️ Failed to read .env file:", err.message);
}

const MAX_BODY_BYTES = 20 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const extractRateLimits = new Map();

const ALLOWED_STATIC_FILES = new Set([
  '/index.html',
  '/history.html',
  '/analytics.html',
  '/admin/index.html',
  '/app.js',
  '/history.js',
  '/analytics.js',
  '/analytics-dupr.js',
  '/analytics-compress.js',
  '/analytics-court-detect.js',
  '/index.css',
  '/analytics.css',
  '/market_insights.html',
  '/market_insights.css',
  '/market_insights.js',
  '/market_insights_data.json',
  '/pass/index.html',
  '/pass/styles.css',
  '/pass/tokens.css',
  '/pass/content.js',
  '/pass/app.js',
  '/pass/assets/hero-court-loop.mp4',
  '/pass/assets/hero-court-poster.jpg',
  '/pass/assets/passport-object.jpg',
  '/pass/assets/club-rally.jpg',
  '/pass/assets/klcc-infinity-stay.jpg'
]);
const ALLOWED_ROOT_MEDIA_RE = /^\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf)$/i;
const ROOT_DIR = path.resolve(__dirname);

const ANALYTICS_DATA_DIR = path.join(ROOT_DIR, 'analytics_data');
const ANALYTICS_JOBS_DIR = path.join(ANALYTICS_DATA_DIR, 'jobs');
const ANALYTICS_UPLOADS_DIR = path.join(ANALYTICS_DATA_DIR, 'uploads');
const ANALYTICS_INDEX_PATH = path.join(ANALYTICS_DATA_DIR, 'jobs.json');
const ANALYTICS_MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const ANALYTICS_MAX_RAW_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB raw for server fallback
const ANALYTICS_CHUNK_BYTES = 12 * 1024 * 1024;
const ANALYTICS_MAX_CHUNK_BYTES = 20 * 1024 * 1024;
const ANALYTICS_MAX_DURATION_FULL_SEC = 915;
const ANALYTICS_MAX_DURATION_DUPR_SEC = 1210;
const ANALYTICS_MAX_QUEUE_DEPTH = 10;
const ANALYTICS_JOB_MAX_TIMEOUT_MS = 45 * 60 * 1000;
const ANALYTICS_JOB_STALL_TIMEOUT_MS = 4 * 60 * 1000;
const ANALYTICS_JOB_TRANSCODE_STALL_MS = 8 * 60 * 1000;
const ANALYTICS_RETENTION_MS = 0; // Kept indefinitely until manually deleted
const ANALYTICS_MAX_KEPT_FINISHED = 100;
const ANALYTICS_SYNC_EXTRA_FILES = ['summary.json', 'detections_cache.json', 'dupr_pass1.json'];
const ANALYTICS_UPLOAD_WINDOW_MS = 15 * 60 * 1000;
const ANALYTICS_UPLOAD_MAX_REQUESTS = 10;
const ANALYTICS_JOB_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;
const ANALYTICS_UPLOAD_ID_RE = /^upl_[a-zA-Z0-9_-]{8,48}$/;
const ANALYTICS_ALLOWED_EXTS = new Set(['.mp4', '.mov', '.webm']);
const ANALYTICS_PRESETS = new Set(['balanced', 'fast', 'full']);
const ANALYTICS_MODES = new Set(['full', 'dupr_only']);
const DUPR_MAX_CONCURRENT = 2;
const DUPR_ACTIVE_STATES = new Set(['ingesting', 'segmenting', 'evaluating', 'scoring']);
const DUPR_MAX_BODY_BYTES = 8 * 1024 * 1024;
const ANALYTICS_FILTER_KEYS = [
  'player_heatmap',
  'ball_heatmap',
  'kitchen_detection',
  'court_zone',
  'bounce_detection',
  'player_tracking',
  'highlight_reel',
  'keep_audio'
];
const ANALYTICS_ALLOWED_ASSETS = {
  'player_heatmap.png': 'image/png',
  'ball_heatmap.png': 'image/png',
  'kitchen_zones.png': 'image/png',
  'bounce_map.png': 'image/png',
  'player_scatter.png': 'image/png',
  'telemetry.json': 'application/json; charset=utf-8',
  'dupr_report.json': 'application/json; charset=utf-8',
  'thumbnail.jpg': 'image/jpeg',
  'reference_frame.jpg': 'image/jpeg',
  'reference_frame_2.jpg': 'image/jpeg',
  'reference_frame_3.jpg': 'image/jpeg'
};

const uploadRateLimits = new Map();
const duprRateLimits = new Map();
const analyticsJobs = new Map();
const analyticsQueue = [];
const activeDuprJobs = new Map();
const activeOptimizeJobs = new Map();
const activeChunkUploads = new Map();
const r2SyncLocks = new Map();
const remoteWorkers = new Map();
const WORKER_ONLINE_TTL_MS = 45 * 1000;
const REMOTE_LEASE_TIMEOUT_MS = 90 * 1000;
const REMOTE_MAX_ATTEMPTS = 3;
const REMOTE_PUT_ASSET_NAMES = [
  'Main_overlay.mp4',
  'Highlights.mp4',
  'input.mp4',
  'summary.json',
  'telemetry.json',
  'detections_cache.json',
  'thumbnail.jpg',
  'reference_frame.jpg',
  'reference_frame_2.jpg',
  'reference_frame_3.jpg',
  'player_heatmap.png',
  'ball_heatmap.png',
  'kitchen_zones.png',
  'bounce_map.png',
  'player_scatter.png'
];
let cachedFfmpegBin = null;
let activeAnalyticsJob = null;
let duprRunnerPromise = null;
let r2IndexSyncTimer = null;
let r2IndexSyncInFlight = Promise.resolve();
let r2HydrationPromise = null;

function getAnalyticsExecutionMode() {
  const mode = String(process.env.ANALYTICS_EXECUTION_MODE || 'local').trim().toLowerCase();
  const hasSecret = Boolean((process.env.ANALYTICS_WORKER_SECRET || '').trim());
  return mode === 'remote' && hasSecret && r2.isEnabled() ? 'remote' : 'local';
}

function isRemoteWorkerMode() {
  return getAnalyticsExecutionMode() === 'remote';
}

function verifyWorkerAuth(req) {
  const expected = String(process.env.ANALYTICS_WORKER_SECRET || '').trim();
  if (!expected) return false;
  let token = '';
  const authHeader = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(authHeader)) {
    token = authHeader.replace(/^Bearer\s+/i, '').trim();
  } else if (req.headers['x-worker-secret']) {
    token = String(req.headers['x-worker-secret']).trim();
  }
  if (!token) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(token, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getRemoteWorkerSummary() {
  const now = Date.now();
  let best = null;
  for (const w of remoteWorkers.values()) {
    if (!best || (w.lastSeenMs || 0) > (best.lastSeenMs || 0)) {
      best = w;
    }
  }
  if (!best) {
    return {
      online: false,
      workerName: null,
      lastSeenAt: null,
      activeJobId: null,
    };
  }
  const online = now - (best.lastSeenMs || 0) <= WORKER_ONLINE_TTL_MS;
  return {
    online,
    workerName: best.name || 'Windows Worker',
    lastSeenAt: best.lastSeenAt || null,
    activeJobId: online ? (best.activeJobId || null) : null,
  };
}

function loadDuprRunner() {
  if (!duprRunnerPromise) {
    duprRunnerPromise = import('./dupr_engine/gemini-runner.mjs').catch((err) => {
      duprRunnerPromise = null;
      throw err;
    });
  }
  return duprRunnerPromise;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  return (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(rateMap, req, windowMs, maxRequests) {
  const now = Date.now();
  if (rateMap.size > 1000) {
    for (const [ip, entry] of rateMap.entries()) {
      if (now > entry.resetAt) rateMap.delete(ip);
    }
  }
  const clientIp = getClientIp(req);
  const entry = rateMap.get(clientIp);
  if (!entry || now > entry.resetAt) {
    rateMap.set(clientIp, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > maxRequests;
}

function isRateLimited(req) {
  return checkRateLimit(extractRateLimits, req, RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS);
}

function sendJson(res, statusCode, payload, extraHeaders = {}, onFlushed = null) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(payload), onFlushed || undefined);
}

function resolveAnalyticsPython() {
  if (process.env.ANALYTICS_PYTHON) {
    return process.env.ANALYTICS_PYTHON;
  }
  const winVenv = path.join(ROOT_DIR, '.venv_analytics', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) {
    return winVenv;
  }
  const venvPython = path.join(ROOT_DIR, '.venv_analytics', 'bin', 'python3');
  if (fs.existsSync(venvPython)) {
    return venvPython;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function ensureAnalyticsDirs() {
  fs.mkdirSync(ANALYTICS_JOBS_DIR, { recursive: true });
}

function buildSerializedAnalyticsIndex() {
  const list = Array.from(analyticsJobs.values()).sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
  return JSON.stringify({ jobs: list }, null, 2);
}

function scheduleR2IndexSync() {
  if (!r2.isEnabled()) return;
  if (r2IndexSyncTimer) clearTimeout(r2IndexSyncTimer);
  r2IndexSyncTimer = setTimeout(() => {
    r2IndexSyncTimer = null;
    const payload = buildSerializedAnalyticsIndex();
    r2IndexSyncInFlight = r2IndexSyncInFlight
      .then(() => r2.putBuffer(r2.objectKey('jobs.json'), payload, 'application/json; charset=utf-8'))
      .catch((err) => {
        console.warn('R2 jobs.json sync failed:', err.message);
      });
  }, 250);
  if (typeof r2IndexSyncTimer.unref === 'function') {
    r2IndexSyncTimer.unref();
  }
}

function normalizeLoadedJobRecord(job) {
  if (!job || typeof job.id !== 'string' || !ANALYTICS_JOB_ID_RE.test(job.id)) return null;
  let dirty = false;
  if (!job.analysisMode) {
    job.analysisMode = 'full';
    dirty = true;
  }
  if (!job.duprStatus) {
    job.duprStatus = 'idle';
    dirty = true;
  }
  if (DUPR_ACTIVE_STATES.has(job.duprStatus)) {
    job.duprStatus = 'failed';
    job.duprStageLabel = 'Rating failed';
    job.duprError = job.duprError || 'Server restarted before AI DUPR rating completed.';
    dirty = true;
  }
  if (
    job.status === 'queued' ||
    job.status === 'processing' ||
    job.status === 'uploading' ||
    job.status === 'uploaded'
  ) {
    if (
      isRemoteWorkerMode() &&
      job.r2InputFile &&
      (job.status === 'queued' || job.status === 'processing')
    ) {
      const wasActive = job.status !== 'queued' || job.workerId || job.claimedAt;
      job.status = 'queued';
      job.stage = 'queued';
      job.percent = 0;
      job.etaSec = null;
      job.workerId = null;
      job.claimedAt = null;
      job.lastHeartbeatAt = null;
      if (wasActive) dirty = true;
      return { job, dirty };
    }
    job.status = 'failed';
    job.stage = 'failed';
    job.error =
      job.error ||
      (job.analysisMode === 'dupr_only'
        ? 'Server restarted before AI DUPR rating completed.'
        : 'Server restarted before analysis completed.');
    job.completedAt = job.completedAt || new Date().toISOString();
    if (job.analysisMode !== 'dupr_only') {
      cleanupRawInput(path.join(ANALYTICS_JOBS_DIR, job.id));
    }
    dirty = true;
  }
  return { job, dirty };
}

function requeuePendingRemoteJobs() {
  if (!isRemoteWorkerMode()) return;
  const queuedSet = new Set(analyticsQueue);
  const pending = Array.from(analyticsJobs.values())
    .filter((j) => j.status === 'queued' && j.r2InputFile && !queuedSet.has(j.id))
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  for (const job of pending) {
    analyticsQueue.push(job.id);
    queuedSet.add(job.id);
  }
}

function saveAnalyticsIndex({ syncR2 = true } = {}) {
  try {
    ensureAnalyticsDirs();
    const tmpPath = `${ANALYTICS_INDEX_PATH}.tmp`;
    fs.writeFileSync(tmpPath, buildSerializedAnalyticsIndex(), 'utf8');
    fs.renameSync(tmpPath, ANALYTICS_INDEX_PATH);
    if (syncR2) {
      scheduleR2IndexSync();
    }
  } catch (err) {
    console.error('Failed to save analytics jobs index:', err.message);
  }
}

function cleanupRawInput(jobDir) {
  try {
    if (!fs.existsSync(jobDir)) return;
    for (const entry of fs.readdirSync(jobDir)) {
      if (/^input\./i.test(entry)) {
        fs.unlinkSync(path.join(jobDir, entry));
      }
    }
  } catch (err) {
    console.warn(`Failed to remove raw input in ${jobDir}:`, err.message);
  }
}

function removeJobDir(jobId) {
  if (!ANALYTICS_JOB_ID_RE.test(jobId)) return;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  try {
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`Failed to delete job dir ${jobDir}:`, err.message);
  }
}

function pruneAnalyticsJobs() {
  const now = Date.now();
  const activeIds = new Set(analyticsQueue);
  if (activeAnalyticsJob) {
    activeIds.add(activeAnalyticsJob.jobId);
  }

  const finished = [];
  for (const job of analyticsJobs.values()) {
    if (
      activeIds.has(job.id) ||
      activeDuprJobs.has(job.id) ||
      activeOptimizeJobs.has(job.id) ||
      DUPR_ACTIVE_STATES.has(job.duprStatus) ||
      job.status === 'queued' ||
      job.status === 'processing'
    ) {
      continue;
    }
    finished.push(job);
  }

  finished.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

  let keptCount = 0;
  let changed = false;
  for (const job of finished) {
    const createdMs = Date.parse(job.createdAt) || 0;
    const isExpired = ANALYTICS_RETENTION_MS > 0 && now - createdMs > ANALYTICS_RETENTION_MS;
    if (isExpired || keptCount >= ANALYTICS_MAX_KEPT_FINISHED) {
      analyticsJobs.delete(job.id);
      removeJobDir(job.id);
      if (r2.isEnabled()) {
        r2.deletePrefix(`${r2.objectKey(job.id)}/`).catch((err) => {
          console.warn(`R2 prune deletePrefix(${job.id}) failed:`, err.message);
        });
      }
      changed = true;
    } else {
      keptCount += 1;
    }
  }

  if (changed) {
    saveAnalyticsIndex();
  }
}

async function syncJobArtifactsToR2(job, { purgeLocal = true } = {}) {
  if (!r2.isEnabled() || !job || !ANALYTICS_JOB_ID_RE.test(job.id)) {
    return false;
  }
  const jobId = job.id;
  if (r2SyncLocks.has(jobId)) {
    return r2SyncLocks.get(jobId);
  }

  const run = (async () => {
    const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
    if (!fs.existsSync(jobDir)) return false;

    const entries = fs.readdirSync(jobDir);
    const uploadQueue = [];

    // 1. Video file (composite overlay takes precedence over raw input)
    const compositeName = 'Main_overlay.mp4';
    const rawInputPath = findJobInputPath(jobDir, job.ext);
    const rawInputName = rawInputPath ? path.basename(rawInputPath) : null;

    if (entries.includes(compositeName)) {
      uploadQueue.push({
        name: compositeName,
        filePath: path.join(jobDir, compositeName),
        contentType: 'video/mp4',
        isVideo: true,
      });
    } else if (rawInputName) {
      const ext = path.extname(rawInputName).toLowerCase();
      uploadQueue.push({
        name: rawInputName,
        filePath: rawInputPath,
        contentType: MIME_TYPES[ext] || 'video/mp4',
        isVideo: true,
      });
    }

    // 1b. Optional highlight reel video (never replaces job.r2VideoFile)
    const highlightsName = 'Highlights.mp4';
    if (entries.includes(highlightsName)) {
      uploadQueue.push({
        name: highlightsName,
        filePath: path.join(jobDir, highlightsName),
        contentType: 'video/mp4',
        isVideo: false,
      });
    }

    // 2. Dashboard assets & metadata/cache files
    for (const assetName of Object.keys(ANALYTICS_ALLOWED_ASSETS)) {
      if (entries.includes(assetName)) {
        uploadQueue.push({
          name: assetName,
          filePath: path.join(jobDir, assetName),
          contentType: ANALYTICS_ALLOWED_ASSETS[assetName],
          isVideo: false,
        });
      }
    }
    for (const extraName of ANALYTICS_SYNC_EXTRA_FILES) {
      if (entries.includes(extraName)) {
        uploadQueue.push({
          name: extraName,
          filePath: path.join(jobDir, extraName),
          contentType: 'application/json; charset=utf-8',
          isVideo: false,
        });
      }
    }

    if (uploadQueue.length === 0) return false;

    const uploadedNames = [];
    let syncedVideoName = job.r2VideoFile || null;

    for (const item of uploadQueue) {
      const key = r2.objectKey(jobId, item.name);
      await r2.putFile(key, item.filePath, item.contentType);
      uploadedNames.push(item.name);
      if (item.isVideo) {
        syncedVideoName = item.name;
      }
    }

    // Clean up obsolete raw input in R2 if composite Main_overlay.mp4 is now uploaded
    if (
      syncedVideoName === compositeName &&
      Array.isArray(job.r2Files)
    ) {
      for (const oldName of job.r2Files) {
        if (/^input\./i.test(oldName)) {
          r2.deleteObject(r2.objectKey(jobId, oldName)).catch(() => {});
        }
      }
    }

    const mergedFiles = new Set([
      ...(Array.isArray(job.r2Files) ? job.r2Files.filter((n) => !(syncedVideoName === compositeName && /^input\./i.test(n))) : []),
      ...uploadedNames,
    ]);
    job.r2Synced = true;
    job.r2VideoFile = syncedVideoName;
    job.r2Files = Array.from(mergedFiles).sort();
    saveAnalyticsIndex();

    if (
      purgeLocal &&
      (!activeAnalyticsJob || activeAnalyticsJob.jobId !== jobId) &&
      !activeDuprJobs.has(jobId) &&
      !DUPR_ACTIVE_STATES.has(job.duprStatus)
    ) {
      removeJobDir(jobId);
    }
    return true;
  })()
    .catch((err) => {
      console.warn(`R2 job sync (${jobId}) failed:`, err.message);
      return false;
    })
    .finally(() => {
      r2SyncLocks.delete(jobId);
    });

  r2SyncLocks.set(jobId, run);
  return run;
}

async function ensureJobFileLocal(job, filename) {
  if (!job || !filename) return null;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, job.id);
  const localPath = path.join(jobDir, filename);
  if (fs.existsSync(localPath)) return localPath;
  if (!r2.isEnabled()) return null;
  try {
    const ok = await r2.downloadToFile(r2.objectKey(job.id, filename), localPath);
    return ok ? localPath : null;
  } catch (err) {
    console.warn(`R2 hydrate file failed (${job.id}/${filename}):`, err.message);
    return null;
  }
}

async function ensureDuprReportLocal(job) {
  if (!job) return null;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, job.id);
  const localReport = readDuprReportFile(jobDir);
  if (localReport) return localReport;
  if (!r2.isEnabled()) return null;
  try {
    const buf = await r2.getBuffer(r2.objectKey(job.id, 'dupr_report.json'));
    if (!buf) return null;
    return JSON.parse(buf.toString('utf8'));
  } catch (err) {
    console.warn(`R2 read dupr_report.json (${job.id}) failed:`, err.message);
    return null;
  }
}

async function hydrateAnalyticsIndexFromR2() {
  if (!r2.isEnabled()) return;
  try {
    const buf = await r2.getBuffer(r2.objectKey('jobs.json'));
    if (!buf) {
      // Seed initial empty/local jobs index up to R2
      if (analyticsJobs.size > 0) {
        scheduleR2IndexSync();
      }
      return;
    }
    const parsed = JSON.parse(buf.toString('utf8'));
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.jobs) ? parsed.jobs : []);
    let addedOrFixed = false;
    for (const rawJob of list) {
      const res = normalizeLoadedJobRecord(rawJob);
      if (!res) continue;
      const { job, dirty } = res;
      if (!analyticsJobs.has(job.id)) {
        analyticsJobs.set(job.id, job);
        addedOrFixed = true;
      } else if (dirty) {
        addedOrFixed = true;
      }
    }
    if (addedOrFixed) {
      saveAnalyticsIndex({ syncR2: false });
    }
    pruneAnalyticsJobs();
    requeuePendingRemoteJobs();
  } catch (err) {
    console.warn('Failed to hydrate analytics jobs index from R2:', err.message);
  }
}

function ensureAnalyticsHydrated() {
  if (!r2.isEnabled()) return Promise.resolve();
  if (!r2HydrationPromise) {
    r2HydrationPromise = hydrateAnalyticsIndexFromR2();
  }
  return r2HydrationPromise;
}

function cleanupStaleChunkUploads(maxAgeMs = 2 * 60 * 60 * 1000) {
  try {
    fs.mkdirSync(ANALYTICS_UPLOADS_DIR, { recursive: true });
    const now = Date.now();
    for (const entry of fs.readdirSync(ANALYTICS_UPLOADS_DIR)) {
      const fullPath = path.join(ANALYTICS_UPLOADS_DIR, entry);
      try {
        const st = fs.statSync(fullPath);
        if (now - st.mtimeMs > maxAgeMs) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function initAnalyticsStore() {
  ensureAnalyticsDirs();
  cleanupStaleChunkUploads();
  try {
    if (fs.existsSync(ANALYTICS_INDEX_PATH)) {
      const raw = fs.readFileSync(ANALYTICS_INDEX_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.jobs) ? parsed.jobs : []);
      let dirty = false;
      for (const rawJob of list) {
        const res = normalizeLoadedJobRecord(rawJob);
        if (!res) continue;
        if (res.dirty) dirty = true;
        analyticsJobs.set(res.job.id, res.job);
      }
      if (dirty) {
        saveAnalyticsIndex({ syncR2: false });
      }
    }
  } catch (err) {
    console.warn('Failed to load analytics jobs index:', err.message);
  }
  pruneAnalyticsJobs();
  requeuePendingRemoteJobs();
  if (r2.isEnabled()) {
    const status = r2.getStatus();
    console.log(`☁️ Cloudflare R2 analytics persistence enabled (bucket=${status.bucket}, prefix=${status.prefix || '/'}, mode=${getAnalyticsExecutionMode()})`);
    ensureAnalyticsHydrated();
  }
}

async function enqueueRemoteAnalyticsJob(job, localInputPath, { needsOptimize = false, inputName = null } = {}) {
  const remoteName = inputName || `input${job.ext || '.mp4'}`;
  const ext = path.extname(remoteName).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const key = r2.objectKey(job.id, remoteName);
  await r2.putFile(key, localInputPath, contentType);

  job.r2InputFile = remoteName;
  job.needsOptimize = Boolean(needsOptimize);
  job.r2Synced = true;
  job.r2Files = Array.from(new Set([...(Array.isArray(job.r2Files) ? job.r2Files : []), remoteName])).sort();
  job.remoteAttempts = Number(job.remoteAttempts) || 0;
  job.workerId = null;
  job.claimedAt = null;
  job.lastHeartbeatAt = null;
  job.status = 'queued';
  job.stage = 'queued';
  job.percent = 0;
  job.queuedAtMs = Date.now();

  removeJobDir(job.id);
  if (!analyticsQueue.includes(job.id)) {
    analyticsQueue.push(job.id);
  }
  saveAnalyticsIndex();
}

async function stageRemoteAwaitingCornersJob(job, localInputPath, { needsOptimize = false, inputName = null, extractedFrameNames = [], jobDir = null } = {}) {
  const remoteName = inputName || `input${job.ext || '.mp4'}`;
  const ext = path.extname(remoteName).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const key = r2.objectKey(job.id, remoteName);
  await r2.putFile(key, localInputPath, contentType);

  const uploadedNames = [remoteName];
  if (jobDir) {
    for (const frameName of extractedFrameNames) {
      const framePath = path.join(jobDir, frameName);
      if (fs.existsSync(framePath)) {
        await r2.putFile(r2.objectKey(job.id, frameName), framePath, 'image/jpeg');
        uploadedNames.push(frameName);
      }
    }
  }

  job.r2InputFile = remoteName;
  job.needsOptimize = Boolean(needsOptimize);
  job.r2Synced = true;
  job.r2Files = Array.from(new Set([...(Array.isArray(job.r2Files) ? job.r2Files : []), ...uploadedNames])).sort();
  job.remoteAttempts = Number(job.remoteAttempts) || 0;
  job.workerId = null;
  job.claimedAt = null;
  job.lastHeartbeatAt = null;
  job.status = 'awaiting_corners';
  job.stage = 'awaiting_corners';
  job.percent = 100;
  job.etaSec = 0;

  removeJobDir(job.id);
  saveAnalyticsIndex();
}

function readDuprReportFile(jobDir) {
  const reportPath = path.join(jobDir, 'dupr_report.json');
  try {
    if (!fs.existsSync(reportPath)) return null;
    return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch {
    return null;
  }
}

function findDuprVideoSource(jobDir, ext) {
  const rawInput = findJobInputPath(jobDir, ext);
  if (rawInput) return rawInput;
  const composite = path.join(jobDir, 'Main_overlay.mp4');
  if (fs.existsSync(composite)) return composite;
  return null;
}

function serializeAnalyticsJob(job, { includeDuprReport = false, preloadedDuprReport = null } = {}) {
  const qIdx = analyticsQueue.indexOf(job.id);
  const queuePosition = qIdx >= 0 ? qIdx + 1 : 0;
  const hasManualCorners = Array.isArray(job.courtCorners) && job.courtCorners.length === 4;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, job.id);
  const r2Files = Array.isArray(job.r2Files) ? job.r2Files : [];
  const hasLocalRecal =
    fs.existsSync(path.join(jobDir, 'detections_cache.json')) &&
    fs.existsSync(path.join(jobDir, 'reference_frame.jpg'));
  const hasR2Recal =
    r2.isEnabled() &&
    r2Files.includes('detections_cache.json') &&
    r2Files.includes('reference_frame.jpg');
  const canRecalibrate = job.status === 'completed' && (hasLocalRecal || hasR2Recal);
  const hasHighlights =
    fs.existsSync(path.join(jobDir, 'Highlights.mp4')) ||
    r2Files.includes('Highlights.mp4');
  const duprStatus = job.duprStatus || 'idle';
  const canDuprRate = Boolean(findDuprVideoSource(jobDir, job.ext) || (r2.isEnabled() && job.r2VideoFile));
  const duprReport = includeDuprReport && duprStatus === 'completed'
    ? (preloadedDuprReport || readDuprReportFile(jobDir))
    : null;
  const referenceFrameCandidates = ['reference_frame.jpg', 'reference_frame_2.jpg', 'reference_frame_3.jpg'];
  const referenceFrameUrls = referenceFrameCandidates
    .filter((name) => fs.existsSync(path.join(jobDir, name)) || r2Files.includes(name))
    .map((name) => `/api/analytics/jobs/${job.id}/asset/${name}`);

  return {
    id: job.id,
    analysisMode: job.analysisMode || 'full',
    storage: job.r2Synced ? 'r2' : 'local',
    status: job.status,
    stage: job.stage || job.status,
    percent: typeof job.percent === 'number' ? job.percent : 0,
    processedFrames: typeof job.processedFrames === 'number' ? job.processedFrames : 0,
    totalFrames: typeof job.totalFrames === 'number' ? job.totalFrames : 0,
    etaSec: typeof job.etaSec === 'number' ? job.etaSec : null,
    queuePosition,
    filename: job.filename,
    workerName: job.workerName || null,
    fileSizeBytes: job.fileSizeBytes,
    preset: job.preset,
    courtCalibration: (job.summary && job.summary.court_calibration) || (hasManualCorners ? 'manual' : 'auto'),
    courtCorners: hasManualCorners ? job.courtCorners : null,
    canRecalibrate,
    canDuprRate,
    duprStatus,
    duprStageLabel: job.duprStageLabel || null,
    duprProgressPct: typeof job.duprProgressPct === 'number' ? job.duprProgressPct : 0,
    duprError: job.duprError || null,
    duprConfig: job.duprConfig || null,
    duprSummary: job.duprSummary || null,
    duprReport,
    filters: job.filters,
    createdAt: job.createdAt,
    completedAt: job.completedAt || null,
    error: job.error || null,
    summary: job.summary || null,
    urls: {
      video: `/api/analytics/jobs/${job.id}/video`,
      downloadVideo: `/api/analytics/jobs/${job.id}/video?download=1`,
      highlights: hasHighlights ? `/api/analytics/jobs/${job.id}/highlights` : null,
      downloadHighlights: hasHighlights ? `/api/analytics/jobs/${job.id}/highlights?download=1` : null,
      playerHeatmap: `/api/analytics/jobs/${job.id}/asset/player_heatmap.png`,
      ballHeatmap: `/api/analytics/jobs/${job.id}/asset/ball_heatmap.png`,
      kitchenZones: `/api/analytics/jobs/${job.id}/asset/kitchen_zones.png`,
      bounceMap: `/api/analytics/jobs/${job.id}/asset/bounce_map.png`,
      playerScatter: `/api/analytics/jobs/${job.id}/asset/player_scatter.png`,
      telemetry: `/api/analytics/jobs/${job.id}/asset/telemetry.json`,
      duprReport: duprStatus === 'completed' ? `/api/analytics/jobs/${job.id}/asset/dupr_report.json` : null,
      thumbnail: `/api/analytics/jobs/${job.id}/asset/thumbnail.jpg`,
      referenceFrame: `/api/analytics/jobs/${job.id}/asset/reference_frame.jpg`,
      referenceFrames: referenceFrameUrls
    }
  };
}

function extractConciseError(stderrBuf, exitCode) {
  const lines = String(stderrBuf || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length > 0) {
    return lines[lines.length - 1].slice(0, 300);
  }
  return `Analysis process exited with code ${exitCode}.`;
}

function findJobInputPath(jobDir, ext) {
  const preferred = path.join(jobDir, `input${ext || '.mp4'}`);
  if (fs.existsSync(preferred)) return preferred;
  if (fs.existsSync(jobDir)) {
    const match = fs.readdirSync(jobDir).find(name => /^input\./i.test(name));
    if (match) return path.join(jobDir, match);
  }
  return null;
}

function processNextAnalyticsJob() {
  if (activeAnalyticsJob || analyticsQueue.length === 0) return;

  const jobId = analyticsQueue.shift();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    processNextAnalyticsJob();
    return;
  }

  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const inputPath = findJobInputPath(jobDir, job.ext);
  if (!inputPath) {
    job.status = 'failed';
    job.stage = 'failed';
    job.error = 'Uploaded input video missing on disk.';
    job.completedAt = new Date().toISOString();
    saveAnalyticsIndex();
    pruneAnalyticsJobs();
    processNextAnalyticsJob();
    return;
  }

  job.status = 'processing';
  job.stage = 'starting';
  job.percent = 0;
  saveAnalyticsIndex();

  const pythonBin = resolveAnalyticsPython();
  const scriptPath = path.join(ROOT_DIR, 'analytics_engine', 'run_analysis.py');
  const args = [
    scriptPath,
    '--input', inputPath,
    '--output-dir', jobDir,
    '--preset', job.preset,
    '--filters', JSON.stringify(job.filters)
  ];
  if (Array.isArray(job.courtCorners) && job.courtCorners.length === 4) {
    args.push('--court-corners', JSON.stringify(job.courtCorners));
  }

  const analyticsThreads = String(process.env.ANALYTICS_THREADS || '1');
  let child;
  try {
    child = spawn(pythonBin, args, {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        OMP_NUM_THREADS: analyticsThreads,
        OPENBLAS_NUM_THREADS: analyticsThreads,
        MKL_NUM_THREADS: analyticsThreads,
        NUMEXPR_NUM_THREADS: analyticsThreads,
        ORT_DISABLE_CPU_MEM_ARENA: '1',
        PYTHONUNBUFFERED: '1'
      }
    });
    try { if (child.pid) os.setPriority(child.pid, 10); } catch {}
  } catch (err) {
    cleanupRawInput(jobDir);
    job.status = 'failed';
    job.stage = 'failed';
    job.error = `Failed to start analysis process: ${err.message}`;
    job.completedAt = new Date().toISOString();
    saveAnalyticsIndex();
    pruneAnalyticsJobs();
    processNextAnalyticsJob();
    return;
  }

  const jobCtx = {
    jobId,
    child,
    killedByUser: false,
    timedOut: false,
    timeoutReason: null,
    maxTimeoutTimer: null,
    stallTimeoutTimer: null
  };
  activeAnalyticsJob = jobCtx;

  let stdoutBuf = '';
  let stderrBuf = '';
  let jsonError = null;
  let handled = false;

  const triggerTimeout = (reason) => {
    if (jobCtx.timedOut || handled) return;
    jobCtx.timedOut = true;
    jobCtx.timeoutReason = reason;
    clearTimeout(jobCtx.maxTimeoutTimer);
    clearTimeout(jobCtx.stallTimeoutTimer);
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 3000).unref();
  };

  const resetStallTimer = () => {
    clearTimeout(jobCtx.stallTimeoutTimer);
    const stallMs = job.stage === 'transcoding'
      ? ANALYTICS_JOB_TRANSCODE_STALL_MS
      : ANALYTICS_JOB_STALL_TIMEOUT_MS;
    jobCtx.stallTimeoutTimer = setTimeout(() => {
      const mins = Math.round(stallMs / 60000);
      triggerTimeout(`Analysis stalled with no progress for ${mins} minutes.`);
    }, stallMs);
  };

  const handleStdoutLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    resetStallTimer();
    try {
      const msg = JSON.parse(line);
      if (msg.type === 'meta') {
        if (typeof msg.total_frames === 'number') job.totalFrames = msg.total_frames;
        job.stage = 'analyzing';
      } else if (msg.type === 'progress') {
        if (typeof msg.stage === 'string') job.stage = msg.stage;
        if (typeof msg.percent === 'number') {
          job.percent = Math.max(0, Math.min(100, Number(msg.percent.toFixed(1))));
        }
        if (typeof msg.processed_frames === 'number') job.processedFrames = msg.processed_frames;
        if (typeof msg.total_frames === 'number') job.totalFrames = msg.total_frames;
        if (typeof msg.eta_sec === 'number') job.etaSec = Math.max(0, Math.round(msg.eta_sec));
      } else if (msg.type === 'done') {
        job.stage = 'finalizing';
        job.percent = 99;
      } else if (msg.type === 'error' && msg.message) {
        jsonError = String(msg.message).slice(0, 300);
      }
      resetStallTimer();
    } catch {
      // Ignore non-JSON log lines from child stdout
    }
  };

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      handleStdoutLine(line);
    }
  });

  child.stderr.on('data', chunk => {
    stderrBuf += chunk.toString('utf8');
    if (stderrBuf.length > 4096) {
      stderrBuf = stderrBuf.slice(-4096);
    }
  });

  jobCtx.maxTimeoutTimer = setTimeout(() => {
    triggerTimeout('Analysis exceeded maximum 45-minute limit.');
  }, ANALYTICS_JOB_MAX_TIMEOUT_MS);
  resetStallTimer();

  const finalize = (exitCode, spawnErr) => {
    if (handled) return;
    handled = true;
    clearTimeout(jobCtx.maxTimeoutTimer);
    clearTimeout(jobCtx.stallTimeoutTimer);
    if (stdoutBuf) {
      handleStdoutLine(stdoutBuf);
      stdoutBuf = '';
    }

    activeAnalyticsJob = null;

    if (jobCtx.killedByUser) {
      removeJobDir(jobId);
      processNextAnalyticsJob();
      return;
    }

    cleanupRawInput(jobDir);

    if (!spawnErr && exitCode === 0 && !jobCtx.timedOut && !jsonError) {
      const summaryPath = path.join(jobDir, 'summary.json');
      try {
        const summaryRaw = fs.readFileSync(summaryPath, 'utf8');
        job.summary = JSON.parse(summaryRaw);
        job.status = 'completed';
        job.stage = 'completed';
        job.percent = 100;
        job.etaSec = 0;
        job.error = null;
        job.completedAt = new Date().toISOString();
      } catch (err) {
        job.status = 'failed';
        job.stage = 'failed';
        job.error = `Analysis completed without valid summary.json (${err.message}).`;
        job.completedAt = new Date().toISOString();
      }
    } else {
      job.status = 'failed';
      job.stage = 'failed';
      job.error = jobCtx.timedOut
        ? (jobCtx.timeoutReason || 'Analysis timed out.')
        : (jsonError || (spawnErr ? `Failed to spawn Python: ${spawnErr.message}` : extractConciseError(stderrBuf, exitCode)));
      job.completedAt = new Date().toISOString();
    }

    saveAnalyticsIndex();
    pruneAnalyticsJobs();
    if (job.status === 'completed' && r2.isEnabled()) {
      syncJobArtifactsToR2(job, { purgeLocal: true });
    }
    processNextAnalyticsJob();
  };

  child.on('error', err => finalize(1, err));
  child.on('close', code => finalize(code, null));
}

function sanitizeFilename(rawName) {
  const base = path.posix.basename(String(rawName || '').replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').trim();
  return base.slice(0, 120) || 'video.mp4';
}

function parseAnalyticsFilters(searchParams) {
  const filters = {};
  if (!searchParams.has('filters')) {
    for (const key of ANALYTICS_FILTER_KEYS) filters[key] = true;
    return filters;
  }
  const raw = String(searchParams.get('filters') || '');
  const selected = new Set(
    raw.split(',').map(s => s.trim()).filter(Boolean)
  );
  for (const key of ANALYTICS_FILTER_KEYS) {
    filters[key] = selected.has(key);
  }
  return filters;
}

function parseCourtCorners(rawParam) {
  if (!rawParam) return { valid: true, corners: null };
  let parsed;
  try {
    parsed = JSON.parse(rawParam);
  } catch {
    return { valid: false, error: 'Invalid courtCorners JSON.' };
  }
  if (!Array.isArray(parsed) || parsed.length !== 4) {
    return { valid: false, error: 'courtCorners must be an array of 4 [x, y] pairs.' };
  }
  const corners = [];
  for (const pt of parsed) {
    if (!Array.isArray(pt) || pt.length !== 2) {
      return { valid: false, error: 'Each courtCorner must be [x, y].' };
    }
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      return { valid: false, error: 'courtCorners coordinates must be normalized in [0, 1].' };
    }
    corners.push([Number(x.toFixed(5)), Number(y.toFixed(5))]);
  }
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += corners[i][0] * corners[j][1] - corners[j][0] * corners[i][1];
  }
  if (Math.abs(area) * 0.5 < 0.005) {
    return { valid: false, error: 'courtCorners polygon area is too small or degenerate.' };
  }
  return { valid: true, corners };
}

function handleCreateAnalyticsJob(req, res, parsedUrl) {
  const rejectEarly = (statusCode, message) => {
    req.pause();
    sendJson(res, statusCode, { error: message }, { Connection: 'close' }, () => {
      req.destroy();
    });
  };

  if (checkRateLimit(uploadRateLimits, req, ANALYTICS_UPLOAD_WINDOW_MS, ANALYTICS_UPLOAD_MAX_REQUESTS)) {
    return rejectEarly(429, 'Too many uploads. Please wait before trying again.');
  }

  const analysisMode = (parsedUrl.searchParams.get('analysisMode') || 'full').toLowerCase();
  if (!ANALYTICS_MODES.has(analysisMode)) {
    return rejectEarly(400, 'Invalid analysisMode. Allowed: full, dupr_only.');
  }
  const deferStart = parsedUrl.searchParams.get('deferStart') === '1';

  if (analysisMode === 'full' && analyticsQueue.length >= ANALYTICS_MAX_QUEUE_DEPTH) {
    return rejectEarly(503, 'Analysis queue is full (max 10 queued jobs). Please try again shortly.');
  }
  if (analysisMode === 'dupr_only' && activeDuprJobs.size >= DUPR_MAX_CONCURRENT) {
    return rejectEarly(503, 'AI DUPR rating queue is busy. Please try again in a minute.');
  }

  const rawFilename = parsedUrl.searchParams.get('filename') || '';
  const safeFilename = sanitizeFilename(rawFilename);
  const ext = path.extname(safeFilename).toLowerCase();
  if (!rawFilename || !ANALYTICS_ALLOWED_EXTS.has(ext)) {
    return rejectEarly(400, 'Invalid or unsupported video extension. Allowed: .mp4, .mov, .webm.');
  }

  const preset = (parsedUrl.searchParams.get('preset') || 'balanced').toLowerCase();
  if (!ANALYTICS_PRESETS.has(preset)) {
    return rejectEarly(400, 'Invalid preset. Allowed: balanced, fast, full.');
  }

  const parsedCorners = parseCourtCorners(parsedUrl.searchParams.get('courtCorners'));
  if (!parsedCorners.valid) {
    return rejectEarly(400, parsedCorners.error);
  }

  const contentLen = Number(req.headers['content-length']);
  if (Number.isFinite(contentLen) && contentLen > ANALYTICS_MAX_UPLOAD_BYTES) {
    return rejectEarly(413, 'Video exceeds maximum 200 MB size limit.');
  }

  const filters = parseAnalyticsFilters(parsedUrl.searchParams);
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const inputPath = path.join(jobDir, `input${ext}`);

  try {
    fs.mkdirSync(jobDir, { recursive: true });
  } catch (err) {
    return rejectEarly(500, `Failed to prepare job directory: ${err.message}`);
  }

  const writeStream = fs.createWriteStream(inputPath);
  let bytesReceived = 0;
  let aborted = false;
  let uploadEnded = false;

  const cleanupUpload = () => {
    try { writeStream.destroy(); } catch {}
    try { if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath); } catch {}
    removeJobDir(jobId);
  };

  writeStream.on('error', err => {
    if (aborted) return;
    aborted = true;
    cleanupUpload();
    if (!res.headersSent) {
      sendJson(res, 500, { error: `Failed writing uploaded file: ${err.message}` });
    }
    req.destroy();
  });

  writeStream.on('drain', () => {
    if (!aborted) req.resume();
  });

  req.on('data', chunk => {
    if (aborted) return;
    bytesReceived += chunk.length;
    if (bytesReceived > ANALYTICS_MAX_UPLOAD_BYTES) {
      aborted = true;
      req.pause();
      cleanupUpload();
      sendJson(res, 413, { error: 'Video exceeds maximum 200 MB size limit.' }, { Connection: 'close' }, () => {
        req.destroy();
      });
      return;
    }
    if (!writeStream.write(chunk)) {
      req.pause();
    }
  });

  req.on('aborted', () => {
    if (aborted || uploadEnded) return;
    aborted = true;
    cleanupUpload();
  });

  req.on('close', () => {
    if (!uploadEnded && !aborted) {
      aborted = true;
      cleanupUpload();
    }
  });

  req.on('end', () => {
    uploadEnded = true;
    if (aborted) return;
    writeStream.end(async () => {
      if (aborted) return;
      if (bytesReceived === 0) {
        cleanupUpload();
        sendJson(res, 400, { error: 'Uploaded video file is empty.' });
        return;
      }
      if (analysisMode === 'full' && analyticsQueue.length >= ANALYTICS_MAX_QUEUE_DEPTH) {
        cleanupUpload();
        sendJson(res, 503, { error: 'Analysis queue is full (max 10 queued jobs). Please try again shortly.' });
        return;
      }

      const isDuprOnly = analysisMode === 'dupr_only';
      const job = {
        id: jobId,
        analysisMode,
        status: isDuprOnly && deferStart ? 'uploaded' : 'queued',
        stage: isDuprOnly && deferStart ? 'uploaded' : 'queued',
        percent: 0,
        processedFrames: 0,
        totalFrames: 0,
        etaSec: null,
        filename: safeFilename,
        ext,
        fileSizeBytes: bytesReceived,
        preset: isDuprOnly ? 'dupr_only' : preset,
        courtCorners: isDuprOnly ? null : parsedCorners.corners,
        filters,
        duprStatus: 'idle',
        duprStageLabel: null,
        duprProgressPct: 0,
        duprError: null,
        duprConfig: null,
        duprSummary: null,
        createdAt: new Date().toISOString(),
        completedAt: null,
        error: null,
        summary: null
      };

      analyticsJobs.set(jobId, job);
      if (isDuprOnly && deferStart) {
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: false });
        }
        sendJson(res, 201, { job: serializeAnalyticsJob(job) });
        return;
      }

      if (isRemoteWorkerMode()) {
        try {
          await enqueueRemoteAnalyticsJob(job, inputPath, { needsOptimize: false });
          return sendJson(res, 202, { job: serializeAnalyticsJob(job) });
        } catch (err) {
          analyticsJobs.delete(jobId);
          cleanupUpload();
          return sendJson(res, 502, { error: `Failed handing off video to Cloud R2: ${err.message}` });
        }
      }

      analyticsQueue.push(jobId);
      saveAnalyticsIndex();
      processNextAnalyticsJob();

      sendJson(res, 202, { job: serializeAnalyticsJob(job) });
    });
  });
}

async function handleListAnalyticsJobs(req, res) {
  await ensureAnalyticsHydrated();
  const jobs = Array.from(analyticsJobs.values())
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
    .map((job) => serializeAnalyticsJob(job, { includeDuprReport: false }));
  const workerSummary = getRemoteWorkerSummary();
  const activeRemoteJob = Array.from(analyticsJobs.values()).find(
    (j) => j.status === 'processing' && Boolean(j.workerId)
  );
  sendJson(res, 200, {
    jobs,
    activeJobId: activeAnalyticsJob
      ? activeAnalyticsJob.jobId
      : (activeRemoteJob ? activeRemoteJob.id : null),
    activeDuprCount: activeDuprJobs.size,
    queueLength: analyticsQueue.length,
    storageMode: r2.isEnabled() ? 'r2' : 'local',
    retentionLabel: r2.isEnabled() ? 'Cloud R2 · Manual Delete' : 'Saved Until Deleted',
    executionMode: getAnalyticsExecutionMode(),
    workerOnline: workerSummary.online,
    workerName: workerSummary.workerName,
    workerLastSeenAt: workerSummary.lastSeenAt,
    serverStartedAt: SERVER_STARTED_AT,
    serverUptimeSec: Math.round(process.uptime())
  });
}

async function handleGetAnalyticsJob(req, res, jobId) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }
  const preloadedDuprReport = job.duprStatus === 'completed'
    ? await ensureDuprReportLocal(job)
    : null;
  sendJson(res, 200, { job: serializeAnalyticsJob(job, { includeDuprReport: true, preloadedDuprReport }) });
}

async function handleDeleteAnalyticsJob(req, res, jobId) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }

  const duprCtx = activeDuprJobs.get(jobId);
  if (duprCtx) {
    duprCtx.cancelled = true;
  }

  const qIdx = analyticsQueue.indexOf(jobId);
  if (qIdx >= 0) {
    analyticsQueue.splice(qIdx, 1);
  }

  if (activeAnalyticsJob && activeAnalyticsJob.jobId === jobId) {
    const ctx = activeAnalyticsJob;
    ctx.killedByUser = true;
    clearTimeout(ctx.maxTimeoutTimer);
    clearTimeout(ctx.stallTimeoutTimer);
    try {
      ctx.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!ctx.child.killed) ctx.child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000).unref();
  }

  const optCtx = activeOptimizeJobs.get(jobId);
  if (optCtx) {
    optCtx.cancelled = true;
    if (optCtx.child) {
      try { optCtx.child.kill('SIGKILL'); } catch {}
    }
    activeOptimizeJobs.delete(jobId);
  }

  analyticsJobs.delete(jobId);
  removeJobDir(jobId);
  saveAnalyticsIndex();
  if (r2.isEnabled()) {
    r2.deletePrefix(`${r2.objectKey(jobId)}/`).catch((err) => {
      console.warn(`R2 deletePrefix(${jobId}) failed:`, err.message);
    });
  }
  sendJson(res, 200, { ok: true });
}

function buildSafeDownloadBase(filename) {
  const baseName = path.basename(filename || 'pickleball', path.extname(filename || ''));
  return baseName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'pickleball';
}

function streamLocalVideoFile(req, res, filePath, { contentType, downloadFilename = null, notFoundMessage = 'Video file not found.', cacheControl = 'no-store' }) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      return sendJson(res, 404, { error: notFoundMessage });
    }

    const fileSize = stats.size;
    const headers = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl
    };

    if (downloadFilename) {
      headers['Content-Disposition'] = `attachment; filename="${downloadFilename}"`;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
      if (!match || (match[1] === '' && match[2] === '')) {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        res.end();
        return;
      }

      let start;
      let end;
      if (match[1] === '') {
        const suffixLen = Number(match[2]);
        if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
          res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
          res.end();
          return;
        }
        start = Math.max(0, fileSize - suffixLen);
        end = fileSize - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? fileSize - 1 : Math.min(fileSize - 1, Number(match[2]));
      }

      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        res.end();
        return;
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Content-Length': chunkSize
      });

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      ...headers,
      'Content-Length': fileSize
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

async function handleStreamAnalyticsVideo(req, res, jobId, parsedUrl) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }

  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const compositePath = path.join(jobDir, 'Main_overlay.mp4');
  const videoPath = fs.existsSync(compositePath) ? compositePath : findJobInputPath(jobDir, job.ext);
  if (!videoPath) {
    if (r2.isEnabled() && job.r2VideoFile) {
      const r2Key = r2.objectKey(jobId, job.r2VideoFile);
      const isCompositeR2 = job.r2VideoFile === 'Main_overlay.mp4';
      const r2Ext = path.extname(job.r2VideoFile).toLowerCase();
      const r2ContentType = MIME_TYPES[r2Ext] || 'video/mp4';

      if (parsedUrl.searchParams.get('download') === '1') {
        const safeDownloadName = buildSafeDownloadBase(job.filename);
        const suffix = isCompositeR2 ? '-analytics.mp4' : (r2Ext || '.mp4');
        const signedUrl = r2.presignGetUrl(r2Key, {
          expiresSec: 900,
          downloadFilename: `${safeDownloadName}${suffix}`,
          contentType: r2ContentType,
        });
        res.writeHead(302, {
          Location: signedUrl,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      try {
        const ok = await r2.proxyObject(r2Key, req, res, { contentType: r2ContentType });
        if (!ok && !res.headersSent) {
          return sendJson(res, 404, { error: 'Video file not found in cloud storage.' });
        }
        return;
      } catch (err) {
        if (!res.headersSent) {
          return sendJson(res, 502, { error: `Failed streaming video from cloud storage: ${err.message}` });
        }
        return;
      }
    }
    return sendJson(res, 404, { error: 'Video file not found.' });
  }
  const isComposite = videoPath === compositePath;
  const videoExt = path.extname(videoPath).toLowerCase();
  const contentType = MIME_TYPES[videoExt] || 'video/mp4';
  const downloadFilename = parsedUrl.searchParams.get('download') === '1'
    ? `${buildSafeDownloadBase(job.filename)}${isComposite ? '-analytics.mp4' : (videoExt || '.mp4')}`
    : null;

  streamLocalVideoFile(req, res, videoPath, {
    contentType,
    downloadFilename,
    notFoundMessage: 'Analyzed video not found.',
  });
}

async function handleStreamAnalyticsHighlights(req, res, jobId, parsedUrl) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }

  const safeBase = buildSafeDownloadBase(job.filename);
  const downloadFilename = parsedUrl.searchParams.get('download') === '1'
    ? `${safeBase}-highlights.mp4`
    : null;

  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const highlightsPath = path.join(jobDir, 'Highlights.mp4');
  if (fs.existsSync(highlightsPath)) {
    streamLocalVideoFile(req, res, highlightsPath, {
      contentType: 'video/mp4',
      downloadFilename,
      notFoundMessage: 'Highlight reel not found.',
    });
    return;
  }

  const r2Files = Array.isArray(job.r2Files) ? job.r2Files : [];
  if (r2.isEnabled() && r2Files.includes('Highlights.mp4')) {
    const r2Key = r2.objectKey(jobId, 'Highlights.mp4');
    if (downloadFilename) {
      const signedUrl = r2.presignGetUrl(r2Key, {
        expiresSec: 900,
        downloadFilename,
        contentType: 'video/mp4',
      });
      res.writeHead(302, {
        Location: signedUrl,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    try {
      const ok = await r2.proxyObject(r2Key, req, res, { contentType: 'video/mp4' });
      if (!ok && !res.headersSent) {
        return sendJson(res, 404, { error: 'Highlight reel not found in cloud storage.' });
      }
      return;
    } catch (err) {
      if (!res.headersSent) {
        return sendJson(res, 502, { error: `Failed streaming highlight reel from cloud storage: ${err.message}` });
      }
      return;
    }
  }

  return sendJson(res, 404, { error: 'Highlight reel not found.' });
}

async function handleServeAnalyticsAsset(req, res, jobId, assetName, parsedUrl) {
  await ensureAnalyticsHydrated();
  if (!Object.prototype.hasOwnProperty.call(ANALYTICS_ALLOWED_ASSETS, assetName)) {
    return sendJson(res, 404, { error: 'Asset not found.' });
  }
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }

  const assetPath = path.join(ANALYTICS_JOBS_DIR, jobId, assetName);
  fs.stat(assetPath, async (err, stats) => {
    if (err || !stats.isFile()) {
      const r2Files = Array.isArray(job.r2Files) ? job.r2Files : [];
      if (r2.isEnabled() && (job.r2Synced || r2Files.includes(assetName))) {
        const downloadFilename = parsedUrl && parsedUrl.searchParams.get('download') === '1'
          ? assetName
          : null;
        try {
          const ok = await r2.proxyObject(r2.objectKey(jobId, assetName), req, res, {
            contentType: ANALYTICS_ALLOWED_ASSETS[assetName],
            downloadFilename,
          });
          if (!ok && !res.headersSent) {
            return sendJson(res, 404, { error: 'Asset file not found.' });
          }
          return;
        } catch (proxyErr) {
          if (!res.headersSent) {
            return sendJson(res, 502, { error: `Failed reading asset from cloud storage: ${proxyErr.message}` });
          }
          return;
        }
      }
      return sendJson(res, 404, { error: 'Asset file not found.' });
    }
    const headers = {
      'Content-Type': ANALYTICS_ALLOWED_ASSETS[assetName],
      'Content-Length': stats.size,
      'Cache-Control': 'no-store'
    };
    if (parsedUrl && parsedUrl.searchParams.get('download') === '1') {
      headers['Content-Disposition'] = `attachment; filename="${assetName}"`;
    }
    res.writeHead(200, headers);
    const stream = fs.createReadStream(assetPath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

function extractReferenceFrameLocal(ffmpegBin, inputPath, outJpgPath, durationSec) {
  const safeDur = Number(durationSec) || 0;
  const firstSeek = safeDur > 2.0 ? Math.min(1.5, safeDur * 0.1) : 0;
  const candidates = firstSeek > 0 ? [firstSeek.toFixed(2), '0'] : ['0'];
  return new Promise(async (resolve) => {
    for (const ss of candidates) {
      const ok = await new Promise((resOne) => {
        const child = spawn(ffmpegBin, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-ss', ss,
          '-i', inputPath,
          '-vframes', '1',
          '-vf', "scale='min(1280,iw)':-2",
          '-q:v', '2',
          outJpgPath,
        ], { cwd: ROOT_DIR });
        child.on('error', () => resOne(false));
        child.on('close', (code) => {
          resOne(code === 0 && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 1000);
        });
      });
      if (ok) return resolve(true);
    }
    resolve(false);
  });
}

async function extractPreviewFramesLocal(ffmpegBin, inputPath, outDir, durationSec) {
  const safeDur = Number(durationSec) || 0;
  let specs;
  if (safeDur > 12) {
    specs = [
      { name: 'reference_frame.jpg', ss: Math.min(2.0, safeDur * 0.05) },
      { name: 'reference_frame_2.jpg', ss: safeDur * 0.25 },
      { name: 'reference_frame_3.jpg', ss: safeDur * 0.50 },
    ];
  } else if (safeDur > 4) {
    specs = [
      { name: 'reference_frame.jpg', ss: Math.min(1.5, safeDur * 0.10) },
      { name: 'reference_frame_2.jpg', ss: safeDur * 0.50 },
    ];
  } else {
    specs = [{ name: 'reference_frame.jpg', ss: 0 }];
  }

  const created = [];
  for (const spec of specs) {
    const outPath = path.join(outDir, spec.name);
    const tries = spec.name === 'reference_frame.jpg' && spec.ss > 0
      ? [spec.ss.toFixed(2), '0']
      : [spec.ss.toFixed(2)];
    for (const ss of tries) {
      const ok = await new Promise((resOne) => {
        const child = spawn(ffmpegBin, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-ss', ss,
          '-i', inputPath,
          '-vframes', '1',
          '-vf', "scale='min(1440,iw)':-2",
          '-q:v', '2',
          outPath,
        ], { cwd: ROOT_DIR });
        child.on('error', () => resOne(false));
        child.on('close', (code) => {
          resOne(code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000);
        });
      });
      if (ok) {
        created.push(spec.name);
        break;
      }
    }
  }
  return created;
}

const MAX_PREVIEW_SLICE_BODY_BYTES = 11 * 1024 * 1024;

function readRawBinaryBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('Preview slice exceeds maximum size limit.');
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function handlePreviewSlice(req, res, parsedUrl) {
  const filename = String(parsedUrl.searchParams.get('filename') || 'preview.mp4');
  const rawExt = path.extname(filename).toLowerCase();
  const ext = ANALYTICS_ALLOWED_EXTS.has(rawExt) ? rawExt : '.mp4';
  const totalSize = Number(parsedUrl.searchParams.get('totalSize'));
  const headLen = Number(parsedUrl.searchParams.get('headLen'));
  const tailOffset = Number(parsedUrl.searchParams.get('tailOffset') || 0);
  const tailLen = Number(parsedUrl.searchParams.get('tailLen') || 0);

  if (!Number.isInteger(totalSize) || totalSize <= 0 || totalSize > ANALYTICS_MAX_RAW_UPLOAD_BYTES) {
    return sendJson(res, 400, { error: 'Invalid totalSize for preview slice.' });
  }
  if (!Number.isInteger(headLen) || headLen <= 0 || headLen > MAX_PREVIEW_SLICE_BODY_BYTES) {
    return sendJson(res, 400, { error: 'Invalid headLen for preview slice.' });
  }
  if (!Number.isInteger(tailLen) || tailLen < 0 || headLen + tailLen > MAX_PREVIEW_SLICE_BODY_BYTES) {
    return sendJson(res, 400, { error: 'Invalid tailLen for preview slice.' });
  }
  if (tailLen > 0 && (!Number.isInteger(tailOffset) || tailOffset < headLen || tailOffset + tailLen > totalSize)) {
    return sendJson(res, 400, { error: 'Invalid tailOffset for preview slice.' });
  }
  if (headLen > totalSize) {
    return sendJson(res, 400, { error: 'headLen exceeds totalSize.' });
  }

  let bodyBuf;
  try {
    bodyBuf = await readRawBinaryBody(req, MAX_PREVIEW_SLICE_BODY_BYTES);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message || 'Failed reading preview slice.' });
  }
  if (bodyBuf.length !== headLen + tailLen) {
    return sendJson(res, 400, { error: `Preview slice length mismatch (got ${bodyBuf.length}, expected ${headLen + tailLen}).` });
  }

  const tmpDir = path.join(ANALYTICS_UPLOADS_DIR, `slice_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`);
  const sparsePath = path.join(tmpDir, `slice${ext}`);
  const outJpg = path.join(tmpDir, 'frame.jpg');
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    const fd = fs.openSync(sparsePath, 'w');
    try {
      fs.ftruncateSync(fd, totalSize);
      fs.writeSync(fd, bodyBuf, 0, headLen, 0);
      if (tailLen > 0) {
        fs.writeSync(fd, bodyBuf, headLen, tailLen, tailOffset);
      }
    } finally {
      fs.closeSync(fd);
    }

    const ffmpegBin = resolveFfmpegBinary();
    const info = await probeVideoInfoFfmpeg(sparsePath, ffmpegBin);
    const tries = (info.durationSec && info.durationSec > 1.5) ? ['0.50', '0'] : ['0'];
    let extracted = false;
    for (const ss of tries) {
      const ok = await new Promise((resOne) => {
        const child = spawn(ffmpegBin, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-err_detect', 'ignore_err',
          '-ss', ss,
          '-i', sparsePath,
          '-vframes', '1',
          '-vf', "scale='min(1440,iw)':-2",
          '-q:v', '2',
          outJpg,
        ], { cwd: ROOT_DIR });
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resOne(false);
        }, 15000);
        child.on('error', () => {
          clearTimeout(timer);
          resOne(false);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resOne(code === 0 && fs.existsSync(outJpg) && fs.statSync(outJpg).size > 1000);
        });
      });
      if (ok) {
        extracted = true;
        break;
      }
    }

    if (!extracted) {
      return sendJson(res, 422, { error: 'Could not extract preview frame from slice.' });
    }

    const jpgBuf = fs.readFileSync(outJpg);
    const headers = {
      'Content-Type': 'image/jpeg',
      'Content-Length': jpgBuf.length,
      'Cache-Control': 'no-store',
      'Access-Control-Expose-Headers': 'X-Video-Width, X-Video-Height, X-Video-Duration',
    };
    if (info.width && info.width > 0) headers['X-Video-Width'] = String(info.width);
    if (info.height && info.height > 0) headers['X-Video-Height'] = String(info.height);
    if (info.durationSec && Number.isFinite(info.durationSec) && info.durationSec > 0) {
      headers['X-Video-Duration'] = String(Number(info.durationSec.toFixed(2)));
    }
    res.writeHead(200, headers);
    res.end(jpgBuf);
  } catch (err) {
    return sendJson(res, 500, { error: `Preview extraction error: ${err.message}` });
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

async function handleStartDeferredJob(req, res, jobId) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }
  if (job.status !== 'awaiting_corners' && job.status !== 'uploaded') {
    return sendJson(res, 409, { error: `Job cannot be started from status "${job.status}".` });
  }
  if (job.analysisMode !== 'dupr_only' && analyticsQueue.length >= ANALYTICS_MAX_QUEUE_DEPTH) {
    return sendJson(res, 503, { error: 'Analysis queue is full (max 10 queued jobs). Please try again shortly.' });
  }

  let body = {};
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  if (body.courtCorners === null) {
    job.courtCorners = null;
  } else if (Array.isArray(body.courtCorners)) {
    const parsedCorners = parseCourtCorners(JSON.stringify(body.courtCorners));
    if (!parsedCorners.valid) {
      return sendJson(res, 400, { error: parsedCorners.error });
    }
    job.courtCorners = parsedCorners.corners;
  }

  if (body.preset && ANALYTICS_PRESETS.has(String(body.preset).toLowerCase())) {
    job.preset = String(body.preset).toLowerCase();
  }
  if (Array.isArray(body.filters)) {
    job.filters = parseAnalyticsFilters(new URLSearchParams([['filters', body.filters.join(',')]]));
  }

  job.deferStart = false;
  job.status = 'queued';
  job.stage = 'queued';
  job.percent = 0;
  job.queuedAtMs = Date.now();
  job.etaSec = null;
  job.error = null;
  if (!analyticsQueue.includes(job.id)) {
    analyticsQueue.push(job.id);
  }
  saveAnalyticsIndex();
  if (!isRemoteWorkerMode()) {
    processNextAnalyticsJob();
  }
  return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
}

async function handleRecalibrateAnalyticsJob(req, res, jobId) {
  await ensureAnalyticsHydrated();
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }
  if (job.status !== 'completed') {
    return sendJson(res, 409, { error: 'Only completed jobs can be recalibrated.' });
  }

  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const r2Files = Array.isArray(job.r2Files) ? job.r2Files : [];
  const hasLocalRecal = fs.existsSync(path.join(jobDir, 'detections_cache.json'));
  const hasR2Recal = r2.isEnabled() && r2Files.includes('detections_cache.json');
  if (!hasLocalRecal && !hasR2Recal) {
    return sendJson(res, 400, { error: 'This older job does not have cached detections for instant recalibration.' });
  }

  const MAX_RECAL_BODY = 16 * 1024;
  const chunks = [];
  let bytes = 0;
  let aborted = false;

  req.on('data', chunk => {
    if (aborted) return;
    bytes += chunk.length;
    if (bytes > MAX_RECAL_BODY) {
      aborted = true;
      sendJson(res, 413, { error: 'Request payload too large.' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', async () => {
    if (aborted) return;
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON request body.' });
    }

    const parsed = parseCourtCorners(JSON.stringify(body && body.courtCorners));
    if (!parsed.valid || !parsed.corners) {
      return sendJson(res, 400, { error: parsed.error || 'courtCorners must contain 4 valid corners.' });
    }

    // Hydrate recalibration dependencies from R2 if purged locally
    const cachePath = await ensureJobFileLocal(job, 'detections_cache.json');
    if (!cachePath) {
      return sendJson(res, 404, { error: 'Cached detections could not be loaded from storage.' });
    }
    await ensureJobFileLocal(job, 'reference_frame.jpg');
    await ensureJobFileLocal(job, 'summary.json');
    await ensureJobFileLocal(job, 'telemetry.json');

    const pythonBin = resolveAnalyticsPython();
    const scriptPath = path.join(ROOT_DIR, 'analytics_engine', 'recalibrate.py');
    const args = [scriptPath, '--job-dir', jobDir, '--court-corners', JSON.stringify(parsed.corners)];

    let child;
    try {
      child = spawn(pythonBin, args, {
        cwd: ROOT_DIR,
        env: { ...process.env, OMP_NUM_THREADS: '2', OPENBLAS_NUM_THREADS: '2', PYTHONUNBUFFERED: '1' }
      });
    } catch (err) {
      return sendJson(res, 500, { error: `Failed to start recalibration: ${err.message}` });
    }

    let stdoutBuf = '';
    let stderrBuf = '';
    let timedOut = false;
    let responded = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
    }, 30000);

    child.stdout.on('data', chunk => { stdoutBuf += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 2048) stderrBuf = stderrBuf.slice(-2048);
    });

    const finish = (code, err) => {
      if (responded) return;
      responded = true;
      clearTimeout(timer);

      if (err || timedOut || code !== 0) {
        let msg = timedOut ? 'Recalibration timed out.' : null;
        if (!msg && stdoutBuf) {
          for (const line of stdoutBuf.split('\n')) {
            try {
              const p = JSON.parse(line.trim());
              if (p.type === 'error' && p.message) msg = p.message;
            } catch {}
          }
        }
        if (!msg) msg = err ? err.message : extractConciseError(stderrBuf, code);
        return sendJson(res, 500, { error: msg });
      }

      try {
        const updatedSummary = JSON.parse(fs.readFileSync(path.join(jobDir, 'summary.json'), 'utf8'));
        job.summary = updatedSummary;
        job.courtCorners = parsed.corners;
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: true });
        }
        return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
      } catch (readErr) {
        return sendJson(res, 500, { error: `Recalibrated summary unreadable: ${readErr.message}` });
      }
    };

    child.on('error', err => finish(1, err));
    child.on('close', code => finish(code, null));
  });
}

function buildDuprSummary(finalReport, qualityTier) {
  const players = Array.isArray(finalReport?.players) ? finalReport.players : [];
  const primary =
    players.find((p) => p.playerId === finalReport?.primaryPlayerId) ||
    players[0] ||
    null;
  if (!primary) return null;

  return {
    mode: finalReport.mode || 'single_player',
    qualityTier: qualityTier || 'standard_flash',
    status: primary.status || 'unrateable',
    estimatedDupr: primary.estimatedDupr ?? null,
    displayRange: Array.isArray(primary.displayRange) ? primary.displayRange : null,
    confidenceTier: primary.confidenceTier || null,
    clubTierLabel: primary.clubTier?.label || null,
    clubTierFlag: primary.clubTier?.flag || null,
    playerCount: players.length
  };
}

async function handleDuprRateJob(req, res, jobId) {
  await ensureAnalyticsHydrated();
  if (checkRateLimit(duprRateLimits, req, ANALYTICS_UPLOAD_WINDOW_MS, ANALYTICS_UPLOAD_MAX_REQUESTS)) {
    return sendJson(res, 429, { error: 'Too many AI DUPR rating requests. Please wait a few minutes.' });
  }

  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }
  if (activeDuprJobs.has(jobId)) {
    return sendJson(res, 409, { error: 'AI DUPR rating is already running for this video.' });
  }
  if (activeDuprJobs.size >= DUPR_MAX_CONCURRENT) {
    return sendJson(res, 503, { error: 'AI DUPR rating queue is busy. Please try again in a minute.' });
  }

  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const localVideoSource = findDuprVideoSource(jobDir, job.ext);
  const r2VideoName = r2.isEnabled() ? job.r2VideoFile : null;
  if (!localVideoSource && !r2VideoName) {
    return sendJson(res, 404, { error: 'Video file is no longer available for AI DUPR rating.' });
  }

  const chunks = [];
  let bytes = 0;
  let aborted = false;

  req.on('data', chunk => {
    if (aborted) return;
    bytes += chunk.length;
    if (bytes > DUPR_MAX_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { error: 'DUPR request payload too large (max 8 MB).' }, { Connection: 'close' }, () => {
        req.destroy();
      });
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    let body = {};
    try {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { error: 'Invalid JSON request body.' });
    }

    const mode = body.mode === 'all_four' ? 'all_four' : 'single_player';
    const qualityTier = body.qualityTier === 'pro_precision' ? 'pro_precision' : 'standard_flash';
    const durationSec = Number(body.durationSec) > 0
      ? Number(body.durationSec)
      : Number(job.summary?.duration_sec) || 0;
    const playerAnchors = Array.isArray(body.playerAnchors) ? body.playerAnchors.slice(0, 4) : [];
    const forcePass1 = Boolean(body.forcePass1);

    const ctx = { cancelled: false };
    activeDuprJobs.set(jobId, ctx);

    job.duprStatus = 'ingesting';
    job.duprStageLabel = 'Preparing video for Gemini 3 AI DUPR rating...';
    job.duprProgressPct = 8;
    job.duprError = null;
    job.duprConfig = { mode, qualityTier, anchorCount: playerAnchors.length };
    if (job.analysisMode === 'dupr_only') {
      job.status = 'processing';
      job.stage = 'dupr_ingesting';
      job.percent = 8;
      job.error = null;
    }
    saveAnalyticsIndex();

    sendJson(res, 202, { job: serializeAnalyticsJob(job, { includeDuprReport: false }) });

    (async () => {
      try {
        let videoSource = findDuprVideoSource(jobDir, job.ext);
        if (!videoSource && r2VideoName) {
          job.duprStageLabel = 'Fetching match video from Cloud R2...';
          saveAnalyticsIndex({ syncR2: false });
          videoSource = await ensureJobFileLocal(job, r2VideoName);
        }
        if (!videoSource) {
          throw new Error('Video file could not be retrieved from storage.');
        }

        const r2Files = Array.isArray(job.r2Files) ? job.r2Files : [];
        if (r2.isEnabled() && r2Files.includes('dupr_pass1.json')) {
          await ensureJobFileLocal(job, 'dupr_pass1.json');
        }

        const runner = await loadDuprRunner();
        const pass1CachePath = path.join(jobDir, 'dupr_pass1.json');
        const result = await runner.runVideoRatingPipeline({
          jobId,
          sourcePath: videoSource,
          durationSec,
          mode,
          qualityTier,
          playerAnchors,
          pass1CachePath,
          forcePass1,
          isCancelled: () => ctx.cancelled || !analyticsJobs.has(jobId),
          onProgress: async (patch) => {
            if (ctx.cancelled || !analyticsJobs.has(jobId)) return;
            if (patch.status) job.duprStatus = patch.status;
            if (patch.stageLabel) job.duprStageLabel = patch.stageLabel;
            if (typeof patch.progressPct === 'number') {
              job.duprProgressPct = Math.max(0, Math.min(100, Math.round(patch.progressPct)));
            }
            if (job.analysisMode === 'dupr_only') {
              job.stage = patch.status ? `dupr_${patch.status}` : job.stage;
              if (typeof patch.progressPct === 'number') {
                job.percent = job.duprProgressPct;
              }
            }
            saveAnalyticsIndex();
          }
        });

        if (ctx.cancelled || !analyticsJobs.has(jobId)) {
          return;
        }

        const reportPayload = {
          ...result.finalReport,
          modelUsed: result.modelUsed,
          qualityTier,
          pass1CacheHit: Boolean(result.pass1CacheHit),
          generatedAt: new Date().toISOString()
        };
        const reportPath = path.join(jobDir, 'dupr_report.json');
        const tmpPath = `${reportPath}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(reportPayload, null, 2), 'utf8');
        fs.renameSync(tmpPath, reportPath);

        job.duprStatus = 'completed';
        job.duprStageLabel = 'AI DUPR rating complete';
        job.duprProgressPct = 100;
        job.duprError = null;
        job.duprSummary = buildDuprSummary(reportPayload, qualityTier);

        if (job.analysisMode === 'dupr_only') {
          job.status = 'completed';
          job.stage = 'completed';
          job.percent = 100;
          job.completedAt = new Date().toISOString();
          job.error = null;
        }

        saveAnalyticsIndex();
        pruneAnalyticsJobs();
      } catch (err) {
        if (ctx.cancelled || !analyticsJobs.has(jobId)) {
          return;
        }
        const errMsg = String(err?.message || 'AI DUPR rating failed.').slice(0, 400);
        job.duprStatus = 'failed';
        job.duprStageLabel = 'Rating failed';
        job.duprError = errMsg;
        if (job.analysisMode === 'dupr_only') {
          job.status = 'failed';
          job.stage = 'failed';
          job.error = errMsg;
          job.completedAt = new Date().toISOString();
        }
        saveAnalyticsIndex();
        pruneAnalyticsJobs();
      } finally {
        activeDuprJobs.delete(jobId);
        if (r2.isEnabled() && analyticsJobs.has(jobId) && (job.status === 'completed' || job.duprStatus === 'completed')) {
          syncJobArtifactsToR2(job, { purgeLocal: true });
        }
      }
    })();
  });
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        settled = true;
        const err = new Error('Request payload too large.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON request body.');
        err.statusCode = 400;
        reject(err);
      }
    });
  });
}

function resolveFfmpegBinary() {
  if (cachedFfmpegBin) return cachedFfmpegBin;
  if (process.env.FFMPEG_BIN && fs.existsSync(process.env.FFMPEG_BIN)) {
    cachedFfmpegBin = process.env.FFMPEG_BIN;
    return cachedFfmpegBin;
  }
  const pyBin = resolveAnalyticsPython();
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync(
      pyBin,
      ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
      { cwd: ROOT_DIR, timeout: 8000, encoding: 'utf8' }
    ).trim();
    if (out && fs.existsSync(out)) {
      cachedFfmpegBin = out;
      return cachedFfmpegBin;
    }
  } catch {
    // fallback to system ffmpeg
  }
  cachedFfmpegBin = 'ffmpeg';
  return cachedFfmpegBin;
}

function probeVideoInfoFfmpeg(filePath, ffmpegBin) {
  return new Promise((resolve) => {
    let stderr = '';
    const child = spawn(ffmpegBin, ['-hide_banner', '-i', filePath], {
      cwd: ROOT_DIR,
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve({ durationSec: null, width: null, height: null });
    }, 15000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 32768) stderr = stderr.slice(-32768);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ durationSec: null, width: null, height: null });
    });
    child.on('close', () => {
      clearTimeout(timer);
      let durationSec = null;
      const dMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i.exec(stderr);
      if (dMatch) {
        durationSec =
          Number(dMatch[1]) * 3600 + Number(dMatch[2]) * 60 + Number(dMatch[3]);
      }
      let width = null;
      let height = null;
      const resMatch = /Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})\b/i.exec(stderr);
      if (resMatch) {
        width = Number(resMatch[1]);
        height = Number(resMatch[2]);
      }
      resolve({
        durationSec: Number.isFinite(durationSec) ? durationSec : null,
        width: Number.isFinite(width) ? width : null,
        height: Number.isFinite(height) ? height : null,
      });
    });
  });
}

function transcodeVideoWithFfmpeg({
  rawPath,
  outPath,
  targetShortSide = 720,
  durationSec = 180,
  keepAudio = true,
  onProgress,
  jobCtx,
}) {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegBinary();
    const safeDur = Math.max(10, Number(durationSec) || 180);
    const audioBps = 96_000;
    const maxVBps = targetShortSide >= 1080 ? 5_000_000 : 3_200_000;
    const budgetVBps = Math.floor((165 * 1024 * 1024 * 8) / safeDur - audioBps);
    const vBps = Math.max(600_000, Math.min(maxVBps, budgetVBps));
    const vKbps = Math.round(vBps / 1000);
    const maxKbps = Math.round(vKbps * 1.25);
    const bufKbps = vKbps * 2;
    const scaleFilter = `scale='if(gt(iw,ih),-2,min(iw,${targetShortSide}))':'if(gt(iw,ih),min(ih,${targetShortSide}),-2)'`;

    const ffmpegThreads = String(process.env.FFMPEG_THREADS || '1');
    const args = [
      '-y',
      '-hide_banner',
      '-threads',
      ffmpegThreads,
      '-i',
      rawPath,
      '-vf',
      scaleFilter,
      '-r',
      '30',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      ffmpegThreads,
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      `${vKbps}k`,
      '-maxrate',
      `${maxKbps}k`,
      '-bufsize',
      `${bufKbps}k`,
      '-movflags',
      '+faststart',
    ];
    if (keepAudio) {
      args.push('-c:a', 'aac', '-b:a', '96k');
    } else {
      args.push('-an');
    }
    args.push(outPath);

    const child = spawn(ffmpegBin, args, { cwd: ROOT_DIR });
    try { if (child.pid) os.setPriority(child.pid, 10); } catch {}
    if (jobCtx) jobCtx.child = child;
    let stderrTail = '';

    const hardTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error('Server video downsizing timed out.'));
    }, 20 * 60 * 1000);

    child.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      stderrTail = (stderrTail + txt).slice(-4096);
      if (typeof onProgress === 'function' && safeDur > 0) {
        const tm = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(txt);
        if (tm) {
          const curSec = Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]);
          const pct = Math.max(0, Math.min(99, Math.round((curSec / safeDur) * 100)));
          onProgress(pct);
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(hardTimer);
      reject(new Error(`Failed to launch ffmpeg: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(hardTimer);
      if (jobCtx && jobCtx.cancelled) {
        return reject(new Error('Cancelled by user.'));
      }
      if (code !== 0) {
        return reject(new Error(extractConciseError(stderrTail, code)));
      }
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
        return reject(new Error('ffmpeg produced an empty video file.'));
      }
      resolve(outPath);
    });
  });
}

function removeChunkUploadDir(uploadId) {
  if (!ANALYTICS_UPLOAD_ID_RE.test(uploadId)) return;
  const dir = path.join(ANALYTICS_UPLOADS_DIR, uploadId);
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
}

function saveChunkSessionMeta(session) {
  if (!session || !session.uploadDir) return;
  const metaPath = path.join(session.uploadDir, 'session.json');
  const tmpPath = `${metaPath}.tmp`;
  const payload = JSON.stringify({
    uploadId: session.uploadId,
    filename: session.filename,
    ext: session.ext,
    declaredSize: session.declaredSize,
    totalChunks: session.totalChunks,
    skipServerDownsize: session.skipServerDownsize,
    analysisMode: session.analysisMode,
    preset: session.preset,
    filters: session.filters,
    courtCorners: session.courtCorners,
    deferStart: session.deferStart,
    keepAudio: session.keepAudio,
    createdAt: session.createdAt,
  });
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, metaPath);
  } catch (err) {
    console.warn(`Failed persisting chunk session ${session.uploadId}:`, err.message);
  }
}

function getOrLoadChunkSession(uploadId) {
  if (!ANALYTICS_UPLOAD_ID_RE.test(uploadId)) return null;
  const existing = activeChunkUploads.get(uploadId);
  if (existing) return existing;

  const uploadDir = path.join(ANALYTICS_UPLOADS_DIR, uploadId);
  const metaPath = path.join(uploadDir, 'session.json');
  if (!fs.existsSync(metaPath)) return null;

  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (!meta || meta.uploadId !== uploadId) return null;

    const chunks = new Map();
    let receivedBytes = 0;
    for (const entry of fs.readdirSync(uploadDir)) {
      const m = /^chunk_(\d+)\.part$/.exec(entry);
      if (!m) continue;
      const idx = Number(m[1]);
      if (!Number.isInteger(idx) || idx < 0) continue;
      try {
        const st = fs.statSync(path.join(uploadDir, entry));
        chunks.set(idx, st.size);
        receivedBytes += st.size;
      } catch {
        // ignore unreadable part
      }
    }

    const restored = {
      uploadId,
      uploadDir,
      rawPath: path.join(uploadDir, `raw${meta.ext || '.mp4'}`),
      filename: meta.filename || 'video.mp4',
      ext: meta.ext || '.mp4',
      declaredSize: Number(meta.declaredSize) || 0,
      totalChunks: Number.isInteger(meta.totalChunks) ? meta.totalChunks : null,
      chunks,
      receivedBytes,
      writingChunks: new Set(),
      skipServerDownsize: Boolean(meta.skipServerDownsize),
      analysisMode: meta.analysisMode || 'full',
      preset: meta.preset || 'balanced',
      filters: meta.filters || parseAnalyticsFilters(new URLSearchParams()),
      courtCorners: Array.isArray(meta.courtCorners) ? meta.courtCorners : null,
      deferStart: Boolean(meta.deferStart),
      keepAudio: meta.keepAudio !== false,
      createdAt: Number(meta.createdAt) || Date.now(),
    };
    activeChunkUploads.set(uploadId, restored);
    return restored;
  } catch (err) {
    console.warn(`Failed restoring chunk session ${uploadId}:`, err.message);
    return null;
  }
}

function assembleChunksToFile(uploadDir, sortedIndices, outPath) {
  return new Promise((resolve, reject) => {
    const outStream = fs.createWriteStream(outPath);
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { outStream.destroy(); } catch {}
      reject(err);
    };
    outStream.on('error', fail);

    (async () => {
      for (const idx of sortedIndices) {
        const partPath = path.join(uploadDir, `chunk_${String(idx).padStart(5, '0')}.part`);
        await new Promise((resPart, rejPart) => {
          const rs = fs.createReadStream(partPath);
          rs.on('error', rejPart);
          rs.on('end', resPart);
          rs.pipe(outStream, { end: false });
        });
        try { fs.unlinkSync(partPath); } catch {}
      }
      if (settled) return;
      outStream.end(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    })().catch(fail);
  });
}

async function handleInitChunkUpload(req, res) {
  await ensureAnalyticsHydrated();
  if (checkRateLimit(uploadRateLimits, req, ANALYTICS_UPLOAD_WINDOW_MS, ANALYTICS_UPLOAD_MAX_REQUESTS)) {
    return sendJson(res, 429, { error: 'Too many uploads. Please wait before trying again.' });
  }

  let body;
  try {
    body = await readJsonBody(req, 64 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const analysisMode = String(body.analysisMode || 'full').toLowerCase();
  if (!ANALYTICS_MODES.has(analysisMode)) {
    return sendJson(res, 400, { error: 'Invalid analysisMode. Allowed: full, dupr_only.' });
  }
  if (analysisMode === 'full' && analyticsQueue.length >= ANALYTICS_MAX_QUEUE_DEPTH) {
    return sendJson(res, 503, { error: 'Analysis queue is full (max 10 queued jobs). Please try again shortly.' });
  }
  if (analysisMode === 'dupr_only' && activeDuprJobs.size >= DUPR_MAX_CONCURRENT) {
    return sendJson(res, 503, { error: 'AI DUPR rating queue is busy. Please try again in a minute.' });
  }

  const safeFilename = sanitizeFilename(body.filename || '');
  const ext = path.extname(safeFilename).toLowerCase();
  if (!body.filename || !ANALYTICS_ALLOWED_EXTS.has(ext)) {
    return sendJson(res, 400, { error: 'Invalid or unsupported video extension. Allowed: .mp4, .mov, .webm.' });
  }

  const declaredSize = Number(body.fileSizeBytes);
  if (!Number.isFinite(declaredSize) || declaredSize <= 0) {
    return sendJson(res, 400, { error: 'Valid fileSizeBytes is required.' });
  }
  if (declaredSize > ANALYTICS_MAX_RAW_UPLOAD_BYTES) {
    return sendJson(res, 413, { error: 'Raw video exceeds maximum 4 GB limit.' });
  }

  const totalChunksRaw = Number(body.totalChunks);
  const totalChunks = Number.isInteger(totalChunksRaw) && totalChunksRaw > 0 && totalChunksRaw <= 1024
    ? totalChunksRaw
    : null;

  const preset = String(body.preset || 'balanced').toLowerCase();
  if (!ANALYTICS_PRESETS.has(preset)) {
    return sendJson(res, 400, { error: 'Invalid preset. Allowed: balanced, fast, full.' });
  }

  const parsedCorners = body.courtCorners
    ? parseCourtCorners(JSON.stringify(body.courtCorners))
    : { valid: true, corners: null };
  if (!parsedCorners.valid) {
    return sendJson(res, 400, { error: parsedCorners.error });
  }

  const filtersRaw = Array.isArray(body.filters) ? body.filters.join(',') : null;
  const filters = filtersRaw !== null
    ? parseAnalyticsFilters(new URLSearchParams([['filters', filtersRaw]]))
    : parseAnalyticsFilters(new URLSearchParams());

  const uploadId = `upl_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const uploadDir = path.join(ANALYTICS_UPLOADS_DIR, uploadId);
  const rawPath = path.join(uploadDir, `raw${ext}`);

  try {
    fs.mkdirSync(uploadDir, { recursive: true });
  } catch (err) {
    return sendJson(res, 500, { error: `Failed to initialize chunk upload: ${err.message}` });
  }

  const session = {
    uploadId,
    uploadDir,
    rawPath,
    filename: safeFilename,
    ext,
    declaredSize,
    totalChunks,
    chunks: new Map(),
    receivedBytes: 0,
    writingChunks: new Set(),
    skipServerDownsize: Boolean(body.skipServerDownsize),
    analysisMode,
    preset,
    filters,
    courtCorners: analysisMode === 'dupr_only' ? null : parsedCorners.corners,
    deferStart: Boolean(body.deferStart),
    keepAudio: body.keepAudio !== false,
    createdAt: Date.now(),
  };
  activeChunkUploads.set(uploadId, session);
  saveChunkSessionMeta(session);

  sendJson(res, 201, {
    uploadId,
    chunkSizeBytes: ANALYTICS_CHUNK_BYTES,
  });
}

function handleUploadChunk(req, res, uploadId, parsedUrl) {
  const session = getOrLoadChunkSession(uploadId);
  if (!session) {
    return sendJson(res, 404, { error: 'Upload session not found or expired.' });
  }
  if (!(session.writingChunks instanceof Set)) {
    session.writingChunks = new Set();
  }
  const chunkIndex = Number(parsedUrl.searchParams.get('index'));
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 1023) {
    return sendJson(res, 400, { error: 'Chunk index must be an integer between 0 and 1023.' });
  }
  if (session.writingChunks.has(chunkIndex)) {
    return sendJson(res, 409, { error: `Chunk ${chunkIndex} is already uploading.` });
  }
  if (session.totalChunks && chunkIndex >= session.totalChunks) {
    return sendJson(res, 400, { error: `Chunk index ${chunkIndex} out of range (totalChunks=${session.totalChunks}).` });
  }

  const chunkLen = Number(req.headers['content-length']);
  if (Number.isFinite(chunkLen) && chunkLen > ANALYTICS_MAX_CHUNK_BYTES) {
    return sendJson(res, 413, { error: 'Chunk exceeds 20 MB maximum chunk size.' });
  }

  const padIdx = String(chunkIndex).padStart(5, '0');
  const tmpPath = path.join(session.uploadDir, `chunk_${padIdx}.tmp`);
  const partPath = path.join(session.uploadDir, `chunk_${padIdx}.part`);

  session.writingChunks.add(chunkIndex);
  const ws = fs.createWriteStream(tmpPath, { flags: 'w' });
  let chunkBytes = 0;
  let aborted = false;

  const prevBytesForChunk = session.chunks.get(chunkIndex) || 0;
  const existingWithoutChunk = session.receivedBytes - prevBytesForChunk;

  const failChunk = (statusCode, msg) => {
    if (aborted) return;
    aborted = true;
    session.writingChunks.delete(chunkIndex);
    try { ws.destroy(); } catch {}
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    if (!res.headersSent) {
      sendJson(res, statusCode, { error: msg }, { Connection: 'close' }, () => req.destroy());
    }
  };

  ws.on('error', (err) => failChunk(500, `Chunk write failed: ${err.message}`));
  ws.on('drain', () => {
    if (!aborted) req.resume();
  });

  req.on('data', (chunk) => {
    if (aborted) return;
    chunkBytes += chunk.length;
    if (chunkBytes > ANALYTICS_MAX_CHUNK_BYTES) {
      return failChunk(413, 'Chunk exceeds 20 MB maximum chunk size.');
    }
    if (existingWithoutChunk + chunkBytes > ANALYTICS_MAX_RAW_UPLOAD_BYTES) {
      return failChunk(413, 'Total uploaded file exceeds 4 GB maximum limit.');
    }
    if (!ws.write(chunk)) {
      req.pause();
    }
  });

  req.on('error', (err) => failChunk(400, `Chunk stream error: ${err.message}`));
  req.on('aborted', () => failChunk(499, 'Chunk upload aborted.'));
  res.on('close', () => {
    if (!res.writableEnded && !aborted) {
      failChunk(499, 'Client disconnected.');
    }
  });
  req.on('end', () => {
    if (aborted) return;
    ws.end(() => {
      if (aborted) return;
      try {
        fs.renameSync(tmpPath, partPath);
      } catch (renameErr) {
        return failChunk(500, `Failed committing chunk: ${renameErr.message}`);
      }
      session.writingChunks.delete(chunkIndex);
      session.chunks.set(chunkIndex, chunkBytes);
      let totalReceived = 0;
      for (const size of session.chunks.values()) totalReceived += size;
      session.receivedBytes = totalReceived;

      sendJson(res, 200, {
        uploadId,
        chunkIndex,
        chunkBytes,
        receivedBytes: session.receivedBytes,
      });
    });
  });
}

async function handleCompleteChunkUpload(req, res, uploadId) {
  await ensureAnalyticsHydrated();
  const session = getOrLoadChunkSession(uploadId);
  if (!session) {
    return sendJson(res, 404, { error: 'Upload session not found or already completed.' });
  }
  if (session.writingChunks instanceof Set && session.writingChunks.size > 0) {
    return sendJson(res, 409, { error: 'Chunk write is still in progress.' });
  }

  const sortedIndices = Array.from(session.chunks.keys()).sort((a, b) => a - b);
  if (sortedIndices.length === 0) {
    activeChunkUploads.delete(uploadId);
    removeChunkUploadDir(uploadId);
    return sendJson(res, 400, { error: 'No uploaded chunks found.' });
  }

  const expectedCount = session.totalChunks || (sortedIndices[sortedIndices.length - 1] + 1);
  if (sortedIndices.length !== expectedCount) {
    return sendJson(res, 400, {
      error: `Missing uploaded chunks (${sortedIndices.length}/${expectedCount} received). Please retry.`,
    });
  }
  for (let i = 0; i < expectedCount; i++) {
    if (sortedIndices[i] !== i) {
      return sendJson(res, 400, { error: `Missing chunk index ${i}. Please retry.` });
    }
  }

  let totalBytes = 0;
  for (const idx of sortedIndices) {
    totalBytes += session.chunks.get(idx) || 0;
  }
  if (totalBytes <= 0) {
    activeChunkUploads.delete(uploadId);
    removeChunkUploadDir(uploadId);
    return sendJson(res, 400, { error: 'Uploaded file is empty.' });
  }
  if (totalBytes > ANALYTICS_MAX_RAW_UPLOAD_BYTES) {
    activeChunkUploads.delete(uploadId);
    removeChunkUploadDir(uploadId);
    return sendJson(res, 413, { error: 'Total uploaded file exceeds 4 GB maximum limit.' });
  }

  activeChunkUploads.delete(uploadId);

  const isDuprOnly = session.analysisMode === 'dupr_only';
  const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const jobDir = path.join(ANALYTICS_JOBS_DIR, jobId);
  const outMp4Path = path.join(jobDir, 'input.mp4');

  try {
    fs.mkdirSync(jobDir, { recursive: true });
  } catch (err) {
    removeChunkUploadDir(uploadId);
    return sendJson(res, 500, { error: `Failed to prepare job directory: ${err.message}` });
  }

  // Fast Path: browser already shrunk video <= 200 MB (or small raw upload > 8 MB)
  if (session.skipServerDownsize && totalBytes <= ANALYTICS_MAX_UPLOAD_BYTES) {
    const directInputPath = path.join(jobDir, `input${session.ext}`);
    try {
      await assembleChunksToFile(session.uploadDir, sortedIndices, directInputPath);
    } catch (asmErr) {
      removeChunkUploadDir(uploadId);
      removeJobDir(jobId);
      return sendJson(res, 500, { error: `Failed to assemble uploaded chunks: ${asmErr.message}` });
    }
    removeChunkUploadDir(uploadId);

    if (session.analysisMode === 'full' && analyticsQueue.length >= ANALYTICS_MAX_QUEUE_DEPTH) {
      removeJobDir(jobId);
      return sendJson(res, 503, { error: 'Analysis queue is full (max 10 queued jobs). Please try again shortly.' });
    }

    const job = {
      id: jobId,
      analysisMode: session.analysisMode,
      status: isDuprOnly && session.deferStart ? 'uploaded' : 'queued',
      stage: isDuprOnly && session.deferStart ? 'uploaded' : 'queued',
      percent: 0,
      processedFrames: 0,
      totalFrames: 0,
      etaSec: null,
      filename: session.filename,
      ext: session.ext,
      fileSizeBytes: totalBytes,
      preset: isDuprOnly ? 'dupr_only' : session.preset,
      courtCorners: isDuprOnly ? null : session.courtCorners,
      filters: session.filters,
      deferStart: Boolean(session.deferStart),
      duprStatus: 'idle',
      duprStageLabel: null,
      duprProgressPct: 0,
      duprError: null,
      duprConfig: null,
      duprSummary: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
      error: null,
      summary: null,
    };

    analyticsJobs.set(jobId, job);
    if (isDuprOnly && session.deferStart) {
      saveAnalyticsIndex();
      if (r2.isEnabled()) {
        syncJobArtifactsToR2(job, { purgeLocal: false });
      }
      return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
    }

    if (!isDuprOnly && session.deferStart) {
      let extracted = [];
      try {
        const ffmpegBin = resolveFfmpegBinary();
        const info = await probeVideoInfoFfmpeg(directInputPath, ffmpegBin);
        extracted = await extractPreviewFramesLocal(ffmpegBin, directInputPath, jobDir, info.durationSec || 0);
      } catch (err) {
        console.warn('Instant EC2 preview extraction failed (small upload):', err && err.message);
      }
      if (extracted.includes('reference_frame.jpg')) {
        if (isRemoteWorkerMode()) {
          try {
            await stageRemoteAwaitingCornersJob(job, directInputPath, {
              needsOptimize: false,
              extractedFrameNames: extracted,
              jobDir,
            });
            return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
          } catch (err) {
            analyticsJobs.delete(jobId);
            removeJobDir(jobId);
            return sendJson(res, 502, { error: `Failed handing off preview to Cloud R2: ${err.message}` });
          }
        }
        job.status = 'awaiting_corners';
        job.stage = 'awaiting_corners';
        job.percent = 100;
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: false });
        }
        return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
      }
      if (!isRemoteWorkerMode()) {
        job.status = 'awaiting_corners';
        job.stage = 'awaiting_corners';
        job.percent = 100;
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: false });
        }
        return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
      }
    }

    if (isRemoteWorkerMode()) {
      try {
        await enqueueRemoteAnalyticsJob(job, directInputPath, { needsOptimize: false });
        return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
      } catch (err) {
        analyticsJobs.delete(jobId);
        removeJobDir(jobId);
        return sendJson(res, 502, { error: `Failed handing off video to Cloud R2: ${err.message}` });
      }
    }

    analyticsQueue.push(jobId);
    saveAnalyticsIndex();
    processNextAnalyticsJob();
    return sendJson(res, 201, { job: serializeAnalyticsJob(job) });
  }

  // Server Downsize Path: assemble raw chunks then offload (remote) or transcode on EC2 (local)
  try {
    await assembleChunksToFile(session.uploadDir, sortedIndices, session.rawPath);
  } catch (asmErr) {
    removeChunkUploadDir(uploadId);
    removeJobDir(jobId);
    return sendJson(res, 500, { error: `Failed to assemble uploaded chunks: ${asmErr.message}` });
  }

  if (isRemoteWorkerMode()) {
    const remoteOptJob = {
      id: jobId,
      analysisMode: session.analysisMode,
      status: 'queued',
      stage: 'queued',
      percent: 0,
      processedFrames: 0,
      totalFrames: 0,
      etaSec: null,
      filename: session.filename,
      ext: session.ext,
      fileSizeBytes: totalBytes,
      preset: isDuprOnly ? 'dupr_only' : session.preset,
      courtCorners: isDuprOnly ? null : session.courtCorners,
      filters: session.filters,
      deferStart: Boolean(session.deferStart),
      keepAudio: session.keepAudio !== false,
      duprStatus: 'idle',
      duprStageLabel: null,
      duprProgressPct: 0,
      duprError: null,
      duprConfig: null,
      duprSummary: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
      error: null,
      summary: null,
    };
    analyticsJobs.set(jobId, remoteOptJob);
    if (!isDuprOnly && session.deferStart) {
      let extracted = [];
      try {
        fs.mkdirSync(jobDir, { recursive: true });
        const ffmpegBin = resolveFfmpegBinary();
        const info = await probeVideoInfoFfmpeg(session.rawPath, ffmpegBin);
        extracted = await extractPreviewFramesLocal(ffmpegBin, session.rawPath, jobDir, info.durationSec || 0);
      } catch (err) {
        console.warn('Instant EC2 preview extraction failed (large upload):', err && err.message);
      }
      if (extracted.includes('reference_frame.jpg')) {
        try {
          await stageRemoteAwaitingCornersJob(remoteOptJob, session.rawPath, {
            needsOptimize: true,
            inputName: `raw${session.ext || '.mp4'}`,
            extractedFrameNames: extracted,
            jobDir,
          });
          removeChunkUploadDir(uploadId);
          return sendJson(res, 201, { job: serializeAnalyticsJob(remoteOptJob) });
        } catch (err) {
          analyticsJobs.delete(jobId);
          removeChunkUploadDir(uploadId);
          removeJobDir(jobId);
          return sendJson(res, 502, { error: `Failed handing off preview video to Cloud R2: ${err.message}` });
        }
      }
    }
    try {
      await enqueueRemoteAnalyticsJob(remoteOptJob, session.rawPath, {
        needsOptimize: true,
        inputName: `raw${session.ext || '.mp4'}`,
      });
      removeChunkUploadDir(uploadId);
      return sendJson(res, 202, { job: serializeAnalyticsJob(remoteOptJob) });
    } catch (err) {
      analyticsJobs.delete(jobId);
      removeChunkUploadDir(uploadId);
      removeJobDir(jobId);
      return sendJson(res, 502, { error: `Failed handing off raw video to Cloud R2: ${err.message}` });
    }
  }

  const job = {
    id: jobId,
    analysisMode: session.analysisMode,
    status: 'processing',
    stage: 'optimizing',
    percent: 2,
    processedFrames: 0,
    totalFrames: 0,
    etaSec: null,
    filename: session.filename,
    ext: '.mp4',
    fileSizeBytes: totalBytes,
    preset: isDuprOnly ? 'dupr_only' : session.preset,
    courtCorners: session.courtCorners,
    filters: session.filters,
    duprStatus: 'idle',
    duprStageLabel: null,
    duprProgressPct: 0,
    duprError: null,
    duprConfig: null,
    duprSummary: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
    error: null,
    summary: null,
  };

  analyticsJobs.set(jobId, job);
  saveAnalyticsIndex();
  sendJson(res, 202, { job: serializeAnalyticsJob(job) });

  const optCtx = { cancelled: false, child: null };
  activeOptimizeJobs.set(jobId, optCtx);

  (async () => {
    try {
      const ffmpegBin = resolveFfmpegBinary();
      const info = await probeVideoInfoFfmpeg(session.rawPath, ffmpegBin);
      if (optCtx.cancelled || !analyticsJobs.has(jobId)) return;

      const maxDur = isDuprOnly ? ANALYTICS_MAX_DURATION_DUPR_SEC : ANALYTICS_MAX_DURATION_FULL_SEC;
      if (info.durationSec !== null && info.durationSec > maxDur) {
        throw new Error(
          isDuprOnly
            ? 'Video exceeds 20-minute maximum limit for AI DUPR Rating.'
            : 'Video exceeds 15-minute maximum limit for Full Video Analytics.'
        );
      }

      const targetShortSide = !isDuprOnly && session.preset === 'full' ? 1080 : 720;
      const keepAudio = session.keepAudio !== false;

      await transcodeVideoWithFfmpeg({
        rawPath: session.rawPath,
        outPath: outMp4Path,
        targetShortSide,
        durationSec: info.durationSec || 180,
        keepAudio,
        jobCtx: optCtx,
        onProgress: (pct) => {
          if (optCtx.cancelled || !analyticsJobs.has(jobId)) return;
          job.percent = Math.max(2, Math.min(99, pct));
        },
      });

      if (optCtx.cancelled || !analyticsJobs.has(jobId)) return;

      const finalSize = fs.statSync(outMp4Path).size;
      job.fileSizeBytes = finalSize;
      job.ext = '.mp4';

      if (isDuprOnly && session.deferStart) {
        job.status = 'uploaded';
        job.stage = 'uploaded';
        job.percent = 100;
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: false });
        }
      } else if (!isDuprOnly && session.deferStart) {
        const refPath = path.join(jobDir, 'reference_frame.jpg');
        await extractReferenceFrameLocal(ffmpegBin, outMp4Path, refPath, info.durationSec || 0);
        job.status = 'awaiting_corners';
        job.stage = 'awaiting_corners';
        job.percent = 100;
        saveAnalyticsIndex();
        if (r2.isEnabled()) {
          syncJobArtifactsToR2(job, { purgeLocal: false });
        }
      } else {
        job.status = 'queued';
        job.stage = 'queued';
        job.percent = 0;
        analyticsQueue.push(jobId);
        saveAnalyticsIndex();
        processNextAnalyticsJob();
      }
    } catch (err) {
      if (optCtx.cancelled || !analyticsJobs.has(jobId)) return;
      job.status = 'failed';
      job.stage = 'failed';
      job.error = String(err?.message || 'Server video downsizing failed.').slice(0, 350);
      job.completedAt = new Date().toISOString();
      removeJobDir(jobId);
      saveAnalyticsIndex();
    } finally {
      activeOptimizeJobs.delete(jobId);
      removeChunkUploadDir(uploadId);
    }
  })();
}

function handleAbortChunkUpload(req, res, uploadId) {
  activeChunkUploads.delete(uploadId);
  removeChunkUploadDir(uploadId);
  sendJson(res, 200, { ok: true });
}

function recordWorkerPresence(body = {}) {
  const workerId = String(body.workerId || 'win-worker-default').slice(0, 64);
  const name = String(body.name || body.hostname || 'Windows Worker').slice(0, 64);
  const activeJobId = body.activeJobId && ANALYTICS_JOB_ID_RE.test(String(body.activeJobId))
    ? String(body.activeJobId)
    : null;
  const prev = remoteWorkers.get(workerId);
  const engineVersion = body.engineVersion !== undefined
    ? (Number(body.engineVersion) || 0)
    : (prev && Number(prev.engineVersion)) || 0;
  const hasGpu = body.hasGpu !== undefined
    ? Boolean(body.hasGpu)
    : Boolean(prev && prev.hasGpu);
  const nowMs = Date.now();
  remoteWorkers.set(workerId, {
    workerId,
    name,
    activeJobId,
    engineVersion,
    hasGpu,
    lastSeenMs: nowMs,
    lastSeenAt: new Date(nowMs).toISOString(),
  });
  return { workerId, name, activeJobId, engineVersion, hasGpu, nowMs };
}

async function handleWorkerHeartbeat(req, res) {
  if (!verifyWorkerAuth(req)) {
    return sendJson(res, 401, { error: 'Unauthorized worker.' });
  }
  await ensureAnalyticsHydrated();
  let body = {};
  try {
    body = await readJsonBody(req, 32 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const { activeJobId, nowMs } = recordWorkerPresence(body);
  let cancelled = false;
  if (activeJobId) {
    const job = analyticsJobs.get(activeJobId);
    if (!job || job.status !== 'processing') {
      cancelled = true;
    } else {
      job.lastHeartbeatAt = nowMs;
    }
  }
  sendJson(res, 200, {
    ok: true,
    executionMode: getAnalyticsExecutionMode(),
    queueLength: analyticsQueue.length,
    cancelled,
  });
}

async function handleWorkerClaim(req, res) {
  if (!verifyWorkerAuth(req)) {
    return sendJson(res, 401, { error: 'Unauthorized worker.' });
  }
  await ensureAnalyticsHydrated();
  if (!r2.isEnabled()) {
    return sendJson(res, 503, { error: 'Cloudflare R2 is not configured on server.' });
  }

  let body = {};
  try {
    body = await readJsonBody(req, 32 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const { workerId, name, engineVersion: myVersion, hasGpu: myHasGpu, nowMs } = recordWorkerPresence(body);

  // Peek next queued remote job WITHOUT popping yet so better workers claim first
  let nextJob = null;
  for (const candId of analyticsQueue) {
    const cand = analyticsJobs.get(candId);
    if (cand && cand.status === 'queued' && cand.r2InputFile) {
      nextJob = cand;
      break;
    }
  }
  if (!nextJob) {
    const candidates = Array.from(analyticsJobs.values())
      .filter((j) => j.status === 'queued' && j.r2InputFile)
      .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
    nextJob = candidates[0] || null;
  }

  if (!nextJob) {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  // Defer up to 15s if a newer engineVersion or GPU idle worker is online
  const jobAgeMs = nowMs - (Number(nextJob.queuedAtMs) || Date.parse(nextJob.createdAt) || nowMs);
  const hasBetterWorker = Array.from(remoteWorkers.values()).some((w) => {
    if (w.workerId === workerId) return false;
    if (nowMs - w.lastSeenMs > WORKER_ONLINE_TTL_MS) return false;
    if (w.activeJobId) return false;
    const wVer = Number(w.engineVersion) || 0;
    const wGpu = Boolean(w.hasGpu);
    return wVer > myVersion || (wVer === myVersion && wGpu && !myHasGpu);
  });
  if (hasBetterWorker && jobAgeMs < 15000) {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const qPos = analyticsQueue.indexOf(nextJob.id);
  if (qPos >= 0) analyticsQueue.splice(qPos, 1);

  nextJob.status = 'processing';
  nextJob.stage = nextJob.needsOptimize ? 'optimizing' : 'analyzing';
  nextJob.workerId = workerId;
  nextJob.workerName = name;
  nextJob.claimedAt = new Date(nowMs).toISOString();
  nextJob.lastHeartbeatAt = nowMs;
  nextJob.remoteAttempts = (Number(nextJob.remoteAttempts) || 0) + 1;
  nextJob.percent = Math.max(1, Number(nextJob.percent) || 1);
  saveAnalyticsIndex();

  const wEntry = remoteWorkers.get(workerId);
  if (wEntry) wEntry.activeJobId = nextJob.id;

  const inputUrl = r2.presignGetUrl(r2.objectKey(nextJob.id, nextJob.r2InputFile), { expiresSec: 7200 });
  const uploadUrls = {};
  for (const name of REMOTE_PUT_ASSET_NAMES) {
    uploadUrls[name] = r2.presignPutUrl(r2.objectKey(nextJob.id, name), { expiresSec: 7200 });
  }

  sendJson(res, 200, {
    job: {
      id: nextJob.id,
      filename: nextJob.filename,
      ext: nextJob.ext || path.extname(nextJob.r2InputFile) || '.mp4',
      analysisMode: nextJob.analysisMode || 'full',
      preset: nextJob.preset || 'balanced',
      filters: nextJob.filters || {},
      courtCorners: Array.isArray(nextJob.courtCorners) ? nextJob.courtCorners : null,
      needsOptimize: Boolean(nextJob.needsOptimize),
      deferStart: Boolean(nextJob.deferStart),
      keepAudio: nextJob.filters ? nextJob.filters.keep_audio !== false : true,
      r2InputFile: nextJob.r2InputFile,
      inputUrl,
      uploadUrls,
    },
  });
}

async function handleWorkerJobProgress(req, res, jobId) {
  if (!verifyWorkerAuth(req)) {
    return sendJson(res, 401, { error: 'Unauthorized worker.' });
  }
  await ensureAnalyticsHydrated();
  let body = {};
  try {
    body = await readJsonBody(req, 32 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  recordWorkerPresence({ ...body, activeJobId: jobId });
  const job = analyticsJobs.get(jobId);
  if (!job || job.status !== 'processing') {
    return sendJson(res, 404, { cancelled: true, error: 'Job cancelled or not processing.' });
  }

  if (typeof body.stage === 'string' && body.stage) job.stage = body.stage;
  if (Number.isFinite(Number(body.percent))) {
    job.percent = Math.max(0, Math.min(100, Number(Number(body.percent).toFixed(1))));
  }
  if (Number.isFinite(Number(body.processedFrames))) job.processedFrames = Number(body.processedFrames);
  if (Number.isFinite(Number(body.totalFrames))) job.totalFrames = Number(body.totalFrames);
  if (body.etaSec !== undefined && body.etaSec !== null && Number.isFinite(Number(body.etaSec))) {
    job.etaSec = Math.max(0, Math.round(Number(body.etaSec)));
  }
  job.lastHeartbeatAt = Date.now();

  sendJson(res, 200, { ok: true, cancelled: false });
}

async function handleWorkerJobComplete(req, res, jobId) {
  if (!verifyWorkerAuth(req)) {
    return sendJson(res, 401, { error: 'Unauthorized worker.' });
  }
  await ensureAnalyticsHydrated();
  let body = {};
  try {
    body = await readJsonBody(req, 1024 * 1024);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  recordWorkerPresence({ ...body, activeJobId: null });
  const job = analyticsJobs.get(jobId);
  if (!job) {
    return sendJson(res, 404, { error: 'Analytics job not found.' });
  }

  const prevInputFile = job.r2InputFile;
  const finalStatus = String(body.status || '').toLowerCase();
  const uploadedFiles = Array.isArray(body.uploadedFiles) ? body.uploadedFiles.map(String) : [];

  if (finalStatus === 'uploaded') {
    job.status = 'uploaded';
    job.stage = 'uploaded';
    job.percent = 100;
    job.etaSec = 0;
    job.ext = '.mp4';
    if (Number.isFinite(Number(body.fileSizeBytes)) && Number(body.fileSizeBytes) > 0) {
      job.fileSizeBytes = Number(body.fileSizeBytes);
    }
    job.r2Synced = true;
    job.r2VideoFile = 'input.mp4';
    job.r2Files = Array.from(new Set(['input.mp4', ...uploadedFiles])).sort();
    job.r2InputFile = null;
    job.needsOptimize = false;
    job.workerId = null;
    job.lastHeartbeatAt = null;
    saveAnalyticsIndex();
    if (prevInputFile && prevInputFile !== 'input.mp4' && r2.isEnabled()) {
      r2.deleteObject(r2.objectKey(jobId, prevInputFile)).catch(() => {});
    }
    return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
  }

  if (finalStatus === 'awaiting_corners') {
    job.status = 'awaiting_corners';
    job.stage = 'awaiting_corners';
    job.percent = 100;
    job.etaSec = 0;
    if (uploadedFiles.includes('input.mp4') || body.keepNeedsOptimize === false) {
      job.needsOptimize = false;
    }
    job.workerId = null;
    job.lastHeartbeatAt = null;
    if (Number.isFinite(Number(body.fileSizeBytes)) && Number(body.fileSizeBytes) > 0) {
      job.fileSizeBytes = Number(body.fileSizeBytes);
    }
    if (uploadedFiles.includes('input.mp4')) {
      job.ext = '.mp4';
      job.r2InputFile = 'input.mp4';
      if (prevInputFile && prevInputFile !== 'input.mp4' && r2.isEnabled()) {
        r2.deleteObject(r2.objectKey(jobId, prevInputFile)).catch(() => {});
      }
    }
    job.r2Synced = true;
    job.r2Files = Array.from(new Set([...(Array.isArray(job.r2Files) ? job.r2Files : []), ...uploadedFiles])).sort();
    saveAnalyticsIndex();
    return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
  }

  if (finalStatus === 'completed') {
    job.status = 'completed';
    job.stage = 'completed';
    job.percent = 100;
    job.etaSec = 0;
    job.error = null;
    job.completedAt = new Date().toISOString();
    if (body.summary && typeof body.summary === 'object') {
      job.summary = body.summary;
    }
    if (Number.isFinite(Number(body.fileSizeBytes)) && Number(body.fileSizeBytes) > 0) {
      job.fileSizeBytes = Number(body.fileSizeBytes);
    }
    job.r2Synced = true;
    job.r2VideoFile = uploadedFiles.includes('Main_overlay.mp4') || !prevInputFile
      ? 'Main_overlay.mp4'
      : prevInputFile;
    const cleanedExisting = (Array.isArray(job.r2Files) ? job.r2Files : [])
      .filter((n) => n !== prevInputFile);
    job.r2Files = Array.from(new Set([...cleanedExisting, ...uploadedFiles])).sort();
    job.r2InputFile = null;
    job.needsOptimize = false;
    job.workerId = null;
    job.lastHeartbeatAt = null;
    saveAnalyticsIndex();
    pruneAnalyticsJobs();
    if (prevInputFile && !uploadedFiles.includes(prevInputFile) && r2.isEnabled()) {
      r2.deleteObject(r2.objectKey(jobId, prevInputFile)).catch(() => {});
    }
    return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
  }

  job.status = 'failed';
  job.stage = 'failed';
  job.error = String(body.error || 'Windows worker failed during processing.').slice(0, 350);
  job.completedAt = new Date().toISOString();
  job.r2InputFile = null;
  job.workerId = null;
  job.lastHeartbeatAt = null;
  saveAnalyticsIndex();
  pruneAnalyticsJobs();
  if (prevInputFile && r2.isEnabled()) {
    r2.deleteObject(r2.objectKey(jobId, prevInputFile)).catch(() => {});
  }
  return sendJson(res, 200, { job: serializeAnalyticsJob(job) });
}

setInterval(() => {
  if (!isRemoteWorkerMode()) return;
  const now = Date.now();
  let dirty = false;
  for (const job of analyticsJobs.values()) {
    if (job.status !== 'processing' || !job.workerId) continue;
    const lastBeat = Number(job.lastHeartbeatAt) || Date.parse(job.claimedAt) || 0;
    if (!lastBeat || now - lastBeat <= REMOTE_LEASE_TIMEOUT_MS) continue;
    const attempts = Number(job.remoteAttempts) || 1;
    if (attempts < REMOTE_MAX_ATTEMPTS && job.r2InputFile) {
      job.status = 'queued';
      job.stage = 'queued';
      job.percent = 0;
      job.etaSec = null;
      job.workerId = null;
      job.claimedAt = null;
      job.lastHeartbeatAt = null;
      if (!analyticsQueue.includes(job.id)) analyticsQueue.push(job.id);
      console.warn(`Re-queued stale remote job ${job.id} after worker lease timeout (attempt ${attempts}/${REMOTE_MAX_ATTEMPTS}).`);
    } else {
      job.status = 'failed';
      job.stage = 'failed';
      job.error = 'Windows worker disconnected before finishing after 3 attempts.';
      job.completedAt = new Date().toISOString();
      job.workerId = null;
      job.lastHeartbeatAt = null;
    }
    dirty = true;
  }
  if (dirty) saveAnalyticsIndex();
}, 30 * 1000).unref();

function handleServeCourtModel(req, res) {
  const modelPath = path.join(ROOT_DIR, 'analytics_engine', 'models', 'court_detection.onnx');
  fs.stat(modelPath, (err, stats) => {
    if (err || !stats.isFile()) {
      return sendJson(res, 404, { error: 'Court detection ONNX model not found.' });
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'public, max-age=604800',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(modelPath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

function handleAnalyticsRoutes(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;

  if (pathname === '/api/analytics/models/court_detection.onnx') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return handleServeCourtModel(req, res);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/analytics/worker/heartbeat' || pathname === '/api/analytics/worker/heartbeat/') {
    if (req.method === 'POST') return handleWorkerHeartbeat(req, res);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/analytics/worker/claim' || pathname === '/api/analytics/worker/claim/') {
    if (req.method === 'POST') return handleWorkerClaim(req, res);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  let match = /^\/api\/analytics\/worker\/jobs\/([^/]+)\/progress\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'POST') return handleWorkerJobProgress(req, res, jobId);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/worker\/jobs\/([^/]+)\/complete\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'POST') return handleWorkerJobComplete(req, res, jobId);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/analytics/preview-slice' || pathname === '/api/analytics/preview-slice/') {
    if (req.method === 'POST') return handlePreviewSlice(req, res, parsedUrl);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/analytics/uploads/init' || pathname === '/api/analytics/uploads/init/') {
    if (req.method === 'POST') return handleInitChunkUpload(req, res);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/uploads\/([^/]+)\/chunk\/?$/.exec(pathname);
  if (match) {
    const uploadId = match[1];
    if (!ANALYTICS_UPLOAD_ID_RE.test(uploadId)) {
      return sendJson(res, 400, { error: 'Invalid upload ID.' });
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      return handleUploadChunk(req, res, uploadId, parsedUrl);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/uploads\/([^/]+)\/complete\/?$/.exec(pathname);
  if (match) {
    const uploadId = match[1];
    if (!ANALYTICS_UPLOAD_ID_RE.test(uploadId)) {
      return sendJson(res, 400, { error: 'Invalid upload ID.' });
    }
    if (req.method === 'POST') return handleCompleteChunkUpload(req, res, uploadId);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/uploads\/([^/]+)\/?$/.exec(pathname);
  if (match) {
    const uploadId = match[1];
    if (!ANALYTICS_UPLOAD_ID_RE.test(uploadId)) {
      return sendJson(res, 400, { error: 'Invalid upload ID.' });
    }
    if (req.method === 'DELETE') return handleAbortChunkUpload(req, res, uploadId);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname === '/api/analytics/jobs' || pathname === '/api/analytics/jobs/') {
    if (req.method === 'POST') return handleCreateAnalyticsJob(req, res, parsedUrl);
    if (req.method === 'GET') return handleListAnalyticsJobs(req, res);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/video\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return handleStreamAnalyticsVideo(req, res, jobId, parsedUrl);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/highlights\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return handleStreamAnalyticsHighlights(req, res, jobId, parsedUrl);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/asset\/([^/]+)$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    const assetName = match[2];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'GET') {
      return handleServeAnalyticsAsset(req, res, jobId, assetName, parsedUrl);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/start\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'POST') {
      return handleStartDeferredJob(req, res, jobId);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/recalibrate\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'POST') {
      return handleRecalibrateAnalyticsJob(req, res, jobId);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/dupr-rate\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'POST') {
      return handleDuprRateJob(req, res, jobId);
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  match = /^\/api\/analytics\/jobs\/([^/]+)\/?$/.exec(pathname);
  if (match) {
    const jobId = match[1];
    if (!ANALYTICS_JOB_ID_RE.test(jobId)) {
      return sendJson(res, 400, { error: 'Invalid job ID.' });
    }
    if (req.method === 'GET') return handleGetAnalyticsJob(req, res, jobId);
    if (req.method === 'DELETE') return handleDeleteAnalyticsJob(req, res, jobId);
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  if (pathname.startsWith('/api/analytics/jobs/')) {
    return sendJson(res, 400, { error: 'Invalid job ID.' });
  }

  return sendJson(res, 404, { error: 'Analytics endpoint not found.' });
}

initAnalyticsStore();

const server = http.createServer((req, res) => {
  // Add robust stream error handling
  req.on('error', err => {
    console.error('Incoming Request stream error:', err);
  });
  res.on('error', err => {
    console.error('Outgoing Response stream error:', err);
  });

  // Restrict CORS to same-origin requests matching the Host header
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && (origin === `http://${host}` || origin === `https://${host}`)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, X-AI-Provider');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const rawPathname = (req.url || '/').split('?')[0];
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  if (rawPathname.startsWith('/api/analytics/') && rawPathname !== pathname) {
    return sendJson(res, 400, { error: 'Invalid job ID.' });
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/analystic' || pathname === '/analystic/')) {
    res.writeHead(301, { Location: '/analytics' });
    res.end();
    return;
  }

  if (pathname.startsWith('/api/analytics')) {
    Promise.resolve(handleAnalyticsRoutes(req, res, parsedUrl)).catch((err) => {
      console.error('Analytics route error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal analytics error.' });
      }
    });
    return;
  }

  // Handle the proxy extraction endpoint
  if (pathname === '/api/extract' && req.method === 'POST') {
    if (isRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Too many requests. Please try again later.' }));
      return;
    }
    handleAIProxy(req, res);
    return;
  }

  if (pathname === '/pass') {
    res.writeHead(301, { Location: `/pass/${parsedUrl.search || ''}` });
    res.end();
    return;
  }

  // Handle static file serving
  handleStaticFiles(req, pathname, res);
});

function handleStaticFiles(req, pathname, res) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }

  // Default to index.html if pointing to root or admin root
  let filePath = decodedPath === '/' ? '/index.html' : decodedPath;
  if (filePath === '/admin' || filePath === '/admin/') {
    filePath = '/admin/index.html';
  } else if (filePath === '/history' || filePath === '/history/') {
    filePath = '/history.html';
  } else if (filePath === '/market_insights' || filePath === '/market_insights/') {
    filePath = '/market_insights.html';
  } else if (filePath === '/analytics' || filePath === '/analytics/') {
    filePath = '/analytics.html';
  } else if (filePath === '/pass/') {
    filePath = '/pass/index.html';
  } else if (/^\/\d+\/?$/.test(filePath)) {
    filePath = '/index.html';
  }

  // Block hidden dotfiles/directories (e.g. /.env, /.git/config) and directory traversal
  const normalizedPosix = path.posix.normalize(filePath);
  const segments = normalizedPosix.split('/').filter(Boolean);
  if (segments.some(seg => seg.startsWith('.') || seg === '..')) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  // Enforce explicit allowlist of public static assets
  if (!ALLOWED_STATIC_FILES.has(normalizedPosix) && !ALLOWED_ROOT_MEDIA_RE.test(normalizedPosix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  const absolutePath = path.resolve(ROOT_DIR, '.' + normalizedPosix);

  // Security check: ensure file path is inside workspace directory
  if (!absolutePath.startsWith(ROOT_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.stat(absolutePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // 404 Fallback
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(absolutePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isPassAsset = normalizedPosix.startsWith('/pass/assets/');

    if (isPassAsset && (ext === '.mp4' || ext === '.webm')) {
      return streamLocalVideoFile(req, res, absolutePath, {
        contentType,
        cacheControl: 'public, max-age=86400',
        notFoundMessage: '404 Not Found',
      });
    }

    const headers = isPassAsset
      ? {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=86400',
        }
      : {
          'Content-Type': contentType,
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        };

    res.writeHead(200, headers);
    const stream = fs.createReadStream(absolutePath);
    stream.pipe(res);
  });
}

function handleAIProxy(req, res) {
  const chunks = [];
  let totalBytes = 0;
  let aborted = false;

  req.on('data', chunk => {
    if (aborted) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      aborted = true;
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payload Too Large. Maximum request size is 20MB.' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    try {
      const body = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.parse(body);
      let apiKey = req.headers['x-api-key'] || '';
      let provider = 'gemini';

      // Ignore legacy OpenAI keys sent from browser localStorage
      if (apiKey.trim().startsWith('sk-')) {
        apiKey = '';
      }

      // Fallback to environment variables if header key is missing or empty
      if (!apiKey || apiKey.trim() === '') {
        apiKey = process.env.GEMINI_API_KEY || process.env.gemini || '';
      }

      if (!apiKey || apiKey.trim() === '') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing Gemini API Key. Please supply a key in the settings panel or write GEMINI_API_KEY into a local .env file.' }));
        return;
      }

      // Clean and sanitize API key to remove trailing spaces, newlines, or carriage returns
      apiKey = apiKey.trim().replace(/[\r\n]+/g, '');

      if (provider === 'gemini') {
        proxyGemini(apiKey, payload, res);
      } else if (provider === 'openai') {
        proxyOpenAI(apiKey, payload, res);
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unsupported AI Provider: ${provider}` }));
      }
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Invalid JSON payload: ${err.message}` }));
    }
  });
}

function proxyOpenAI(apiKey, clientPayload, clientRes) {
  try {
    let model = clientPayload.model || 'gpt-4o';
    if (!model.startsWith('gpt-')) {
      model = 'gpt-4o'; // Force fallback to gpt-4o if a Gemini model is passed to OpenAI
    }

    // Reconstruct standard OpenAI request payload
    const openaiPayload = JSON.stringify({
      model: model,
      response_format: { type: "json_object" },
      messages: clientPayload.messages,
      max_tokens: clientPayload.max_tokens || 2000
    });

    const options = {
      hostname: 'api.openai.com',
      port: 443,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(openaiPayload)
      }
    };

    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        clientRes.writeHead(res.statusCode, { 'Content-Type': 'application/json' });
        clientRes.end(data);
      });
    });

    req.on('error', err => {
      console.error("OpenAI Server Proxy Error:", err);
      clientRes.writeHead(500, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: `OpenAI proxy error: ${err.message}` }));
    });

    req.write(openaiPayload);
    req.end();
  } catch (err) {
    clientRes.writeHead(500, { 'Content-Type': 'application/json' });
    clientRes.end(JSON.stringify({ error: `OpenAI payload assembly failed: ${err.message}` }));
  }
}

function proxyGemini(apiKey, clientPayload, clientRes) {
  try {
    let model = clientPayload.model || 'gemini-3-flash-preview';
    if (!model.startsWith('gemini-')) {
      model = 'gemini-3-flash-preview'; // Force fallback to gemini-3-flash-preview if an OpenAI model is passed to Gemini
    }

    // 1. Extract prompt and images from OpenAI-style payload
    let promptText = '';
    const imagesParts = [];

    const messages = clientPayload.messages || [];
    messages.forEach(msg => {
      if (Array.isArray(msg.content)) {
        msg.content.forEach(part => {
          if (part.type === 'text') {
            promptText += part.text + '\n';
          } else if (part.type === 'image_url' && part.image_url && part.image_url.url) {
            const urlStr = part.image_url.url;
            if (urlStr.startsWith('data:')) {
              // Extract MIME type and Base64 data: e.g. "data:image/jpeg;base64,abc..."
              const match = urlStr.match(/^data:([^;]+);base64,(.+)$/);
              if (match) {
                imagesParts.push({
                  inlineData: {
                    mimeType: match[1],
                    data: match[2]
                  }
                });
              }
            }
          }
        });
      } else if (typeof msg.content === 'string') {
        promptText += msg.content + '\n';
      }
    });

    // 2. Build standard Gemini contents payload
    const geminiPayload = JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: promptText.trim() },
            ...imagesParts
          ]
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: "OBJECT",
          properties: {
            chain_of_thought: { type: "STRING" },
            players: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  name: { type: "STRING" },
                  dupr: { type: "NUMBER" }
                },
                required: ["name", "dupr"]
              }
            }
          },
          required: ["chain_of_thought", "players"]
        }
      }
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      port: 443,
      path: `/v1beta/models/${model}:generateContent`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(geminiPayload)
      }
    };

    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        if (res.statusCode !== 200) {
          clientRes.writeHead(res.statusCode, { 'Content-Type': 'application/json' });
          clientRes.end(data);
          return;
        }

        try {
          const geminiResult = JSON.parse(data);
          let innerJson = '{}';

          // Extract non-thought content from Gemini response candidates
          const parts = geminiResult.candidates?.[0]?.content?.parts || [];
          const textPart = parts
            .filter(p => !p.thought && typeof p.text === 'string')
            .map(p => p.text)
            .join('');
          if (textPart) {
            innerJson = textPart;
          }

          // Re-map back to standard OpenAI Chat Completion response format
          const formattedOpenAIResponse = {
            choices: [
              {
                message: {
                  content: innerJson
                }
              }
            ]
          };

          clientRes.writeHead(200, { 'Content-Type': 'application/json' });
          clientRes.end(JSON.stringify(formattedOpenAIResponse));
        } catch (e) {
          clientRes.writeHead(500, { 'Content-Type': 'application/json' });
          clientRes.end(JSON.stringify({ error: `Failed to format Gemini response: ${e.message}`, raw: data }));
        }
      });
    });

    req.on('error', err => {
      console.error("Gemini Server Proxy Error:", err);
      clientRes.writeHead(500, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: `Gemini proxy error: ${err.message}` }));
    });

    req.write(geminiPayload);
    req.end();

  } catch (err) {
    clientRes.writeHead(500, { 'Content-Type': 'application/json' });
    clientRes.end(JSON.stringify({ error: `Gemini payload assembly failed: ${err.message}` }));
  }
}

server.requestTimeout = 30 * 60 * 1000;
server.keepAliveTimeout = 75 * 1000;
server.headersTimeout = 80 * 1000;

server.listen(PORT, () => {
  console.log(`==================================================`);
  console.log(`🚀 PickleMix Secure Proxy Server started!`);
  console.log(`👉 Access URL: http://localhost:${PORT}`);
  console.log(`🔒 Secure local API proxy listening at /api/extract`);
  console.log(`==================================================`);
  try {
    require('./market_intel/scheduler').startMarketScheduler({ appRoot: __dirname });
  } catch (err) {
    console.error('Market scheduler startup error:', err.message);
  }
});
