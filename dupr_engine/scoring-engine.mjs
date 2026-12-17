/**
 * Deterministic Pass 3 DUPR Scoring, Evidence-Gate & Cross-Calibration Engine.
 * Stage 3A: Multi-batch merger & deterministic windowId+localSec -> origSec re-basing.
 * Stage 3B: Unrateable floor, weighted base, error drag, hard evidence gates,
 *           monotonic opponent ceiling, 2-sweep all_four cross-calibration,
 *           confidence half-width, club placement ladder & calibration scorecard.
 */

import {
  PILLAR_KEYS,
  PILLAR_WEIGHTS,
  EVIDENCE_GATE_PROOF_KEYS,
} from './dupr-rubric.mjs';
import { buildPass2Batches } from './window-builder.mjs';

export const DEFAULT_CALIBRATION_PROFILE = {
  version: 'v1',
  globalBiasOffset: 0,
  pillarWeights: { ...PILLAR_WEIGHTS },
  errorDragSlope: 0.35,
};

const CLUB_TIERS = [
  { id: 'beginner', label: 'Beginner', range: '2.00 – 2.74', tLow: 2.00, tHigh: 2.75 },
  { id: 'novice', label: 'Novice', range: '2.75 – 3.24', tLow: 2.75, tHigh: 3.25 },
  { id: 'intermediate', label: 'Intermediate', range: '3.25 – 3.74', tLow: 3.25, tHigh: 3.75 },
  { id: 'high_intermediate', label: 'High Intermediate', range: '3.75 – 4.24', tLow: 3.75, tHigh: 4.25 },
  { id: 'advanced', label: 'Advanced', range: '4.25 – 4.74', tLow: 4.25, tHigh: 4.75 },
  { id: 'open_pro', label: 'Open / Pro', range: '4.75+', tLow: 4.75, tHigh: 5.75 },
];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round2(n) {
  return Number((Math.round((n + 1e-12) * 100) / 100).toFixed(2));
}

export function roundTo0_05(val) {
  return Number((Math.round((val + 1e-12) * 20) / 20).toFixed(2));
}

/**
 * Strictly monotonic piecewise-linear opponent-pace ceiling:
 * upsideDelta = clamp(0.75 - 0.125 * (opp - 2.50), 0.50, 0.75)
 * ceiling = min(5.75, opp + upsideDelta)
 */
export function computeOpponentCeiling(opp) {
  const val = Number(opp);
  const upsideDelta = clamp(0.75 - 0.125 * (val - 2.50), 0.50, 0.75);
  return Math.min(5.75, val + upsideDelta);
}

/**
 * Resolves the half-open club tier [T_low, T_high) and mutually exclusive placement flag.
 */
export function evaluateClubPlacement(
  finalDupr,
  halfWidth,
  confidenceTier,
  opponentCeilingTriggered
) {
  const score = Number(finalDupr);
  const hw = Number(halfWidth) || 0;

  let tier = CLUB_TIERS[CLUB_TIERS.length - 1];
  for (const candidate of CLUB_TIERS) {
    if (candidate.id === 'open_pro') {
      if (score >= candidate.tLow - 1e-9) {
        tier = candidate;
        break;
      }
    } else if (score < candidate.tHigh - 1e-9) {
      tier = candidate;
      break;
    }
  }

  let flag = 'CLEAR_PASS';
  if (confidenceTier === 'Low' || opponentCeilingTriggered) {
    flag = 'PROVISIONAL_VERIFY';
  } else if (
    tier.id !== 'open_pro' &&
    score >= round2(tier.tHigh - 0.10) - 1e-9 &&
    score + hw >= tier.tHigh - 1e-9
  ) {
    flag = 'BORDERLINE_UP';
  } else if (
    tier.id !== 'beginner' &&
    (score <= round2(tier.tLow + 0.10) + 1e-9 || score - hw < tier.tLow - 1e-9)
  ) {
    flag = 'BORDERLINE_DOWN';
  } else {
    flag = 'CLEAR_PASS';
  }

  return {
    id: tier.id,
    label: tier.label,
    range: tier.range,
    flag,
  };
}

function deriveErrorScoreFromRates(ueRate, popupRate) {
  let score = 2.00;
  if (ueRate <= 0.05 && popupRate <= 0.05) score = 5.25;
  else if (ueRate <= 0.07 && popupRate <= 0.06) score = 5.00;
  else if (ueRate <= 0.12 && popupRate <= 0.10) score = 4.50;
  else if (ueRate <= 0.19 && popupRate <= 0.15) score = 4.00;
  else if (ueRate <= 0.28 && popupRate <= 0.25) score = 3.50;
  else if (ueRate <= 0.35) score = 3.00;
  else if (ueRate <= 0.45) score = 2.50;
  return score;
}

/**
 * Stage 3A: Deterministic Multi-Batch Merger & Timestamp Re-Basing (Per Player).
 */
