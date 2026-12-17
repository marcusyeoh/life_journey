import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  buildPass1ResponseSchema,
  buildPass2ResponseSchema,
  PASS1_SYSTEM_PROMPT,
  buildPass1UserPrompt,
  PASS2_SYSTEM_PROMPT,
  buildPass2UserPrompt,
} from './dupr-rubric.mjs';
import { buildPass2Batches } from './window-builder.mjs';
import {
  DEFAULT_CALIBRATION_PROFILE,
  scoreDuprMatch,
} from './scoring-engine.mjs';

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_UPLOAD_BASE = 'https://generativelanguage.googleapis.com/upload/v1beta/files';

export const MODEL_BY_TIER = {
  standard_flash: 'gemini-3-flash-preview',
  pro_precision: 'gemini-3.1-pro-preview',
};

const FORBIDDEN_OLD_MODEL_RE = /gemini-(?:1\.5|2\.0|2\.5)/i;

function assertAllowedModel(model) {
  if (!model || FORBIDDEN_OLD_MODEL_RE.test(model)) {
    throw new Error(`Disallowed Gemini model "${model}". Only Gemini 3.x models are permitted.`);
  }
  return model;
}

export function resolveModelForTier(qualityTier = 'standard_flash') {
  const model = MODEL_BY_TIER[qualityTier] || MODEL_BY_TIER.standard_flash;
  return assertAllowedModel(model);
}

export function resolveThinkingLevel(model, requestedLevel = 'medium') {
  const level = String(requestedLevel || 'medium').toLowerCase();
  if (model === 'gemini-3-pro-preview' && level === 'medium') {
    return 'high';
  }
  return level;
}

export function inferVideoMimeType(filePath = '', fallback = 'video/mp4') {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mp4') return 'video/mp4';
  return fallback;
}

function getGeminiApiKey() {
  const key = String(process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'your_gemini_api_key') {
    throw new Error('GEMINI_API_KEY is missing or unconfigured in environment.');
  }
  return key;
}

export function stripSchemaComments(node) {
  if (Array.isArray(node)) {
    return node.map(stripSchemaComments);
  }
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '$comment' || k === '$schema' || k === '$id') continue;
      out[k] = stripSchemaComments(v);
    }
    return out;
  }
  return node;
}

function extractJsonTextFromResponse(payload) {
  const candidate = payload?.candidates?.[0];
  if (!candidate) {
    const blockReason = payload?.promptFeedback?.blockReason;
    throw new Error(
      `Gemini returned no candidates${blockReason ? ` (blockReason=${blockReason})` : ''}.`
    );
  }

  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter((p) => !p?.thought && typeof p?.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();

  if (!text) {
    throw new Error(
      `Gemini returned empty text (finishReason=${candidate?.finishReason || 'unknown'}).`
    );
  }

  return text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options, { label = 'gemini_api', maxAttempts = 3 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, options);
      if (res.ok) return res;

      const errBody = await res.text().catch(() => '');
      const retryable = res.status === 429 || res.status >= 500;
      const err = new Error(
        `${label} HTTP ${res.status}: ${errBody.slice(0, 600)}`
      );
      err.status = res.status;

      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      lastError = err;
    } catch (err) {
      lastError = err;
      if (err?.status && err.status !== 429 && err.status < 500) {
        throw err;
      }
      if (attempt === maxAttempts) throw err;
    }
    await sleep(1500 * attempt * attempt);
  }
  throw lastError;
}

async function geminiGenerateJson({
  model,
  systemInstruction,
  contents,
  responseSchema,
  mediaResolution,
  thinkingLevel,
  cachedContent,
  label = 'generateContent',
}) {
  assertAllowedModel(model);
  const apiKey = getGeminiApiKey();

  const generationConfig = {
    responseMimeType: 'application/json',
    responseSchema: stripSchemaComments(responseSchema),
    ...(mediaResolution ? { mediaResolution } : {}),
    ...(thinkingLevel
      ? { thinkingConfig: { thinkingLevel: resolveThinkingLevel(model, thinkingLevel) } }
      : {}),
  };

  const body = {
    contents,
    generationConfig,
    ...(cachedContent
      ? { cachedContent }
      : systemInstruction
      ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
      : {}),
  };

  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    },
    { label }
  );

  const json = await res.json();
  const rawText = extractJsonTextFromResponse(json);
  try {
    return {
      data: JSON.parse(rawText),
      usageMetadata: json.usageMetadata || null,
    };
  } catch (parseErr) {
    throw new Error(
      `${label} returned invalid JSON: ${parseErr.message}. Snippet: ${rawText.slice(0, 300)}`
    );
  }
}

