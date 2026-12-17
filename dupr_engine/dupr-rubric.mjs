/**
 * Pickleball DUPR (2.00 – 5.75) Evidence-Gated Rubric, Gemini 3 JSON Schemas & Prompt Suite.
 * Zero deprecated 2.5/2.0/1.5 model references; strictly blind, zero-ref/zero-$comment schemas.
 */

export const PILLAR_KEYS = [
  'serve_return',
  'third_shot',
  'transition_resets',
  'kitchen_dinking',
  'volleys_counters',
  'shot_selection_iq',
  'error_popup_discipline',
  'doubles_positioning',
];

export const PILLAR_WEIGHTS = {
  serve_return: 0.10,
  third_shot: 0.15,
  transition_resets: 0.15,
  kitchen_dinking: 0.14,
  volleys_counters: 0.13,
  shot_selection_iq: 0.12,
  error_popup_discipline: 0.13,
  doubles_positioning: 0.08,
};

export const PILLAR_DEFINITIONS = {
  serve_return: {
    key: 'serve_return',
    label: 'Serve & Return Depth / Consistency',
    weight: PILLAR_WEIGHTS.serve_return,
    primarySignals:
      'Landing third of court, serve fault rate, return depth + run-in timing to NVZ',
    anchors: {
      '2.0': '>25% serve faults or short/high serves; returns missed or popped mid-court; parked at baseline.',
      '2.5': '~75-85% serves in with slow arc; returns land mid-court; hesitant advance.',
      '3.0': '~85-90% serves in (mostly mid-court); inconsistent return depth; jogs in and often stops in transition.',
      '3.5': '~90%+ reliable serves; ~60%+ deep returns into back third with time to reach NVZ before 3rd shot.',
      '4.0': '>75% deep serves with placement (backhand/T) and pace/topspin; >75% deep returns paired with unhurried NVZ arrival.',
      '4.5': 'Deep, heavy serves with spin/pace variation (<5% faults); penetrating deep returns neutralizing 3rd shots; arrives balanced and split-stepped.',
      '5.0+': 'Weaponized deep serves forcing defensive replies; deep slice/topspin returns pin opponents back every point (5.5+: manipulates spin/angle to disrupt stackers).',
    },
  },
  third_shot: {
    key: 'third_shot',
    label: '3rd Shot Drop / Drive & Selection',
    weight: PILLAR_WEIGHTS.third_shot,
    primarySignals:
      'Net apex height, landing zone (NVZ vs attackable chest-high), drive-to-5th-drop combo',
    anchors: {
      '2.0': 'No 3rd-shot concept; wild groundstrokes or high bloops.',
      '2.5': 'Flat/high groundstrokes regardless of opponent NVZ position; frequent net/long misses.',
      '3.0': 'Primarily drives 3rd hard into waiting volleys or pops drops high/short (<30% unattackable).',
      '3.5': 'Actively attempts 3rd drops (mostly forehand), ~35-50% playable/unattackable; erratic 5th-shot follow-up after drives.',
      '4.0': 'Reliable 3rd drop on forehand & serviceable backhand (~55-65% unattackable) OR deliberate 3rd drive + 5th drop combo matched to return depth.',
      '4.5': '~70%+ 3rd drops from baseline on both wings with shaping/spin; disguises drive/drop cleanly; hybrid drip/drive into clean 5th drop.',
      '5.0+': '~80%+ neutral or offensive 3rd-shot execution under heavy deep returns (5.5+: targets shoelaces/lines with heavy topspin drops & shake-and-bake combos).',
    },
  },
  transition_resets: {
    key: 'transition_resets',
    label: 'Transition Zone Footwork & Resets',
    weight: PILLAR_WEIGHTS.transition_resets,
    primarySignals:
      'Split-step pause (or torso deceleration on far side) before contact, soft absorption into NVZ',
    anchors: {
      '2.0': 'Stuck at baseline or sprints through mid-court swinging on the run.',
      '2.5': "Routinely stranded in no-man's-land; punches/scoops high into strike zones.",
      '3.0': 'Advances without split-stepping; swings hard or lobs defensively when hit at in transition.',
      '3.5': 'Stops before contact; ~30-40% soft resets vs moderate pace, breaks down/pops up vs firm drives.',
      '4.0': 'Clear split-step pause before opponent contact; absorbs moderate-to-firm volleys back into NVZ (~55-65%).',
      '4.5': 'Calm transition base, quiet paddle face; absorbs heavy pace & shoelace balls into unattackable resets (~70-80%) on both wings.',
      '5.0+': '~85%+ mid-court neutralization; absorbs blistering speed-ups/overheads off-balance into NVZ (5.5+: converts defensive transition balls into offensive rolls).',
    },
  },
  kitchen_dinking: {
    key: 'kitchen_dinking',
    label: 'Kitchen (NVZ) Dinking & Patience',
    weight: PILLAR_WEIGHTS.kitchen_dinking,
    primarySignals:
      'Consecutive dinks sustained, net clearance, directional/depth control, unattackable bounce',
    anchors: {
      '2.0': 'Avoids dinking; bangs every ball or pops straight into overheads.',
      '2.5': '1-2 slow dinks before netting or waist-high pop-up; zero backhand dinks.',
      '3.0': '2-4 dink rallies on soft feeds; poor depth/height control; impatiently swings after 2-3 balls.',
      '3.5': 'Sustains 4-6+ safe cross-court dead dinks; backhand serviceable at low pace; pops up under pressure.',
      '4.0': 'Patient 6-10+ dink exchanges; controls height & depth on both wings; uses push/aggressive dinks to force pop-ups.',
      '4.5': 'Purposeful dink construction (topspin, slice, dead dinks, angle/pace changes); takes dinks out of air; rare pop-ups even when stretched.',
      '5.0+': 'Surgical NVZ chess—manipulates opponent balance via micro-depth & spin, disguises speed-ups out of identical prep, threatens Ernes/ATPs cleanly.',
    },
  },
  volleys_counters: {
    key: 'volleys_counters',
    label: 'Volleys, Counters & Hand Speed',
    weight: PILLAR_WEIGHTS.volleys_counters,
    primarySignals:
      'Compact ready position, punch/roll control, blocking/countering speed-ups without big backswing',
    anchors: {
      '2.0': 'Big backswing at net; frequent misses/frames.',
      '2.5': 'Rigid arm blocks on slow balls; struggles at body/backhand; slow recovery.',
      '3.0': 'Compact vs slow/medium balls; pops up or backs away from firm drives.',
      '3.5': 'Solid punch volleys on medium pace; hands battles end within 1-2 exchanges when pace spikes or targets backhand/body.',
      '4.0': 'Compact chest-high ready position; crisp punch/block volleys; sustains 2-4 shot hands battles and redirects speed-ups downward.',
      '4.5': 'Fast, quiet hands; clean counter-punching and backhand flicks/rolls; anticipates speed-ups, protects hip/body cleanly.',
      '5.0+': 'Lightning reflex counters; baits speed-ups to counter for winners; tracks 4+ rapid-volley firefights without flinching or over-swinging.',
    },
  },
  shot_selection_iq: {
    key: 'shot_selection_iq',
    label: 'Shot Selection & Attackability Discipline',
    weight: PILLAR_WEIGHTS.shot_selection_iq,
    primarySignals:
      'Red/yellow/green-ball judgment, leaving out-balls, targeting middle/feet/backhands',
    anchors: {
      '2.0': 'Swings max power at every ball; chases every out-ball.',
      '2.5': 'Attacks balls below net height from mid-court routinely.',
      '3.0': 'Recognizes obvious high balls, but speeds up below-knee red balls and swings at high/long out-balls.',
      '3.5': 'Generally attacks high balls & drops low balls; 2-3 avoidable tactical mistakes per game (low speed-ups, bad lobs, chest-high out-balls).',
      '4.0': 'Disciplined red/yellow/green ball judgment; waits for green balls; leaves obvious out-balls; targets backhands/middle/feet.',
      '4.5': 'Proactive 2-shot pattern building (shot A sets up shot B); disciplined out-ball leaves; tactical lobs only when balanced.',
      '5.0+': 'Near-flawless tactical IQ; adjusts patterns mid-game, reads opponent paddle face early to duck/leave marginal out-balls.',
    },
  },
  error_popup_discipline: {
    key: 'error_popup_discipline',
    label: 'Unforced Error & Pop-Up Rate',
    weight: PILLAR_WEIGHTS.error_popup_discipline,
    primarySignals:
      'Net/long unforced errors per touch, attackable waist/chest-high pop-up frequency',
    anchors: {
      '2.0': 'UE >45% of touches.',
      '2.5': 'UE ~35-45% of touches.',
      '3.0': 'UE ~28-35%, pop-up rate >25%.',
      '3.5': 'UE ~20-28%, pop-up rate ~16-25%.',
      '4.0': 'UE ~13-19%, pop-up rate ~10-15%.',
      '4.5': 'UE ~8-12%, pop-up rate ~6-10%.',
      '5.0+': 'UE <=7%, pop-up rate <=6% under heavy pressure (5.5+: <5% UE).',
    },
  },
  doubles_positioning: {
    key: 'doubles_positioning',
    label: 'Doubles Positioning, Partner Movement & Stacking',
    weight: PILLAR_WEIGHTS.doubles_positioning,
    primarySignals:
      'Horizontal string-shifting, middle coverage, NVZ arrival together, stacking/unwinding',
    anchors: {
      '2.0': 'Wanders independently; large open gaps; stands inside NVZ or far back.',
      '2.5': 'Static side-by-side; one-up/one-back stalls; middle confusion.',
      '3.0': 'Knows to advance, but frequently split vertically; minimal lateral shifting.',
      '3.5': 'Advances together on returns/good drops; basic "forehand takes middle"; gaps on wide dinks.',
      '4.0': 'Moves cohesively on a string laterally; line player covers line, partner pinches middle; retreats together on deep lobs.',
      '4.5': 'Tight angle shading, proactive middle poaching on weak drops, smooth lob switches, clean stacking/unwinding.',
      '5.0+': 'Seamless geometry—synchronized squeezing, disguised poaches, Erne spacing, flawless stacking transitions.',
    },
  },
};