export function mergePass2Batches(batches = [], segmentation = {}, windowsById = null) {
  const batchList = Array.isArray(batches) ? batches : [];
  const resolvedWindowsById =
    windowsById && Object.keys(windowsById).length > 0
      ? windowsById
      : buildPass2Batches(segmentation).windowsById;

  const activeRallies = (Array.isArray(segmentation?.rallies) ? segmentation.rallies : []).filter(
    (r) => r && r.includeInPass2 !== false && Number.isFinite(r.startSec) && Number.isFinite(r.endSec)
  );
  const activeRallyById = new Map(activeRallies.map((r) => [r.rallyId, r]));

  // Track per-rally identity confidence across Pass 1 + Pass 2 batches
  const identityByRallyId = new Map();
  const rankConf = { low: 0, medium: 1, high: 2 };
  const recordIdentity = (rallyId, conf) => {
    if (rallyId == null || !conf) return;
    const prev = identityByRallyId.get(rallyId);
    if (!prev || (rankConf[conf] ?? 2) < (rankConf[prev] ?? 2)) {
      identityByRallyId.set(rallyId, conf);
    }
  };

  for (const r of activeRallies) {
    if (r.identityConfidence) recordIdentity(r.rallyId, r.identityConfidence);
  }
  for (const batch of batchList) {
    for (const flag of batch?.rallyIdentityFlags || []) {
      recordIdentity(flag.rallyId, flag.identityConfidence);
    }
  }

  const excludedLowRallyIds = new Set();
  for (const [rallyId, conf] of identityByRallyId.entries()) {
    if (conf === 'low') excludedLowRallyIds.add(rallyId);
  }

  // Deterministic windowId + localSec -> origSec re-basing and Pass 1 rally-bounds check
  const rebaseAndAuditSpan = (windowId, localStartSec, localEndSec, rallyId = null) => {
    const win = resolvedWindowsById?.[windowId];
    if (!win) return null;

    const lStart = Number(localStartSec);
    const lEnd = localEndSec == null ? lStart : Number(localEndSec);
    if (!Number.isFinite(lStart) || !Number.isFinite(lEnd)) return null;

    const origStartSec = round2(clamp(win.startOffset + lStart, win.startOffset, win.endOffset));
    const origEndSec = round2(clamp(win.startOffset + lEnd, origStartSec, win.endOffset));

    if (rallyId != null) {
      if (excludedLowRallyIds.has(rallyId)) return null;
      const rally = activeRallyById.get(rallyId);
      if (!rally) return null;
      if (
        origStartSec < rally.startSec - 1.0 - 1e-6 ||
        origEndSec > rally.endSec + 1.0 + 1e-6
      ) {
        return null;
      }
      return { rallyId, windowId, localStartSec: lStart, localEndSec: lEnd, origStartSec, origEndSec };
    }

    // Without explicit rallyId, match against any valid non-excluded active rally
    const matched = activeRallies.find(
      (r) =>
        !excludedLowRallyIds.has(r.rallyId) &&
        origStartSec >= r.startSec - 1.0 - 1e-6 &&
        origEndSec <= r.endSec + 1.0 + 1e-6
    );
    if (!matched) return null;
    return {
      rallyId: matched.rallyId,
      windowId,
      localStartSec: lStart,
      localEndSec: lEnd,
      origStartSec,
      origEndSec,
    };
  };

  // Deduplicate telemetry across batches (never double-count duplicate windows/rallies)
  const telemetryKeys = [
    'ralliesEvaluated',
    'targetTotalTouches',
    'targetServes',
    'targetReturns',
    'targetThirdShots',
    'targetTransitionResets',
    'targetDinks',
    'targetVolleys',
    'targetUnforcedErrors',
    'targetPopUps',
  ];
  const sampleTelemetry = Object.fromEntries(telemetryKeys.map((k) => [k, 0]));
  const seenTelemetryWindows = new Set();
  const seenRallyTelemetryIds = new Set();
  let rawRalliesEvaluatedBeforeExclusion = 0;

  let nearSideWeightSum = 0;
  let nearSideWeightedSum = 0;
  let oppWeightSum = 0;
  let oppWeightedSum = 0;
  let trackingAmbiguity = false;
  let needsSideSwitchConfirm = false;
  let playerId = null;
  let confirmedClothing = '';

  for (const batch of batchList) {
    if (!batch) continue;
    if (!playerId && batch.targetVerification?.playerId) {
      playerId = batch.targetVerification.playerId;
    }
    if (!confirmedClothing && batch.targetVerification?.confirmedClothing) {
      confirmedClothing = batch.targetVerification.confirmedClothing;
    }
    if (batch.targetVerification?.trackingAmbiguity) {
      trackingAmbiguity = true;
    }
    if (batch.needsSideSwitchConfirm) {
      needsSideSwitchConfirm = true;
    }

    const batchWindowIds = Array.isArray(batch.windowIdsEvaluated)
      ? batch.windowIdsEvaluated
      : [];
    const batchHasNewWindow =
      batchWindowIds.length === 0 ||
      batchWindowIds.some((wid) => !seenTelemetryWindows.has(wid));

    for (const wid of batchWindowIds) {
      seenTelemetryWindows.add(wid);
    }

    const batchFlags = Array.isArray(batch.rallyIdentityFlags) ? batch.rallyIdentityFlags : [];
    const batchLowCount = batchFlags.filter((f) => f.identityConfidence === 'low').length;
    const batchNonLowCount = batchFlags.filter((f) => f.identityConfidence !== 'low').length;

    if (Array.isArray(batch.rallyTelemetry)) {
      // Per-rally telemetry array path (deduplicated strictly by rallyId)
      for (const rt of batch.rallyTelemetry) {
        if (!rt || rt.rallyId == null || seenRallyTelemetryIds.has(rt.rallyId)) continue;
        seenRallyTelemetryIds.add(rt.rallyId);
        rawRalliesEvaluatedBeforeExclusion += 1;
        if (excludedLowRallyIds.has(rt.rallyId)) continue;
        sampleTelemetry.ralliesEvaluated += 1;
        for (const k of telemetryKeys) {
          if (k === 'ralliesEvaluated') continue;
          sampleTelemetry[k] += Number(rt[k] || 0);
        }
      }
    } else if (batchHasNewWindow && batch.sampleTelemetry) {
      const st = batch.sampleTelemetry;
      const batchRalliesRaw = Number(st.ralliesEvaluated || 0);
      rawRalliesEvaluatedBeforeExclusion += Math.max(batchRalliesRaw, batchFlags.length);

      let effectiveRallies = batchRalliesRaw;
      if (batchFlags.length > 0 && batchLowCount > 0 && batchRalliesRaw > batchNonLowCount) {
        effectiveRallies = Math.max(0, batchRalliesRaw - batchLowCount);
      }

      sampleTelemetry.ralliesEvaluated += effectiveRallies;
      for (const k of telemetryKeys) {
        if (k === 'ralliesEvaluated') continue;
        sampleTelemetry[k] += Number(st[k] || 0);
      }
    }

    const batchWeight = Math.max(
      1,
      Number(batch.targetVerification?.ralliesTracked ?? batch.sampleTelemetry?.ralliesEvaluated ?? 1)
    );
    if (Number.isFinite(batch.targetVerification?.targetNearSideRatio)) {
      nearSideWeightSum += batchWeight;
      nearSideWeightedSum += batchWeight * clamp(batch.targetVerification.targetNearSideRatio, 0, 1);
    }
    if (Number.isFinite(batch.opponentContext?.estimatedOpponentLevel)) {
      oppWeightSum += batchWeight;
      oppWeightedSum += batchWeight * clamp(batch.opponentContext.estimatedOpponentLevel, 2.00, 5.75);
    }
  }

  const flaggedTotal = identityByRallyId.size;
  const totalForRatio = Math.max(flaggedTotal, rawRalliesEvaluatedBeforeExclusion, sampleTelemetry.ralliesEvaluated);
  const lowIdentityCount = excludedLowRallyIds.size;
  const lowIdentityRatio = totalForRatio > 0 ? round2(lowIdentityCount / totalForRatio) : 0;

  // Attempt-weighted pillar merge + citation audit + <2 distinct-rally >=4.00 clamp
  const pillars = {};
  const citationClampedPillars = [];
  let observedPillarCount = 0;

  for (const key of PILLAR_KEYS) {
    const observedEntries = [];
    const seenCitations = new Map();
    let observedAttempts = 0;
    let successfulExecutions = 0;
    let errorsOrPopUps = 0;
    const rationales = [];

    for (const batch of batchList) {
      const p = batch?.pillars?.[key];
      if (!p || p.status !== 'observed' || p.rawScore == null || !Number.isFinite(Number(p.rawScore))) {
        continue;
      }
      const clampedRaw = clamp(Number(p.rawScore), 2.00, 5.75);
      const attempts = Math.max(0, Number(p.observedAttempts || 0));
      observedEntries.push({ rawScore: clampedRaw, attempts });
      observedAttempts += attempts;
      successfulExecutions += Math.max(0, Number(p.successfulExecutions || 0));
      errorsOrPopUps += Math.max(0, Number(p.errorsOrPopUps || 0));
      if (p.rationale) rationales.push(p.rationale);

      for (const cit of p.citedTimestamps || []) {
        const rebased = rebaseAndAuditSpan(
          cit.windowId,
          cit.localStartSec,
          cit.localEndSec,
          cit.rallyId
        );
        if (!rebased) continue;
        const dedupKey = `${rebased.rallyId}:${rebased.origStartSec}:${rebased.origEndSec}`;
        if (!seenCitations.has(dedupKey)) {
          seenCitations.set(dedupKey, {
            ...rebased,
            outcome: cit.outcome || '',
          });
        }
      }
    }

    if (observedEntries.length === 0) {
      pillars[key] = {
        status: 'not_observed',
        rawScore: null,
        observedAttempts: 0,
        successfulExecutions: 0,
        errorsOrPopUps: 0,
        citedTimestamps: [],
        distinctRallyCount: 0,
        citationClamped: false,
        rationale: 'Not observed in evaluated batches.',
      };
      continue;
    }

    const weightedEntries = observedEntries.filter((e) => e.attempts > 0);
    let mergedRaw =
      weightedEntries.length > 0
        ? weightedEntries.reduce((s, e) => s + e.attempts * e.rawScore, 0) /
          weightedEntries.reduce((s, e) => s + e.attempts, 0)
        : observedEntries.reduce((s, e) => s + e.rawScore, 0) / observedEntries.length;

    mergedRaw = round2(clamp(mergedRaw, 2.00, 5.75));
    const citedTimestamps = Array.from(seenCitations.values());
    const distinctRallyIds = new Set(citedTimestamps.map((c) => c.rallyId));

    let citationClamped = false;
    if (mergedRaw >= 4.00 - 1e-9 && distinctRallyIds.size < 2) {
      mergedRaw = 3.75;
      citationClamped = true;
      citationClampedPillars.push(key);
    }

    observedPillarCount += 1;
    pillars[key] = {
      status: 'observed',
      rawScore: mergedRaw,
      observedAttempts,
      successfulExecutions,
      errorsOrPopUps,
      citedTimestamps,
      distinctRallyCount: distinctRallyIds.size,
      citationClamped,
      rationale: rationales.join(' '),
    };
  }

  // Enforce error_popup_discipline observed whenever targetTotalTouches >= 10
  if (
    sampleTelemetry.targetTotalTouches >= 10 &&
    pillars.error_popup_discipline.status === 'not_observed'
  ) {
    const touches = sampleTelemetry.targetTotalTouches;
    const ueRate = sampleTelemetry.targetUnforcedErrors / touches;
    const popupRate = sampleTelemetry.targetPopUps / touches;
    const derivedScore = deriveErrorScoreFromRates(ueRate, popupRate);
    const errCount = sampleTelemetry.targetUnforcedErrors + sampleTelemetry.targetPopUps;
    pillars.error_popup_discipline = {
      status: 'observed',
      rawScore: derivedScore,
      observedAttempts: touches,
      successfulExecutions: Math.max(0, touches - errCount),
      errorsOrPopUps: errCount,
      citedTimestamps: [],
      distinctRallyCount: 0,
      citationClamped: false,
      rationale: `Derived from ${sampleTelemetry.targetUnforcedErrors} UEs and ${sampleTelemetry.targetPopUps} pop-ups across ${touches} touches.`,
    };
    observedPillarCount += 1;
  }

  // Merge & deduplicate evidenceGateProofs by rallyId
  const evidenceGateProofs = {};
  for (const proofKey of EVIDENCE_GATE_PROOF_KEYS) {
    const byRally = new Map();
    for (const batch of batchList) {
      const items = batch?.evidenceGateProofs?.[proofKey] || [];
      for (const item of items) {
        if (!item || item.rallyId == null) continue;
        const rebased = rebaseAndAuditSpan(
          item.windowId,
          item.localStartSec,
          item.localEndSec,
          item.rallyId
        );
        if (!rebased) continue;
        const existing = byRally.get(item.rallyId);
        const candidate = {
          ...rebased,
          heavyPace: Boolean(item.heavyPace),
          exchangeCount:
            item.exchangeCount == null ? null : Number(item.exchangeCount),
          verifiableAction: item.verifiableAction || '',
        };
        if (!existing) {
          byRally.set(item.rallyId, candidate);
        } else {
          // Keep the stronger proof for the same rally
          const betterHeavy = candidate.heavyPace && !existing.heavyPace;
          const betterExch =
            (candidate.exchangeCount ?? 0) > (existing.exchangeCount ?? 0);
          if (betterHeavy || betterExch) {
            byRally.set(item.rallyId, candidate);
          }
        }
      }
    }
    evidenceGateProofs[proofKey] = Array.from(byRally.values());
  }

  // Merge, re-base, deduplicate and select top 6-10 coachingHighlights by impact
  const impactRank = { high: 3, medium: 2, low: 1 };
  const highlightMap = new Map();
  for (const batch of batchList) {
    for (const h of batch?.coachingHighlights || []) {
      if (!h) continue;
      const rebased = rebaseAndAuditSpan(h.windowId, h.localStartSec, h.localEndSec, null);
      if (!rebased) continue;
      const dedupKey = `${h.pillar}:${h.polarity}:${rebased.origStartSec}:${rebased.origEndSec}`;
      if (!highlightMap.has(dedupKey)) {
        highlightMap.set(dedupKey, {
          windowId: h.windowId,
          localStartSec: Number(h.localStartSec),
          localEndSec: Number(h.localEndSec),
          origStartSec: rebased.origStartSec,
          origEndSec: rebased.origEndSec,
          rallyId: rebased.rallyId,
          pillar: h.pillar,
          polarity: h.polarity,
          impact: h.impact || 'medium',
          observation: h.observation || '',
          coachingFix: h.coachingFix || '',
        });
      }
    }
  }
  const coachingHighlights = Array.from(highlightMap.values())
    .sort((a, b) => (impactRank[b.impact] || 0) - (impactRank[a.impact] || 0))
    .slice(0, 10);

  // Rank pillars from lowest score / gate-blocking upward to prioritize top3Drills
  const lowestPillarsOrder = [...PILLAR_KEYS].sort((a, b) => {
    const pa = pillars[a];
    const pb = pillars[b];
    const sa = pa.status === 'observed' ? pa.rawScore : 99;
    const sb = pb.status === 'observed' ? pb.rawScore : 99;
    if (sa !== sb) return sa - sb;
    return (PILLAR_WEIGHTS[b] || 0) - (PILLAR_WEIGHTS[a] || 0);
  });
  const pillarPriority = new Map(lowestPillarsOrder.map((k, idx) => [k, idx]));

  const drillMap = new Map();
  for (const batch of batchList) {
    for (const d of batch?.top3Drills || []) {
      if (!d || !d.drillName) continue;
      const key = `${d.targetPillar}:${d.drillName.trim().toLowerCase()}`;
      const rebasedCitations = (d.linkedCitations || [])
        .map((c) => {
          const r = rebaseAndAuditSpan(c.windowId, c.localSec, c.localSec, null);
          return r
            ? {
                windowId: c.windowId,
                localSec: Number(c.localSec),
                origSec: r.origStartSec,
              }
            : null;
        })
        .filter(Boolean);

      if (!drillMap.has(key)) {
        drillMap.set(key, {
          rank: d.rank || 3,
          targetPillar: d.targetPillar,
          drillName: d.drillName,
          setup: d.setup || '',
          executionCue: d.executionCue || '',
          measurableGoal: d.measurableGoal || '',
          linkedCitations: rebasedCitations,
        });
      }
    }
  }

  const top3Drills = Array.from(drillMap.values())
    .sort((a, b) => {
      const pa = pillarPriority.get(a.targetPillar) ?? 99;
      const pb = pillarPriority.get(b.targetPillar) ?? 99;
      if (pa !== pb) return pa - pb;
      return (a.rank || 3) - (b.rank || 3);
    })
    .slice(0, 3)
    .map((d, idx) => ({ ...d, rank: idx + 1 }));

  const targetNearSideRatio =
    nearSideWeightSum > 0 ? round2(nearSideWeightedSum / nearSideWeightSum) : 0.5;
  const estimatedOpponentLevel =
    oppWeightSum > 0 ? round2(clamp(oppWeightedSum / oppWeightSum, 2.00, 5.75)) : 3.25;

  return {
    playerId,
    confirmedClothing,
    ralliesEvaluated: sampleTelemetry.ralliesEvaluated,
    targetTotalTouches: sampleTelemetry.targetTotalTouches,
    observedPillarCount,
    missingPillarCount: PILLAR_KEYS.length - observedPillarCount,
    lowIdentityRatio,
    trackingAmbiguity,
    needsSideSwitchConfirm,
    targetNearSideRatio,
    estimatedOpponentLevel,
    sampleTelemetry,
    pillars,
    citationClampedPillars,
    evidenceGateProofs,
    coachingHighlights,
    top3Drills,
  };
}