export async function createGeminiExplicitCache({
  model,
  systemInstruction,
  parts,
  ttlSeconds = 600,
  displayName,
}) {
  assertAllowedModel(model);
  const apiKey = getGeminiApiKey();

  const body = {
    model: `models/${model}`,
    ttl: `${Math.max(60, Number(ttlSeconds) || 600)}s`,
    ...(displayName ? { displayName } : {}),
    ...(systemInstruction
      ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
      : {}),
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
  };

  const res = await fetch(`${GEMINI_API_BASE}/cachedContents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`cachedContents.create HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  return res.json();
}

export async function deleteGeminiCache(cacheName) {
  if (!cacheName) return;
  try {
    const apiKey = getGeminiApiKey();
    await fetch(`${GEMINI_API_BASE}/${cacheName}`, {
      method: 'DELETE',
      headers: { 'x-goog-api-key': apiKey },
    });
  } catch {
    // Best-effort cleanup in finally block
  }
}

export async function deleteGeminiFile(fileName) {
  if (!fileName) return;
  try {
    const apiKey = getGeminiApiKey();
    const normalized = fileName.startsWith('files/') ? fileName : `files/${fileName}`;
    await fetch(`${GEMINI_API_BASE}/${normalized}`, {
      method: 'DELETE',
      headers: { 'x-goog-api-key': apiKey },
    });
  } catch {
    // Best-effort cleanup in finally block
  }
}

export async function uploadVideoToGeminiFiles({
  sourcePath,
  mimeType = null,
  displayName = null,
  isCancelled = () => false,
}) {
  const apiKey = getGeminiApiKey();
  if (!sourcePath) {
    throw new Error('uploadVideoToGeminiFiles requires sourcePath');
  }

  const absPath = path.resolve(sourcePath);
  const stat = await fs.stat(absPath);
  const byteLength = stat.size;
  if (!byteLength || byteLength <= 0) {
    throw new Error('Cannot upload empty video file to Gemini Files API');
  }

  const resolvedMime = mimeType || inferVideoMimeType(absPath, 'video/mp4');
  const resolvedDisplayName = displayName || path.basename(absPath) || 'pickleball_match.mp4';

  // Step 1: Start resumable upload session
  const startRes = await fetchWithRetry(
    GEMINI_UPLOAD_BASE,
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(byteLength),
        'X-Goog-Upload-Header-Content-Type': resolvedMime,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: resolvedDisplayName } }),
    },
    { label: 'gemini_upload_start' }
  );

  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new Error('Gemini resumable upload did not return x-goog-upload-url header');
  }

  if (isCancelled()) {
    throw new Error('AI DUPR rating cancelled.');
  }

  // Step 2: Stream local file bytes & finalize
  const bodyStream = Readable.toWeb(fsSync.createReadStream(absPath));
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(byteLength),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: bodyStream,
    duplex: 'half',
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '');
    throw new Error(`Gemini upload finalize HTTP ${uploadRes.status}: ${errText.slice(0, 500)}`);
  }

  const uploadedPayload = await uploadRes.json();
  let fileInfo = uploadedPayload?.file || uploadedPayload;
  if (!fileInfo?.name) {
    throw new Error('Gemini upload finalize did not return file.name');
  }

  // Step 3: Poll until ACTIVE
  const maxPolls = 180; // up to ~6 minutes
  for (let i = 0; i < maxPolls; i++) {
    if (isCancelled()) {
      await deleteGeminiFile(fileInfo.name);
      throw new Error('AI DUPR rating cancelled.');
    }

    if (fileInfo.state === 'ACTIVE') {
      return {
        name: fileInfo.name,
        uri: fileInfo.uri,
        mimeType: fileInfo.mimeType || resolvedMime,
        sizeBytes: Number(fileInfo.sizeBytes || byteLength),
        videoMetadata: fileInfo.videoMetadata || null,
      };
    }
    if (fileInfo.state === 'FAILED') {
      await deleteGeminiFile(fileInfo.name);
      throw new Error(
        `Gemini file processing FAILED: ${JSON.stringify(fileInfo.error || 'unknown error')}`
      );
    }

    await sleep(2000);
    const pollRes = await fetchWithRetry(
      `${GEMINI_API_BASE}/${fileInfo.name}`,
      {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
      },
      { label: 'gemini_file_poll' }
    );
    const pollData = await pollRes.json();
    fileInfo = pollData?.file || pollData;
  }

  await deleteGeminiFile(fileInfo.name);
  throw new Error(`Timed out waiting for Gemini file ${fileInfo.name} to become ACTIVE`);
}

