(() => {
  'use strict';

  const DEFAULT_PILLAR_META = [
    { key: 'serve_return', label: 'Serve & Return', weight: 10 },
    { key: 'third_shot', label: '3rd Shot Drop / Drive', weight: 15 },
    { key: 'transition_resets', label: 'Transition Resets', weight: 15 },
    { key: 'kitchen_dinking', label: 'Kitchen Dinking', weight: 14 },
    { key: 'volleys_counters', label: 'Volleys & Counters', weight: 13 },
    { key: 'shot_selection_iq', label: 'Shot Selection IQ', weight: 12 },
    { key: 'error_popup_discipline', label: 'Error / Pop-Up Discipline', weight: 13 },
    { key: 'doubles_positioning', label: 'Doubles Positioning', weight: 8 }
  ];

  const SLOT_COLORS = {
    P1: '#FFD60A',
    P2: '#4CE68A',
    P3: '#5AC8FA',
    P4: '#FF6B8B'
  };

  const tagState = {
    scope: 'single_player',
    activeSlot: 'P1',
    videoUrl: null,
    videoEl: null,
    duration: 0,
    frameReady: false,
    anchors: {} // { P1: { playerId, bboxNorm, anchorFrameSec, anchorFullDataUrl, anchorCropDataUrl, clothingNote } }
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMmSs(sec) {
    const val = Math.max(0, Number(sec) || 0);
    const m = Math.floor(val / 60);
    const s = Math.floor(val % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatTenths(sec) {
    const val = Math.max(0, Number(sec) || 0);
    const m = Math.floor(val / 60);
    const s = (val % 60).toFixed(1).padStart(4, '0');
    return `${m}:${s}`;
  }

  function getTagEls() {
    return {
      card: document.getElementById('dupr-tag-card'),
      canvas: document.getElementById('dupr-tag-canvas'),
      slider: document.getElementById('dupr-frame-slider'),
      time: document.getElementById('dupr-frame-time'),
      slotsRow: document.getElementById('dupr-slot-pills'),
      noteInput: document.getElementById('dupr-clothing-note'),
      clearBtn: document.getElementById('dupr-clear-tag-btn'),
      statusHint: document.getElementById('dupr-tag-status')
    };
  }

  function destroyTaggingVideo() {
    if (tagState.videoEl) {
      tagState.videoEl.removeAttribute('src');
      tagState.videoEl.load();
      tagState.videoEl = null;
    }
    if (tagState.videoUrl) {
      URL.revokeObjectURL(tagState.videoUrl);
      tagState.videoUrl = null;
    }
    tagState.duration = 0;
    tagState.frameReady = false;
    tagState.anchors = {};
    const els = getTagEls();
    if (els.noteInput) els.noteInput.value = '';
    updateTagStatusText();
    drawTagCanvas();
  }

  function getActiveSlotOrder() {
    return tagState.scope === 'all_four' ? ['P1', 'P2', 'P3', 'P4'] : ['P1'];
  }

  function updateSlotButtons() {
    const els = getTagEls();
    if (!els.slotsRow) return;
    const allowed = new Set(getActiveSlotOrder());
    if (!allowed.has(tagState.activeSlot)) {
      tagState.activeSlot = 'P1';
    }

    els.slotsRow.querySelectorAll('.dupr-slot-pill').forEach((btn) => {
      const pid = btn.dataset.player;
      btn.classList.toggle('view-hidden', !allowed.has(pid));
      btn.classList.toggle('active', pid === tagState.activeSlot);
      btn.classList.toggle('is-tagged', Boolean(tagState.anchors[pid]));
    });

    if (els.noteInput) {
      const existing = tagState.anchors[tagState.activeSlot];
      els.noteInput.value = existing ? existing.clothingNote || '' : '';
      els.noteInput.placeholder = `Optional gear cue for ${tagState.activeSlot} (e.g., "Navy shirt, near-right")`;
    }
    updateTagStatusText();
  }

  function updateTagStatusText() {
    const els = getTagEls();
    if (!els.statusHint) return;
    const order = getActiveSlotOrder();
    const tagged = order.filter((pid) => Boolean(tagState.anchors[pid]));
    if (tagged.length === 0) {
      els.statusHint.textContent = 'Optional: click directly on the player you want to rate, or leave untagged for AI auto-detect.';
    } else {
      els.statusHint.textContent = `Tagged: ${tagged.join(', ')} (${tagged.length}/${order.length} slot${order.length > 1 ? 's' : ''})`;
    }
  }

  function drawTagCanvas() {
    const els = getTagEls();
    const canvas = els.canvas;
    if (!canvas || !canvas.width || !canvas.height) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (tagState.videoEl && tagState.frameReady && tagState.videoEl.readyState >= 2) {
      ctx.drawImage(tagState.videoEl, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#0b0f14';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Loading video frame...', w / 2, h / 2);
      return;
    }

    const allowed = new Set(getActiveSlotOrder());
    for (const [pid, anchor] of Object.entries(tagState.anchors)) {
      if (!allowed.has(pid) || !Array.isArray(anchor?.bboxNorm)) continue;
      const [x1, y1, x2, y2] = anchor.bboxNorm;
      const bx = x1 * w;
      const by = y1 * h;
      const bw = Math.max(20, (x2 - x1) * w);
      const bh = Math.max(24, (y2 - y1) * h);
      const color = SLOT_COLORS[pid] || '#FFD60A';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(bx, by, bw, bh);

      const label = pid;
      ctx.font = '800 12px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(label).width + 14;
      const lx = Math.max(2, Math.min(w - tw - 2, bx));
      const ly = Math.max(2, by - 22);
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly, tw, 20);
      ctx.fillStyle = '#0b0f14';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + tw / 2, ly + 10);
      ctx.restore();
    }
  }

  function exportAnchorImagesFromVideo(bboxNorm) {
    const vid = tagState.videoEl;
    if (!vid || vid.readyState < 2) return { anchorFullDataUrl: '', anchorCropDataUrl: '' };
    const vw = vid.videoWidth || 640;
    const vh = vid.videoHeight || 360;

    // 1. 512px max width full frame JPEG
    const fullW = Math.min(512, vw);
    const fullH = Math.max(2, Math.round((vh * fullW) / vw));
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = fullW;
    fullCanvas.height = fullH;
    const fCtx = fullCanvas.getContext('2d');
    fCtx.drawImage(vid, 0, 0, fullW, fullH);

    // Draw subtle highlight box on full anchor so Gemini locks onto right player
    const [x1, y1, x2, y2] = bboxNorm;
    fCtx.strokeStyle = '#FFD60A';
    fCtx.lineWidth = 3;
    fCtx.strokeRect(x1 * fullW, y1 * fullH, (x2 - x1) * fullW, (y2 - y1) * fullH);
    const anchorFullDataUrl = fullCanvas.toDataURL('image/jpeg', 0.82);

    // 2. Tight player crop up to 256px max side
    const sx = Math.max(0, Math.floor(x1 * vw));
    const sy = Math.max(0, Math.floor(y1 * vh));
    const sw = Math.max(24, Math.min(vw - sx, Math.ceil((x2 - x1) * vw)));
    const sh = Math.max(24, Math.min(vh - sy, Math.ceil((y2 - y1) * vh)));
    const scaleCrop = Math.min(1, 256 / Math.max(sw, sh));
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = Math.max(24, Math.round(sw * scaleCrop));
    cropCanvas.height = Math.max(24, Math.round(sh * scaleCrop));
    const cCtx = cropCanvas.getContext('2d');
    cCtx.drawImage(vid, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
    const anchorCropDataUrl = cropCanvas.toDataURL('image/jpeg', 0.85);

    return { anchorFullDataUrl, anchorCropDataUrl };
  }

  function seekTaggingFrame(pctValue) {
    const vid = tagState.videoEl;
    const els = getTagEls();
    if (!vid || !tagState.duration) return;
    const ratio = Math.max(0, Math.min(0.95, Number(pctValue) / 100));
    const target = tagState.duration * ratio;
    if (els.time) els.time.textContent = formatMmSs(target);
    if (Math.abs((vid.currentTime || 0) - target) < 0.02 && vid.readyState >= 2) {
      tagState.frameReady = true;
      drawTagCanvas();
      return;
    }
    try {
      vid.currentTime = target;
    } catch (_) {}
  }

  function initTaggingVideo(file, meta, modeActive) {
    destroyTaggingVideo();
    const els = getTagEls();
    if (!els.card) return;

    if (!file || !meta?.readable) {
      els.card.classList.add('view-hidden');
      return;
    }

    els.card.classList.toggle('view-hidden', !modeActive);
    updateSlotButtons();

    const objUrl = URL.createObjectURL(file);
    tagState.videoUrl = objUrl;
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    tagState.videoEl = vid;

    vid.addEventListener('loadeddata', () => {
      if (tagState.videoEl !== vid) return;
      tagState.duration = Number.isFinite(vid.duration) ? vid.duration : 0;
      const vw = vid.videoWidth || meta.width || 640;
      const vh = vid.videoHeight || meta.height || 360;
      const scale = Math.min(1, 900 / Math.max(vw, vh));
      if (els.canvas) {
        els.canvas.width = Math.max(2, Math.round(vw * scale));
        els.canvas.height = Math.max(2, Math.round(vh * scale));
      }
      const defaultPct = tagState.duration > 2 ? Math.min(15, Math.round((1.5 / tagState.duration) * 100)) : 0;
      if (els.slider) els.slider.value = String(defaultPct);
      seekTaggingFrame(defaultPct);
    }, { once: true });

    vid.addEventListener('seeked', () => {
      if (tagState.videoEl !== vid) return;
      tagState.frameReady = true;
      drawTagCanvas();
    });

    vid.src = objUrl;
  }

  function bindTaggingControls() {
    const els = getTagEls();
    if (els.slider) {
      els.slider.addEventListener('input', (e) => seekTaggingFrame(e.target.value));
    }

    if (els.slotsRow) {
      els.slotsRow.addEventListener('click', (e) => {
        const pill = e.target.closest('.dupr-slot-pill');
        if (!pill || pill.classList.contains('view-hidden')) return;
        tagState.activeSlot = pill.dataset.player || 'P1';
        updateSlotButtons();
      });
    }

    if (els.noteInput) {
      els.noteInput.addEventListener('input', () => {
        const pid = tagState.activeSlot;
        const val = els.noteInput.value;
        if (tagState.anchors[pid]) {
          tagState.anchors[pid].clothingNote = val;
        }
      });
    }

    if (els.clearBtn) {
      els.clearBtn.addEventListener('click', () => {
        delete tagState.anchors[tagState.activeSlot];
        if (els.noteInput) els.noteInput.value = '';
        updateSlotButtons();
        drawTagCanvas();
      });
    }

    if (els.canvas) {
      els.canvas.addEventListener('click', (evt) => {
        if (!tagState.videoEl || !tagState.frameReady) return;
        const rect = els.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = Math.max(0.05, Math.min(0.95, (evt.clientX - rect.left) / rect.width));
        const ny = Math.max(0.08, Math.min(0.92, (evt.clientY - rect.top) / rect.height));
        const halfW = 0.085;
        const halfH = 0.14;
        const bboxNorm = [
          Number(Math.max(0.01, nx - halfW).toFixed(4)),
          Number(Math.max(0.01, ny - halfH).toFixed(4)),
          Number(Math.min(0.99, nx + halfW).toFixed(4)),
          Number(Math.min(0.99, ny + halfH).toFixed(4))
        ];

        const { anchorFullDataUrl, anchorCropDataUrl } = exportAnchorImagesFromVideo(bboxNorm);
        const pid = tagState.activeSlot;
        const note = els.noteInput ? els.noteInput.value.trim() : '';

        tagState.anchors[pid] = {
          anchorId: `anchor_${pid.toLowerCase()}`,
          playerId: pid,
          bboxNorm,
          anchorFrameSec: Number((tagState.videoEl.currentTime || 0).toFixed(2)),
          anchorFullDataUrl,
          anchorCropDataUrl,
          clothingNote: note
        };

        // In all_four mode automatically advance to next untagged slot
        if (tagState.scope === 'all_four') {
          const order = getActiveSlotOrder();
          const nextUntagged = order.find((slot) => !tagState.anchors[slot]);
          if (nextUntagged) {
            tagState.activeSlot = nextUntagged;
          }
        }

        updateSlotButtons();
        drawTagCanvas();
      });
    }
  }

  function setTagScope(scope) {
    tagState.scope = scope === 'all_four' ? 'all_four' : 'single_player';
    updateSlotButtons();
    drawTagCanvas();
  }

  function captureAnchors() {
    const order = getActiveSlotOrder();
    const out = [];
    const els = getTagEls();
    for (const pid of order) {
      const a = tagState.anchors[pid];
      if (a) {
        if (pid === tagState.activeSlot && els.noteInput && els.noteInput.value.trim()) {
          a.clothingNote = els.noteInput.value.trim();
        }
        out.push({ ...a });
      }
    }
    return out;
  }

  // --- DUPR Report Rendering ---
  function formatPillarPctWidth(score) {
    const n = Number(score);
    if (!Number.isFinite(n)) return 0;
    return Math.max(4, Math.min(100, ((n - 2.0) / 3.75) * 100));
  }

  function renderFlagBadge(flag) {
    const map = {
      CLEAR_PASS: { label: 'CLEAR PASS', cls: 'dupr-flag-pass' },
      BORDERLINE_UP: { label: 'BORDERLINE UP', cls: 'dupr-flag-up' },
      BORDERLINE_DOWN: { label: 'BORDERLINE DOWN', cls: 'dupr-flag-down' },
      PROVISIONAL_VERIFY: { label: 'PROVISIONAL · VERIFY', cls: 'dupr-flag-warn' }
    };
    return map[flag] || { label: String(flag || 'VERIFIED'), cls: 'dupr-flag-neutral' };
  }

  function collectTimeChipsFromItem(item) {
    const list = [];
    if (item && Number.isFinite(Number(item.origStartSec))) {
      list.push(Number(item.origStartSec));
    }
    if (Array.isArray(item?.linkedCitations)) {
      item.linkedCitations.forEach((c) => {
        if (Number.isFinite(Number(c?.origSec ?? c?.origStartSec))) {
          list.push(Number(c.origSec ?? c.origStartSec));
        }
      });
    }
    return list;
  }

  function renderDuprPlayerBody(player, report, { onSeekVideo }) {
    const bodyEl = document.getElementById('dupr-report-body');
    if (!bodyEl || !player) return;

    const isUnrateable = player.status !== 'rated' || player.estimatedDupr == null;
    const flagInfo = renderFlagBadge(player.clubTier?.flag);
    const tierLabel = player.clubTier ? `${player.clubTier.label} (${player.clubTier.range})` : 'Unassigned';
    const caps = Array.isArray(player.activeCapsApplied) ? player.activeCapsApplied : [];

    let heroHtml = '';
    if (isUnrateable) {
      heroHtml = `
        <div class="dupr-hero-card is-unrateable">
          <div class="dupr-hero-score-col">
            <span class="dupr-eyebrow">INSUFFICIENT SAMPLE</span>
            <div class="dupr-big-score">Unrateable</div>
            <p class="dupr-unrateable-msg">${escapeHtml(
              player.unrateableMessage ||
                'Not enough clean doubles rally footage to produce an accurate DUPR estimate (needs at least 3 active rallies and 10 player touches).'
            )}</p>
          </div>
          <div class="dupr-hero-meta-col">
            <div class="dupr-meta-row">
              <span class="meta-pill">Rallies Evaluated: ${Number(player.ralliesEvaluated || 0)}</span>
              <span class="meta-pill">Touches Observed: ${Number(player.targetTotalTouches || 0)}</span>
              <span class="meta-pill">Reason: ${escapeHtml(player.unrateableReason || 'insufficient_sample')}</span>
            </div>
          </div>
        </div>
      `;
    } else {
      const rangeStr = Array.isArray(player.displayRange) && player.displayRange.length === 2
        ? `${Number(player.displayRange[0]).toFixed(2)} – ${Number(player.displayRange[1]).toFixed(2)}`
        : '—';
      heroHtml = `
        <div class="dupr-hero-card">
          <div class="dupr-hero-score-col">
            <span class="dupr-eyebrow">ESTIMATED SKILL RATING · ${escapeHtml(player.playerId)} (TEAM ${escapeHtml(player.team || 'A')})</span>
            <div class="dupr-score-line">
              <span class="dupr-big-score">${Number(player.estimatedDupr).toFixed(2)}</span>
              <span class="dupr-range-pill">Band ${escapeHtml(rangeStr)}</span>
            </div>
            <div class="dupr-hero-badges">
              <span class="dupr-conf-pill conf-${escapeHtml(String(player.confidenceTier || 'Low').toLowerCase())}">Confidence: ${escapeHtml(player.confidenceTier || 'Low')}</span>
              <span class="dupr-club-pill ${flagInfo.cls}">${escapeHtml(tierLabel)} · ${escapeHtml(flagInfo.label)}</span>
            </div>
            ${player.clothingSummary ? `<div class="dupr-clothing-caption">Tracked Player: ${escapeHtml(player.clothingSummary)}</div>` : ''}
          </div>
          <div class="dupr-hero-stats-col">
            <div class="dupr-mini-stat">
              <span class="dupr-mini-k">Opponent Level</span>
              <span class="dupr-mini-v">${player.opponentLevelUsed != null ? Number(player.opponentLevelUsed).toFixed(2) : '—'}</span>
            </div>
            <div class="dupr-mini-stat">
              <span class="dupr-mini-k">Opponent Ceiling</span>
              <span class="dupr-mini-v">${player.opponentCeiling != null ? Number(player.opponentCeiling).toFixed(2) : '—'}${player.opponentCeilingTriggered ? ' (Capped)' : ''}</span>
            </div>
            <div class="dupr-mini-stat">
              <span class="dupr-mini-k">Rallies / Touches</span>
              <span class="dupr-mini-v">${Number(player.ralliesEvaluated || 0)} rallies · ${Number(player.targetTotalTouches || 0)} touches</span>
            </div>
            <div class="dupr-mini-stat">
              <span class="dupr-mini-k">Model Tier</span>
              <span class="dupr-mini-v">${escapeHtml(report.modelUsed || 'gemini-3-flash-preview')}${report.pass1CacheHit ? ' · Cached Pass 1' : ''}</span>
            </div>
          </div>
        </div>
      `;
    }

    const capsHtml = caps.length > 0
      ? `<div class="dupr-caps-banner"><span class="material-symbols-outlined">shield</span><span>Calibration Safeguards Applied: ${escapeHtml(caps.join(', ').replace(/_/g, ' '))}</span></div>`
      : '';

    const pillarsObj = player.pillars || {};
    const pillarsHtml = DEFAULT_PILLAR_META.map((meta) => {
      const p = pillarsObj[meta.key] || {};
      const observed = p.status !== 'not_observed' && Number.isFinite(Number(p.effectiveScore ?? p.rawScore));
      const scoreNum = observed ? Number(p.effectiveScore ?? p.rawScore) : null;
      const pct = observed ? formatPillarPctWidth(scoreNum) : 0;
      const citations = Array.isArray(p.citedTimestamps) ? p.citedTimestamps : [];
      const chipBtns = citations.slice(0, 4).map((c) => {
        const sec = Number(c.origStartSec ?? c.origSec);
        if (!Number.isFinite(sec)) return '';
        return `<button type="button" class="moment-chip dupr-time-chip" data-seek-sec="${sec}"><span class="material-symbols-outlined moment-chip-play">play_arrow</span>${formatTenths(sec)}</button>`;
      }).join('');

      return `
        <div class="dupr-pillar-card">
          <div class="dupr-pillar-top">
            <div>
              <div class="dupr-pillar-title">${escapeHtml(meta.label)}</div>
              <div class="dupr-pillar-weight">Weight ${meta.weight}%${p.observedAttempts ? ` · ${p.successfulExecutions || 0}/${p.observedAttempts} solid` : ''}</div>
            </div>
            <div class="dupr-pillar-score ${observed ? '' : 'is-na'}">${observed ? scoreNum.toFixed(2) : 'N/O'}</div>
          </div>
          <div class="dupr-pillar-track"><div class="dupr-pillar-fill" style="width:${pct.toFixed(1)}%"></div></div>
          ${p.rationale ? `<p class="dupr-pillar-rationale">${escapeHtml(p.rationale)}</p>` : ''}
          ${chipBtns ? `<div class="dupr-pillar-chips">${chipBtns}</div>` : ''}
        </div>
      `;
    }).join('');

    const highlights = Array.isArray(player.coachingHighlights) ? player.coachingHighlights : [];
    const highlightsHtml = highlights.length > 0
      ? `
        <div class="dupr-sub-panel">
          <h4 class="dupr-sub-heading"><span class="material-symbols-outlined">insights</span> Coaching Highlights</h4>
          <div class="dupr-highlights-list">
            ${highlights.slice(0, 8).map((h) => {
              const sec = Number(h.origStartSec);
              const isStrength = h.polarity === 'strength';
              return `
                <div class="dupr-highlight-item ${isStrength ? 'is-strength' : 'is-fix'}">
                  <div class="dupr-highlight-top">
                    <span class="dupr-polarity-badge">${isStrength ? 'STRENGTH' : 'PRIORITY FIX'}</span>
                    <span class="dupr-highlight-pillar">${escapeHtml(String(h.pillar || '').replace(/_/g, ' '))}</span>
                    ${Number.isFinite(sec) ? `<button type="button" class="moment-chip dupr-time-chip" data-seek-sec="${sec}"><span class="material-symbols-outlined moment-chip-play">play_arrow</span>${formatTenths(sec)}</button>` : ''}
                  </div>
                  <p class="dupr-highlight-obs">${escapeHtml(h.observation || '')}</p>
                  ${h.coachingFix ? `<p class="dupr-highlight-fix"><strong>Cue:</strong> ${escapeHtml(h.coachingFix)}</p>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `
      : '';

    const drills = Array.isArray(player.top3Drills) ? player.top3Drills : [];
    const drillsHtml = drills.length > 0
      ? `
        <div class="dupr-sub-panel">
          <h4 class="dupr-sub-heading"><span class="material-symbols-outlined">fitness_center</span> Top ${drills.length} Recommended Drills</h4>
          <div class="dupr-drills-grid">
            ${drills.slice(0, 3).map((d, idx) => {
              const secs = collectTimeChipsFromItem(d);
              const secChips = secs.slice(0, 3).map((s) => `<button type="button" class="moment-chip dupr-time-chip" data-seek-sec="${s}"><span class="material-symbols-outlined moment-chip-play">play_arrow</span>${formatTenths(s)}</button>`).join('');
              return `
                <div class="dupr-drill-card">
                  <div class="dupr-drill-rank">#${Number(d.rank || idx + 1)} · ${escapeHtml(String(d.targetPillar || '').replace(/_/g, ' '))}</div>
                  <div class="dupr-drill-name">${escapeHtml(d.drillName || 'Targeted Drill')}</div>
                  ${d.setup ? `<p class="dupr-drill-detail"><strong>Setup:</strong> ${escapeHtml(d.setup)}</p>` : ''}
                  ${d.executionCue ? `<p class="dupr-drill-detail"><strong>Cue:</strong> ${escapeHtml(d.executionCue)}</p>` : ''}
                  ${d.measurableGoal ? `<p class="dupr-drill-goal"><strong>Goal:</strong> ${escapeHtml(d.measurableGoal)}</p>` : ''}
                  ${secChips ? `<div class="dupr-pillar-chips">${secChips}</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `
      : '';

    bodyEl.innerHTML = `
      ${heroHtml}
      ${capsHtml}
      ${!isUnrateable ? `<div class="dupr-pillars-grid">${pillarsHtml}</div>` : ''}
      ${highlightsHtml}
      ${drillsHtml}
    `;

    bodyEl.querySelectorAll('.dupr-time-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = Number(btn.dataset.seekSec);
        if (Number.isFinite(sec) && typeof onSeekVideo === 'function') {
          onSeekVideo(sec, btn);
        }
      });
    });
  }

  function renderDuprReport(job, { onSeekVideo, onRequestRerun } = {}) {
    const section = document.getElementById('dupr-results-section');
    const inlineProgress = document.getElementById('dupr-inline-progress');
    const progressFill = document.getElementById('dupr-inline-progress-fill');
    const progressText = document.getElementById('dupr-inline-progress-text');
    const progressBadge = document.getElementById('dupr-inline-status-badge');
    const retryBtn = document.getElementById('dupr-inline-retry-btn');
    const contentWrap = document.getElementById('dupr-report-content');
    const tabsRow = document.getElementById('dupr-player-tabs');
    const matchBar = document.getElementById('dupr-match-meta-bar');
    const dlReportLink = document.getElementById('download-dupr-report-link');
    const rerunBtn = document.getElementById('dupr-rerun-btn');

    if (!section) return;
    const status = job?.duprStatus || 'idle';

    if (status === 'idle') {
      section.classList.add('view-hidden');
      return;
    }

    section.classList.remove('view-hidden');

    if (rerunBtn) {
      rerunBtn.onclick = () => {
        if (typeof onRequestRerun === 'function') onRequestRerun(job);
      };
    }

    if (status === 'ingesting' || status === 'segmenting' || status === 'evaluating' || status === 'scoring') {
      if (inlineProgress) {
        inlineProgress.classList.remove('view-hidden', 'is-failed');
      }
      if (contentWrap) contentWrap.classList.add('view-hidden');
      if (retryBtn) retryBtn.classList.add('view-hidden');
      if (progressBadge) progressBadge.textContent = status.toUpperCase();
      if (progressText) progressText.textContent = job.duprStageLabel || 'Running Gemini 3 AI DUPR rating...';
      if (progressFill) progressFill.style.width = `${Math.max(6, Math.min(99, Number(job.duprProgressPct) || 12))}%`;
      return;
    }

    if (status === 'failed') {
      if (inlineProgress) {
        inlineProgress.classList.remove('view-hidden');
        inlineProgress.classList.add('is-failed');
      }
      if (contentWrap) contentWrap.classList.add('view-hidden');
      if (retryBtn) {
        retryBtn.classList.remove('view-hidden');
        retryBtn.onclick = () => {
          if (typeof onRequestRerun === 'function') onRequestRerun(job);
        };
      }
      if (progressBadge) progressBadge.textContent = 'FAILED';
      if (progressText) progressText.textContent = job.duprError || 'AI DUPR rating failed.';
      if (progressFill) progressFill.style.width = '100%';
      return;
    }

    // Completed
    if (inlineProgress) inlineProgress.classList.add('view-hidden');
    if (contentWrap) contentWrap.classList.remove('view-hidden');

    const report = job.duprReport;
    if (!report || !Array.isArray(report.players) || report.players.length === 0) {
      if (contentWrap) contentWrap.classList.add('view-hidden');
      return;
    }

    if (dlReportLink) {
      const reportUrl = job.urls?.duprReport;
      if (reportUrl) {
        dlReportLink.href = `${reportUrl}?download=1`;
        dlReportLink.classList.remove('view-hidden');
      } else {
        dlReportLink.classList.add('view-hidden');
      }
    }

    if (matchBar) {
      const mm = report.matchMeta || {};
      const parts = [];
      parts.push(`Mode: ${report.mode === 'all_four' ? 'All 4 Players' : 'Single Player'}`);
      if (mm.activeRalliesEvaluated != null) parts.push(`${mm.activeRalliesEvaluated} active rallies`);
      if (mm.teamAAvgDupr != null) parts.push(`Team A Avg: ${Number(mm.teamAAvgDupr).toFixed(2)}`);
      if (mm.teamBAvgDupr != null) parts.push(`Team B Avg: ${Number(mm.teamBAvgDupr).toFixed(2)}`);
      if (mm.matchCompetitiveness) parts.push(String(mm.matchCompetitiveness).replace(/_/g, ' '));
      matchBar.innerHTML = parts.map((p) => `<span class="meta-pill">${escapeHtml(p)}</span>`).join('');
    }

    const players = report.players;
    let activeIdx = players.findIndex((p) => p.playerId === report.primaryPlayerId);
    if (activeIdx < 0) activeIdx = 0;

    if (tabsRow) {
      tabsRow.innerHTML = '';
      if (players.length > 1) {
        tabsRow.classList.remove('view-hidden');
        players.forEach((p, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `dupr-player-tab ${idx === activeIdx ? 'active' : ''}`;
          const scoreTxt = p.status === 'rated' && p.estimatedDupr != null ? Number(p.estimatedDupr).toFixed(2) : 'N/A';
          btn.textContent = `${p.playerId} · Team ${p.team || '?'} · ${scoreTxt}`;
          btn.addEventListener('click', () => {
            tabsRow.querySelectorAll('.dupr-player-tab').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            renderDuprPlayerBody(p, report, { onSeekVideo });
          });
          tabsRow.appendChild(btn);
        });
      } else {
        tabsRow.classList.add('view-hidden');
      }
    }

    renderDuprPlayerBody(players[activeIdx], report, { onSeekVideo });
  }

  // --- On-Demand Modal for Already-Completed Jobs ---
  let modalOnSubmit = null;
  let modalScope = 'single_player';
  let modalTier = 'standard_flash';

  function bindDuprModal() {
    const modal = document.getElementById('dupr-rerun-modal');
    if (!modal) return;

    const closeBtn = document.getElementById('dupr-modal-close-btn');
    const cancelBtn = document.getElementById('dupr-modal-cancel-btn');
    const startBtn = document.getElementById('dupr-modal-start-btn');
    const scopeGroup = document.getElementById('dupr-modal-scope-selector');
    const tierGroup = document.getElementById('dupr-modal-tier-selector');

    if (closeBtn) closeBtn.addEventListener('click', closeDuprModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeDuprModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeDuprModal();
    });

    if (scopeGroup) {
      scopeGroup.addEventListener('click', (e) => {
        const card = e.target.closest('[data-modal-scope]');
        if (!card) return;
        modalScope = card.dataset.modalScope === 'all_four' ? 'all_four' : 'single_player';
        scopeGroup.querySelectorAll('[data-modal-scope]').forEach((b) => {
          b.classList.toggle('active', b === card);
        });
      });
    }

    if (tierGroup) {
      tierGroup.addEventListener('click', (e) => {
        const card = e.target.closest('[data-modal-tier]');
        if (!card) return;
        modalTier = card.dataset.modalTier === 'pro_precision' ? 'pro_precision' : 'standard_flash';
        tierGroup.querySelectorAll('[data-modal-tier]').forEach((b) => {
          b.classList.toggle('active', b === card);
        });
      });
    }

    if (startBtn) {
      startBtn.addEventListener('click', async () => {
        if (typeof modalOnSubmit !== 'function') return;
        const origHtml = startBtn.innerHTML;
        startBtn.disabled = true;
        startBtn.innerHTML = '<span class="material-symbols-outlined">sync</span><span>Starting...</span>';
        try {
          await modalOnSubmit({ mode: modalScope, qualityTier: modalTier });
          closeDuprModal();
        } finally {
          startBtn.disabled = false;
          startBtn.innerHTML = origHtml;
        }
      });
    }
  }

  function openDuprModal(job, onSubmit) {
    const modal = document.getElementById('dupr-rerun-modal');
    if (!modal || !job) return;
    modalOnSubmit = onSubmit;
    modalScope = job.duprConfig?.mode === 'all_four' ? 'all_four' : 'single_player';
    modalTier = job.duprConfig?.qualityTier === 'pro_precision' ? 'pro_precision' : 'standard_flash';

    const filenameEl = document.getElementById('dupr-modal-filename');
    if (filenameEl) filenameEl.textContent = job.filename || 'Match Video';

    modal.querySelectorAll('[data-modal-scope]').forEach((b) => {
      b.classList.toggle('active', b.dataset.modalScope === modalScope);
    });
    modal.querySelectorAll('[data-modal-tier]').forEach((b) => {
      b.classList.toggle('active', b.dataset.modalTier === modalTier);
    });

    modal.classList.remove('view-hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeDuprModal() {
    const modal = document.getElementById('dupr-rerun-modal');
    if (!modal) return;
    modal.classList.add('view-hidden');
    document.body.style.overflow = '';
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindTaggingControls();
    bindDuprModal();
  });

  window.AnalyticsDupr = {
    initTaggingVideo,
    destroyTaggingVideo,
    setTagScope,
    captureAnchors,
    renderDuprReport,
    openDuprModal,
    closeDuprModal
  };
})();