function evaluateHardEvidenceGates(merged, opponentLevelUsed) {
  const proofs = merged.evidenceGateProofs;
  const touches = merged.targetTotalTouches;
  const rallies = merged.ralliesEvaluated;
  const ueRate = touches > 0 ? merged.sampleTelemetry.targetUnforcedErrors / touches : 1;
  const popupRate = touches > 0 ? merged.sampleTelemetry.targetPopUps / touches : 1;

  const third = merged.pillars.third_shot;
  const thirdAttempts = third?.status === 'observed' ? third.observedAttempts || 0 : 0;
  const thirdSuccessRate =
    thirdAttempts > 0 ? (third.successfulExecutions || 0) / thirdAttempts : 0;

  const dink4Plus = (proofs.sustainedDinkExchanges || []).filter(
    (p) => (p.exchangeCount ?? 0) >= 4
  ).length;
  const dink6Plus = (proofs.sustainedDinkExchanges || []).filter(
    (p) => (p.exchangeCount ?? 0) >= 6
  ).length;
  const heavyResets = (proofs.transitionResetsWithSplitStep || []).filter(
    (p) => p.heavyPace === true
  ).length;
  const hands3Plus = (proofs.highSpeedHandsExchanges || []).filter(
    (p) => (p.exchangeCount ?? 0) >= 3
  ).length;

  const passes350 =
    (proofs.deepReturnsToNvz || []).length >= 2 &&
    (proofs.controlledThirdShotDrops || []).length >= 2 &&
    dink4Plus >= 1 &&
    (touches < 15 || ueRate <= 0.28 + 1e-9);

  const passes400 =
    passes350 &&
    rallies >= 6 &&
    touches >= 25 &&
    (proofs.controlledThirdShotDrops || []).length >= 3 &&
    (thirdAttempts < 4 || thirdSuccessRate >= 0.50 - 1e-9) &&
    (proofs.transitionResetsWithSplitStep || []).length >= 2 &&
    dink6Plus >= 2 &&
    (proofs.compactNvzCounters || []).length >= 2 &&
    (proofs.outBallOrAttackRestraint || []).length >= 1 &&
    ueRate <= 0.19 + 1e-9 &&
    popupRate <= 0.15 + 1e-9;

  const passes450 =
    passes400 &&
    rallies >= 10 &&
    touches >= 45 &&
    (proofs.controlledThirdShotDrops || []).length >= 4 &&
    thirdAttempts >= 5 &&
    thirdSuccessRate >= 0.65 - 1e-9 &&
    heavyResets >= 3 &&
    (proofs.tacticalPointConstruction || []).length >= 2 &&
    (proofs.backhandUnderPressure || []).length >= 2 &&
    ueRate <= 0.12 + 1e-9 &&
    popupRate <= 0.10 + 1e-9;

  const doublesPosScore =
    merged.pillars.doubles_positioning?.status === 'observed'
      ? merged.pillars.doubles_positioning.rawScore
      : 0;

  const passes500 =
    passes450 &&
    rallies >= 12 &&
    touches >= 60 &&
    opponentLevelUsed >= 4.50 - 1e-9 &&
    hands3Plus >= 3 &&
    heavyResets >= 4 &&
    (proofs.tacticalPointConstruction || []).length >= 3 &&
    doublesPosScore >= 4.50 - 1e-9 &&
    ueRate <= 0.07 + 1e-9 &&
    popupRate <= 0.06 + 1e-9;

  if (!passes350) return { cap: 3.45, gateName: 'evidence_gate_3_50' };
  if (!passes400) return { cap: 3.95, gateName: 'evidence_gate_4_00' };
  if (!passes450) return { cap: 4.45, gateName: 'evidence_gate_4_50' };
  if (!passes500) return { cap: 4.95, gateName: 'evidence_gate_5_00' };
  return { cap: 5.75, gateName: null };
}

