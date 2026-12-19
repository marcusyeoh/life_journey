'use strict';

/**
 * Distributed Pickleball Analytics Worker Daemon
 *
 * Polls EC2 /api/analytics/worker/* outbound over HTTPS, claims queued jobs,
 * downloads raw/input videos directly from Cloudflare R2 via presigned URLs,
 * runs FFmpeg/ONNX video analysis using local CPU/GPU, streams live progress
 * back to EC2, and uploads completed composite MP4 + heatmaps + telemetry
 * directly to R2. Zero inbound ports or R2 credentials needed on this machine.
 */

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { URL } = require('url');

const ROOT_DIR = __dirname;
const ENV_WORKER_PATH = path.join(ROOT_DIR, '.env.worker');
const WORKER_TEMP_ROOT = path.join(os.tmpdir(), 'life_journey_worker');

function loadEnvWorkerFile() {
  try {
    if (!fs.existsSync(ENV_WORKER_PATH)) return;
    const raw = fs.readFileSync(ENV_WORKER_PATH, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const m = /^([\w.-]+)\s*=\s*(.*)$/.exec(trimmed);
      if (!m) continue;
      const key = m[1];
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined || process.env[key] === '') {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[worker] Warning reading .env.worker:', err.message);
  }
}

loadEnvWorkerFile();

const SERVER_URL = String(process.env.ANALYTICS_SERVER_URL || 'https://lifejourneypickleball.com').replace(/\/+$/, '');
const WORKER_SECRET = String(process.env.ANALYTICS_WORKER_SECRET || '').trim();
const WORKER_NAME = String(process.env.WORKER_NAME || `Windows (${os.hostname()})`).trim();
const WORKER_ID = String(
  process.env.WORKER_ID ||
  `win_${crypto.createHash('sha256').update(os.hostname()).digest('hex').slice(0, 10)}`
).trim();
const ANALYTICS_THREADS = String(process.env.ANALYTICS_THREADS || '6');
const FFMPEG_THREADS = String(process.env.FFMPEG_THREADS || '4');
const HEARTBEAT_INTERVAL_MS = 15 * 1000;
const IDLE_POLL_MS = 5 * 1000;
const WORKER_ENGINE_VERSION = 2;

const ASSET_CONTENT_TYPES = {
  'Main_overlay.mp4': 'video/mp4',
  'Highlights.mp4': 'video/mp4',
  'input.mp4': 'video/mp4',
  'summary.json': 'application/json; charset=utf-8',
  'telemetry.json': 'application/json; charset=utf-8',
  'detections_cache.json': 'application/json; charset=utf-8',
  'thumbnail.jpg': 'image/jpeg',
  'reference_frame.jpg': 'image/jpeg',
  'reference_frame_2.jpg': 'image/jpeg',
  'reference_frame_3.jpg': 'image/jpeg',
  'player_heatmap.png': 'image/png',
  'ball_heatmap.png': 'image/png',
  'kitchen_zones.png': 'image/png',
  'bounce_map.png': 'image/png',
  'player_scatter.png': 'image/png',
};

let activeJobId = null;
let activeChildProc = null;
let activeJobCancelled = false;
let shuttingDown = false;
let cachedFfmpegBin = null;
let workerHasGpu = false;

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

function resolvePythonBin() {
  if (process.env.ANALYTICS_PYTHON && fs.existsSync(process.env.ANALYTICS_PYTHON)) {
    return process.env.ANALYTICS_PYTHON;
  }
  const winPy = path.join(ROOT_DIR, '.venv_analytics', 'Scripts', 'python.exe');
  if (fs.existsSync(winPy)) return winPy;
  const nixPy = path.join(ROOT_DIR, '.venv_analytics', 'bin', 'python3');
  if (fs.existsSync(nixPy)) return nixPy;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function resolveFfmpegBin(pyBin) {
  if (cachedFfmpegBin) return cachedFfmpegBin;
  if (process.env.FFMPEG_BIN && fs.existsSync(process.env.FFMPEG_BIN)) {
    cachedFfmpegBin = process.env.FFMPEG_BIN;
    return cachedFfmpegBin;
  }
  try {
    const out = execFileSync(
      pyBin,
      ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
      { cwd: ROOT_DIR, timeout: 10000, encoding: 'utf8' }
    ).trim();
    if (out && fs.existsSync(out)) {
      cachedFfmpegBin = out;
      return cachedFfmpegBin;
    }
  } catch {
    // fallback to PATH
  }
  cachedFfmpegBin = 'ffmpeg';
  return cachedFfmpegBin;
}

let cachedNvencAvailable = null;

function detectNvencAvailable(ffmpegBin) {
  const pref = String(process.env.ANALYTICS_FFMPEG_ENCODER || 'auto').toLowerCase();
  if (pref === 'cpu' || pref === 'libx264') return false;
  if (cachedNvencAvailable !== null) return cachedNvencAvailable;
  try {
    const out = execFileSync(ffmpegBin, ['-hide_banner', '-encoders'], {
      cwd: ROOT_DIR,
      timeout: 8000,
      encoding: 'utf8',
    });
    cachedNvencAvailable = /\bh264_nvenc\b/.test(out);
  } catch {
    cachedNvencAvailable = false;
  }
  return cachedNvencAvailable;
}

function detectWorkerGpu(pyBin, ffmpegBin) {
  const ortPref = String(process.env.ANALYTICS_ORT_DEVICE || 'auto').trim().toLowerCase();
  if (ortPref !== 'cpu') {
    try {
      const out = execFileSync(
        pyBin,
        ['-c', "import onnxruntime as ort; print('CUDA' if 'CUDAExecutionProvider' in ort.get_available_providers() else '')"],
        { cwd: ROOT_DIR, timeout: 10000, encoding: 'utf8' }
      ).trim();
      if (out === 'CUDA') return true;
    } catch {
      // fall through to NVENC check
    }
  }
  return detectNvencAvailable(ffmpegBin);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setBelowNormalPriority(pid) {
  if (!pid) return;
  try {
    const prio = os.constants && os.constants.priority && typeof os.constants.priority.PRIORITY_BELOW_NORMAL === 'number'
      ? os.constants.priority.PRIORITY_BELOW_NORMAL
      : 10;
    os.setPriority(pid, prio);
  } catch {
    // ignore permission errors on unsupported platforms
  }
}

async function apiJson(apiPath, payload = {}, { timeoutMs = 20000 } = {}) {
  const targetUrl = `${SERVER_URL}${apiPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${WORKER_SECRET}`,
      },
      body: JSON.stringify({
        workerId: WORKER_ID,
        name: WORKER_NAME,
        hostname: os.hostname(),
        engineVersion: WORKER_ENGINE_VERSION,
        hasGpu: workerHasGpu,
        ...payload,
      }),
      signal: controller.signal,
    });
    if (res.status === 204) return { status: 204, data: null };
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function downloadUrlToFileOnce(urlStr, destPath, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: parsed.pathname + parsed.search,
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return downloadUrlToFileOnce(res.headers.location, destPath, timeoutMs).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
        }
        const ws = fs.createWriteStream(destPath);
        ws.on('error', (err) => {
          try { ws.destroy(); } catch {}
          reject(err);
        });
        ws.on('finish', () => resolve(destPath));
        res.on('error', (err) => {
          try { ws.destroy(); } catch {}
          reject(err);
        });
        res.pipe(ws);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
    req.on('error', reject);
  });
}

