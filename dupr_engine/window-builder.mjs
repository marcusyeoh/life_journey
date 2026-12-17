/**
 * Deterministic Pass 2 Window & Batch Builder.
 * Pads active rallies [-2.0s, +1.5s], coalesces <= 6.0s gaps, splits at side switches,
 * enforces <= 210s and <= 6 windows per batch, and assigns 4.0 FPS to hands_firefight windows.
 */

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function buildPass2Batches(segmentation, options = {}) {
  const padBeforeSec = options.padBeforeSec ?? 2.0;
  const padAfterSec = options.padAfterSec ?? 1.5;
  const gapThresholdSec = options.gapThresholdSec ?? 6.0;
  const maxBatchDurationSec = options.maxBatchDurationSec ?? 210;
  const maxWindowsPerBatch = options.maxWindowsPerBatch ?? 6;

  const rawRallies = Array.isArray(segmentation?.rallies) ? segmentation.rallies : [];
  const activeRallies = rawRallies
    .filter((r) => r && r.includeInPass2 !== false && Number.isFinite(r.startSec) && Number.isFinite(r.endSec) && r.endSec > r.startSec)
    .slice()
    .sort((a, b) => a.startSec - b.startSec);

  const maxRallyEnd = activeRallies.reduce((m, r) => Math.max(m, r.endSec), 0);
  const videoDurationSec = Math.max(
    0,
    Number(options.videoDurationSec ?? segmentation?.videoMeta?.durationSec ?? maxRallyEnd) || 0
  );

  if (activeRallies.length === 0) {
    return {
      batches: [],
      windowsById: {},
      totalActiveSec: 0,
      totalWindowedSec: 0,
      skippedDeadSec: round2(videoDurationSec),
    };
  }

  const switchTimes = (Array.isArray(segmentation?.sideSwitches) ? segmentation.sideSwitches : [])
    .map((s) => Number(s?.switchAtSec))
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);

  // Compute total active unpadded rally duration
  const totalActiveSec = round2(
    activeRallies.reduce((sum, r) => {
      const s = clamp(r.startSec, 0, videoDurationSec);
      const e = clamp(r.endSec, s, videoDurationSec);
      return sum + (e - s);
    }, 0)
  );

  // Pad each rally [-2.0, +1.5] clamped to [0, videoDurationSec] and tag sideSwitchEpoch
  const paddedRallies = activeRallies.map((r) => {
    const mid = (r.startSec + r.endSec) / 2;
    let epoch = 0;
    for (const sw of switchTimes) {
      if (sw <= mid) epoch += 1;
    }
    const paddedStart = clamp(r.startSec - padBeforeSec, 0, videoDurationSec);
    const paddedEnd = clamp(r.endSec + padAfterSec, paddedStart, videoDurationSec);
    return {
      rally: r,
      epoch,
      paddedStart,
      paddedEnd,
    };
  });

  // Prevent padding from crossing a side-switch timestamp separating adjacent epochs
  for (let i = 0; i < paddedRallies.length - 1; i++) {
    const curr = paddedRallies[i];
    const next = paddedRallies[i + 1];
    if (curr.epoch !== next.epoch) {
      const sw = switchTimes[curr.epoch];
      if (Number.isFinite(sw)) {
        if (sw >= curr.rally.endSec) {
          curr.paddedEnd = Math.min(curr.paddedEnd, sw);
        }
        if (sw <= next.rally.startSec) {
          next.paddedStart = Math.max(next.paddedStart, sw);
        }
      }
    }
  }

  // Coalesce adjacent padded rallies separated by <= 6.0s within same side-switch epoch
  const rawWindows = [];
  for (const item of paddedRallies) {
    const last = rawWindows[rawWindows.length - 1];
    const canCoalesce =
      last &&
      last.epoch === item.epoch &&
      item.paddedStart - last.endOffset <= gapThresholdSec + 1e-9 &&
      Math.max(last.endOffset, item.paddedEnd) - last.startOffset <= maxBatchDurationSec + 1e-9;

    if (canCoalesce) {
      last.endOffset = Math.max(last.endOffset, item.paddedEnd);
      last.rallies.push(item.rally);
    } else {
      rawWindows.push({
        startOffset: item.paddedStart,
        endOffset: item.paddedEnd,
        epoch: item.epoch,
        rallies: [item.rally],
      });
    }
  }

  // Materialize windows with IDs, FPS, and anchorText
  const windowsById = {};
  const windows = rawWindows.map((w, idx) => {
    const windowId = `W${idx + 1}`;
    const startOffset = round3(w.startOffset);
    const endOffset = round3(w.endOffset);
    const durationSec = round3(endOffset - startOffset);
    const rallyIds = w.rallies.map((r) => r.rallyId);
    const hasFirefight = w.rallies.some((r) => r.rallyType === 'hands_firefight');
    const fps = hasFirefight ? 4.0 : 2.0;
    const anchorText = `WINDOW ${windowId}: origStart=${startOffset.toFixed(1)}s, origEnd=${endOffset.toFixed(1)}s, rallies=[${rallyIds.join(',')}]`;

    const winObj = {
      windowId,
      startOffset,
      endOffset,
      durationSec,
      fps,
      rallyIds,
      rallies: w.rallies,
      sideSwitchEpoch: w.epoch,
      hasFirefight,
      anchorText,
    };
    windowsById[windowId] = winObj;
    return winObj;
  });

  // Group windows into Pass 2 batches: split on sideSwitchEpoch, <= 210s duration, <= 6 windows
  const batches = [];
  let current = null;

  for (const win of windows) {
    const wouldExceedDuration =
      current && current.totalDurationSec + win.durationSec > maxBatchDurationSec + 1e-9;
    const wouldExceedWindows =
      current && current.windows.length >= maxWindowsPerBatch;
    const crossesSideSwitch =
      current && current.sideSwitchEpoch !== win.sideSwitchEpoch;

    if (!current || crossesSideSwitch || wouldExceedDuration || wouldExceedWindows) {
      current = {
        batchIndex: batches.length,
        windows: [],
        windowIds: [],
        rallyIds: [],
        totalDurationSec: 0,
        sideSwitchEpoch: win.sideSwitchEpoch,
        isPostSideSwitch: win.sideSwitchEpoch > 0,
        hasFirefight: false,
      };
      batches.push(current);
    }

    current.windows.push(win);
    current.windowIds.push(win.windowId);
    current.rallyIds.push(...win.rallyIds);
    current.totalDurationSec = round3(current.totalDurationSec + win.durationSec);
    if (win.hasFirefight) current.hasFirefight = true;
  }

  const totalWindowedSec = round2(
    windows.reduce((sum, w) => sum + w.durationSec, 0)
  );
  const skippedDeadSec = round2(Math.max(0, videoDurationSec - totalWindowedSec));

  return {
    batches,
    windowsById,
    totalActiveSec,
    totalWindowedSec,
    skippedDeadSec,
  };
}