function evaluateSinglePlayerReport(
  merged,
  playerMeta,
  segmentation,
  calibrationProfile,
  opponentLevelOverride = null,
  opponentCrossCalibrated = false
) {
  const activeCapsApplied = merged.citationClampedPillars.map(
    (p) => `pillar_citation_clamped:${p}`
  );

  // Unrateable Floor Check BEFORE any division or renormalization
  if (
    merged.ralliesEvaluated < 3 ||
    merged.targetTotalTouches < 10 ||
    merged.observedPillarCount < 4 ||
    Boolean(segmentation?.summaryStats?.isWarmupOnly)
  ) {
    return {
      playerId: playerMeta.playerId,
      team: playerMeta.team,
      clothingSummary: playerMeta.clothingSummary || merged.confirmedClothing,
      status: 'insufficient_sample',
      estimatedDupr: null,
      confidenceHalfWidth: null,
      confidenceTier: null,
      displayRange: null,
      weightedBaseDupr: null,
      adjustedBaseDupr: null,
      calibratedBaseDupr: null,
      hardEvidenceGateCap: null,
      opponentCeiling: null,
      opponentCeilingTriggered: false,
      activeCapsApplied: ['insufficient_sample', ...activeCapsApplied],
      opponentLevelUsed: merged.estimatedOpponentLevel,
      opponentCrossCalibrated: false,
      clubTier: null,
      pillars: merged.pillars,
      sampleTelemetry: merged.sampleTelemetry,
      evidenceGateProofs: merged.evidenceGateProofs,
      coachingHighlights: merged.coachingHighlights,
      top3Drills: merged.top3Drills,
      sideSwitchConfirmRequired: merged.needsSideSwitchConfirm,
      lowIdentityRatio: merged.lowIdentityRatio,
      ralliesEvaluated: merged.ralliesEvaluated,
      targetTotalTouches: merged.targetTotalTouches,
    };
  }

  // Renormalized Weighted Base
  const weights = calibrationProfile.pillarWeights || PILLAR_WEIGHTS;
  let observedWeightSum = 0;
  for (const k of PILLAR_KEYS) {
    if (merged.pillars[k]?.status === 'observed') {
      observedWeightSum += Number(weights[k] ?? PILLAR_WEIGHTS[k] ?? 0);
    }
  }
  let weightedBase = 0;
  for (const k of PILLAR_KEYS) {
    const p = merged.pillars[k];
    if (p?.status === 'observed' && observedWeightSum > 0) {
      const wNorm = Number(weights[k] ?? PILLAR_WEIGHTS[k] ?? 0) / observedWeightSum;
      weightedBase += wNorm * p.rawScore;
    }
  }

  // Error Consistency Drag
  const errScore = merged.pillars.error_popup_discipline?.rawScore;
  const slope = Number(calibrationProfile.errorDragSlope ?? 0.35);
  let adjustedBase = weightedBase;
  if (errScore != null && weightedBase - errScore > 0.50 + 1e-9) {
    adjustedBase = weightedBase - slope * (weightedBase - errScore - 0.50);
    activeCapsApplied.push('error_consistency_drag');
  }

  // Admin Calibration Offset
  const biasOffset = clamp(Number(calibrationProfile.globalBiasOffset ?? 0), -0.20, 0.20);
  const calibratedBase = adjustedBase + biasOffset;

  const opponentLevelUsed = round2(
    clamp(opponentLevelOverride ?? merged.estimatedOpponentLevel ?? 3.25, 2.00, 5.75)
  );

  // Hard Evidence Gates
  const gateResult = evaluateHardEvidenceGates(merged, opponentLevelUsed);
  const hardEvidenceGateCap = gateResult.cap;
  if (gateResult.gateName && calibratedBase > hardEvidenceGateCap + 1e-9) {
    activeCapsApplied.push(gateResult.gateName);
  }

  // Strictly Monotonic Opponent-Pace Ceiling
  const opponentCeiling = round2(computeOpponentCeiling(opponentLevelUsed));
  const rawOpponentCeiling = computeOpponentCeiling(opponentLevelUsed);
  const opponentCeilingTriggered = calibratedBase > rawOpponentCeiling + 1e-9;
  if (opponentCeilingTriggered) {
    activeCapsApplied.push('opponent_pace_ceiling');
  }

  const finalDupr = roundTo0_05(
    clamp(Math.min(calibratedBase, hardEvidenceGateCap, rawOpponentCeiling), 2.00, 5.75)
  );

  // Confidence Half-Width
  const hasCvTelemetry = Boolean(segmentation?.cvTelemetry);
  const baseHw = hasCvTelemetry ? 0.12 : 0.15;
  const minHw = hasCvTelemetry ? 0.10 : 0.15;

  const r = merged.ralliesEvaluated;
  const pRallies = r >= 18 ? 0 : r >= 12 ? 0.05 : r >= 7 ? 0.10 : r >= 4 ? 0.18 : 0.30;

  const t = merged.targetTotalTouches;
  const pTouches = t >= 55 ? 0 : t >= 35 ? 0.04 : t >= 20 ? 0.09 : 0.16;

  const pMissing = Math.min(0.20, 0.05 * merged.missingPillarCount);

  const clarity = segmentation?.videoMeta?.videoClarity || 'good';
  const clarityPenalty = clarity === 'poor' ? 0.15 : clarity === 'fair' ? 0.06 : 0;
  const farSidePenalty = merged.targetNearSideRatio < 0.15 ? 0.06 : 0;
  const ambiguityPenalty =
    merged.trackingAmbiguity || merged.lowIdentityRatio > 0.20 ? 0.08 : 0;
  const pCamera = clarityPenalty + farSidePenalty + ambiguityPenalty;

  const pOpponent = opponentCeilingTriggered
    ? 0.15
    : opponentLevelUsed - adjustedBase >= 0.75 - 1e-9
      ? 0.08
      : 0;

  const halfWidth = roundTo0_05(
    clamp(baseHw + pRallies + pTouches + pMissing + pCamera + pOpponent, minHw, 0.65)
  );

  const displayRange = [
    roundTo0_05(Math.max(2.00, finalDupr - halfWidth)),
    roundTo0_05(Math.min(5.75, finalDupr + halfWidth)),
  ];

  // Confidence Tier
  let confidenceTier = 'Low';
  if (
    halfWidth <= 0.20 + 1e-9 &&
    r >= 12 &&
    t >= 40 &&
    merged.missingPillarCount <= 1 &&
    !opponentCeilingTriggered &&
    clarity !== 'poor'
  ) {
    confidenceTier = 'High';
  } else if (
    halfWidth <= 0.35 + 1e-9 &&
    r >= 6 &&
    t >= 20 &&
    !(opponentCeilingTriggered && calibratedBase - rawOpponentCeiling >= 0.50 - 1e-9) &&
    clarity !== 'poor'
  ) {
    confidenceTier = 'Medium';
  }

  const clubTier = evaluateClubPlacement(
    finalDupr,
    halfWidth,
    confidenceTier,
    opponentCeilingTriggered
  );

  return {
    playerId: playerMeta.playerId,
    team: playerMeta.team,
    clothingSummary: playerMeta.clothingSummary || merged.confirmedClothing,
    status: 'rated',
    estimatedDupr: finalDupr,
    confidenceHalfWidth: halfWidth,
    confidenceTier,
    displayRange,
    weightedBaseDupr: round2(weightedBase),
    adjustedBaseDupr: round2(adjustedBase),
    calibratedBaseDupr: round2(calibratedBase),
    hardEvidenceGateCap,
    opponentCeiling,
    opponentCeilingTriggered,
    activeCapsApplied,
    opponentLevelUsed,
    opponentCrossCalibrated,
    clubTier,
    pillars: merged.pillars,
    sampleTelemetry: merged.sampleTelemetry,
    evidenceGateProofs: merged.evidenceGateProofs,
    coachingHighlights: merged.coachingHighlights,
    top3Drills: merged.top3Drills,
    sideSwitchConfirmRequired: merged.needsSideSwitchConfirm,
    lowIdentityRatio: merged.lowIdentityRatio,
    ralliesEvaluated: merged.ralliesEvaluated,
    targetTotalTouches: merged.targetTotalTouches,
  };
}