async function downloadWithRetry(urlStr, destPath, retries = 3) {
  let lastErr = null;
  for (let i = 1; i <= retries; i++) {
    try {
      return await downloadUrlToFileOnce(urlStr, destPath);
    } catch (err) {
      lastErr = err;
      log(`Download attempt ${i}/${retries} failed: ${err.message}`);
      if (i < retries) await sleep(1500 * i);
    }
  }
  throw lastErr || new Error('Failed to download input video.');
}

function uploadFileToPresignedUrlOnce(putUrl, filePath, contentType, timeoutMs = 20 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const stat = fs.statSync(filePath);
    const parsed = new URL(putUrl);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        path: parsed.pathname + parsed.search,
        method: 'PUT',
        headers: {
          'Content-Type': contentType || 'application/octet-stream',
          'Content-Length': String(stat.size),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve();
          } else {
            const detail = Buffer.concat(chunks).toString('utf8').slice(0, 200);
            reject(new Error(`R2 PUT failed (${res.statusCode}): ${detail}`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('R2 PUT timed out')));
    req.on('error', reject);

    const rs = fs.createReadStream(filePath);
    rs.on('error', (err) => {
      req.destroy(err);
      reject(err);
    });
    rs.pipe(req);
  });
}

async function uploadWithRetry(putUrl, filePath, contentType, retries = 3) {
  let lastErr = null;
  for (let i = 1; i <= retries; i++) {
    try {
      await uploadFileToPresignedUrlOnce(putUrl, filePath, contentType);
      return;
    } catch (err) {
      lastErr = err;
      log(`Upload attempt ${i}/${retries} (${path.basename(filePath)}) failed: ${err.message}`);
      if (i < retries) await sleep(1500 * i);
    }
  }
  throw lastErr || new Error(`Failed uploading ${path.basename(filePath)}`);
}