function inferImageMime(ref = '', fallback = 'image/jpeg') {
  const lower = String(ref).toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return fallback;
}

export async function resolveImageInlineData(imageRef) {
  if (!imageRef || typeof imageRef !== 'string') return null;
  const trimmed = imageRef.trim();
  if (!trimmed) return null;

  // Data URL: data:image/jpeg;base64,...
  const dataMatch = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  if (dataMatch) {
    return {
      inlineData: {
        mimeType: dataMatch[1],
        data: dataMatch[2],
      },
    };
  }

  // Local filesystem path
  try {
    const stat = await fs.stat(trimmed);
    if (stat.isFile()) {
      const buf = await fs.readFile(trimmed);
      return {
        inlineData: {
          mimeType: inferImageMime(trimmed),
          data: buf.toString('base64'),
        },
      };
    }
  } catch {
    // Ignore non-existent file paths
  }

  return null;
}

function normalizePlayerAnchors(rawAnchors = []) {
  return (Array.isArray(rawAnchors) ? rawAnchors : [])
    .slice(0, 4)
    .map((a, idx) => {
      const playerId = a.playerId || `P${idx + 1}`;
      return {
        anchorId: a.anchorId || `anchor_${playerId.toLowerCase()}`,
        playerId,
        bboxNorm: Array.isArray(a.bboxNorm) ? a.bboxNorm : [0.35, 0.35, 0.55, 0.8],
        anchorFrameSec: Number(a.anchorFrameSec ?? 0),
        anchorFullUrl: a.anchorFullUrl || a.anchorFullDataUrl || '',
        anchorCropUrl: a.anchorCropUrl || a.anchorCropDataUrl || '',
        clothingNote: String(a.clothingNote || '').slice(0, 200),
        sideSwitchAnchor: a.sideSwitchAnchor
          ? {
              frameSec: Number(a.sideSwitchAnchor.frameSec ?? 0),
              anchorFullUrl:
                a.sideSwitchAnchor.anchorFullUrl ||
                a.sideSwitchAnchor.anchorFullDataUrl ||
                '',
              anchorCropUrl:
                a.sideSwitchAnchor.anchorCropUrl ||
                a.sideSwitchAnchor.anchorCropDataUrl ||
                '',
            }
          : null,
      };
    });
}

async function buildAnchorImageParts(
  anchors,
  { includeFull = true, includeCrop = true, includeSideSwitch = true } = {}
) {
  const parts = [];
  for (const anchor of anchors) {
    const desc = [
      `Player ${anchor.playerId} (${anchor.anchorId})`,
      anchor.anchorFrameSec ? `at ${anchor.anchorFrameSec.toFixed(1)}s` : '',
      anchor.clothingNote ? `gear: "${anchor.clothingNote}"` : '',
    ]
      .filter(Boolean)
      .join(' — ');

    parts.push({ text: `VISUAL ID REFERENCE — ${desc}` });

    if (includeFull && anchor.anchorFullUrl) {
      const fullPart = await resolveImageInlineData(anchor.anchorFullUrl);
      if (fullPart) parts.push(fullPart);
    }
    if (includeCrop && anchor.anchorCropUrl) {
      const cropPart = await resolveImageInlineData(anchor.anchorCropUrl);
      if (cropPart) parts.push(cropPart);
    }
    if (includeSideSwitch && anchor.sideSwitchAnchor) {
      parts.push({
        text: `POST-SIDE-SWITCH REFERENCE for ${anchor.playerId} at ${Number(
          anchor.sideSwitchAnchor.frameSec || 0
        ).toFixed(1)}s`,
      });
      if (anchor.sideSwitchAnchor.anchorFullUrl) {
        const sFull = await resolveImageInlineData(anchor.sideSwitchAnchor.anchorFullUrl);
        if (sFull) parts.push(sFull);
      }
      if (anchor.sideSwitchAnchor.anchorCropUrl) {
        const sCrop = await resolveImageInlineData(anchor.sideSwitchAnchor.anchorCropUrl);
        if (sCrop) parts.push(sCrop);
      }
    }
  }
  return parts;
}