/**
 * Stage 3B: Full match deterministic scoring (single_player or all_four with 2-sweep cross-calibration).
 */
export function scoreDuprMatch({
  jobId = 'job_unknown',
  mode = 'single_player',
  segmentation = {},
  pass2ByPlayer = {},
  windowsById = null,
  calibrationProfile = DEFAULT_CALIBRATION_PROFILE,
}) {
  const profile = {
    ...DEFAULT_CALIBRATION_PROFILE,
    ...(calibrationProfile || {}),
  };

  const windowBuild =
    windowsById && Object.keys(windowsById).length > 0
      ? { windowsById, totalActiveSec: null, skippedDeadSec: null }
      : buildPass2Batches(segmentation);
  const resolvedWindowsById = windowBuild.windowsById;

  const detectedMap = new Map(
    (segmentation?.playersDetected || []).map((p) => [p.playerId, p])
  );

  const playerIds = Object.keys(pass2ByPlayer || {});
  const primaryPlayerId = playerIds[0] || 'P1';

  const getPlayerMeta = (pid) => {
    const det = detectedMap.get(pid);
    const defaultTeam = pid === 'P3' || pid === 'P4' ? 'B' : 'A';
    return {
      playerId: pid,
      team: det?.team || defaultTeam,
      clothingSummary: det?.clothingSummary || '',
    };
  };

  // Stage 3A merge per player
  const mergedByPlayer = {};
  for (const pid of playerIds) {
    mergedByPlayer[pid] = mergePass2Batches(
      pass2ByPlayer[pid] || [],
      segmentation,
      resolvedWindowsById
    );
  }

  // Sweep 1
  const sweep1ByPlayer = {};
  for (const pid of playerIds) {
    sweep1ByPlayer[pid] = evaluateSinglePlayerReport(
      mergedByPlayer[pid],
      getPlayerMeta(pid),
      segmentation,
      profile,
      null,
      false
    );
  }

  // Sweep 2 (2-Sweep Cross-Calibration in all_four mode)
  let finalPlayers = playerIds.map((pid) => sweep1ByPlayer[pid]);
  if (mode === 'all_four') {
    const teamARated = finalPlayers.filter(
      (p) => p.team === 'A' && p.status === 'rated' && p.estimatedDupr != null
    );
    const teamBRated = finalPlayers.filter(
      (p) => p.team === 'B' && p.status === 'rated' && p.estimatedDupr != null
    );

    const mean = (arr) => arr.reduce((s, p) => s + p.estimatedDupr, 0) / arr.length;
    const teamAMean = teamARated.length > 0 ? mean(teamARated) : null;
    const teamBMean = teamBRated.length > 0 ? mean(teamBRated) : null;

    finalPlayers = playerIds.map((pid) => {
      const meta = getPlayerMeta(pid);
      const merged = mergedByPlayer[pid];
      const oppMean = meta.team === 'A' ? teamBMean : teamAMean;
      if (oppMean == null) {
        return sweep1ByPlayer[pid];
      }
      const blendedOpp = 0.5 * merged.estimatedOpponentLevel + 0.5 * oppMean;
      return evaluateSinglePlayerReport(
        merged,
        meta,
        segmentation,
        profile,
        blendedOpp,
        true
      );
    });
  }

  const teamAPlayers = finalPlayers.filter((p) => p.team === 'A');
  const teamBPlayers = finalPlayers.filter((p) => p.team === 'B');
  const ratedA = teamAPlayers.filter((p) => p.status === 'rated' && p.estimatedDupr != null);
  const ratedB = teamBPlayers.filter((p) => p.status === 'rated' && p.estimatedDupr != null);

  const teamAAvgDupr =
    ratedA.length > 0
      ? round2(ratedA.reduce((s, p) => s + p.estimatedDupr, 0) / ratedA.length)
      : null;
  const teamBAvgDupr =
    ratedB.length > 0
      ? round2(ratedB.reduce((s, p) => s + p.estimatedDupr, 0) / ratedB.length)
      : null;

  let matchCompetitiveness = null;
  if (teamAAvgDupr != null && teamBAvgDupr != null) {
    const diff = Math.abs(teamAAvgDupr - teamBAvgDupr);
    matchCompetitiveness =
      diff <= 0.25 ? 'evenly_matched' : diff <= 0.55 ? 'competitive_mismatch' : 'lopsided';
  }

  const videoDurationSec = Number(segmentation?.videoMeta?.durationSec ?? 0);
  const activeRalliesEvaluated = finalPlayers.reduce(
    (m, p) => Math.max(m, Number(p.ralliesEvaluated || 0)),
    0
  );
  const deadTimeSkippedSec =
    windowBuild.skippedDeadSec != null
      ? windowBuild.skippedDeadSec
      : round2(
          (segmentation?.deadTimeIntervals || []).reduce(
            (s, d) => s + Math.max(0, (d.endSec || 0) - (d.startSec || 0)),
            0
          )
        );

  return {
    mode,
    primaryPlayerId,
    calibrationVersion: profile.version,
    matchMeta: {
      jobId,
      videoDurationSec,
      matchFormat: segmentation?.videoMeta?.matchFormat || 'doubles',
      activeRalliesEvaluated,
      deadTimeSkippedSec,
      sideSwitches: segmentation?.sideSwitches || [],
      teamA: teamAPlayers.map((p) => p.playerId),
      teamB: teamBPlayers.map((p) => p.playerId),
      teamAAvgDupr,
      teamBAvgDupr,
      matchCompetitiveness,
    },
    players: finalPlayers,
  };
}