function probeVideoFfmpeg(ffmpegBin, filePath) {
  return new Promise((resolve) => {
    let stderr = '';
    const child = spawn(ffmpegBin, ['-hide_banner', '-i', filePath], { cwd: ROOT_DIR });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve({ durationSec: null });
    }, 15000);
    child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-16384); });
    child.on('error', () => { clearTimeout(timer); resolve({ durationSec: null }); });
    child.on('close', () => {
      clearTimeout(timer);
      let durationSec = null;
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i.exec(stderr);
      if (m) durationSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      resolve({ durationSec: Number.isFinite(durationSec) ? durationSec : null });
    });
  });
}

function runSingleFfmpegTranscode({ ffmpegBin, args, safeDur, onProgress }) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin, args, { cwd: ROOT_DIR });
    activeChildProc = child;
    setBelowNormalPriority(child.pid);
    let stderrTail = '';

    child.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      stderrTail = (stderrTail + txt).slice(-4096);
      if (typeof onProgress === 'function' && safeDur > 0) {
        const tm = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(txt);
        if (tm) {
          const curSec = Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]);
          const pct = Math.max(1, Math.min(99, Math.round((curSec / safeDur) * 100)));
          onProgress(pct);
        }
      }
    });

    child.on('error', (err) => {
      if (activeChildProc === child) activeChildProc = null;
      reject(new Error(`FFmpeg launch error: ${err.message}`));
    });
    child.on('close', (code) => {
      if (activeChildProc === child) activeChildProc = null;
      if (activeJobCancelled) return reject(new Error('Cancelled by user.'));
      if (code !== 0) {
        const lines = stderrTail.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        return reject(new Error(lines[lines.length - 1] || `FFmpeg failed with code ${code}`));
      }
      resolve();
    });
  });
}

async function transcodeWithFfmpeg({ ffmpegBin, rawPath, outPath, targetShortSide, durationSec, keepAudio, onProgress }) {
  const safeDur = Math.max(10, Number(durationSec) || 180);
  const audioBps = 96_000;
  const maxVBps = targetShortSide >= 1080 ? 5_000_000 : 3_200_000;
  const budgetVBps = Math.floor((165 * 1024 * 1024 * 8) / safeDur - audioBps);
  const vBps = Math.max(600_000, Math.min(maxVBps, budgetVBps));
  const vKbps = Math.round(vBps / 1000);
  const maxKbps = Math.round(vKbps * 1.25);
  const bufKbps = vKbps * 2;
  const scaleFilter = `scale='if(gt(iw,ih),-2,min(iw,${targetShortSide}))':'if(gt(iw,ih),min(ih,${targetShortSide}),-2)'`;

  const buildArgs = (useNvenc) => {
    const args = [
      '-y', '-hide_banner',
      '-threads', FFMPEG_THREADS,
      '-i', rawPath,
      '-vf', scaleFilter,
      '-r', '30',
    ];
    if (useNvenc) {
      args.push(
        '-c:v', 'h264_nvenc',
        '-preset', 'p4',
        '-rc', 'vbr',
        '-cq', '23',
        '-b:v', `${vKbps}k`,
        '-maxrate', `${maxKbps}k`,
        '-bufsize', `${bufKbps}k`,
        '-pix_fmt', 'yuv420p',
      );
    } else {
      args.push(
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-threads', FFMPEG_THREADS,
        '-pix_fmt', 'yuv420p',
        '-b:v', `${vKbps}k`,
        '-maxrate', `${maxKbps}k`,
        '-bufsize', `${bufKbps}k`,
      );
    }
    args.push('-movflags', '+faststart');
    if (keepAudio) args.push('-c:a', 'aac', '-b:a', '96k');
    else args.push('-an');
    args.push(outPath);
    return args;
  };

  if (detectNvencAvailable(ffmpegBin)) {
    try {
      await runSingleFfmpegTranscode({ ffmpegBin, args: buildArgs(true), safeDur, onProgress });
      return outPath;
    } catch (nvErr) {
      if (activeJobCancelled) throw nvErr;
      log(`NVENC transcode failed (${nvErr.message}), falling back to libx264...`);
    }
  }

  await runSingleFfmpegTranscode({ ffmpegBin, args: buildArgs(false), safeDur, onProgress });
  return outPath;
}