function buildWindowVideoParts(batch) {
  const parts = [];
  for (const win of batch.windows || []) {
    const startSec = Number(win.startOffset ?? 0);
    const endSec = Number(win.endOffset ?? startSec + 1);
    const fps = Number(win.fps ?? 2.0);
    const anchorText =
      win.anchorText ||
      `WINDOW ${win.windowId}: origStart=${startSec.toFixed(1)}s, origEnd=${endSec.toFixed(
        1
      )}s, rallies=[${(win.rallyIds || []).join(',')}]`;

    parts.push({ text: anchorText });
    parts.push({
      fileData: {
        fileUri: batch._geminiFileUri,
        mimeType: batch._geminiMimeType || 'video/mp4',
      },
      videoMetadata: {
        startOffset: `${startSec.toFixed(2)}s`,
        endOffset: `${endSec.toFixed(2)}s`,
        fps,
      },
    });
  }
  return parts;
}

function remapCachedSegmentationAnchors(segmentation, anchors) {
  if (!segmentation || !Array.isArray(segmentation.playersDetected) || anchors.length === 0) {
    return segmentation;
  }
  const anchorsById = new Map(anchors.map((a) => [a.playerId, a]));
  const updatedPlayers = segmentation.playersDetected.map((p) => {
    const anchor = anchorsById.get(p.playerId);
    return {
      ...p,
      matchedAnchorId: anchor ? anchor.anchorId : p.matchedAnchorId || null,
    };
  });
  return {
    ...segmentation,
    playersDetected: updatedPlayers,
  };
}

function inferPlayerContext(segmentation, playerId, anchor) {
  const players = Array.isArray(segmentation?.playersDetected)
    ? segmentation.playersDetected
    : [];
  const found =
    players.find((p) => p.playerId === playerId) ||
    players.find((p) => anchor && p.matchedAnchorId === anchor.anchorId) ||
    players[0];

  const partner = found?.partnerPlayerId
    ? players.find((p) => p.playerId === found.partnerPlayerId)
    : null;

  return {
    targetPlayerId: playerId,
    targetTeam: found?.team || (playerId === 'P3' || playerId === 'P4' ? 'B' : 'A'),
    partnerPlayerId: found?.partnerPlayerId || (playerId === 'P1' ? 'P2' : 'P1'),
    partnerClothingSummary: partner?.clothingSummary || 'Partner on same team',
    confirmedClothing:
      anchor?.clothingNote || found?.clothingSummary || `Tagged player ${playerId}`,
    dominantHand: found?.dominantHand || 'unclear',
    hasSideSwitchAnchor: Boolean(anchor?.sideSwitchAnchor),
  };
}

function serializeBatchWindows(batch) {
  return JSON.stringify(
    (batch.windows || []).map((w) => ({
      windowId: w.windowId,
      origStartSec: w.startOffset,
      origEndSec: w.endOffset,
      fps: w.fps,
      rallies: (w.rallies || []).map((r) => ({
        rallyId: r.rallyId,
        origStartSec: r.startSec,
        origEndSec: r.endSec,
        localApproxStartSec: Number(Math.max(0, r.startSec - w.startOffset).toFixed(2)),
        localApproxEndSec: Number(Math.max(0, r.endSec - w.startOffset).toFixed(2)),
        rallyType: r.rallyType,
        servingSide: r.servingSide,
        targetSide: r.targetSide,
      })),
    })),
    null,
    2
  );
}