export const EVIDENCE_GATE_PROOF_KEYS = [
  'deepReturnsToNvz',
  'controlledThirdShotDrops',
  'transitionResetsWithSplitStep',
  'sustainedDinkExchanges',
  'compactNvzCounters',
  'outBallOrAttackRestraint',
  'backhandUnderPressure',
  'tacticalPointConstruction',
  'highSpeedHandsExchanges',
];

function buildPillarScoreSchema() {
  return {
    type: 'object',
    required: [
      'status',
      'rawScore',
      'observedAttempts',
      'successfulExecutions',
      'errorsOrPopUps',
      'citedTimestamps',
      'rationale',
    ],
    properties: {
      status: { type: 'string', enum: ['observed', 'not_observed'] },
      rawScore: { type: 'number', nullable: true },
      observedAttempts: { type: 'integer', minimum: 0 },
      successfulExecutions: { type: 'integer', minimum: 0 },
      errorsOrPopUps: { type: 'integer', minimum: 0 },
      citedTimestamps: {
        type: 'array',
        items: {
          type: 'object',
          required: ['windowId', 'localStartSec', 'localEndSec', 'rallyId', 'outcome'],
          properties: {
            windowId: { type: 'string' },
            localStartSec: { type: 'number' },
            localEndSec: { type: 'number' },
            rallyId: { type: 'integer', minimum: 1 },
            outcome: { type: 'string' },
          },
        },
      },
      rationale: { type: 'string' },
    },
  };
}