function runFfmpegOnce(ffmpegBin, args) {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBin, args, { cwd: ROOT_DIR });
    activeChildProc = child;
    setBelowNormalPriority(child.pid);
    child.on('error', () => {
      if (activeChildProc === child) activeChildProc = null;
      resolve(false);
    });
    child.on('close', (code) => {
      if (activeChildProc === child) activeChildProc = null;
      resolve(code === 0);
    });
  });
}

async function extractReferenceFrameFfmpeg({ ffmpegBin, inputPath, outJpgPath, durationSec }) {
  const safeDur = Number(durationSec) || 0;
  const firstSeek = safeDur > 2.0 ? Math.min(1.5, safeDur * 0.1) : 0;
  const seekCandidates = firstSeek > 0 ? [firstSeek.toFixed(2), '0'] : ['0'];
  for (const ss of seekCandidates) {
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', ss,
      '-i', inputPath,
      '-vframes', '1',
      '-vf', "scale='min(1280,iw)':-2",
      '-q:v', '2',
      outJpgPath,
    ];
    const ok = await runFfmpegOnce(ffmpegBin, args);
    if (ok && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 1000) {
      return true;
    }
  }
  return false;
}

async function extractPreviewFramesFfmpeg({ ffmpegBin, inputPath, jobDir, durationSec }) {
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
    const outPath = path.join(jobDir, spec.name);
    const tries = spec.name === 'reference_frame.jpg' && spec.ss > 0
      ? [spec.ss.toFixed(2), '0']
      : [spec.ss.toFixed(2)];
    for (const ss of tries) {
      const args = [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-ss', ss,
        '-i', inputPath,
        '-vframes', '1',
        '-vf', "scale='min(1440,iw)':-2",
        '-q:v', '2',
        outPath,
      ];
      const ok = await runFfmpegOnce(ffmpegBin, args);
      if (ok && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) {
        created.push(spec.name);
        break;
      }
    }
  }
  return created;
}

