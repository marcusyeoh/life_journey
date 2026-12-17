import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';

const AUTO_DOWNSIZE_THRESHOLD_BYTES = 180 * 1024 * 1024;
const TARGET_MAX_BYTES = 165 * 1024 * 1024;
const HARD_OUTPUT_LIMIT_BYTES = 195 * 1024 * 1024;

function evenDim(n) {
  const v = Math.max(2, Math.round(Number(n) || 2));
  return v % 2 === 0 ? v : v - 1;
}

function isWebCodecsSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof window.VideoDecoder === 'function' &&
    typeof window.VideoEncoder === 'function'
  );
}

function computeTargetPlan({
  fileSizeBytes = 0,
  durationSec = 180,
  width = 0,
  height = 0,
  preset = 'balanced',
  analysisMode = 'full',
} = {}) {
  const needsDownsize = Number(fileSizeBytes) > AUTO_DOWNSIZE_THRESHOLD_BYTES;
  const targetShortSide = analysisMode === 'full' && preset === 'full' ? 1080 : 720;
  const targetFps = 30;
  const safeDur = Math.max(10, Number(durationSec) || 180);
  const audioBitrate = 96_000;
  const maxVBitrate = targetShortSide >= 1080 ? 5_000_000 : 3_200_000;
  const budgetVBitrate = Math.floor((TARGET_MAX_BYTES * 8) / safeDur - audioBitrate);
  const videoBitrate = Math.max(600_000, Math.min(maxVBitrate, budgetVBitrate));

  let resizeOpt = { height: targetShortSide };
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > 0 && h > 0) {
    if (w >= h) {
      resizeOpt = { height: evenDim(Math.min(h, targetShortSide)) };
    } else {
      resizeOpt = { width: evenDim(Math.min(w, targetShortSide)) };
    }
  }

  return {
    needsDownsize,
    targetShortSide,
    targetFps,
    videoBitrate,
    audioBitrate,
    resizeOpt,
  };
}

function makeFallbackError(reason) {
  const err = new Error(reason || 'Browser video transcoding unavailable.');
  err.fallbackToServer = true;
  err.reason = reason || '';
  return err;
}

async function compressVideoFile(file, options = {}, callbacks = {}) {
  if (!isWebCodecsSupported()) {
    throw makeFallbackError('WebCodecs is not supported in this browser.');
  }

  const keepAudio = options.keepAudio !== false;
  const plan = computeTargetPlan({
    fileSizeBytes: file.size,
    durationSec: options.durationSec,
    width: options.width,
    height: options.height,
    preset: options.preset,
    analysisMode: options.analysisMode,
  });

  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  const output = new Output({
    format: new Mp4OutputFormat(),
    target: new BufferTarget(),
  });

  const audioConfig = keepAudio
    ? { codec: 'aac', bitrate: plan.audioBitrate }
    : { discard: true };

  let conversion;
  try {
    conversion = await Conversion.init({
      input,
      output,
      video: {
        codec: 'avc',
        bitrate: plan.videoBitrate,
        frameRate: plan.targetFps,
        ...plan.resizeOpt,
      },
      audio: audioConfig,
    });
  } catch (initErr) {
    try { input.dispose(); } catch {}
    throw makeFallbackError(initErr?.message || 'Unable to initialize browser transcoder.');
  }

  if (!conversion.isValid) {
    const reasons = (conversion.discardedTracks || [])
      .map((t) => `${t.track?.type || 'track'}:${t.reason || 'unsupported'}`)
      .join(', ');
    try { await conversion.cancel(); } catch {}
    try { input.dispose(); } catch {}
    throw makeFallbackError(`Unsupported codec/track for in-browser downsize (${reasons || 'invalid config'}).`);
  }

  let cancelled = false;
  if (typeof callbacks.onController === 'function') {
    callbacks.onController({
      cancel: async () => {
        cancelled = true;
        try {
          await conversion.cancel();
        } catch {
          // ignore
        }
      },
    });
  }

  if (typeof callbacks.onProgress === 'function') {
    conversion.onProgress = (progress) => {
      if (!cancelled) {
        callbacks.onProgress(Math.max(0, Math.min(1, Number(progress) || 0)));
      }
    };
  }

  try {
    await conversion.execute();
  } catch (execErr) {
    try { input.dispose(); } catch {}
    if (cancelled) {
      const abortErr = new Error('Optimization cancelled.');
      abortErr.cancelled = true;
      throw abortErr;
    }
    throw makeFallbackError(execErr?.message || 'Browser transcode execution failed.');
  } finally {
    try { input.dispose(); } catch {}
  }

  if (cancelled) {
    const abortErr = new Error('Optimization cancelled.');
    abortErr.cancelled = true;
    throw abortErr;
  }

  const mp4Buffer = output.target.buffer;
  if (!mp4Buffer || mp4Buffer.byteLength === 0) {
    throw makeFallbackError('Browser transcoder produced an empty output.');
  }
  if (mp4Buffer.byteLength > HARD_OUTPUT_LIMIT_BYTES) {
    throw makeFallbackError('Compressed output still above 195 MB.');
  }

  const baseName = String(file.name || 'match_video').replace(/\.[^.]+$/, '') || 'match_video';
  const outFile = new File([mp4Buffer], `${baseName}.mp4`, {
    type: 'video/mp4',
    lastModified: Date.now(),
  });

  return {
    file: outFile,
    originalBytes: file.size,
    compressedBytes: outFile.size,
    targetShortSide: plan.targetShortSide,
    videoBitrate: plan.videoBitrate,
  };
}

if (typeof window !== 'undefined') {
  window.AnalyticsCompress = {
    AUTO_DOWNSIZE_THRESHOLD_BYTES,
    HARD_OUTPUT_LIMIT_BYTES,
    isWebCodecsSupported,
    computeTargetPlan,
    compressVideoFile,
  };
}