async function readPass1Cache(cachePath) {
  if (!cachePath) return null;
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function writePass1Cache(cachePath, segmentation) {
  if (!cachePath || !segmentation) return;
  try {
    const tmpPath = `${cachePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(segmentation, null, 2), 'utf8');
    await fs.rename(tmpPath, cachePath);
  } catch (err) {
    console.warn('[dupr_engine] Failed writing Pass 1 cache:', err.message);
  }
}

/**
 * Tier 1 Gemini 3 video rating pipeline (Pass 1 -> Windowing -> Pass 2 -> Pass 3).
 * Always cleans up Gemini Files API entries and explicit context caches in `finally`.
 */
export async function runVideoRatingPipeline({
  jobId,
  sourcePath,
  mimeType = null,
  durationSec = 0,
  mode = 'single_player',
  qualityTier = 'standard_flash',
  playerAnchors = [],
  calibrationProfile = DEFAULT_CALIBRATION_PROFILE,
  pass1CachePath = null,
  forcePass1 = false,
  isCancelled = () => false,
  onProgress = async () => {},
}) {
  const normalizedAnchors = normalizePlayerAnchors(playerAnchors);
  const resolvedMode = mode === 'all_four' ? 'all_four' : 'single_player';
  const pass2Model = resolveModelForTier(qualityTier);
  const profile = calibrationProfile || DEFAULT_CALIBRATION_PROFILE;
  const resolvedMime = mimeType || inferVideoMimeType(sourcePath, 'video/mp4');

  let geminiFile = null;
  const createdCacheNames = [];

  const checkCancelled = () => {
    if (isCancelled()) {
      throw new Error('AI DUPR rating cancelled.');
    }
  };

  try {
    checkCancelled();

    // Stage 1: Upload local video to Gemini Files API
    await onProgress({
      status: 'ingesting',
      stageLabel: 'Streaming video to Gemini Files API...',
      progressPct: 12,
    });

    geminiFile = await uploadVideoToGeminiFiles({
      sourcePath,
      mimeType: resolvedMime,
      displayName: `${jobId || 'analytics'}${path.extname(sourcePath || '') || '.mp4'}`,
      isCancelled,
    });

    const activeMimeType = geminiFile.mimeType || resolvedMime;

    checkCancelled();

    // Stage 2: Pass 1 Segmentation (reused from disk cache if present)
    let segmentation = !forcePass1 ? await readPass1Cache(pass1CachePath) : null;
    let pass1CacheHit = false;

    if (segmentation) {
      pass1CacheHit = true;
      segmentation = remapCachedSegmentationAnchors(segmentation, normalizedAnchors);
      await onProgress({
        status: 'segmenting',
        stageLabel: 'Loaded cached Pass 1 rally segmentation ($0 Pass 1)',
        progressPct: 38,
        pass1CacheHit: true,
      });
    } else {
      await onProgress({
        status: 'segmenting',
        stageLabel: 'Pass 1: Detecting active rallies, dead time & side switches...',
        progressPct: 28,
        pass1CacheHit: false,
      });

      const effectiveDuration =
        Number(durationSec) ||
        Number(geminiFile?.videoMetadata?.videoDuration?.replace?.('s', '')) ||
        300;
      const pass1Fps = effectiveDuration > 360 ? 0.5 : 1.0;

      const anchorParts =
        normalizedAnchors.length > 0 ? await buildAnchorImageParts(normalizedAnchors) : [];
      const sideSwitchAnchors = normalizedAnchors
        .filter((a) => a.sideSwitchAnchor)
        .map((a) => ({ playerId: a.playerId, frameSec: a.sideSwitchAnchor.frameSec }));

      const pass1Prompt = buildPass1UserPrompt({
        mode: resolvedMode,
        videoDurationSec: effectiveDuration,
        durationSec: effectiveDuration,
        anchorFrameSec: normalizedAnchors[0]?.anchorFrameSec ?? 0,
        playerAnchors: normalizedAnchors,
        anchorsSummaryJson: JSON.stringify(
          normalizedAnchors.map((a) => ({
            anchorId: a.anchorId,
            playerId: a.playerId,
            bboxNorm: a.bboxNorm,
            anchorFrameSec: a.anchorFrameSec,
            clothingNote: a.clothingNote,
          }))
        ),
        sideSwitchAnchors,
        sideSwitchAnchorsSummaryJson: JSON.stringify(sideSwitchAnchors),
      });

      const { data: rawSeg } = await geminiGenerateJson({
        model: 'gemini-3-flash-preview',
        systemInstruction: PASS1_SYSTEM_PROMPT,
        contents: [
          {
            role: 'user',
            parts: [
              ...anchorParts,
              {
                fileData: { fileUri: geminiFile.uri, mimeType: activeMimeType },
                videoMetadata: { fps: pass1Fps },
              },
              { text: pass1Prompt },
            ],
          },
        ],
        responseSchema: buildPass1ResponseSchema(),
        mediaResolution: 'MEDIA_RESOLUTION_LOW',
        thinkingLevel: 'low',
        label: 'pass1_segmentation',
      });

      segmentation = {
        ...rawSeg,
        cvTelemetry: null,
      };

      await writePass1Cache(pass1CachePath, segmentation);

      const rallyCount =
        segmentation.summaryStats?.activeRallyCount ?? segmentation.rallies?.length ?? 0;
      await onProgress({
        status: 'segmenting',
        stageLabel: `Pass 1 complete: detected ${rallyCount} active rallies`,
        progressPct: 45,
        pass1CacheHit: false,
      });
    }

    if (segmentation?.videoMeta?.matchFormat === 'singles') {
      throw new Error(
        'Singles match detected. This DUPR rater is calibrated exclusively for Doubles Pickleball.'
      );
    }

    checkCancelled();

    // Stage 3: Window Builder + Pass 2 Evaluations
    const windowPlan = buildPass2Batches(segmentation);
    const { batches = [], windowsById = {} } = windowPlan;

    const targetPlayers =
      resolvedMode === 'all_four'
        ? ['P1', 'P2', 'P3', 'P4']
        : [normalizedAnchors[0]?.playerId || 'P1'];

    const pass2ByPlayer = Object.fromEntries(targetPlayers.map((pid) => [pid, []]));

    if (batches.length > 0 && !segmentation?.summaryStats?.isWarmupOnly) {
      await onProgress({
        status: 'evaluating',
        stageLabel: `Pass 2: Evaluating ${targetPlayers.length} player(s) across ${batches.length} batch(es) using ${pass2Model}...`,
        progressPct: 58,
      });

      const anchorsByPlayer = new Map(normalizedAnchors.map((a) => [a.playerId, a]));

      if (resolvedMode === 'all_four') {
        const sharedFullParts =
          normalizedAnchors.length > 0
            ? await buildAnchorImageParts(normalizedAnchors, {
                includeFull: true,
                includeCrop: false,
                includeSideSwitch: false,
              })
            : [];

        await Promise.all(
          batches.map(async (batch) => {
            checkCancelled();
            const batchWithFile = {
              ...batch,
              _geminiFileUri: geminiFile.uri,
              _geminiMimeType: activeMimeType,
            };
            const windowVideoParts = buildWindowVideoParts(batchWithFile);
            const batchWindowsAndRalliesJson = serializeBatchWindows(batch);

            let cacheName = null;
            try {
              const cache = await createGeminiExplicitCache({
                model: pass2Model,
                systemInstruction: PASS2_SYSTEM_PROMPT,
                parts: [...sharedFullParts, ...windowVideoParts],
                ttlSeconds: 600,
                displayName: `${jobId}_b${batch.batchIndex}`,
              });
              cacheName = cache?.name || null;
              if (cacheName) createdCacheNames.push(cacheName);
            } catch (cacheErr) {
              console.warn(
                `[dupr_engine] Explicit cache skipped for batch ${batch.batchIndex}: ${cacheErr.message}`
              );
            }

            const playerResults = await Promise.all(
              targetPlayers.map(async (playerId) => {
                checkCancelled();
                const anchor = anchorsByPlayer.get(playerId) || null;
                const playerCtx = inferPlayerContext(segmentation, playerId, anchor);
                const playerCropParts = anchor
                  ? await buildAnchorImageParts([anchor], {
                      includeFull: !cacheName,
                      includeCrop: true,
                      includeSideSwitch: true,
                    })
                  : [];

                const userPrompt = buildPass2UserPrompt({
                  batchIndex: batch.batchIndex,
                  ...playerCtx,
                  windows: batch.windows,
                  batchWindowsAndRalliesJson,
                });

                const parts = cacheName
                  ? [...playerCropParts, { text: userPrompt }]
                  : [...sharedFullParts, ...playerCropParts, ...windowVideoParts, { text: userPrompt }];

                const { data } = await geminiGenerateJson({
                  model: pass2Model,
                  ...(cacheName ? { cachedContent: cacheName } : { systemInstruction: PASS2_SYSTEM_PROMPT }),
                  contents: [{ role: 'user', parts }],
                  responseSchema: buildPass2ResponseSchema(),
                  mediaResolution: 'MEDIA_RESOLUTION_HIGH',
                  thinkingLevel: 'medium',
                  label: `pass2_${playerId}_b${batch.batchIndex}`,
                });

                return {
                  ...data,
                  batchIndex: batch.batchIndex,
                  targetVerification: {
                    ...(data.targetVerification || {}),
                    playerId,
                  },
                };
              })
            );

            playerResults.forEach((res, idx) => {
              pass2ByPlayer[targetPlayers[idx]].push(res);
            });
          })
        );
      } else {
        const playerId = targetPlayers[0];
        const anchor = anchorsByPlayer.get(playerId) || normalizedAnchors[0] || null;
        const playerCtx = inferPlayerContext(segmentation, playerId, anchor);
        const anchorParts = anchor ? await buildAnchorImageParts([anchor]) : [];

        const batchResults = await Promise.all(
          batches.map(async (batch) => {
            checkCancelled();
            const batchWithFile = {
              ...batch,
              _geminiFileUri: geminiFile.uri,
              _geminiMimeType: activeMimeType,
            };
            const windowVideoParts = buildWindowVideoParts(batchWithFile);
            const batchWindowsAndRalliesJson = serializeBatchWindows(batch);
            const userPrompt = buildPass2UserPrompt({
              batchIndex: batch.batchIndex,
              ...playerCtx,
              windows: batch.windows,
              batchWindowsAndRalliesJson,
            });

            const { data } = await geminiGenerateJson({
              model: pass2Model,
              systemInstruction: PASS2_SYSTEM_PROMPT,
              contents: [
                {
                  role: 'user',
                  parts: [...anchorParts, ...windowVideoParts, { text: userPrompt }],
                },
              ],
              responseSchema: buildPass2ResponseSchema(),
              mediaResolution: 'MEDIA_RESOLUTION_HIGH',
              thinkingLevel: 'medium',
              label: `pass2_${playerId}_b${batch.batchIndex}`,
            });

            return {
              ...data,
              batchIndex: batch.batchIndex,
              targetVerification: {
                ...(data.targetVerification || {}),
                playerId,
              },
            };
          })
        );

        pass2ByPlayer[playerId] = batchResults.sort((a, b) => a.batchIndex - b.batchIndex);
      }
    }

    checkCancelled();

    // Stage 4: Pass 3 Deterministic Scoring Engine
    await onProgress({
      status: 'scoring',
      stageLabel: 'Pass 3: Running evidence gates, opponent-pace ceiling & confidence band...',
      progressPct: 88,
    });

    const finalReport = scoreDuprMatch({
      jobId,
      mode: resolvedMode,
      segmentation,
      pass2ByPlayer,
      windowsById,
      calibrationProfile: profile,
    });

    return {
      segmentation,
      windowPlan,
      pass2ByPlayer,
      finalReport,
      pass1CacheHit,
      modelUsed: pass2Model,
    };
  } finally {
    await Promise.allSettled([
      ...createdCacheNames.map((name) => deleteGeminiCache(name)),
      geminiFile?.name ? deleteGeminiFile(geminiFile.name) : Promise.resolve(),
    ]);
  }
}

export function computeRatingIdempotencyKey({
  videoHash = '',
  playerAnchors = [],
  mode = 'single_player',
  qualityTier = 'standard_flash',
}) {
  const normalized = normalizePlayerAnchors(playerAnchors).map((a) => ({
    playerId: a.playerId,
    bboxNorm: a.bboxNorm.map((n) => Number(Number(n).toFixed(3))),
    anchorFrameSec: Number(Number(a.anchorFrameSec || 0).toFixed(1)),
    clothingNote: String(a.clothingNote || '').trim().toLowerCase(),
    sideSwitchSec: a.sideSwitchAnchor
      ? Number(Number(a.sideSwitchAnchor.frameSec || 0).toFixed(1))
      : null,
  }));

  const payload = JSON.stringify({
    videoHash: String(videoHash),
    mode,
    qualityTier,
    playerAnchors: normalized,
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
}