function runPythonAnalysis({ pyBin, job, inputPath, jobDir, onProgress }) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(ROOT_DIR, 'analytics_engine', 'run_analysis.py');
    const args = [
      scriptPath,
      '--input', inputPath,
      '--output-dir', jobDir,
      '--preset', job.preset || 'balanced',
      '--filters', JSON.stringify(job.filters || {}),
    ];
    if (Array.isArray(job.courtCorners) && job.courtCorners.length === 4) {
      args.push('--court-corners', JSON.stringify(job.courtCorners));
    }

    const child = spawn(pyBin, args, {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        OMP_NUM_THREADS: ANALYTICS_THREADS,
        OPENBLAS_NUM_THREADS: ANALYTICS_THREADS,
        MKL_NUM_THREADS: ANALYTICS_THREADS,
        NUMEXPR_NUM_THREADS: ANALYTICS_THREADS,
        FFMPEG_THREADS,
        ORT_DISABLE_CPU_MEM_ARENA: '0',
        PYTHONUNBUFFERED: '1',
      },
    });
    activeChildProc = child;
    setBelowNormalPriority(child.pid);

    let stdoutBuf = '';
    let stderrTail = '';
    let jsonError = null;

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'meta' && typeof msg.total_frames === 'number') {
          onProgress({ stage: 'analyzing', totalFrames: msg.total_frames, processedFrames: 0, percent: 1 });
        } else if (msg.type === 'progress') {
          onProgress({
            stage: msg.stage || 'analyzing',
            percent: typeof msg.percent === 'number' ? msg.percent : 0,
            processedFrames: typeof msg.processed_frames === 'number' ? msg.processed_frames : 0,
            totalFrames: typeof msg.total_frames === 'number' ? msg.total_frames : 0,
            etaSec: typeof msg.eta_sec === 'number' ? msg.eta_sec : null,
          });
        } else if (msg.type === 'done') {
          onProgress({ stage: 'finalizing', percent: 99 });
        } else if (msg.type === 'error' && msg.message) {
          jsonError = String(msg.message).slice(0, 300);
        }
      } catch {
        // ignore non-JSON diagnostic lines
      }
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) handleLine(line);
    });

    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4096);
    });

    child.on('error', (err) => {
      if (activeChildProc === child) activeChildProc = null;
      reject(new Error(`Python spawn failed: ${err.message}`));
    });
    child.on('close', (code) => {
      if (activeChildProc === child) activeChildProc = null;
      if (stdoutBuf) handleLine(stdoutBuf);
      if (activeJobCancelled) return reject(new Error('Cancelled by user.'));
      if (jsonError) return reject(new Error(jsonError));
      if (code !== 0) {
        const lines = stderrTail.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        return reject(new Error(lines[lines.length - 1] || `Analysis exited with code ${code}`));
      }
      resolve();
    });
  });
}

function killActiveChild() {
  if (!activeChildProc) return;
  try {
    activeChildProc.kill('SIGTERM');
    setTimeout(() => {
      try {
        if (activeChildProc && !activeChildProc.killed) activeChildProc.kill('SIGKILL');
      } catch {}
    }, 2000).unref();
  } catch {}
}