function buildGateProofArraySchema() {
  return {
    type: 'array',
    items: {
      type: 'object',
      required: [
        'rallyId',
        'windowId',
        'localStartSec',
        'localEndSec',
        'heavyPace',
        'exchangeCount',
        'verifiableAction',
      ],
      properties: {
        rallyId: { type: 'integer', minimum: 1 },
        windowId: { type: 'string' },
        localStartSec: { type: 'number' },
        localEndSec: { type: 'number' },
        heavyPace: { type: 'boolean' },
        exchangeCount: { type: 'integer', nullable: true },
        verifiableAction: { type: 'string' },
      },
    },
  };
}

/**
 * Builds the flat Gemini 3 JSON schema for Pass 1 segmentation.
 * Contains zero $ref, zero $comment, and zero integer enums.
 */
export function buildPass1ResponseSchema() {
  return {
    type: 'object',
    required: [
      'videoMeta',
      'playersDetected',
      'sideSwitches',
      'rallies',
      'deadTimeIntervals',
      'summaryStats',
    ],
    properties: {
      videoMeta: {
        type: 'object',
        required: [
          'durationSec',
          'matchFormat',
          'cameraAngle',
          'videoClarity',
          'courtLighting',
          'courtFullyVisible',
          'occlusionNotes',
        ],
        properties: {
          durationSec: { type: 'number' },
          matchFormat: {
            type: 'string',
            enum: ['doubles', 'singles', 'drill_or_warmup', 'unclear'],
          },
          cameraAngle: {
            type: 'string',
            enum: [
              'behind_baseline',
              'elevated_baseline',
              'sideline',
              'diagonal',
              'handheld_moving',
            ],
          },
          videoClarity: { type: 'string', enum: ['good', 'fair', 'poor'] },
          courtLighting: {
            type: 'string',
            enum: [
              'indoor_good',
              'indoor_glare',
              'outdoor_good',
              'outdoor_harsh_shadow',
            ],
          },
          courtFullyVisible: { type: 'boolean' },
          occlusionNotes: { type: 'string' },
        },
      },
      playersDetected: {
        type: 'array',
        items: {
          type: 'object',
          required: [
            'playerId',
            'team',
            'partnerPlayerId',
            'initialCourtSlot',
            'clothingSummary',
            'dominantHand',
            'matchedAnchorId',
            'matchConfidence',
          ],
          properties: {
            playerId: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
            team: { type: 'string', enum: ['A', 'B'] },
            partnerPlayerId: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
            initialCourtSlot: {
              type: 'string',
              enum: ['near_left', 'near_right', 'far_left', 'far_right'],
            },
            clothingSummary: { type: 'string' },
            dominantHand: { type: 'string', enum: ['right', 'left', 'unclear'] },
            matchedAnchorId: { type: 'string', nullable: true },
            matchConfidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
        },
      },
      sideSwitches: {
        type: 'array',
        items: {
          type: 'object',
          required: [
            'switchAtSec',
            'targetMovedFrom',
            'targetMovedTo',
            'confidence',
            'visualCue',
          ],
          properties: {
            switchAtSec: { type: 'number' },
            targetMovedFrom: { type: 'string', enum: ['near', 'far'] },
            targetMovedTo: { type: 'string', enum: ['near', 'far'] },
            confidence: { type: 'number' },
            visualCue: { type: 'string' },
          },
        },
      },
      rallies: {
        type: 'array',
        items: {
          type: 'object',
          required: [
            'rallyId',
            'startSec',
            'endSec',
            'servingSide',
            'targetSide',
            'targetTouchesEstimate',
            'rallyType',
            'endReason',
            'identityConfidence',
            'includeInPass2',
            'exclusionReason',
          ],
          properties: {
            rallyId: { type: 'integer', minimum: 1 },
            startSec: { type: 'number' },
            endSec: { type: 'number' },
            servingSide: { type: 'string', enum: ['near', 'far', 'unclear'] },
            targetSide: { type: 'string', enum: ['near', 'far', 'unclear'] },
            targetTouchesEstimate: { type: 'integer', minimum: 0 },
            rallyType: {
              type: 'string',
              enum: [
                'serve_return_only',
                'drive_exchange',
                'transition_battle',
                'nvz_dink_battle',
                'hands_firefight',
                'warmup_or_drill',
              ],
            },
            endReason: {
              type: 'string',
              enum: [
                'unforced_net',
                'unforced_out',
                'forced_error',
                'clean_winner',
                'service_fault',
                'unclear',
              ],
            },
            identityConfidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            includeInPass2: { type: 'boolean' },
            exclusionReason: { type: 'string', nullable: true },
          },
        },
      },
      deadTimeIntervals: {
        type: 'array',
        items: {
          type: 'object',
          required: ['startSec', 'endSec', 'reason'],
          properties: {
            startSec: { type: 'number' },
            endSec: { type: 'number' },
            reason: {
              type: 'string',
              enum: [
                'between_points',
                'ball_retrieval',
                'warmup_dinking',
                'side_switch',
                'camera_setup',
                'other',
              ],
            },
          },
        },
      },
      summaryStats: {
        type: 'object',
        required: [
          'totalActiveRallySec',
          'deadTimeRatio',
          'activeRallyCount',
          'estimatedTargetTouches',
          'isWarmupOnly',
          'targetTrackingConfidence',
        ],
        properties: {
          totalActiveRallySec: { type: 'number' },
          deadTimeRatio: { type: 'number' },
          activeRallyCount: { type: 'integer', minimum: 0 },
          estimatedTargetTouches: { type: 'integer', minimum: 0 },
          isWarmupOnly: { type: 'boolean' },
          targetTrackingConfidence: {
            type: 'string',
            enum: ['high', 'medium', 'low'],
          },
        },
      },
    },
  };
}

/**
 * Builds the flat Gemini 3 JSON schema for Pass 2 per-batch evaluation.
 * Expands all 8 pillars and 9 evidenceGateProofs inline with zero $ref, zero $comment,
 * and integer range { type: 'integer', minimum: 1, maximum: 3 } for rank.
 */
export function buildPass2ResponseSchema() {
  const pillarsProperties = {};
  for (const key of PILLAR_KEYS) {
    pillarsProperties[key] = buildPillarScoreSchema();
  }

  const gateProofsProperties = {};
  for (const key of EVIDENCE_GATE_PROOF_KEYS) {
    gateProofsProperties[key] = buildGateProofArraySchema();
  }

  return {
    type: 'object',
    required: [
      'batchIndex',
      'windowIdsEvaluated',
      'targetVerification',
      'rallyIdentityFlags',
      'needsSideSwitchConfirm',
      'sampleTelemetry',
      'opponentContext',
      'pillars',
      'evidenceGateProofs',
      'coachingHighlights',
      'top3Drills',
      'llmDiagnosticEstimate',
    ],
    properties: {
      batchIndex: { type: 'integer', minimum: 0 },
      windowIdsEvaluated: { type: 'array', items: { type: 'string' } },
      targetVerification: {
        type: 'object',
        required: [
          'playerId',
          'confirmedClothing',
          'ralliesTracked',
          'targetNearSideRatio',
          'trackingAmbiguity',
          'trackingNotes',
        ],
        properties: {
          playerId: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'] },
          confirmedClothing: { type: 'string' },
          ralliesTracked: { type: 'integer', minimum: 0 },
          targetNearSideRatio: { type: 'number' },
          trackingAmbiguity: { type: 'boolean' },
          trackingNotes: { type: 'string' },
        },
      },
      rallyIdentityFlags: {
        type: 'array',
        items: {
          type: 'object',
          required: ['rallyId', 'identityConfidence'],
          properties: {
            rallyId: { type: 'integer', minimum: 1 },
            identityConfidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
        },
      },
      needsSideSwitchConfirm: { type: 'boolean' },
      sampleTelemetry: {
        type: 'object',
        required: [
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
        ],
        properties: {
          ralliesEvaluated: { type: 'integer', minimum: 0 },
          targetTotalTouches: { type: 'integer', minimum: 0 },
          targetServes: { type: 'integer', minimum: 0 },
          targetReturns: { type: 'integer', minimum: 0 },
          targetThirdShots: { type: 'integer', minimum: 0 },
          targetTransitionResets: { type: 'integer', minimum: 0 },
          targetDinks: { type: 'integer', minimum: 0 },
          targetVolleys: { type: 'integer', minimum: 0 },
          targetUnforcedErrors: { type: 'integer', minimum: 0 },
          targetPopUps: { type: 'integer', minimum: 0 },
        },
      },
      opponentContext: {
        type: 'object',
        required: [
          'estimatedOpponentLevel',
          'opponentPaceTier',
          'opponentNvzArrivalRate',
          'targetDominance',
          'opponentEvidenceTimestamps',
          'opponentPaceNotes',
        ],
        properties: {
          estimatedOpponentLevel: { type: 'number' },
          opponentPaceTier: {
            type: 'string',
            enum: [
              'beginner_slow',
              'novice_medium',
              'intermediate_steady',
              'high_int_fast',
              'advanced_heavy',
              'open_elite',
            ],
          },
          opponentNvzArrivalRate: {
            type: 'string',
            enum: ['low', 'moderate', 'high'],
          },
          targetDominance: {
            type: 'string',
            enum: [
              'overwhelmed',
              'slightly_outmatched',
              'evenly_matched',
              'mildly_dominant',
              'heavily_dominant',
            ],
          },
          opponentEvidenceTimestamps: {
            type: 'array',
            items: {
              type: 'object',
              required: ['windowId', 'localSec'],
              properties: {
                windowId: { type: 'string' },
                localSec: { type: 'number' },
              },
            },
          },
          opponentPaceNotes: { type: 'string' },
        },
      },
      pillars: {
        type: 'object',
        required: [...PILLAR_KEYS],
        properties: pillarsProperties,
      },
      evidenceGateProofs: {
        type: 'object',
        required: [...EVIDENCE_GATE_PROOF_KEYS],
        properties: gateProofsProperties,
      },
      coachingHighlights: {
        type: 'array',
        items: {
          type: 'object',
          required: [
            'windowId',
            'localStartSec',
            'localEndSec',
            'pillar',
            'polarity',
            'impact',
            'observation',
            'coachingFix',
          ],
          properties: {
            windowId: { type: 'string' },
            localStartSec: { type: 'number' },
            localEndSec: { type: 'number' },
            pillar: { type: 'string', enum: [...PILLAR_KEYS] },
            polarity: { type: 'string', enum: ['strength', 'fix'] },
            impact: { type: 'string', enum: ['high', 'medium', 'low'] },
            observation: { type: 'string' },
            coachingFix: { type: 'string' },
          },
        },
      },
      top3Drills: {
        type: 'array',
        items: {
          type: 'object',
          required: [
            'rank',
            'targetPillar',
            'drillName',
            'setup',
            'executionCue',
            'measurableGoal',
            'linkedCitations',
          ],
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            targetPillar: { type: 'string', enum: [...PILLAR_KEYS] },
            drillName: { type: 'string' },
            setup: { type: 'string' },
            executionCue: { type: 'string' },
            measurableGoal: { type: 'string' },
            linkedCitations: {
              type: 'array',
              items: {
                type: 'object',
                required: ['windowId', 'localSec'],
                properties: {
                  windowId: { type: 'string' },
                  localSec: { type: 'number' },
                },
              },
            },
          },
        },
      },
      llmDiagnosticEstimate: {
        type: 'object',
        required: ['holisticImpression', 'driftAuditNote'],
        properties: {
          holisticImpression: { type: 'number' },
          driftAuditNote: { type: 'string' },
        },
      },
    },
  };
}

export const PASS1_SYSTEM_PROMPT = `You are a precision Pickleball Video Segmentation & Tracking Analyst.
Your ONLY job is to map exact timestamps of active match rallies, dead-time intervals, side switches, match format, and player identity across a pickleball video. Do NOT estimate skill ratings yet.

STRICT RULES:
1. PRIMARY COURT ONLY: Evaluate ONLY the primary foreground/main court matching the attached Visual Reference Frame. Completely ignore adjacent courts' players and paddle-pop audio bleed.
2. MATCH FORMAT CHECK: Classify \`matchFormat\` as \`doubles\`, \`singles\`, \`drill_or_warmup\`, or \`unclear\`.
3. ACTIVE RALLY DEFINITION: A rally begins at the server's toss/swing motion (\`startSec\`) and ends 1.0 second after the ball becomes dead (net, out, double-bounce, whistle/stop) (\`endSec\`).
4. EXCLUDE WARM-UPS & DEAD TIME: Pre-game dinking warm-ups, ball retrieval walks, score calls, camera setup, and towel breaks MUST go into \`deadTimeIntervals\` (or \`rallyType: "warmup_or_drill"\` with \`includeInPass2: false\`).
5. VISUAL TARGET LOCK: Match each tagged player strictly using the attached Visual ID Card(s) (annotated full-court frame + cropped player image + clothing descriptor). Track by clothing, shoes, headwear, paddle color, and handedness—NOT court side alone, because doubles players stack, switch sides between points, and switch ends mid-game. Assign \`team\` (\`A\` or \`B\`), \`partnerPlayerId\`, and \`matchedAnchorId\`.
6. SIDE SWITCH DETECTION: Detect every mid-game end-change (\`near\` <-> \`far\`), recording \`switchAtSec\` and honest \`confidence\` (0.0–1.0).
7. Output ONLY valid JSON matching \`Pass1SegmentationResult\`.`;

export function buildPass1UserPrompt(ctx = {}) {
  const anchorFrameSec =
    ctx.anchorFrameSec ??
    ctx.playerAnchors?.[0]?.anchorFrameSec ??
    0;

  const anchorsSummaryJson =
    ctx.anchorsSummaryJson ??
    JSON.stringify(
      (ctx.playerAnchors || []).map((a) => ({
        anchorId: a.anchorId || `anchor_${(a.playerId || 'P1').toLowerCase()}`,
        playerId: a.playerId || 'P1',
        bboxNorm: a.bboxNorm || null,
        anchorFrameSec: a.anchorFrameSec ?? anchorFrameSec,
        clothingNote: a.clothingNote || '',
      }))
    );

  const sideSwitchList =
    ctx.sideSwitchAnchors ||
    (ctx.playerAnchors || [])
      .filter((a) => a.sideSwitchAnchor)
      .map((a) => ({
        playerId: a.playerId,
        frameSec: a.sideSwitchAnchor.frameSec,
      }));

  const sideSwitchLine =
    ctx.sideSwitchAnchorsSummaryJson || (sideSwitchList && sideSwitchList.length > 0)
      ? `- Optional Post-Side-Switch Anchor Frame(s): ${
          ctx.sideSwitchAnchorsSummaryJson ?? JSON.stringify(sideSwitchList)
        }.\n`
      : '';

  const videoDurationSec = ctx.videoDurationSec ?? ctx.durationSec ?? 0;
  const mode = ctx.mode || 'single_player';

  return `MEDIA ATTACHED:
- Annotated Full-Court Reference Frame(s) captured at ${anchorFrameSec}s (tagged player boxes highlighted).
- Cropped Visual ID Card(s) for tagged player(s): ${anchorsSummaryJson}.
${sideSwitchLine}- Full Video (\`durationSec\`: ${videoDurationSec}s).

MODE: "${mode}" ("single_player" | "all_four")

TASK:
1. Verify \`videoMeta\` (\`matchFormat\`, \`cameraAngle\`, \`videoClarity\`, \`courtLighting\`, \`courtFullyVisible\`).
2. Identify all players (\`P1\`–\`P4\`) with \`team\`, \`partnerPlayerId\`, \`initialCourtSlot\`, \`clothingSummary\`, \`dominantHand\`, and \`matchedAnchorId\`.
3. Detect all mid-game \`sideSwitches\` and log all active \`rallies\` + \`deadTimeIntervals\`.
4. Return strict \`Pass1SegmentationResult\` JSON.`;
}

export const PASS2_SYSTEM_PROMPT = `You are a Senior Certified DUPR & IPTPA Pickleball Rater performing a 100% BLIND, evidence-gated skill assessment from video.

CORE ANTI-INFLATION & BLIND EVALUATION MANDATES:
1. ZERO ASSUMPTIONS / START FROM 3.00–3.25 BASELINE: You have NO knowledge of any player's claimed DUPR. Assume recreational 3.00–3.25 skill until specific, timestamped video evidence proves higher execution.
2. MEDIAN UNDER PRESSURE, NOT BEST HIGHLIGHT: Score median execution across rallies, never a single lucky winner. Never write generic flattery ("great hustle", "nice energy").
3. UNOBSERVED = NULL: If a pillar has 0 genuine attempts in this batch, set \`status: "not_observed"\` and \`rawScore: null\` (except \`error_popup_discipline\`, which MUST be scored whenever \`targetTotalTouches >= 10\`). Never extrapolate an unobserved skill.
4. OPPONENT-PACE REALITY CHECK: Putting away chest-high pop-ups from 2.75 opponents is a 3.0–3.25 shot, NOT a 4.5 weapon. Assess opponent NVZ arrival, return depth, hand speed, and pop-up rate to output an honest \`estimatedOpponentLevel\`.
5. WINDOW-LOCAL TIMESTAMP GROUNDING: Each video Part is preceded by \`WINDOW W<id>: origStart=..., origEnd=..., rallies=[...]\`. Because each video Part starts at local \`0.0s\`, ALL timestamps in \`citedTimestamps\`, \`evidenceGateProofs\`, \`coachingHighlights\`, \`opponentEvidenceTimestamps\`, and \`top3Drills.linkedCitations\` MUST specify the exact \`windowId\` and \`localStartSec\` / \`localEndSec\` within that window!
6. PRIMARY COURT ONLY & IDENTITY LOCK: Ignore adjacent courts completely. Track ONLY the Target Player specified in the user request (+ their partner pair) across stacking, switching, and side changes. If visual lock is uncertain for a rally, mark that rally \`identityConfidence: "low"\` in \`rallyIdentityFlags\` rather than guessing.
7. FAR-SIDE FOOTAGE RULE: When the target player is on the far side (\`targetNearSideRatio < 0.20\`), evaluate split-step preparation via far-side torso deceleration / pause and balanced base rather than shoe-level detail.

RUBRIC ANCHOR SUMMARY (USE 0.05 INCREMENTS, 2.00–5.75):
- 2.0–2.5: UE >35%, short returns, no 3rd drop, runs through shots, big backswing at net.
- 3.0: UE 28–35%, drives most 3rds or pops drops up, 2–4 dinks, avoids backhand, hits red/out balls.
- 3.5: UE 20–28%, deep returns to NVZ, developing 3rd drop (35–50%), 4–6 dinks, basic punch volleys, breaks down vs pace in transition.
- 4.0: UE 13–19%, reliable 3rd drops (55–65%) or drive+5th drop, visible split-step resets, patient 6–10+ dinks, compact NVZ blocks/counters, leaves out-balls, cohesive partner shifting.
- 4.5: UE 8–12%, 70%+ 3rd drops both wings, absorbs heavy pace into NVZ resets, purposeful dink shaping + green-ball speed-up + counter, strong backhand under pressure, tight shading/stacking.
- 5.0+: UE <=7% vs >=4.5 pace, effortless off-balance resets, 3+ volley rapid hands firefights without flinching, surgical point construction.

Output ONLY valid JSON matching \`Pass2BatchEvaluation\`.`;

export function buildPass2UserPrompt(ctx = {}) {
  const batchIndex = ctx.batchIndex ?? 0;
  const targetPlayerId = ctx.targetPlayerId || 'P1';
  const targetTeam = ctx.targetTeam || 'A';
  const partnerPlayerId = ctx.partnerPlayerId || 'P2';
  const partnerClothingSummary = ctx.partnerClothingSummary || 'unknown';
  const confirmedClothing = ctx.confirmedClothing || 'see attached visual ID card';
  const dominantHand = ctx.dominantHand || 'unclear';
  const hasSideSwitchAnchor = Boolean(ctx.hasSideSwitchAnchor);

  const batchWindowsAndRalliesJson =
    ctx.batchWindowsAndRalliesJson ??
    JSON.stringify(
      (ctx.windows || []).map((w) => ({
        windowId: w.windowId,
        origStartSec: w.startOffset,
        origEndSec: w.endOffset,
        fps: w.fps,
        rallies: (w.rallies || []).map((r) => ({
          rallyId: r.rallyId,
          origStartSec: r.startSec,
          origEndSec: r.endSec,
          localStartSec: Number(Math.max(0, r.startSec - w.startOffset).toFixed(2)),
          localEndSec: Number(Math.max(0, r.endSec - w.startOffset).toFixed(2)),
          rallyType: r.rallyType,
          servingSide: r.servingSide,
          targetSide: r.targetSide,
        })),
      }))
    );

  return `TARGET TO EVALUATE IN THIS BATCH (#${batchIndex}):
- Player ID: \`${targetPlayerId}\` (Team ${targetTeam}, Partner: \`${partnerPlayerId}\` — ${partnerClothingSummary})
- Target Visual Descriptor: "${confirmedClothing}", dominant hand: ${dominantHand}
- Post-Switch Anchor Attached: ${hasSideSwitchAnchor}

ACTIVE RALLIES IN THESE WINDOWS (EVALUATE ONLY THESE RALLIES):
${batchWindowsAndRalliesJson}

INSTRUCTIONS:
1. Track \`${targetPlayerId}\` across the listed rallies; log \`rallyIdentityFlags\` and set \`needsSideSwitchConfirm: true\` if post-switch target lock is doubtful.
2. Count exact \`sampleTelemetry\` touches, errors, and pop-ups; assess \`opponentContext\`.
3. Score all 8 \`pillars\` strictly against anchors with \`{ windowId, localStartSec, localEndSec, rallyId, outcome }\` citations.
4. Populate \`evidenceGateProofs\` ONLY with genuinely observed proofs (set \`exchangeCount\` accurately on dink/hands exchanges and \`heavyPace: true\` only for genuinely hard drives/speed-ups).
5. Provide 4–6 \`coachingHighlights\` (\`strength\` / \`fix\`) for this batch and \`top3Drills\` targeting the biggest limiters.
6. Return strict \`Pass2BatchEvaluation\` JSON.`;
}
