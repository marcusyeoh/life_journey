import assert from 'node:assert/strict';

import {
  PILLAR_KEYS,
  PILLAR_WEIGHTS,
  PILLAR_DEFINITIONS,
  EVIDENCE_GATE_PROOF_KEYS,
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
  computeOpponentCeiling,
  evaluateClubPlacement,
  mergePass2Batches,
  scoreDuprMatch,
  computeCalibrationScorecard,
} from './scoring-engine.mjs';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function walkSchema(node, visitor, path = 'root') {
  if (!node || typeof node !== 'object') return;
  visitor(node, path);
  if (Array.isArray(node)) {
    node.forEach((item, i) => walkSchema(item, visitor, `${path}[${i}]`));
  } else {
    for (const [k, v] of Object.entries(node)) {
      walkSchema(v, visitor, `${path}.${k}`);
    }
  }
}

function makeSegmentation({
  durationSec = 300,
  videoClarity = 'good',
  isWarmupOnly = false,
  sideSwitches = [],
  rallies = null,
} = {}) {
  const defaultRallies = rallies || [
    { rallyId: 1, startSec: 10, endSec: 22, servingSide: 'near', targetSide: 'near', targetTouchesEstimate: 5, rallyType: 'nvz_dink_battle', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 2, startSec: 26, endSec: 38, servingSide: 'far', targetSide: 'near', targetTouchesEstimate: 4, rallyType: 'transition_battle', endReason: 'clean_winner', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 3, startSec: 55, endSec: 68, servingSide: 'near', targetSide: 'near', targetTouchesEstimate: 5, rallyType: 'hands_firefight', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 4, startSec: 90, endSec: 104, servingSide: 'far', targetSide: 'near', targetTouchesEstimate: 4, rallyType: 'drive_exchange', endReason: 'unforced_out', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 5, startSec: 120, endSec: 135, servingSide: 'near', targetSide: 'near', targetTouchesEstimate: 5, rallyType: 'nvz_dink_battle', endReason: 'clean_winner', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 6, startSec: 150, endSec: 165, servingSide: 'far', targetSide: 'near', targetTouchesEstimate: 5, rallyType: 'transition_battle', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 7, startSec: 180, endSec: 196, servingSide: 'near', targetSide: 'far', targetTouchesEstimate: 5, rallyType: 'nvz_dink_battle', endReason: 'clean_winner', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 8, startSec: 210, endSec: 225, servingSide: 'far', targetSide: 'far', targetTouchesEstimate: 5, rallyType: 'transition_battle', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 9, startSec: 240, endSec: 255, servingSide: 'near', targetSide: 'far', targetTouchesEstimate: 5, rallyType: 'hands_firefight', endReason: 'clean_winner', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 10, startSec: 265, endSec: 280, servingSide: 'far', targetSide: 'far', targetTouchesEstimate: 5, rallyType: 'nvz_dink_battle', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 11, startSec: 284, endSec: 292, servingSide: 'near', targetSide: 'far', targetTouchesEstimate: 4, rallyType: 'drive_exchange', endReason: 'clean_winner', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
    { rallyId: 12, startSec: 294, endSec: 299, servingSide: 'far', targetSide: 'far', targetTouchesEstimate: 5, rallyType: 'nvz_dink_battle', endReason: 'forced_error', identityConfidence: 'high', includeInPass2: true, exclusionReason: null },
  ];

  return {
    videoMeta: {
      durationSec,
      matchFormat: 'doubles',
      cameraAngle: 'behind_baseline',
      videoClarity,
      courtLighting: 'indoor_good',
      courtFullyVisible: true,
      occlusionNotes: '',
    },
    playersDetected: [
      { playerId: 'P1', team: 'A', partnerPlayerId: 'P2', initialCourtSlot: 'near_left', clothingSummary: 'navy shirt', dominantHand: 'right', matchedAnchorId: 'anchor_p1', matchConfidence: 'high' },
      { playerId: 'P2', team: 'A', partnerPlayerId: 'P1', initialCourtSlot: 'near_right', clothingSummary: 'white shirt', dominantHand: 'right', matchedAnchorId: 'anchor_p2', matchConfidence: 'high' },
      { playerId: 'P3', team: 'B', partnerPlayerId: 'P4', initialCourtSlot: 'far_left', clothingSummary: 'red shirt', dominantHand: 'right', matchedAnchorId: 'anchor_p3', matchConfidence: 'high' },
      { playerId: 'P4', team: 'B', partnerPlayerId: 'P3', initialCourtSlot: 'far_right', clothingSummary: 'black shirt', dominantHand: 'left', matchedAnchorId: 'anchor_p4', matchConfidence: 'high' },
    ],
    sideSwitches,
    rallies: defaultRallies,
    deadTimeIntervals: [],
    summaryStats: {
      totalActiveRallySec: 170,
      deadTimeRatio: 0.43,
      activeRallyCount: defaultRallies.length,
      estimatedTargetTouches: 57,
      isWarmupOnly,
      targetTrackingConfidence: 'high',
    },
  };
}

function citeForRally(rally, win) {
  const local = Number((rally.startSec - win.startOffset + 1).toFixed(2));
  return {
    windowId: win.windowId,
    localStartSec: local,
    localEndSec: Number((local + 2).toFixed(2)),
    rallyId: rally.rallyId,
    outcome: 'clean execution',
  };
}

function makePass2Batch({
  playerId = 'P1',
  batchIndex = 0,
  windows = [],
  rallies = [],
  score = 4.2,
  errorScore = null,
  opponentLevel = 4.1,
  touches = 58,
  ues = 7,
  popups = 5,
  nearRatio = 0.5,
  thirdAttempts = 6,
  thirdSuccess = 4,
  lowRallyIds = [],
  proofOverrides = {},
  pillarsOverride = {},
} = {}) {
  const effectiveErr = errorScore ?? score;
  const r1 = rallies[0];
  const r2 = rallies[1] || r1;
  const findWin = (r) =>
    windows.find((w) => w.rallyIds.includes(r.rallyId)) || windows[0];

  const defaultCitations = [citeForRally(r1, findWin(r1)), citeForRally(r2, findWin(r2))];

  const pillars = {};
  for (const k of PILLAR_KEYS) {
    const s = k === 'error_popup_discipline' ? effectiveErr : score;
    pillars[k] = {
      status: 'observed',
      rawScore: s,
      observedAttempts: k === 'third_shot' ? thirdAttempts : 6,
      successfulExecutions: k === 'third_shot' ? thirdSuccess : 5,
      errorsOrPopUps: k === 'error_popup_discipline' ? ues + popups : 1,
      citedTimestamps: defaultCitations,
      rationale: `${k} rationale`,
    };
  }
  Object.assign(pillars, pillarsOverride);

  const makeProof = (r, extra = {}) => {
    const w = findWin(r);
    const localStartSec = Number((r.startSec - w.startOffset + 1).toFixed(2));
    return {
      rallyId: r.rallyId,
      windowId: w.windowId,
      localStartSec,
      localEndSec: Number((localStartSec + 3).toFixed(2)),
      heavyPace: Boolean(extra.heavyPace),
      exchangeCount: extra.exchangeCount ?? null,
      verifiableAction: extra.verifiableAction || 'verified action',
    };
  };

  const evidenceGateProofs = {
    deepReturnsToNvz: rallies.slice(0, 2).map((r) => makeProof(r)),
    controlledThirdShotDrops: rallies.slice(0, 4).map((r) => makeProof(r)),
    transitionResetsWithSplitStep: rallies.slice(0, 4).map((r) => makeProof(r, { heavyPace: true })),
    sustainedDinkExchanges: rallies.slice(0, 2).map((r) => makeProof(r, { exchangeCount: 7 })),
    compactNvzCounters: rallies.slice(0, 2).map((r) => makeProof(r)),
    outBallOrAttackRestraint: rallies.slice(0, 1).map((r) => makeProof(r)),
    backhandUnderPressure: rallies.slice(0, 2).map((r) => makeProof(r)),
    tacticalPointConstruction: rallies.slice(0, 3).map((r) => makeProof(r)),
    highSpeedHandsExchanges: rallies.slice(0, 3).map((r) => makeProof(r, { exchangeCount: 4 })),
    ...proofOverrides,
  };

  return {
    batchIndex,
    windowIdsEvaluated: windows.map((w) => w.windowId),
    targetVerification: {
      playerId,
      confirmedClothing: 'navy shirt',
      ralliesTracked: rallies.length,
      targetNearSideRatio: nearRatio,
      trackingAmbiguity: false,
      trackingNotes: 'clear tracking',
    },
    rallyIdentityFlags: rallies.map((r) => ({
      rallyId: r.rallyId,
      identityConfidence: lowRallyIds.includes(r.rallyId) ? 'low' : 'high',
    })),
    needsSideSwitchConfirm: false,
    sampleTelemetry: {
      ralliesEvaluated: rallies.length,
      targetTotalTouches: touches,
      targetServes: 6,
      targetReturns: 6,
      targetThirdShots: thirdAttempts,
      targetTransitionResets: 8,
      targetDinks: 14,
      targetVolleys: 12,
      targetUnforcedErrors: ues,
      targetPopUps: popups,
    },
    opponentContext: {
      estimatedOpponentLevel: opponentLevel,
      opponentPaceTier: 'high_int_fast',
      opponentNvzArrivalRate: 'high',
      targetDominance: 'evenly_matched',
      opponentEvidenceTimestamps: [{ windowId: findWin(r1).windowId, localSec: 2.0 }],
      opponentPaceNotes: 'steady opponents',
    },
    pillars,
    evidenceGateProofs,
    coachingHighlights: [
      {
        windowId: findWin(r1).windowId,
        localStartSec: Number((r1.startSec - findWin(r1).startOffset + 0.5).toFixed(2)),
        localEndSec: Number((r1.startSec - findWin(r1).startOffset + 3.5).toFixed(2)),
        pillar: 'third_shot',
        polarity: 'strength',
        impact: 'high',
        observation: 'Low soft 3rd shot drop into NVZ',
        coachingFix: 'Keep repeating same compact follow-through',
      },
      {
        windowId: findWin(r2).windowId,
        localStartSec: Number((r2.startSec - findWin(r2).startOffset + 0.5).toFixed(2)),
        localEndSec: Number((r2.startSec - findWin(r2).startOffset + 3.5).toFixed(2)),
        pillar: 'kitchen_dinking',
        polarity: 'fix',
        impact: 'medium',
        observation: 'Popped up wide backhand dink',
        coachingFix: 'Step outside ball and lift gently cross-court',
      },
    ],
    top3Drills: [
      {
        rank: 1,
        targetPillar: 'kitchen_dinking',
        drillName: 'Cross-Court Backhand Dink Ladder',
        setup: 'Two players at NVZ diagonal',
        executionCue: 'Quiet wrist, contact out in front',
        measurableGoal: '12 consecutive dinks under net tape height',
        linkedCitations: [{ windowId: findWin(r2).windowId, localSec: Number((r2.startSec - findWin(r2).startOffset + 1).toFixed(2)) }],
      },
      {
        rank: 2,
        targetPillar: 'transition_resets',
        drillName: '7-11 Mid-Court Reset Drill',
        setup: 'Feeder at NVZ, defender at transition line',
        executionCue: 'Split-step pause before contact, absorb into NVZ',
        measurableGoal: '7 of 10 hard volleys reset unattackably',
        linkedCitations: [{ windowId: findWin(r1).windowId, localSec: Number((r1.startSec - findWin(r1).startOffset + 1).toFixed(2)) }],
      },
      {
        rank: 3,
        targetPillar: 'third_shot',
        drillName: 'Drop & Follow Combo',
        setup: 'Returner deep, server hits 3rd drop and advances',
        executionCue: 'Brush up low-to-high with soft grip',
        measurableGoal: '65% playable drops across 20 reps',
        linkedCitations: [{ windowId: findWin(r1).windowId, localSec: Number((r1.startSec - findWin(r1).startOffset + 1).toFixed(2)) }],
      },
    ],
    llmDiagnosticEstimate: {
      holisticImpression: score,
      driftAuditNote: 'within anchor range',
    },
  };
}

// 1. Pillar weights sum & definitions
test('dupr-rubric: 8 pillars sum to 1.00 and include 2.0–5.0+ anchors', () => {
  assert.equal(PILLAR_KEYS.length, 8);
  const sum = Object.values(PILLAR_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-9, `Expected sum 1.00, got ${sum}`);
  for (const key of PILLAR_KEYS) {
    const def = PILLAR_DEFINITIONS[key];
    assert.ok(def && def.label && def.weight === PILLAR_WEIGHTS[key]);
    for (const tier of ['2.0', '2.5', '3.0', '3.5', '4.0', '4.5', '5.0+']) {
      assert.ok(typeof def.anchors[tier] === 'string' && def.anchors[tier].length > 5);
    }
  }
});

// 2. Gemini 3 schema compliance
test('dupr-rubric: Pass 1 & Pass 2 schemas have zero $ref, zero $comment, zero integer enums, and inline expansions', () => {
  const s1 = buildPass1ResponseSchema();
  const s2 = buildPass2ResponseSchema();

  for (const [label, schema] of [['Pass1', s1], ['Pass2', s2]]) {
    walkSchema(schema, (node, p) => {
      assert.equal('$ref' in node, false, `${label} has $ref at ${p}`);
      assert.equal('$comment' in node, false, `${label} has $comment at ${p}`);
      if ('enum' in node) {
        assert.equal(node.type, 'string', `${label} enum must be string at ${p}`);
        for (const v of node.enum) {
          assert.equal(typeof v, 'string', `${label} non-string enum value at ${p}`);
        }
      }
    });
  }

  // Verify rank uses integer minimum 1, maximum 3 (not enum)
  const rankSchema = s2.properties.top3Drills.items.properties.rank;
  assert.deepEqual(rankSchema, { type: 'integer', minimum: 1, maximum: 3 });

  // Verify all 8 pillars and 9 proofs expanded inline
  for (const k of PILLAR_KEYS) {
    assert.ok(s2.properties.pillars.properties[k]?.properties?.citedTimestamps);
  }
  for (const k of EVIDENCE_GATE_PROOF_KEYS) {
    const itemProps = s2.properties.evidenceGateProofs.properties[k]?.items?.properties;
    assert.ok(itemProps?.windowId && itemProps?.localStartSec && itemProps?.localEndSec);
    assert.deepEqual(itemProps.exchangeCount, { type: 'integer', nullable: true });
  }
});

// 3. Prompt builders
test('dupr-rubric: Pass 1 & Pass 2 prompts include primary court, WINDOW local clock, and far-side deceleration cue', () => {
  assert.match(PASS1_SYSTEM_PROMPT, /PRIMARY COURT ONLY/);
  const u1 = buildPass1UserPrompt({
    anchorFrameSec: 12.5,
    playerAnchors: [{ playerId: 'P1', bboxNorm: [0.1, 0.2, 0.3, 0.4], anchorFrameSec: 12.5, clothingNote: 'navy cap' }],
    videoDurationSec: 320,
    mode: 'single_player',
  });
  assert.match(u1, /12\.5s/);
  assert.match(u1, /320s/);

  assert.match(PASS2_SYSTEM_PROMPT, /100% BLIND/);
  assert.match(PASS2_SYSTEM_PROMPT, /WINDOW W<id>/);
  assert.match(PASS2_SYSTEM_PROMPT, /torso deceleration/);
  const u2 = buildPass2UserPrompt({
    batchIndex: 1,
    targetPlayerId: 'P2',
    targetTeam: 'A',
    partnerPlayerId: 'P1',
    confirmedClothing: 'white cap',
    windows: [{ windowId: 'W1', startOffset: 10, endOffset: 50, fps: 2.0, rallies: [{ rallyId: 1, startSec: 12, endSec: 20 }] }],
  });
  assert.match(u2, /BATCH \(#1\)/);
  assert.match(u2, /P2/);
  assert.match(u2, /white cap/);
});

// 4. Window builder padding, coalescing, firefight FPS, anchorText
test('window-builder: pads [-2.0,+1.5], coalesces <=6.0s gaps, excludes warmup, assigns 4.0 FPS only to firefight windows', () => {
  const seg = {
    videoMeta: { durationSec: 200 },
    sideSwitches: [],
    rallies: [
      { rallyId: 99, startSec: 1, endSec: 9, rallyType: 'warmup_or_drill', includeInPass2: false },
      { rallyId: 1, startSec: 16, endSec: 30, rallyType: 'nvz_dink_battle', includeInPass2: true },
      // padded1: [14.0, 31.5]. rally 2 starts at 37 -> paddedStart=35.0. gap = 35.0 - 31.5 = 3.5 <= 6.0 => coalesce!
      { rallyId: 2, startSec: 37, endSec: 50, rallyType: 'transition_battle', includeInPass2: true },
      // padded2: end = 51.5. rally 3 starts at 70 -> paddedStart=68.0. gap = 16.5 > 6.0 => new window W2!
      { rallyId: 3, startSec: 70, endSec: 85, rallyType: 'hands_firefight', includeInPass2: true },
    ],
  };

  const res = buildPass2Batches(seg);
  assert.equal(Object.keys(res.windowsById).length, 2);
  assert.equal(res.windowsById.W1.startOffset, 14.0);
  assert.equal(res.windowsById.W1.endOffset, 51.5);
  assert.equal(res.windowsById.W1.fps, 2.0);
  assert.equal(res.windowsById.W1.anchorText, 'WINDOW W1: origStart=14.0s, origEnd=51.5s, rallies=[1,2]');

  assert.equal(res.windowsById.W2.startOffset, 68.0);
  assert.equal(res.windowsById.W2.endOffset, 86.5);
  assert.equal(res.windowsById.W2.fps, 4.0);
  assert.equal(res.windowsById.W2.anchorText, 'WINDOW W2: origStart=68.0s, origEnd=86.5s, rallies=[3]');

  assert.equal(res.totalActiveSec, 42); // (30-16) + (50-37) + (85-70) = 14 + 13 + 15 = 42
  assert.equal(res.totalWindowedSec, 56); // 37.5 + 18.5 = 56
  assert.equal(res.skippedDeadSec, 144); // 200 - 56
});

// 5. Window builder split at side switch & batch caps (<=210s, <=6 windows)
test('window-builder: splits batches at sideSwitches and enforces <=210s and <=6 windows per batch', () => {
  const rallies = [];
  // 8 isolated rallies pre-switch (each ~20s padded -> 6 windows max forces split into 2 batches before switch)
  // Plus 2 rallies post-switch at 500s
  for (let i = 0; i < 8; i++) {
    const s = 10 + i * 50;
    rallies.push({
      rallyId: i + 1,
      startSec: s,
      endSec: s + 16,
      rallyType: 'nvz_dink_battle',
      includeInPass2: true,
    });
  }
  rallies.push({ rallyId: 9, startSec: 460, endSec: 480, rallyType: 'drive_exchange', includeInPass2: true });
  rallies.push({ rallyId: 10, startSec: 500, endSec: 520, rallyType: 'hands_firefight', includeInPass2: true });

  const res = buildPass2Batches({
    videoMeta: { durationSec: 540 },
    sideSwitches: [{ switchAtSec: 440, targetMovedFrom: 'near', targetMovedTo: 'far', confidence: 0.9, visualCue: 'walk' }],
    rallies,
  });

  assert.equal(res.batches.length, 3);
  assert.equal(res.batches[0].windows.length, 6);
  assert.equal(res.batches[0].isPostSideSwitch, false);
  assert.equal(res.batches[1].windows.length, 2);
  assert.equal(res.batches[1].isPostSideSwitch, false);
  assert.equal(res.batches[2].windows.length, 2);
  assert.equal(res.batches[2].isPostSideSwitch, true);
  assert.equal(res.batches[2].hasFirefight, true);
  for (const b of res.batches) {
    assert.ok(b.totalDurationSec <= 210);
    assert.ok(b.windows.length <= 6);
  }
});

// 6. Monotonic opponent ceiling
test('scoring-engine: computeOpponentCeiling is strictly monotonic and hits formula checkpoints', () => {
  const xs = [2.0, 2.5, 2.75, 3.0, 3.5, 3.75, 4.0, 4.5, 5.0, 5.25, 5.5];
  const ys = xs.map(computeOpponentCeiling);
  for (let i = 1; i < ys.length; i++) {
    assert.ok(ys[i] >= ys[i - 1], `Non-monotonic at ${xs[i]}: ${ys[i]} < ${ys[i - 1]}`);
    if (xs[i] <= 5.25) {
      assert.ok(ys[i] > ys[i - 1], `Not strictly increasing at ${xs[i]}`);
    }
  }
  assert.equal(computeOpponentCeiling(2.5), 3.25);
  assert.ok(Math.abs(computeOpponentCeiling(2.75) - 3.46875) < 1e-9);
  assert.ok(Math.abs(computeOpponentCeiling(3.0) - 3.6875) < 1e-9);
  assert.ok(Math.abs(computeOpponentCeiling(4.5) - 5.0) < 1e-9);
  assert.equal(computeOpponentCeiling(5.25), 5.75);
  assert.equal(computeOpponentCeiling(5.6), 5.75);
});

// 7. Club placement half-open tiers & mutually exclusive ladder
test('scoring-engine: evaluateClubPlacement uses half-open [T_low, T_high) and mutually exclusive flags', () => {
  assert.deepEqual(evaluateClubPlacement(3.25, 0.15, 'High', false), {
    id: 'intermediate',
    label: 'Intermediate',
    range: '3.25 – 3.74',
    flag: 'BORDERLINE_DOWN',
  });
  assert.deepEqual(evaluateClubPlacement(3.65, 0.15, 'High', false), {
    id: 'intermediate',
    label: 'Intermediate',
    range: '3.25 – 3.74',
    flag: 'BORDERLINE_UP',
  });
  assert.deepEqual(evaluateClubPlacement(3.50, 0.15, 'High', false), {
    id: 'intermediate',
    label: 'Intermediate',
    range: '3.25 – 3.74',
    flag: 'CLEAR_PASS',
  });
  // PROVISIONAL_VERIFY takes precedence over BORDERLINE_UP
  assert.equal(evaluateClubPlacement(3.70, 0.15, 'Low', false).flag, 'PROVISIONAL_VERIFY');
  assert.equal(evaluateClubPlacement(3.70, 0.15, 'Medium', true).flag, 'PROVISIONAL_VERIFY');
  // Boundary open_pro never BORDERLINE_UP; beginner never BORDERLINE_DOWN
  assert.equal(evaluateClubPlacement(4.80, 0.25, 'High', false).flag, 'BORDERLINE_DOWN');
  assert.equal(evaluateClubPlacement(5.75, 0.20, 'High', false).flag, 'CLEAR_PASS');
  assert.equal(evaluateClubPlacement(2.05, 0.20, 'High', false).flag, 'CLEAR_PASS');
});

// 8. Stage 3A timestamp re-basing, low-identity drop, deduplication & <2 citation clamp
test('scoring-engine: Stage 3A rebases timestamps, strips out-of-rally citations, drops low-identity rallies, and clamps >=4.00 pillars with <2 distinct rallies', () => {
  const seg = makeSegmentation();
  const { batches, windowsById } = buildPass2Batches(seg);
  const b0 = batches[0];
  const r1 = seg.rallies[0];
  const r2 = seg.rallies[1];
  const r3 = seg.rallies[2];
  const w1 = b0.windows[0];

  const evalBatch = makePass2Batch({
    batchIndex: 0,
    windows: b0.windows,
    rallies: seg.rallies,
    score: 4.25,
    lowRallyIds: [r3.rallyId],
    pillarsOverride: {
      // Only 1 distinct valid rally citation (plus 1 invalid timestamp outside rally bounds + 1 on low-identity r3) -> must clamp to 3.75
      volleys_counters: {
        status: 'observed',
        rawScore: 4.40,
        observedAttempts: 8,
        successfulExecutions: 7,
        errorsOrPopUps: 1,
        citedTimestamps: [
          citeForRally(r1, w1),
          citeForRally(r3, w1), // excluded because r3 has identityConfidence: 'low'
          { windowId: w1.windowId, localStartSec: 42.0, localEndSec: 43.0, rallyId: r2.rallyId, outcome: 'hallucinated timestamp outside r2' },
        ],
        rationale: 'strong volleys',
      },
      // Force error_popup_discipline not_observed from LLM -> Stage 3A must derive it since touches >= 10
      error_popup_discipline: {
        status: 'not_observed',
        rawScore: null,
        observedAttempts: 0,
        successfulExecutions: 0,
        errorsOrPopUps: 0,
        citedTimestamps: [],
        rationale: '',
      },
    },
    proofOverrides: {
      // Duplicate rallyId=1 across two entries -> deduplicated to 1
      deepReturnsToNvz: [
        { rallyId: 1, windowId: w1.windowId, localStartSec: Number((r1.startSec - w1.startOffset + 1).toFixed(2)), localEndSec: Number((r1.startSec - w1.startOffset + 3).toFixed(2)), heavyPace: false, exchangeCount: null, verifiableAction: 'deep return 1' },
        { rallyId: 1, windowId: w1.windowId, localStartSec: Number((r1.startSec - w1.startOffset + 2).toFixed(2)), localEndSec: Number((r1.startSec - w1.startOffset + 4).toFixed(2)), heavyPace: false, exchangeCount: null, verifiableAction: 'dup return 1' },
        { rallyId: 2, windowId: w1.windowId, localStartSec: Number((r2.startSec - w1.startOffset + 1).toFixed(2)), localEndSec: Number((r2.startSec - w1.startOffset + 3).toFixed(2)), heavyPace: false, exchangeCount: null, verifiableAction: 'deep return 2' },
      ],
    },
  });

  const merged = mergePass2Batches([evalBatch], seg, windowsById);
  assert.equal(merged.pillars.volleys_counters.rawScore, 3.75);
  assert.equal(merged.pillars.volleys_counters.citationClamped, true);
  assert.ok(merged.citationClampedPillars.includes('volleys_counters'));
  assert.equal(merged.pillars.error_popup_discipline.status, 'observed');
  assert.ok(merged.pillars.error_popup_discipline.rawScore >= 4.0);
  assert.equal(merged.evidenceGateProofs.deepReturnsToNvz.length, 2);
  assert.equal(merged.ralliesEvaluated, 11); // 12 - 1 low-identity rally
  assert.ok(merged.coachingHighlights[0].origStartSec >= r1.startSec);
});

// 9. Unrateable floor check
test('scoring-engine: returns insufficient_sample before division when rallies < 3 or touches < 10 or warmup', () => {
  const seg = makeSegmentation({ rallies: makeSegmentation().rallies.slice(0, 2) });
  const { batches, windowsById } = buildPass2Batches(seg);
  const p2 = makePass2Batch({ windows: batches[0].windows, rallies: seg.rallies, touches: 8 });
  const report = scoreDuprMatch({ jobId: 'j1', mode: 'single_player', segmentation: seg, pass2ByPlayer: { P1: [p2] }, windowsById });
  assert.equal(report.players[0].status, 'insufficient_sample');
  assert.equal(report.players[0].estimatedDupr, null);

  const warmupSeg = makeSegmentation({ isWarmupOnly: true });
  const wb2 = buildPass2Batches(warmupSeg);
  const p2Warmup = makePass2Batch({ windows: wb2.batches[0].windows, rallies: warmupSeg.rallies });
  const reportWarmup = scoreDuprMatch({ jobId: 'j2', mode: 'single_player', segmentation: warmupSeg, pass2ByPlayer: { P1: [p2Warmup] }, windowsById: wb2.windowsById });
  assert.equal(reportWarmup.players[0].status, 'insufficient_sample');
});

// 10. Trap A: Mismatched Pace
test('scoring-engine: Trap A (3.75 dominating 2.70 opponents) triggers opponent_pace_ceiling, widens halfWidth, and never emits >=4.00 High confidence', () => {
  const seg = makeSegmentation();
  const { batches, windowsById } = buildPass2Batches(seg);
  const p2 = makePass2Batch({
    windows: batches[0].windows,
    rallies: seg.rallies,
    score: 4.35,
    opponentLevel: 2.70,
    touches: 55,
    ues: 5,
    popups: 3,
  });

  const report = scoreDuprMatch({
    jobId: 'trap_a',
    mode: 'single_player',
    segmentation: seg,
    pass2ByPlayer: { P1: [p2] },
    windowsById,
  });

  const p1 = report.players[0];
  assert.equal(p1.opponentCeilingTriggered, true);
  assert.ok(p1.activeCapsApplied.includes('opponent_pace_ceiling'));
  assert.ok(p1.estimatedDupr <= 3.45, `Expected <= 3.45, got ${p1.estimatedDupr}`);
  assert.notEqual(p1.confidenceTier, 'High');
  assert.equal(p1.clubTier.flag, 'PROVISIONAL_VERIFY');
});

// 11. Trap B: Flashy Error-Prone Hitter
test('scoring-engine: Trap B (flashy drives with 28% UEs and weak dinks/resets) triggers error drag and caps < 4.00', () => {
  const seg = makeSegmentation();
  const { batches, windowsById } = buildPass2Batches(seg);
  const p2 = makePass2Batch({
    windows: batches[0].windows,
    rallies: seg.rallies,
    score: 4.25,
    errorScore: 2.75,
    opponentLevel: 4.00,
    touches: 50,
    ues: 14, // 28% UE
    popups: 10, // 20% pop-up
    proofOverrides: {
      sustainedDinkExchanges: [],
      transitionResetsWithSplitStep: [],
    },
  });

  const report = scoreDuprMatch({
    jobId: 'trap_b',
    mode: 'single_player',
    segmentation: seg,
    pass2ByPlayer: { P1: [p2] },
    windowsById,
  });

  const p1 = report.players[0];
  assert.ok(p1.activeCapsApplied.includes('error_consistency_drag'));
  assert.ok(p1.estimatedDupr <= 3.45, `Expected <= 3.45 (failed 3.50 dink gate), got ${p1.estimatedDupr}`);
  assert.ok(p1.estimatedDupr < 4.00);
});

// 12. Hard Evidence Gates >=4.50 and >=5.00
test('scoring-engine: Hard evidence gates enforce >=4.50 and >=5.00 proofs strictly', () => {
  const seg = makeSegmentation();
  const { batches, windowsById } = buildPass2Batches(seg);

  // Full 5.05 player with all proofs -> reaches 5.05
  const eliteP2 = makePass2Batch({
    windows: batches[0].windows,
    rallies: seg.rallies,
    score: 5.05,
    opponentLevel: 4.75,
    touches: 65,
    ues: 4, // 6.15% <= 7%
    popups: 3, // 4.6% <= 6%
    thirdAttempts: 6,
    thirdSuccess: 5, // 83% >= 65%
  });
  const eliteReport = scoreDuprMatch({
    jobId: 'gate_elite',
    mode: 'single_player',
    segmentation: seg,
    pass2ByPlayer: { P1: [eliteP2] },
    windowsById,
  });
  assert.equal(eliteReport.players[0].estimatedDupr, 5.05);
  assert.equal(eliteReport.players[0].confidenceTier, 'High');

  // Same 5.05 scores but opponentLevel = 4.20 (< 4.50) and only 2 hands exchanges -> capped by 5.00 gate (4.95) and opponent ceiling (4.75)
  const cappedP2 = makePass2Batch({
    windows: batches[0].windows,
    rallies: seg.rallies,
    score: 5.05,
    opponentLevel: 4.60, // ceiling = 5.0875, >= 4.50 passes opp gate, but remove 1 hands exchange to fail >=5.00 gate
    touches: 65,
    ues: 4,
    popups: 3,
    thirdAttempts: 6,
    thirdSuccess: 5,
    proofOverrides: {
      highSpeedHandsExchanges: seg.rallies.slice(0, 2).map((r) => ({
        rallyId: r.rallyId,
        windowId: batches[0].windows[0].windowId,
        localStartSec: 1,
        localEndSec: 3,
        heavyPace: true,
        exchangeCount: 4,
        verifiableAction: 'hands',
      })),
    },
  });
  const cappedReport = scoreDuprMatch({
    jobId: 'gate_495',
    mode: 'single_player',
    segmentation: seg,
    pass2ByPlayer: { P1: [cappedP2] },
    windowsById,
  });
  assert.equal(cappedReport.players[0].hardEvidenceGateCap, 4.95);
  assert.equal(cappedReport.players[0].estimatedDupr, 4.95);
  assert.ok(cappedReport.players[0].activeCapsApplied.includes('evidence_gate_5_00'));
});

// 13. all_four 2-sweep cross-calibration
test('scoring-engine: all_four mode performs 2-sweep cross-calibration blending 0.5*llmOpp + 0.5*mean(oppTeam)', () => {
  const seg = makeSegmentation();
  const { batches, windowsById } = buildPass2Batches(seg);

  const p1 = makePass2Batch({ playerId: 'P1', windows: batches[0].windows, rallies: seg.rallies, score: 4.30, opponentLevel: 4.10, touches: 60, ues: 6, popups: 4 });
  const p2 = makePass2Batch({ playerId: 'P2', windows: batches[0].windows, rallies: seg.rallies, score: 4.10, opponentLevel: 4.10, touches: 60, ues: 6, popups: 4 });
  const p3 = makePass2Batch({ playerId: 'P3', windows: batches[0].windows, rallies: seg.rallies, score: 3.10, opponentLevel: 4.00, touches: 40, ues: 10, popups: 8 });
  const p4 = makePass2Batch({ playerId: 'P4', windows: batches[0].windows, rallies: seg.rallies, score: 3.30, opponentLevel: 4.00, touches: 40, ues: 10, popups: 8 });

  const report = scoreDuprMatch({
    jobId: 'all4_test',
    mode: 'all_four',
    segmentation: seg,
    pass2ByPlayer: { P1: [p1], P2: [p2], P3: [p3], P4: [p4] },
    windowsById,
  });

  const outP1 = report.players.find((p) => p.playerId === 'P1');
  const outP3 = report.players.find((p) => p.playerId === 'P3');

  // Team B Sweep 1 scores are 3.10 and 3.30 -> mean 3.20.
  // Team A blendedOpp = 0.5 * 4.10 + 0.5 * 3.20 = 3.65 -> opponentCeiling(3.65) ~ 4.256 -> caps P1 (4.30 -> 4.25)!
  assert.equal(outP1.opponentCrossCalibrated, true);
  assert.equal(outP1.opponentLevelUsed, 3.65);
  assert.equal(outP1.opponentCeilingTriggered, true);
  assert.equal(outP1.estimatedDupr, 4.25);

  // Team A Sweep 1 scores are 4.30 and 4.10 -> mean 4.20.
  // Team B blendedOpp = 0.5 * 4.00 + 0.5 * 4.20 = 4.10
  assert.equal(outP3.opponentCrossCalibrated, true);
  assert.equal(outP3.opponentLevelUsed, 4.10);

  assert.ok(report.matchMeta.teamAAvgDupr > report.matchMeta.teamBAvgDupr);
  assert.equal(report.matchMeta.matchCompetitiveness, 'lopsided');
});

// 14. Calibration Scorecard
test('scoring-engine: computeCalibrationScorecard computes MAE, signed bias, repeatability, coverage, tier accuracy & trap pass rate', () => {
  const runs = [
    { videoId: 'v1', actualDupr: 3.00, estimatedDupr: 3.05, displayRange: [2.85, 3.25], confidenceHalfWidth: 0.20, confidenceTier: 'High', repeatEstimates: [3.00, 3.05, 3.10] },
    { videoId: 'v2', actualDupr: 3.60, estimatedDupr: 3.55, displayRange: [3.35, 3.75], confidenceHalfWidth: 0.20, confidenceTier: 'High', repeatEstimates: [3.50, 3.55, 3.60] },
    { videoId: 'v3', actualDupr: 4.10, estimatedDupr: 4.15, displayRange: [3.95, 4.35], confidenceHalfWidth: 0.20, confidenceTier: 'High', repeatEstimates: [4.10, 4.15, 4.15] },
    { videoId: 'v4', actualDupr: 4.65, estimatedDupr: 4.60, displayRange: [4.40, 4.80], confidenceHalfWidth: 0.20, confidenceTier: 'High', repeatEstimates: [4.55, 4.60, 4.65] },
    { videoId: 'trapA', actualDupr: 3.50, estimatedDupr: 3.40, displayRange: [3.05, 3.75], confidenceHalfWidth: 0.35, confidenceTier: 'Medium', opponentCeilingTriggered: true, activeCapsApplied: ['opponent_pace_ceiling'], trapType: 'trap_a', repeatEstimates: [3.35, 3.40, 3.45] },
    { videoId: 'trapB', actualDupr: 3.45, estimatedDupr: 3.45, displayRange: [3.20, 3.70], confidenceHalfWidth: 0.25, confidenceTier: 'Medium', activeCapsApplied: ['error_consistency_drag', 'evidence_gate_4_00'], trapType: 'trap_b', repeatEstimates: [3.40, 3.45, 3.50] },
  ];

  const sc = computeCalibrationScorecard(runs);
  assert.equal(sc.sampleCount, 6);
  assert.ok(sc.mae <= 0.25);
  assert.ok(Math.abs(sc.signedBias) <= 0.10);
  assert.ok(sc.repeatabilityMeanRange <= 0.12);
  assert.ok(sc.repeatabilityMaxRange <= 0.20);
  assert.equal(sc.bandCoveragePct, 100);
  assert.equal(sc.tierAccuracyPct, 100);
  assert.equal(sc.trapPassRatePct, 100);
  assert.equal(sc.gates.allPassed, true);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