async function processClaimedJob(job) {
  const jobId = job.id;
  const pyBin = resolvePythonBin();
  const ffmpegBin = resolveFfmpegBin(pyBin);
  const jobDir = path.join(WORKER_TEMP_ROOT, jobId);

  activeJobId = jobId;
  activeJobCancelled = false;
  fs.mkdirSync(jobDir, { recursive: true });

  let lastProgressSentMs = 0;
  const pushProgress = async (payload, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressSentMs < 1500) return;
    lastProgressSentMs = now;
    try {
      const res = await apiJson(`/api/analytics/worker/jobs/${encodeURIComponent(jobId)}/progress`, payload, { timeoutMs: 12000 });
      if (res.status === 404 || (res.data && res.data.cancelled)) {
        activeJobCancelled = true;
        killActiveChild();
      }
    } catch {
      // heartbeat continues on next tick
    }
  };

  try {
    log(`Claimed job ${jobId} (${job.filename}, mode=${job.analysisMode}, preset=${job.preset}, needsOptimize=${job.needsOptimize})`);
    const rawExt = path.extname(job.r2InputFile || job.ext || '.mp4') || '.mp4';
    const rawPath = path.join(jobDir, job.needsOptimize ? `raw${rawExt}` : `input${rawExt}`);

    await pushProgress({ stage: job.needsOptimize ? 'optimizing' : 'analyzing', percent: 1 }, true);
    await downloadWithRetry(job.inputUrl, rawPath);
    if (activeJobCancelled) throw new Error('Cancelled by user.');

    let analysisInputPath = rawPath;
    let probedDurationSec = 0;

    if (job.analysisMode !== 'dupr_only' && job.deferStart) {
      if (activeJobCancelled) throw new Error('Cancelled by user.');
      await pushProgress({ stage: 'extracting_preview', percent: 90 }, true);
      const info = await probeVideoFfmpeg(ffmpegBin, rawPath);
      probedDurationSec = info.durationSec || 0;
      const extractedNames = await extractPreviewFramesFfmpeg({
        ffmpegBin,
        inputPath: rawPath,
        jobDir,
        durationSec: probedDurationSec,
      });
      if (!extractedNames.includes('reference_frame.jpg')) {
        throw new Error('Could not extract court preview frame from uploaded video.');
      }

      const uploadedFiles = [];
      for (const name of extractedNames) {
        const putRefUrl = job.uploadUrls && job.uploadUrls[name];
        if (!putRefUrl) continue;
        await uploadWithRetry(putRefUrl, path.join(jobDir, name), 'image/jpeg');
        uploadedFiles.push(name);
      }

      const finalSize = fs.statSync(rawPath).size;
      await apiJson(`/api/analytics/worker/jobs/${encodeURIComponent(jobId)}/complete`, {
        status: 'awaiting_corners',
        keepNeedsOptimize: Boolean(job.needsOptimize),
        fileSizeBytes: finalSize,
        uploadedFiles,
      });
      log(`Extracted ${uploadedFiles.length} court preview frame(s) for job ${jobId} (fast path, awaiting court corners).`);
      return;
    }

    if (job.needsOptimize) {
      const info = await probeVideoFfmpeg(ffmpegBin, rawPath);
      probedDurationSec = info.durationSec || 0;
      const maxDur = job.analysisMode === 'dupr_only' ? 1210 : 915;
      if (info.durationSec !== null && info.durationSec > maxDur) {
        throw new Error(
          job.analysisMode === 'dupr_only'
            ? 'Video exceeds 20-minute maximum limit for AI DUPR Rating.'
            : 'Video exceeds 15-minute maximum limit for Full Video Analytics.'
        );
      }
      const targetShortSide = job.analysisMode !== 'dupr_only' && (job.preset === 'full' || detectNvencAvailable(ffmpegBin)) ? 1080 : 720;
      const optPath = path.join(jobDir, 'input.mp4');
      await transcodeWithFfmpeg({
        ffmpegBin,
        rawPath,
        outPath: optPath,
        targetShortSide,
        durationSec: info.durationSec || 180,
        keepAudio: job.keepAudio !== false,
        onProgress: (pct) => {
          pushProgress({ stage: 'optimizing', percent: pct });
        },
      });
      try { fs.unlinkSync(rawPath); } catch {}
      analysisInputPath = optPath;

      if (job.analysisMode === 'dupr_only' && job.deferStart) {
        const putUrl = job.uploadUrls && job.uploadUrls['input.mp4'];
        if (!putUrl) throw new Error('Missing R2 upload URL for input.mp4');
        await uploadWithRetry(putUrl, optPath, 'video/mp4');
        const finalSize = fs.statSync(optPath).size;
        await apiJson(`/api/analytics/worker/jobs/${encodeURIComponent(jobId)}/complete`, {
          status: 'uploaded',
          fileSizeBytes: finalSize,
          uploadedFiles: ['input.mp4'],
        });
        log(`Completed remote ffmpeg optimize for DUPR job ${jobId} (${(finalSize / (1024 * 1024)).toFixed(1)} MB)`);
        return;
      }
    }

    if (activeJobCancelled) throw new Error('Cancelled by user.');
    await pushProgress({ stage: 'analyzing', percent: 2 }, true);

    await runPythonAnalysis({
      pyBin,
      job,
      inputPath: analysisInputPath,
      jobDir,
      onProgress: (p) => {
        pushProgress(p, p.stage === 'transcoding' || p.stage === 'rendering' || p.stage === 'finalizing');
      },
    });
    if (activeJobCancelled) throw new Error('Cancelled by user.');

    const summaryPath = path.join(jobDir, 'summary.json');
    if (!fs.existsSync(summaryPath)) {
      throw new Error('Analysis finished without summary.json');
    }
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));

    // Upload composite video + artifacts directly to Cloudflare R2
    await pushProgress({ stage: 'finalizing', percent: 99 }, true);
    const uploadedFiles = [];
    for (const [assetName, putUrl] of Object.entries(job.uploadUrls || {})) {
      if (assetName === 'input.mp4') continue;
      const localPath = path.join(jobDir, assetName);
      if (!fs.existsSync(localPath)) continue;
      await uploadWithRetry(putUrl, localPath, ASSET_CONTENT_TYPES[assetName] || 'application/octet-stream');
      uploadedFiles.push(assetName);
    }

    if (!uploadedFiles.includes('Main_overlay.mp4')) {
      throw new Error('Composite Main_overlay.mp4 was not generated or uploaded.');
    }

    const finalVideoSize = fs.statSync(path.join(jobDir, 'Main_overlay.mp4')).size;
    await apiJson(`/api/analytics/worker/jobs/${encodeURIComponent(jobId)}/complete`, {
      status: 'completed',
      summary,
      fileSizeBytes: finalVideoSize,
      uploadedFiles,
    }, { timeoutMs: 30000 });
    log(`Completed job ${jobId}: uploaded ${uploadedFiles.length} assets to R2.`);
  } catch (err) {
    if (!activeJobCancelled) {
      log(`Job ${jobId} failed: ${err.message}`);
      try {
        await apiJson(`/api/analytics/worker/jobs/${encodeURIComponent(jobId)}/complete`, {
          status: 'failed',
          error: err.message,
        });
      } catch (reportErr) {
        log(`Failed reporting error for ${jobId}: ${reportErr.message}`);
      }
    } else {
      log(`Job ${jobId} cancelled cleanly.`);
    }
  } finally {
    activeJobId = null;
    activeChildProc = null;
    activeJobCancelled = false;
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {}
  }
}