/**
 * Computes Section 9.2 Calibration Scorecard & Ship Gates over golden calibration runs.
 */
export function computeCalibrationScorecard(runs = []) {
  const list = Array.isArray(runs) ? runs : [];
  const validRuns = list.filter(
    (r) =>
      r &&
      Number.isFinite(Number(r.actualDupr)) &&
      Number.isFinite(Number(r.estimatedDupr ?? r.predictedDupr))
  );

  if (validRuns.length === 0) {
    return {
      sampleCount: 0,
      mae: 0,
      signedBias: 0,
      repeatabilityMeanRange: 0,
      repeatabilityMaxRange: 0,
      bandCoveragePct: 0,
      tierAccuracyPct: 0,
      trapPassRatePct: 100,
      trapPassedCount: 0,
      trapTotalCount: 0,
      gates: {
        maePass: false,
        biasPass: false,
        repeatabilityPass: false,
        bandCoveragePass: false,
        tierAccuracyPass: false,
        trapPass: false,
        allPassed: false,
      },
    };
  }

  let absErrSum = 0;
  let signedErrSum = 0;
  let bandCovered = 0;
  let tierAccurate = 0;
  let trapTotalCount = 0;
  let trapPassedCount = 0;

  const tierIdxById = new Map(CLUB_TIERS.map((t, idx) => [t.id, idx]));
  const repeatGroups = new Map();
  const explicitRanges = [];

  for (const r of validRuns) {
    const actual = Number(r.actualDupr);
    const est = Number(r.estimatedDupr ?? r.predictedDupr);
    const err = est - actual;
    absErrSum += Math.abs(err);
    signedErrSum += err;

    // Band coverage
    let low = null;
    let high = null;
    if (Array.isArray(r.displayRange) && r.displayRange.length === 2) {
      low = Number(r.displayRange[0]);
      high = Number(r.displayRange[1]);
    } else if (Number.isFinite(Number(r.confidenceHalfWidth ?? r.halfWidth))) {
      const hw = Number(r.confidenceHalfWidth ?? r.halfWidth);
      low = roundTo0_05(Math.max(2.00, est - hw));
      high = roundTo0_05(Math.min(5.75, est + hw));
    }
    if (low != null && high != null && actual >= low - 1e-9 && actual <= high + 1e-9) {
      bandCovered += 1;
    }

    // Club tier accuracy (exact or valid BORDERLINE_UP / BORDERLINE_DOWN)
    const actualTier = evaluateClubPlacement(actual, 0, 'High', false);
    const predTier =
      r.clubTier && r.clubTier.id
        ? r.clubTier
        : evaluateClubPlacement(
            est,
            Number(r.confidenceHalfWidth ?? r.halfWidth ?? 0.20),
            r.confidenceTier || 'Medium',
            Boolean(r.opponentCeilingTriggered)
          );

    const actualIdx = tierIdxById.get(actualTier.id);
    const predIdx = tierIdxById.get(predTier.id);
    if (
      actualIdx === predIdx ||
      (predTier.flag === 'BORDERLINE_UP' && actualIdx === predIdx + 1) ||
      (predTier.flag === 'BORDERLINE_DOWN' && actualIdx === predIdx - 1)
    ) {
      tierAccurate += 1;
    }

    // Repeatability grouping
    if (Array.isArray(r.repeatEstimates) && r.repeatEstimates.length >= 2) {
      const nums = r.repeatEstimates.map(Number).filter(Number.isFinite);
      if (nums.length >= 2) {
        explicitRanges.push(Math.max(...nums) - Math.min(...nums));
      }
    } else if (r.videoId || r.matchId) {
      const gk = `${r.videoId || r.matchId}:${r.playerId || 'P1'}`;
      if (!repeatGroups.has(gk)) repeatGroups.set(gk, []);
      repeatGroups.get(gk).push(est);
    }

    // Trap pass check
    if (r.trapType || r.isTrap) {
      trapTotalCount += 1;
      let passed = false;
      if (typeof r.trapPassed === 'boolean') {
        passed = r.trapPassed;
      } else if (r.trapType === 'trap_a') {
        const hasCeil =
          Boolean(r.opponentCeilingTriggered) ||
          Boolean(r.activeCapsApplied?.includes('opponent_pace_ceiling'));
        passed = hasCeil && !(est >= 4.00 && r.confidenceTier === 'High');
      } else if (r.trapType === 'trap_b') {
        const hasCapOrDrag =
          Boolean(r.activeCapsApplied?.includes('error_consistency_drag')) ||
          Boolean(r.activeCapsApplied?.some((c) => c.startsWith('evidence_gate_')));
        passed = hasCapOrDrag && est < 4.00;
      }
      if (passed) trapPassedCount += 1;
    }
  }

  for (const vals of repeatGroups.values()) {
    if (vals.length >= 2) {
      explicitRanges.push(Math.max(...vals) - Math.min(...vals));
    }
  }

  const n = validRuns.length;
  const mae = round2(absErrSum / n);
  const signedBias = round2(signedErrSum / n);
  const repeatabilityMeanRange =
    explicitRanges.length > 0
      ? round2(explicitRanges.reduce((s, v) => s + v, 0) / explicitRanges.length)
      : 0;
  const repeatabilityMaxRange =
    explicitRanges.length > 0 ? round2(Math.max(...explicitRanges)) : 0;

  const bandCoveragePct = round2((bandCovered / n) * 100);
  const tierAccuracyPct = round2((tierAccurate / n) * 100);
  const trapPassRatePct =
    trapTotalCount > 0 ? round2((trapPassedCount / trapTotalCount) * 100) : 100;

  const gates = {
    maePass: mae <= 0.25 + 1e-9,
    biasPass: signedBias >= -0.10 - 1e-9 && signedBias <= 0.10 + 1e-9,
    repeatabilityPass:
      repeatabilityMeanRange <= 0.12 + 1e-9 && repeatabilityMaxRange <= 0.20 + 1e-9,
    bandCoveragePass: bandCoveragePct >= 80 - 1e-9,
    tierAccuracyPass: tierAccuracyPct >= 85 - 1e-9,
    trapPass: trapPassRatePct >= 100 - 1e-9,
  };
  gates.allPassed =
    gates.maePass &&
    gates.biasPass &&
    gates.repeatabilityPass &&
    gates.bandCoveragePass &&
    gates.tierAccuracyPass &&
    gates.trapPass;

  return {
    sampleCount: n,
    mae,
    signedBias,
    repeatabilityMeanRange,
    repeatabilityMaxRange,
    bandCoveragePct,
    tierAccuracyPct,
    trapPassRatePct,
    trapPassedCount,
    trapTotalCount,
    gates,
  };
}