async function sendHeartbeat() {
  try {
    const res = await apiJson('/api/analytics/worker/heartbeat', { activeJobId }, { timeoutMs: 10000 });
    if (res.status === 200 && res.data && res.data.cancelled && activeJobId) {
      activeJobCancelled = true;
      killActiveChild();
    }
  } catch {
    // quiet retry on next 15s tick
  }
}

async function main() {
  if (!WORKER_SECRET) {
    console.error('[worker] Missing ANALYTICS_WORKER_SECRET in environment or .env.worker. Exiting.');
    process.exit(1);
  }
  fs.mkdirSync(WORKER_TEMP_ROOT, { recursive: true });
  const pyBin = resolvePythonBin();
  const ffmpegBin = resolveFfmpegBin(pyBin);
  workerHasGpu = detectWorkerGpu(pyBin, ffmpegBin);
  log(`Starting Windows Analytics Worker "${WORKER_NAME}" (${WORKER_ID})`);
  log(`Server: ${SERVER_URL} | Python: ${pyBin} | Threads: ${ANALYTICS_THREADS} (FFmpeg: ${FFMPEG_THREADS}) | GPU: ${workerHasGpu ? 'CUDA/NVENC' : 'CPU'} | Engine v${WORKER_ENGINE_VERSION}`);

  await sendHeartbeat();
  const hbTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
  if (typeof hbTimer.unref === 'function') hbTimer.unref();

  let failStreak = 0;
  while (!shuttingDown) {
    try {
      const res = await apiJson('/api/analytics/worker/claim', { activeJobId: null }, { timeoutMs: 15000 });
      if (res.status === 200 && res.data && res.data.job) {
        failStreak = 0;
        await processClaimedJob(res.data.job);
        continue;
      }
      if (res.status === 204) {
        failStreak = 0;
      } else if (res.status === 401) {
        failStreak += 1;
        log('Worker auth rejected (401). Check ANALYTICS_WORKER_SECRET matches EC2 .env.');
      } else {
        failStreak += 1;
        log(`Claim returned HTTP ${res.status}`);
      }
    } catch (err) {
      failStreak += 1;
      if (failStreak === 1 || failStreak % 6 === 0) {
        log(`Claim poll error (${failStreak}): ${err.message}`);
      }
    }
    const idleMs = workerHasGpu ? 2500 : IDLE_POLL_MS;
    const backoff = failStreak > 0 ? Math.min(30000, IDLE_POLL_MS * Math.min(failStreak, 6)) : idleMs;
    await sleep(backoff);
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shuttingDown = true;
    killActiveChild();
    setTimeout(() => process.exit(0), 500).unref();
  });
}

main();
