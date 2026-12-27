(() => {
  'use strict';

  const MAX_RAW_FILE_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB raw input
  const AUTO_DOWNSIZE_BYTES = 80 * 1024 * 1024; // Auto-downsize when > 80 MB
  const DIRECT_UPLOAD_LIMIT_BYTES = 195 * 1024 * 1024;
  const CHUNK_UPLOAD_THRESHOLD_BYTES = 12 * 1024 * 1024; // Route > 12 MB uploads in retry-safe 12 MB chunks
  const MAX_DURATION_FULL_SEC = 900; // 15 minutes for Video Analytics
  const ALLOWED_EXTENSIONS = new Set(['.mp4', '.mov', '.webm']);
  const POLL_INTERVAL_MS = 1500;

  const DEFAULT_COURT_CORNERS = [
    [0.25, 0.35],
    [0.75, 0.35],
    [0.88, 0.85],
    [0.12, 0.85]
  ];

  const state = {
    analysisMode: 'full',
    selectedFile: null,
    selectedMeta: null,
    selectedDurationSec: 0,
    fileValid: false,
    preset: 'balanced',
    courtCalibration: 'manual',
    courtCorners: DEFAULT_COURT_CORNERS.map((pt) => [...pt]),
    courtConfirmed: false,
    courtDetecting: false,
    courtDetectRunId: 0,
    courtDetectSource: 'none',
    calibVideoUrl: null,
    calibVideoEl: null,
    calibFrameCanvas: null,
    calibNaturalW: 0,
    calibNaturalH: 0,
    calibLoadSeq: 0,
    calibOnFrameReady: null,
    calibDuration: 0,
    calibFrameCaptured: false,
    calibDragIdx: -1,
    calibActivePin: 0,
    calibNudgeLoupeUntil: 0,
    calibNudgeLoupeTimer: null,
    calibDecodeGuardTimer: null,
    previewNeedsServerFrame: false,
    previewUploadActive: false,
    previewSliceReady: false,
    activePreviewSliceXhr: null,
    serverPreviewFrames: [],
    serverPreviewActiveIdx: 0,
    pendingDeferredJobId: null,
    queueRefreshTimer: null,
    activeXhr: null,
    activeCompressionCancel: null,
    activeChunkUploadAbort: null,
    activeJobId: null,
    optimizingUsed: false,
    optimizingJobId: null,
    selectedResultJobId: null,
    selectedResultJob: null,
    activeVideoJob: null,
    activeVideoTab: 'composite',
    repinCorners: DEFAULT_COURT_CORNERS.map((pt) => [...pt]),
    repinImageEl: null,
    repinImageLoaded: false,
    repinDragIdx: -1,
    repinBusy: false,
    pollTimer: null,
    workerStatusTimer: null,
    executionMode: 'local',
    workerOnline: false,
    workerName: null,
    jobs: [],
    scoreboardRaw: null,
    scoreboardMode: 'rally_15_serve_to_win',
    scoreboardStartNear: 0,
    scoreboardStartFar: 0,
    scoreboardSwitchAt8: false,
    scoreboardOverrides: {},
    scoreboardNearName: 'Near Team',
    scoreboardFarName: 'Far Team'
  };

  // DOM References
  const el = {
    themeToggle: document.getElementById('theme-toggle'),
    themeIcon: document.getElementById('theme-icon'),
    queueStatusPill: document.getElementById('queue-status-pill'),
    queueStatusText: document.getElementById('queue-status-text'),

    alertBox: document.getElementById('analytics-alert'),
    alertIcon: document.getElementById('analytics-alert-icon'),
    alertTitle: document.getElementById('analytics-alert-title'),
    alertMessage: document.getElementById('analytics-alert-message'),
    alertClose: document.getElementById('analytics-alert-close'),

    uploadSection: document.getElementById('upload-config-section'),
    dropZone: document.getElementById('drop-zone'),
    fileInput: document.getElementById('video-file-input'),
    browseBtn: document.getElementById('browse-file-btn'),
    filePreviewCard: document.getElementById('file-preview-card'),
    previewFilename: document.getElementById('preview-filename'),
    previewValidationMsg: document.getElementById('preview-validation-msg'),
    previewSize: document.getElementById('preview-size'),
    previewResolution: document.getElementById('preview-resolution'),
    previewDuration: document.getElementById('preview-duration'),
    clearFileBtn: document.getElementById('clear-file-btn'),
    uploadLimitsPill: document.getElementById('upload-limits-pill'),
    presetSelector: document.getElementById('preset-selector'),
    analyzeBtn: document.getElementById('analyze-btn'),
    analyzeBtnLabel: document.getElementById('analyze-btn-label'),

    courtCalibCard: document.getElementById('court-calibration-card'),
    calibDetectBadge: document.getElementById('calib-detect-badge'),
    calibSubtitle: document.getElementById('calib-subtitle'),
    calibPortraitBadge: document.getElementById('calib-portrait-badge'),
    calibModeAuto: document.getElementById('calib-mode-auto'),
    calibModeManual: document.getElementById('calib-mode-manual'),
    calibManualWorkspace: document.getElementById('calib-manual-workspace'),
    calibFrameSlider: document.getElementById('calib-frame-slider'),
    calibFrameTime: document.getElementById('calib-frame-time'),
    calibRedetectBtn: document.getElementById('calib-redetect-btn'),
    calibResetBtn: document.getElementById('calib-reset-btn'),
    calibPresetSelect: document.getElementById('calib-preset-select'),
    calibSavePresetBtn: document.getElementById('calib-save-preset-btn'),
    calibDeletePresetBtn: document.getElementById('calib-delete-preset-btn'),
    calibConfirmBtn: document.getElementById('calib-confirm-btn'),
    calibConfirmLabel: document.getElementById('calib-confirm-label'),
    calibPreviewLoading: document.getElementById('calib-preview-loading'),
    calibPreviewLoadingTitle: document.getElementById('calib-preview-loading-title'),
    calibPreviewLoadingDetail: document.getElementById('calib-preview-loading-detail'),
    calibPreviewLoadingBar: document.getElementById('calib-preview-loading-bar'),
    calibPreviewLoadingPct: document.getElementById('calib-preview-loading-pct'),
    calibPreviewCancelBtn: document.getElementById('calib-preview-cancel-btn'),
    calibAnglePicker: document.getElementById('calib-angle-picker'),
    calibModalAnglePicker: document.getElementById('calib-modal-angle-picker'),
    calibStage: document.getElementById('calib-stage'),
    calibInlineWrap: document.getElementById('calib-inline-wrap'),
    calibExpandBtn: document.getElementById('calib-expand-btn'),
    calibStageExpandBtn: document.getElementById('calib-stage-expand-btn'),
    calibExpandDialog: document.getElementById('calib-expand-dialog'),
    calibModalStageHost: document.getElementById('calib-modal-stage-host'),
    calibModalDoneBtn: document.getElementById('calib-modal-done-btn'),
    calibModalCloseBtn: document.getElementById('calib-modal-close-btn'),
    calibModalFrameSlider: document.getElementById('calib-modal-frame-slider'),
    calibModalFrameTime: document.getElementById('calib-modal-frame-time'),
    calibModalRedetectBtn: document.getElementById('calib-modal-redetect-btn'),
    calibModalResetBtn: document.getElementById('calib-modal-reset-btn'),
    calibVideo: document.getElementById('court-calib-video'),
    courtCalibCanvas: document.getElementById('court-calib-canvas'),

    progressSection: document.getElementById('progress-section'),
    progressStatusBadge: document.getElementById('progress-status-badge'),
    progressPresetPill: document.getElementById('progress-preset-pill'),
    progressSavingsPill: document.getElementById('progress-savings-pill'),
    progressFilename: document.getElementById('progress-filename'),
    cancelJobBtn: document.getElementById('cancel-job-btn'),
    queueAnotherBtn: document.getElementById('queue-another-btn'),
    stageStepper: document.getElementById('stage-stepper'),
    stepOptimizing: document.getElementById('step-optimizing'),
    stepOptimizingLabel: document.getElementById('step-optimizing-label'),
    stepQueuedLabel: document.getElementById('step-queued-label'),
    stepAnalyzingLabel: document.getElementById('step-analyzing-label'),
    progressBarFill: document.getElementById('progress-bar-fill'),
    progressStageDetail: document.getElementById('progress-stage-detail'),
    progressEtaText: document.getElementById('progress-eta-text'),

    resultsSection: document.getElementById('results-section'),
    resultFilename: document.getElementById('result-filename'),
    metaPresetPill: document.getElementById('meta-preset-pill'),
    metaCourtPill: document.getElementById('meta-court-pill'),
    metaDurationPill: document.getElementById('meta-duration-pill'),
    metaProcPill: document.getElementById('meta-proc-pill'),
    metaAudioPill: document.getElementById('meta-audio-pill'),
    downloadVideoLink: document.getElementById('download-video-link'),
    downloadVideoLabel: document.getElementById('download-video-label'),
    downloadHighlightsLink: document.getElementById('download-highlights-link'),
    repinCourtBtn: document.getElementById('repin-court-btn'),
    analyzeAnotherBtn: document.getElementById('analyze-another-btn'),
    videoViewBar: document.getElementById('video-view-bar'),
    videoTabComposite: document.getElementById('video-tab-composite'),
    videoTabHighlights: document.getElementById('video-tab-highlights'),
    highlightsSavingsPill: document.getElementById('highlights-savings-pill'),
    resultQualityTip: document.getElementById('result-quality-tip'),
    resultQualityTipText: document.getElementById('result-quality-tip-text'),
    resultVideo: document.getElementById('result-video'),

    scoreboardCard: document.getElementById('scoreboard-card'),
    scoreboardMetaPill: document.getElementById('scoreboard-meta-pill'),
    scoreboardNearBox: document.getElementById('scoreboard-near-box'),
    scoreboardNearName: document.getElementById('scoreboard-near-name'),
    scoreboardNearScore: document.getElementById('scoreboard-near-score'),
    scoreboardNearBadge: document.getElementById('scoreboard-near-badge'),
    scoreboardFarBox: document.getElementById('scoreboard-far-box'),
    scoreboardFarName: document.getElementById('scoreboard-far-name'),
    scoreboardFarScore: document.getElementById('scoreboard-far-score'),
    scoreboardFarBadge: document.getElementById('scoreboard-far-badge'),
    scoreboardModeSelect: document.getElementById('scoreboard-mode-select'),
    scoreboardStartNear: document.getElementById('scoreboard-start-near'),
    scoreboardStartFar: document.getElementById('scoreboard-start-far'),
    scoreboardSwitch8: document.getElementById('scoreboard-switch-8'),
    scoreboardResetBtn: document.getElementById('scoreboard-reset-btn'),
    scoreboardCopyBtn: document.getElementById('scoreboard-copy-btn'),
    scoreboardCopyLabel: document.getElementById('scoreboard-copy-label'),
    scoreboardRalliesRow: document.getElementById('scoreboard-rallies-row'),

    timelineMomentsCard: document.getElementById('timeline-moments-card'),
    timelineSummaryPill: document.getElementById('timeline-summary-pill'),
    rallyChipsRow: document.getElementById('rally-chips-row'),
    bounceChipsRow: document.getElementById('bounce-chips-row'),

    kpiRalliesCount: document.getElementById('kpi-rallies-count'),
    kpiRalliesSub: document.getElementById('kpi-rallies-sub'),
    kpiAvgRally: document.getElementById('kpi-avg-rally'),
    kpiShortestRally: document.getElementById('kpi-shortest-rally'),
    kpiLongestRally: document.getElementById('kpi-longest-rally'),
    kpiRallyTempo: document.getElementById('kpi-rally-tempo'),
    kpiKitchenPresence: document.getElementById('kpi-kitchen-presence'),
    kpiKitchenSub: document.getElementById('kpi-kitchen-sub'),
    kpiDetectionLock: document.getElementById('kpi-detection-lock'),
    kpiDetectionSub: document.getElementById('kpi-detection-sub'),
    kpiBouncesCount: document.getElementById('kpi-bounces-count'),
    kpiBouncesSub: document.getElementById('kpi-bounces-sub'),
    kpiBallSpeed: document.getElementById('kpi-ball-speed'),
    kpiBallSpeedSub: document.getElementById('kpi-ball-speed-sub'),
    kpiDistanceCovered: document.getElementById('kpi-distance-covered'),
    kpiDistanceSub: document.getElementById('kpi-distance-sub'),
    kpiPlayerSpeed: document.getElementById('kpi-player-speed'),
    kpiPlayerSpeedSub: document.getElementById('kpi-player-speed-sub'),

    movementCard: document.getElementById('movement-card'),
    movementSummaryPill: document.getElementById('movement-summary-pill'),
    farDistance: document.getElementById('far-distance'),
    farAvgSpeed: document.getElementById('far-avg-speed'),
    farPeakSpeed: document.getElementById('far-peak-speed'),
    farKitchenPct: document.getElementById('far-kitchen-pct'),
    nearDistance: document.getElementById('near-distance'),
    nearAvgSpeed: document.getElementById('near-avg-speed'),
    nearPeakSpeed: document.getElementById('near-peak-speed'),
    nearKitchenPct: document.getElementById('near-kitchen-pct'),
    playerBreakdownWrap: document.getElementById('player-breakdown-wrap'),
    playerBreakdownList: document.getElementById('player-breakdown-list'),

    zoneTotalHits: document.getElementById('zone-total-hits'),
    zoneBarTop: document.getElementById('zone-bar-top'),
    zoneBarKitchen: document.getElementById('zone-bar-kitchen'),
    zoneBarBottom: document.getElementById('zone-bar-bottom'),
    zoneValTop: document.getElementById('zone-val-top'),
    zoneValKitchen: document.getElementById('zone-val-kitchen'),
    zoneValBottom: document.getElementById('zone-val-bottom'),

    imgPlayerHeatmap: document.getElementById('img-player-heatmap'),
    imgBallHeatmap: document.getElementById('img-ball-heatmap'),
    imgKitchenZones: document.getElementById('img-kitchen-zones'),
    imgBounceMap: document.getElementById('img-bounce-map'),
    imgPlayerScatter: document.getElementById('img-player-scatter'),
    dlPlayerHeatmap: document.getElementById('dl-player-heatmap'),
    dlBallHeatmap: document.getElementById('dl-ball-heatmap'),
    dlKitchenZones: document.getElementById('dl-kitchen-zones'),
    dlBounceMap: document.getElementById('dl-bounce-map'),
    dlPlayerScatter: document.getElementById('dl-player-scatter'),
    snapshotCardBounceMap: document.getElementById('snapshot-card-bounce-map'),
    snapshotCardPlayerScatter: document.getElementById('snapshot-card-player-scatter'),

    recentJobsList: document.getElementById('recent-jobs-list'),
    refreshJobsBtn: document.getElementById('refresh-jobs-btn'),

    lightboxModal: document.getElementById('lightbox-modal'),
    lightboxTitle: document.getElementById('lightbox-title'),
    lightboxImg: document.getElementById('lightbox-img'),
    lightboxDownload: document.getElementById('lightbox-download'),
    lightboxCloseBtn: document.getElementById('lightbox-close-btn'),

    repinModal: document.getElementById('repin-modal'),
    repinCalibCanvas: document.getElementById('repin-calib-canvas'),
    repinCloseBtn: document.getElementById('repin-close-btn'),
    repinResetBtn: document.getElementById('repin-reset-btn'),
    repinCancelBtn: document.getElementById('repin-cancel-btn'),
    repinApplyBtn: document.getElementById('repin-apply-btn')
  };

  // --- Utilities ---
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const total = Math.round(sec);
    const mins = Math.floor(total / 60);
    const rem = total % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  function formatTimestampTenths(sec) {
    if (!Number.isFinite(Number(sec)) || Number(sec) < 0) return '0:00.0';
    const val = Number(sec);
    const mins = Math.floor(val / 60);
    const rem = (val % 60).toFixed(1).padStart(4, '0');
    return `${mins}:${rem}`;
  }

  function formatZoneLabel(zone) {
    const map = {
      top_backcourt: 'Top Backcourt',
      bottom_backcourt: 'Bottom Backcourt',
      top_kitchen: 'Top Kitchen',
      bottom_kitchen: 'Bottom Kitchen',
      backcourt: 'Backcourt',
      kitchen: 'Kitchen',
      out: 'Out'
    };
    const key = String(zone || '').toLowerCase();
    if (map[key]) return map[key];
    return key ? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  }

  function formatSeconds(sec, decimals = 1) {
    if (!Number.isFinite(sec)) return '—';
    return `${Number(sec).toFixed(decimals)}s`;
  }

  function formatNum(val, decimals = 1) {
    if (!Number.isFinite(Number(val))) return '—';
    return Number(val).toFixed(decimals);
  }

  function formatTimestamp(isoOrMs) {
    if (!isoOrMs) return '';
    const d = new Date(isoOrMs);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function getFileExtension(name) {
    const idx = String(name || '').lastIndexOf('.');
    return idx >= 0 ? name.slice(idx).toLowerCase() : '';
  }

  // --- Theme Toggle ---
  function initTheme() {
    const currentTheme = localStorage.getItem('theme') || 'light';
    if (currentTheme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
      if (el.themeIcon) el.themeIcon.textContent = 'dark_mode';
    } else {
      document.documentElement.removeAttribute('data-theme');
      if (el.themeIcon) el.themeIcon.textContent = 'light_mode';
    }

    if (el.themeToggle) {
      el.themeToggle.addEventListener('click', () => {
        const isLight = document.documentElement.getAttribute('data-theme') === 'light';
        if (isLight) {
          document.documentElement.removeAttribute('data-theme');
          localStorage.setItem('theme', 'dark');
          if (el.themeIcon) {
            el.themeIcon.textContent = 'light_mode';
            el.themeIcon.style.transform = 'rotate(0deg)';
          }
        } else {
          document.documentElement.setAttribute('data-theme', 'light');
          localStorage.setItem('theme', 'light');
          if (el.themeIcon) {
            el.themeIcon.textContent = 'dark_mode';
            el.themeIcon.style.transform = 'rotate(180deg)';
          }
        }
      });
    }
  }

  // --- Alert Banner ---
  function showAlert(title, message, isWarning = false) {
    el.alertTitle.textContent = title || 'Error';
    el.alertMessage.textContent = message || '';
    el.alertBox.classList.toggle('is-warning', Boolean(isWarning));
    el.alertIcon.textContent = isWarning ? 'warning' : 'error';
    el.alertBox.classList.remove('view-hidden');
  }

  function hideAlert() {
    el.alertBox.classList.add('view-hidden');
  }

  // --- Interactive 4-Corner Court Calibration ---
  function destroyCalibVideo() {
    if (state.calibDecodeGuardTimer) {
      clearTimeout(state.calibDecodeGuardTimer);
      state.calibDecodeGuardTimer = null;
    }
    if (el.calibExpandDialog && el.calibExpandDialog.open) {
      try { el.calibExpandDialog.close(); } catch (_) {}
    }
    if (el.calibStage) {
      el.calibStage.style.aspectRatio = '';
      el.calibStage.style.width = '';
      el.calibStage.style.height = '';
    }
    state.calibLoadSeq += 1;
    state.calibOnFrameReady = null;
    state.calibNaturalW = 0;
    state.calibNaturalH = 0;
    if (state.calibVideoEl) {
      const vid = state.calibVideoEl;
      vid.onloadedmetadata = null;
      vid.onloadeddata = null;
      vid.oncanplay = null;
      vid.onseeked = null;
      vid.onerror = null;
      try { vid.pause(); } catch (_) {}
      vid.removeAttribute('src');
      vid.load();
      state.calibVideoEl = null;
    }
    if (state.calibVideoUrl) {
      URL.revokeObjectURL(state.calibVideoUrl);
      state.calibVideoUrl = null;
    }
    state.calibFrameCanvas = null;
    state.calibDuration = 0;
    state.calibFrameCaptured = false;
  }

  function solveHomography(srcPts, dstPts) {
    // 8x8 linear system solving canonical [x,y] -> canvas [u,v]
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const x = srcPts[i][0];
      const y = srcPts[i][1];
      const u = dstPts[i][0];
      const v = dstPts[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }

    const n = 8;
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      let maxVal = Math.abs(A[col][col]);
      for (let r = col + 1; r < n; r++) {
        const val = Math.abs(A[r][col]);
        if (val > maxVal) {
          maxVal = val;
          maxRow = r;
        }
      }
      if (maxVal < 1e-9) return null;
      if (maxRow !== col) {
        [A[col], A[maxRow]] = [A[maxRow], A[col]];
        [b[col], b[maxRow]] = [b[maxRow], b[col]];
      }
      const pivot = A[col][col];
      for (let j = col; j < n; j++) A[col][j] /= pivot;
      b[col] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = A[r][col];
        if (factor === 0) continue;
        for (let j = col; j < n; j++) A[r][j] -= factor * A[col][j];
        b[r] -= factor * b[col];
      }
    }

    return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
  }

  function projectCanonicalPt(H, cx, cy) {
    const denom = H[6] * cx + H[7] * cy + H[8];
    if (Math.abs(denom) < 1e-6) return null;
    return [
      (H[0] * cx + H[1] * cy + H[2]) / denom,
      (H[3] * cx + H[4] * cy + H[5]) / denom
    ];
  }

  function drawCourtCalibrationCanvas(canvas, imgSource, corners, dragIdx, loadingMsg, options = {}) {
    if (!canvas || !canvas.width || !canvas.height) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (options.transparentBg) {
      if (!options.videoReady) {
        ctx.fillStyle = 'rgba(11, 15, 20, 0.45)';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(loadingMsg || 'Loading video frame...', w / 2, h / 2);
      }
    } else if (imgSource) {
      ctx.drawImage(imgSource, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#111822';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(loadingMsg || 'Loading frame...', w / 2, h / 2);
    }

    const pxCorners = corners.map(([nx, ny]) => [nx * w, ny * h]);
    const H = solveHomography(
      [[0, 0], [400, 0], [400, 880], [0, 880]],
      pxCorners
    );

    if (H) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pxCorners[0][0], pxCorners[0][1]);
      for (let i = 1; i < 4; i++) ctx.lineTo(pxCorners[i][0], pxCorners[i][1]);
      ctx.closePath();
      ctx.fillStyle = 'rgba(50, 215, 75, 0.10)';
      ctx.fill();
      ctx.restore();

      const drawSeg = (x1, y1, x2, y2, color, lineW, dashed = false) => {
        const p1 = projectCanonicalPt(H, x1, y1);
        const p2 = projectCanonicalPt(H, x2, y2);
        if (!p1 || !p2) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineW;
        if (dashed) ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.stroke();
        ctx.restore();
      };

      const scaleLine = Math.max(2, Math.round(Math.min(w, h) * 0.0045));
      drawSeg(0, 0, 400, 0, '#4CE68A', scaleLine);
      drawSeg(400, 0, 400, 880, '#4CE68A', scaleLine);
      drawSeg(400, 880, 0, 880, '#4CE68A', scaleLine);
      drawSeg(0, 880, 0, 0, '#4CE68A', scaleLine);
      drawSeg(0, 300, 400, 300, '#FFFFFF', scaleLine);
      drawSeg(0, 580, 400, 580, '#FFFFFF', scaleLine);
      drawSeg(200, 0, 200, 300, '#FFFFFF', scaleLine);
      drawSeg(200, 580, 200, 880, '#FFFFFF', scaleLine);
      drawSeg(0, 440, 400, 440, '#FFD60A', scaleLine + 0.5, true);
    }

    const labels = ['1 TL', '2 TR', '3 BR', '4 BL'];
    const handleR = Math.max(10, Math.round(Math.min(w, h) * 0.022));
    const activePinIdx = typeof options.activePinIdx === 'number' ? options.activePinIdx : -1;
    pxCorners.forEach(([px, py], idx) => {
      const isDragging = dragIdx === idx;
      const isSelected = activePinIdx === idx && dragIdx < 0;
      ctx.save();
      if (isSelected) {
        ctx.beginPath();
        ctx.arc(px, py, handleR + 7, 0, Math.PI * 2);
        ctx.strokeStyle = '#FFD60A';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(px, py, handleR + (isDragging ? 5 : 2), 0, Math.PI * 2);
      ctx.fillStyle = isDragging ? 'rgba(255, 214, 10, 0.45)' : 'rgba(0, 0, 0, 0.55)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, handleR, 0, Math.PI * 2);
      ctx.fillStyle = isDragging ? '#FFD60A' : '#4CE68A';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      ctx.font = `800 ${Math.max(11, Math.round(handleR * 0.92))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0D1218';
      ctx.fillText(String(idx + 1), px, py + 0.5);

      const tag = labels[idx];
      ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(tag).width + 10;
      const tx = Math.max(tw / 2 + 4, Math.min(w - tw / 2 - 4, px));
      const ty = py < 32 ? py + handleR + 14 : py - handleR - 14;
      ctx.fillStyle = 'rgba(11, 15, 20, 0.85)';
      ctx.fillRect(tx - tw / 2, ty - 9, tw, 18);
      ctx.fillStyle = '#F2F2F7';
      ctx.fillText(tag, tx, ty + 0.5);
      ctx.restore();
    });

    const loupeTargetIdx = dragIdx >= 0
      ? dragIdx
      : (typeof options.loupePinIdx === 'number' && options.loupePinIdx >= 0 ? options.loupePinIdx : -1);
    if (loupeTargetIdx >= 0 && loupeTargetIdx < corners.length) {
      const [nx, ny] = corners[loupeTargetIdx];
      const [px] = pxCorners[loupeTargetIdx];
      const loupeR = Math.max(84, Math.min(156, Math.round(Math.min(w, h) * 0.28)));
      const lx = px > w * 0.5 ? loupeR + 14 : w - loupeR - 14;
      const ly = Math.min(Math.max(loupeR + 14, h * 0.34), Math.max(loupeR + 14, h - loupeR - 30));
      const srcMedia = options.loupeVideoEl && options.loupeVideoEl.readyState >= 2
        ? options.loupeVideoEl
        : imgSource;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.fillStyle = '#0b0f14';
      ctx.fill();
      ctx.clip();

      if (srcMedia) {
        const srcW = srcMedia.videoWidth || srcMedia.naturalWidth || w;
        const srcH = srcMedia.videoHeight || srcMedia.naturalHeight || h;
        const zoom = 3.2;
        const halfSw = (loupeR / zoom) * (srcW / w);
        const halfSh = (loupeR / zoom) * (srcH / h);
        const cxSrc = nx * srcW;
        const cySrc = ny * srcH;
        const sx0 = cxSrc - halfSw;
        const sy0 = cySrc - halfSh;
        const csx0 = Math.max(0, sx0);
        const csy0 = Math.max(0, sy0);
        const csx1 = Math.min(srcW, cxSrc + halfSw);
        const csy1 = Math.min(srcH, cySrc + halfSh);
        if (csx1 > csx0 && csy1 > csy0) {
          const dx = (lx - loupeR) + ((csx0 - sx0) / (2 * halfSw)) * (2 * loupeR);
          const dy = (ly - loupeR) + ((csy0 - sy0) / (2 * halfSh)) * (2 * loupeR);
          const dw = ((csx1 - csx0) / (2 * halfSw)) * (2 * loupeR);
          const dh = ((csy1 - csy0) / (2 * halfSh)) * (2 * loupeR);
          try {
            ctx.drawImage(srcMedia, csx0, csy0, csx1 - csx0, csy1 - csy0, dx, dy, dw, dh);
          } catch (_) {}
        }
      }

      // Double-contrast crosshair (dark halo + bright yellow line + center ring)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(lx - loupeR, ly);
      ctx.lineTo(lx + loupeR, ly);
      ctx.moveTo(lx, ly - loupeR);
      ctx.lineTo(lx, ly + loupeR);
      ctx.stroke();

      ctx.strokeStyle = '#FFD60A';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(lx - loupeR, ly);
      ctx.lineTo(lx + loupeR, ly);
      ctx.moveTo(lx, ly - loupeR);
      ctx.lineTo(lx, ly + loupeR);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.strokeStyle = '#FFD60A';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, loupeR, 0, Math.PI * 2);
      ctx.strokeStyle = '#FFD60A';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      const badgeText = `${labels[loupeTargetIdx]} · 3.2x`;
      ctx.font = '800 14px "Plus Jakarta Sans", sans-serif';
      const btw = ctx.measureText(badgeText).width + 16;
      const badgeY = Math.min(h - 24, ly + loupeR + 6);
      ctx.fillStyle = 'rgba(11, 15, 20, 0.92)';
      ctx.fillRect(lx - btw / 2, badgeY, btw, 22);
      ctx.fillStyle = '#FFD60A';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, lx, badgeY + 11.5);
      ctx.restore();
    }
  }

  function bindCornerPinCanvas(canvas, getCorners, setCorner, getDragIdx, setDragIdx, onRedraw, onCommit = null, onSelectPin = null) {
    if (!canvas) return;
    let grabOffsetX = 0;
    let grabOffsetY = 0;

    const toCanvasNorm = (evt, offsetX = 0, offsetY = 0) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return [0.5, 0.5];
      const nx = Math.max(0.01, Math.min(0.99, (evt.clientX - rect.left + offsetX) / rect.width));
      const ny = Math.max(0.01, Math.min(0.99, (evt.clientY - rect.top + offsetY) / rect.height));
      return [nx, ny];
    };

    canvas.addEventListener('pointerdown', (evt) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const cx = evt.clientX - rect.left;
      const cy = evt.clientY - rect.top;

      let bestIdx = -1;
      let bestDist = evt.pointerType === 'touch' ? 48 : 34;
      getCorners().forEach(([nx, ny], idx) => {
        const px = nx * rect.width;
        const py = ny * rect.height;
        const d = Math.hypot(cx - px, cy - py);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });

      if (bestIdx >= 0) {
        const [pinNx, pinNy] = getCorners()[bestIdx];
        grabOffsetX = (pinNx * rect.width) - cx;
        grabOffsetY = (pinNy * rect.height) - cy;
        setDragIdx(bestIdx);
        if (typeof onSelectPin === 'function') onSelectPin(bestIdx);
        canvas.classList.add('is-dragging');
        try { canvas.setPointerCapture(evt.pointerId); } catch (_) {}
        onRedraw();
      }
    });

    canvas.addEventListener('pointermove', (evt) => {
      const dragIdx = getDragIdx();
      if (dragIdx < 0) return;
      setCorner(dragIdx, toCanvasNorm(evt, grabOffsetX, grabOffsetY));
      onRedraw();
    });

    const endDrag = (evt) => {
      if (getDragIdx() < 0) return;
      setDragIdx(-1);
      grabOffsetX = 0;
      grabOffsetY = 0;
      canvas.classList.remove('is-dragging');
      try { canvas.releasePointerCapture(evt.pointerId); } catch (_) {}
      if (typeof onCommit === 'function') onCommit();
      onRedraw();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  function updateCalibrationConfirmUi() {
    if (el.calibConfirmBtn) {
      el.calibConfirmBtn.classList.toggle('is-locked', Boolean(state.courtConfirmed));
      el.calibConfirmBtn.disabled = Boolean(state.courtDetecting);
    }
    if (el.calibConfirmLabel) {
      if (state.courtConfirmed) {
        el.calibConfirmLabel.textContent = state.courtDetectSource === 'adjusted'
          ? 'Court Locked (Adjusted) ✓'
          : 'Court Locked ✓';
      } else {
        el.calibConfirmLabel.textContent = 'Looks Good · Lock Court';
      }
    }
  }

  function setCalibBadge(tone, text) {
    if (!el.calibDetectBadge) return;
    el.calibDetectBadge.className = 'calib-status-pill';
    if (!text) {
      el.calibDetectBadge.classList.add('view-hidden');
      return;
    }
    if (tone) el.calibDetectBadge.classList.add(`is-${tone}`);
    el.calibDetectBadge.textContent = text;
  }

  function updateAnalyzeButtonState() {
    const uploadBusy = Boolean(
      state.activeXhr || state.activeCompressionCancel || state.activeChunkUploadAbort
    );
    const hasActiveJob = Boolean(state.activeJobId);
    const hasDeferredReady = Boolean(state.pendingDeferredJobId);
    const previewBusy = Boolean(state.previewUploadActive);
    const needsServerExtract = Boolean(
      state.previewNeedsServerFrame && !hasDeferredReady && state.courtCalibration === 'manual'
    );
    const needsCornerConfirm =
      (hasDeferredReady || state.previewSliceReady || (
        state.selectedFile &&
        state.fileValid &&
        state.selectedMeta &&
        state.selectedMeta.readable &&
        state.selectedMeta.videoReadable !== false &&
        state.selectedMeta.width > 0 &&
        state.selectedMeta.height > 0
      )) &&
      !needsServerExtract &&
      state.courtCalibration === 'manual' &&
      !state.courtConfirmed;

    const canSubmit = hasDeferredReady || (state.selectedFile && state.fileValid);
    if (el.analyzeBtn) {
      el.analyzeBtn.disabled = Boolean(!canSubmit || uploadBusy || previewBusy || needsCornerConfirm);
    }
    if (el.analyzeBtnLabel) {
      if (previewBusy) {
        el.analyzeBtnLabel.textContent = 'Preparing Court Preview...';
      } else if (needsCornerConfirm) {
        el.analyzeBtnLabel.textContent = 'Confirm Court Corners Above First';
      } else if (hasDeferredReady) {
        el.analyzeBtnLabel.textContent = 'Start Analysis (Video Uploaded ✓)';
      } else if (needsServerExtract) {
        el.analyzeBtnLabel.textContent = 'Retry Court Preview Upload';
      } else if (hasActiveJob && state.selectedFile && state.fileValid) {
        el.analyzeBtnLabel.textContent = 'Add to Analysis Queue';
      } else {
        el.analyzeBtnLabel.textContent = 'Analyze Pickleball Video';
      }
    }
    const step3Hint = document.getElementById('analyze-step3-hint');
    if (step3Hint) {
      if (previewBusy) {
        step3Hint.textContent = 'Uploading video & extracting court preview angle in Step 2...';
      } else if (!canSubmit) {
        step3Hint.textContent = 'Select a video in Step 1 to begin.';
      } else if (needsCornerConfirm) {
        step3Hint.textContent = 'Confirm or adjust court corners in Step 2 above first.';
      } else if (uploadBusy) {
        step3Hint.textContent = 'Upload in progress...';
      } else if (hasDeferredReady) {
        step3Hint.textContent = 'Video uploaded and preview angle ready — tap to start analysis.';
      } else if (needsServerExtract) {
        step3Hint.textContent = 'Preview upload was interrupted — click to retry extracting a court preview angle.';
      } else if (hasActiveJob) {
        step3Hint.textContent = 'Ready — will automatically join the analysis queue.';
      } else {
        step3Hint.textContent = 'All set — tap to start analysis.';
      }
    }
    updateCalibrationConfirmUi();
  }

  function captureVideoSnapshot(vid) {
    if (!vid || vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return null;
    const maxDim = 1440;
    const scale = Math.min(1, maxDim / Math.max(vid.videoWidth, vid.videoHeight));
    const sw = Math.max(2, Math.round(vid.videoWidth * scale));
    const sh = Math.max(2, Math.round(vid.videoHeight * scale));
    const snap = state.calibFrameCanvas || document.createElement('canvas');
    if (snap.width !== sw) snap.width = sw;
    if (snap.height !== sh) snap.height = sh;
    const sctx = snap.getContext('2d', { willReadFrequently: true });
    if (!sctx) return null;
    try {
      sctx.drawImage(vid, 0, 0, sw, sh);
      const data = sctx.getImageData(0, 0, sw, sh).data;
      let maxRgb = 0;
      const stepX = Math.max(1, Math.floor(sw / 12));
      const stepY = Math.max(1, Math.floor(sh / 12));
      for (let y = Math.floor(stepY / 2); y < sh; y += stepY) {
        for (let x = Math.floor(stepX / 2); x < sw; x += stepX) {
          const i = (y * sw + x) * 4;
          const lum = Math.max(data[i], data[i + 1], data[i + 2]);
          if (lum > maxRgb) maxRgb = lum;
        }
      }
      if (maxRgb <= 4) return null;
      state.calibFrameCanvas = snap;
      return snap;
    } catch (_) {
      return null;
    }
  }

  async function waitAndCaptureSnapshot(vid, loadSeq, maxAttempts = 4) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return null;
      const snap = captureVideoSnapshot(vid);
      if (snap) return snap;
      await new Promise((resolve) => {
        if (typeof vid.requestVideoFrameCallback === 'function') {
          const timer = setTimeout(resolve, 140);
          try {
            vid.requestVideoFrameCallback(() => {
              clearTimeout(timer);
              resolve();
            });
          } catch (_) {
            clearTimeout(timer);
            setTimeout(resolve, 120);
          }
        } else {
          requestAnimationFrame(() => setTimeout(resolve, 120));
        }
      });
    }
    return captureVideoSnapshot(vid);
  }

  async function runBrowserCourtAutoDetect() {
    const vid = state.calibVideoEl;
    const hasVideo = Boolean(vid && vid.readyState >= 2);
    const hasCanvasSnap = Boolean(state.calibFrameCanvas);
    if (!state.calibFrameCaptured || (!hasVideo && !hasCanvasSnap)) return;
    if (!window.AnalyticsCourtDetect) {
      setCalibBadge('manual', 'Manual Pin');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Drag the 4 pins onto your court corners, then click "Looks Good · Lock Court".';
      }
      return;
    }

    const loadSeq = state.calibLoadSeq;
    const runId = ++state.courtDetectRunId;
    state.courtDetecting = true;
    state.courtConfirmed = false;
    state.courtDetectSource = 'detecting';
    setCalibBadge('detecting', 'Detecting court...');
    if (el.calibSubtitle) {
      el.calibSubtitle.textContent = 'Running browser AI court detector (~1–2s first load)...';
    }
    if (el.calibRedetectBtn) el.calibRedetectBtn.disabled = true;
    updateAnalyzeButtonState();

    try {
      const source = hasVideo ? ((await waitAndCaptureSnapshot(vid, loadSeq)) || vid) : state.calibFrameCanvas;
      if (state.calibLoadSeq !== loadSeq || state.courtDetectRunId !== runId) return;
      const res = await window.AnalyticsCourtDetect.detectCourtFromSource(source);
      if (state.calibLoadSeq !== loadSeq || state.courtDetectRunId !== runId) return;
      state.courtDetecting = false;
      if (el.calibRedetectBtn) el.calibRedetectBtn.disabled = false;

      if (res && res.detected && Array.isArray(res.corners) && res.corners.length === 4) {
        state.courtCorners = res.corners.map((pt) => [...pt]);
        state.courtDetectSource = 'auto_preview';
        const pct = Math.round((res.confidence || 0) * 100);
        setCalibBadge('detected', `Auto-detected (${pct}%) · Review`);
        if (el.calibSubtitle) {
          el.calibSubtitle.textContent = 'Auto-detected lines shown below. Drag any corner pin to fine-tune, or click "Looks Good · Lock Court".';
        }
        drawCalibrationOverlay();
      } else {
        state.courtDetectSource = 'fallback';
        setCalibBadge('manual', 'Adjust Manually');
        if (el.calibSubtitle) {
          el.calibSubtitle.textContent = (res && res.reason) || 'Could not auto-detect lines cleanly on this frame. Drag pins onto corners, then lock.';
        }
      }
    } catch (err) {
      if (state.courtDetectRunId !== runId) return;
      state.courtDetecting = false;
      if (el.calibRedetectBtn) el.calibRedetectBtn.disabled = false;
      state.courtDetectSource = 'fallback';
      setCalibBadge('manual', 'Manual Pin Ready');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Drag the 4 pins onto your court corners, then click "Looks Good · Lock Court".';
      }
      console.warn('Browser court auto-detect fallback:', err && err.message);
    } finally {
      if (state.courtDetectRunId === runId) {
        state.courtDetecting = false;
        if (el.calibRedetectBtn) el.calibRedetectBtn.disabled = false;
        updateAnalyzeButtonState();
      }
    }
  }

  function drawCalibrationOverlay() {
    const vidReady = Boolean(state.calibVideoEl && state.calibFrameCaptured && state.calibVideoEl.readyState >= 2);
    const modalOpen = Boolean(el.calibExpandDialog && el.calibExpandDialog.open);
    const nudgeLoupeIdx = (modalOpen && Date.now() < state.calibNudgeLoupeUntil) ? state.calibActivePin : -1;
    const snap = state.calibFrameCanvas || null;
    drawCourtCalibrationCanvas(
      el.courtCalibCanvas,
      snap,
      state.courtCorners,
      state.calibDragIdx,
      'Loading video frame...',
      {
        transparentBg: !snap,
        videoReady: Boolean(snap) || vidReady,
        loupeVideoEl: snap || state.calibVideoEl,
        activePinIdx: modalOpen ? state.calibActivePin : -1,
        loupePinIdx: nudgeLoupeIdx,
      }
    );
  }

  function drawRepinOverlay() {
    drawCourtCalibrationCanvas(
      el.repinCalibCanvas,
      state.repinImageLoaded ? state.repinImageEl : null,
      state.repinCorners,
      state.repinDragIdx,
      'Loading court snapshot...'
    );
  }

  function seekCalibrationFrame(pctValue, explicitTimeSec = null) {
    const v = state.calibVideoEl;
    if (!v || !state.calibDuration) return;
    const target = Number.isFinite(explicitTimeSec)
      ? Math.max(0, Math.min(state.calibDuration * 0.9, Number(explicitTimeSec)))
      : state.calibDuration * Math.max(0, Math.min(0.9, Number(pctValue) / 100));
    const formatted = formatDuration(target);
    if (el.calibFrameTime) el.calibFrameTime.textContent = formatted;
    if (el.calibModalFrameTime) el.calibModalFrameTime.textContent = formatted;
    if (Math.abs((v.currentTime || 0) - target) < 0.01 && v.readyState >= 2) {
      state.calibFrameCaptured = true;
      drawCalibrationOverlay();
      if (typeof state.calibOnFrameReady === 'function') state.calibOnFrameReady();
      return;
    }
    try {
      v.currentTime = target;
    } catch (_) {}
  }

  function initCalibrationVideo(file, meta) {
    destroyCalibVideo();
    if (!el.courtCalibCard) return;

    const loadSeq = state.calibLoadSeq;
    state.courtDetectRunId += 1;
    state.courtDetecting = false;
    state.courtConfirmed = false;
    state.courtDetectSource = 'none';
    state.courtCorners = DEFAULT_COURT_CORNERS.map((pt) => [...pt]);

    const canPreviewVideo = Boolean(
      meta && meta.readable && meta.videoReadable !== false && meta.width > 0 && meta.height > 0
    );
    if (!canPreviewVideo) {
      state.previewNeedsServerFrame = true;
      state.previewSliceReady = false;
      state.courtDetecting = false;
      el.courtCalibCard.classList.remove('view-hidden');
      setCalibrationMode('manual');
      requestInstantPreviewSlice(file);
      return;
    }

    state.previewNeedsServerFrame = false;
    state.previewSliceReady = false;
    state.serverPreviewFrames = [];
    state.serverPreviewActiveIdx = 0;
    renderServerAnglePickers();
    setCalibPreviewLoading(false);
    if (el.calibInlineWrap) el.calibInlineWrap.classList.remove('view-hidden');
    setInlineScrubberVisible(true);

    el.courtCalibCard.classList.remove('view-hidden');
    const isPortraitOrAngled = meta.width && meta.height && (meta.height >= meta.width || (meta.width / meta.height) < 1.25);
    if (el.calibPortraitBadge) {
      el.calibPortraitBadge.classList.toggle('view-hidden', !isPortraitOrAngled);
    }

    const initW = meta.width || 640;
    const initH = meta.height || 360;
    state.calibNaturalW = initW;
    state.calibNaturalH = initH;
    if (el.calibStage && initW > 0 && initH > 0) {
      el.calibStage.style.aspectRatio = `${initW} / ${initH}`;
    }
    const initScale = Math.min(1, 1440 / Math.max(initW, initH));
    el.courtCalibCanvas.width = Math.max(2, Math.round(initW * initScale));
    el.courtCalibCanvas.height = Math.max(2, Math.round(initH * initScale));

    setCalibrationMode('manual');
    fitCalibStageSize();
    updateAnalyzeButtonState();

    const objUrl = URL.createObjectURL(file);
    state.calibVideoUrl = objUrl;
    const vid = el.calibVideo || document.createElement('video');
    vid.muted = true;
    vid.defaultMuted = true;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.setAttribute('muted', '');
    vid.setAttribute('playsinline', '');
    vid.setAttribute('webkit-playsinline', '');
    state.calibVideoEl = vid;

    let metaHandled = false;
    let autoDetectTriggered = false;

    const fallbackToDynamicAuto = (badgeText, messageText) => {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
      if (state.calibDecodeGuardTimer) {
        clearTimeout(state.calibDecodeGuardTimer);
        state.calibDecodeGuardTimer = null;
      }
      state.previewNeedsServerFrame = true;
      state.previewSliceReady = false;
      state.courtDetecting = false;
      setCalibrationMode('manual');
      requestInstantPreviewSlice(file);
    };

    let isProbingBlackFrame = false;

    const waitForSeek = (targetSec, timeoutMs = 1500) => new Promise((resolve) => {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) {
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(tId);
        vid.removeEventListener('seeked', finish);
        resolve();
      };
      const tId = setTimeout(finish, timeoutMs);
      vid.addEventListener('seeked', finish, { once: true });
      try {
        vid.currentTime = targetSec;
      } catch (_) {
        finish();
      }
    });

    const verifyPreviewPixelsAndAutoDetect = async () => {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
      isProbingBlackFrame = true;
      try {
        let snap = await waitAndCaptureSnapshot(vid, loadSeq, 4);
        if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;

        const dur = state.calibDuration || (Number.isFinite(vid.duration) ? vid.duration : 0);
        if (!snap && dur > 1.5) {
          const candidates = [Math.min(3.0, dur * 0.15), Math.min(10.0, dur * 0.35)];
          for (const tProbe of candidates) {
            if (Math.abs((vid.currentTime || 0) - tProbe) < 0.3) continue;
            await waitForSeek(tProbe, 1500);
            if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
            snap = await waitAndCaptureSnapshot(vid, loadSeq, 3);
            if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
            if (snap) {
              const pct = Math.min(90, Math.max(0, Math.round(((tProbe / dur) * 100) * 2) / 2));
              if (el.calibFrameSlider) el.calibFrameSlider.value = String(pct);
              if (el.calibModalFrameSlider) el.calibModalFrameSlider.value = String(pct);
              const fmt = formatDuration(tProbe);
              if (el.calibFrameTime) el.calibFrameTime.textContent = fmt;
              if (el.calibModalFrameTime) el.calibModalFrameTime.textContent = fmt;
              break;
            }
          }
        }

        if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
        if (!snap) {
          fallbackToDynamicAuto(
            'Black Preview · Dynamic Auto',
            'Your browser decoded a black preview frame (common with iPhone/Android 10-bit HDR or HEVC videos on Windows). Switched to Dynamic Auto — your GPU worker decodes it fully, and you can use Re-pin Court after analysis if needed.'
          );
          return;
        }

        state.calibFrameCanvas = snap;
        state.calibFrameCaptured = true;
        drawCalibrationOverlay();
        if (state.courtCalibration === 'manual') {
          runBrowserCourtAutoDetect();
        }
      } finally {
        isProbingBlackFrame = false;
      }
    };

    const handleFrameReady = () => {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
      if (vid.readyState < 2 || !vid.videoWidth) return;
      if (isProbingBlackFrame) return;
      if (state.calibDecodeGuardTimer) {
        clearTimeout(state.calibDecodeGuardTimer);
        state.calibDecodeGuardTimer = null;
      }
      state.calibFrameCaptured = true;
      if (!autoDetectTriggered && state.courtCalibration === 'manual') {
        autoDetectTriggered = true;
        verifyPreviewPixelsAndAutoDetect();
        return;
      }
      const freshSnap = captureVideoSnapshot(vid);
      if (freshSnap) state.calibFrameCanvas = freshSnap;
      drawCalibrationOverlay();
    };
    state.calibOnFrameReady = handleFrameReady;

    const handleMetaReady = () => {
      if (state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid || metaHandled) return;
      if (!vid.videoWidth && !vid.duration && vid.readyState < 1) return;
      metaHandled = true;
      state.calibDuration = Number.isFinite(vid.duration) ? vid.duration : 0;
      const vw = vid.videoWidth || meta.width || 640;
      const vh = vid.videoHeight || meta.height || 360;
      state.calibNaturalW = vw;
      state.calibNaturalH = vh;
      if (el.calibStage && vw > 0 && vh > 0) {
        el.calibStage.style.aspectRatio = `${vw} / ${vh}`;
      }
      const maxDim = 1440;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      el.courtCalibCanvas.width = Math.max(2, Math.round(vw * scale));
      el.courtCalibCanvas.height = Math.max(2, Math.round(vh * scale));
      fitCalibStageSize();

      const defaultSec = state.calibDuration > 0.4
        ? Math.min(0.25, state.calibDuration * 0.02)
        : 0;
      const defaultPct = state.calibDuration > 0
        ? Math.min(90, Math.max(0, Math.round(((defaultSec / state.calibDuration) * 100) * 2) / 2))
        : 0;
      if (el.calibFrameSlider) el.calibFrameSlider.value = String(defaultPct);
      if (el.calibModalFrameSlider) el.calibModalFrameSlider.value = String(defaultPct);

      // Prime iOS Safari / Mobile WebKit video frame decoding
      let primeDone = false;
      const finishPrime = () => {
        if (primeDone || state.calibLoadSeq !== loadSeq || state.calibVideoEl !== vid) return;
        primeDone = true;
        try { vid.pause(); } catch (_) {}
        seekCalibrationFrame(defaultPct, defaultSec);
      };
      const fallbackTimer = setTimeout(finishPrime, 450);
      try {
        const playPromise = vid.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(() => {
            clearTimeout(fallbackTimer);
            finishPrime();
          }).catch(() => {
            clearTimeout(fallbackTimer);
            finishPrime();
          });
        } else {
          clearTimeout(fallbackTimer);
          finishPrime();
        }
      } catch (_) {
        clearTimeout(fallbackTimer);
        finishPrime();
      }
    };

    vid.onloadedmetadata = handleMetaReady;
    vid.onloadeddata = () => {
      handleMetaReady();
      handleFrameReady();
    };
    vid.oncanplay = handleFrameReady;
    vid.onseeked = handleFrameReady;
    vid.onerror = () => {
      fallbackToDynamicAuto(
        'Preview Unavailable · Dynamic Auto',
        'Browser cannot preview this video codec (likely iPhone/Android HEVC H.265), but your GPU worker decodes it fully. Switched to Dynamic Auto — you can start analysis now and use Re-pin Court afterward if needed.'
      );
    };

    state.calibDecodeGuardTimer = setTimeout(() => {
      state.calibDecodeGuardTimer = null;
      if (state.calibLoadSeq === loadSeq && state.calibVideoEl === vid && (!vid.videoWidth || vid.readyState < 2)) {
        fallbackToDynamicAuto(
          'Preview Unavailable · Dynamic Auto',
          'Browser could not decode a video preview frame in time (common with HEVC/4K phone videos). Switched to Dynamic Auto — your GPU worker decodes it fully, and you can use Re-pin Court afterward if needed.'
        );
      }
    }, 3500);

    vid.src = objUrl;
    vid.load();
  }

  function setCalibrationMode(mode) {
    state.courtCalibration = mode === 'manual' ? 'manual' : 'auto';
    const isManual = state.courtCalibration === 'manual';
    if (el.calibModeAuto) {
      el.calibModeAuto.classList.toggle('active', !isManual);
      el.calibModeAuto.setAttribute('aria-pressed', !isManual ? 'true' : 'false');
    }
    if (el.calibModeManual) {
      el.calibModeManual.classList.toggle('active', isManual);
      el.calibModeManual.setAttribute('aria-pressed', isManual ? 'true' : 'false');
    }
    if (el.calibManualWorkspace) {
      el.calibManualWorkspace.classList.toggle('view-hidden', !isManual);
    }
    if (!isManual) {
      setCalibBadge('', '');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Dynamic Auto tracks moving cameras frame-by-frame during analysis.';
      }
    } else if (el.calibSubtitle && !state.courtDetecting && !state.courtConfirmed && state.courtDetectSource === 'none') {
      el.calibSubtitle.textContent = 'Auto-detecting the 4 court corners in your browser. Verify or drag the pins, then lock before processing.';
    }
    if (isManual) {
      fitCalibStageSize();
      drawCalibrationOverlay();
    }
    updateAnalyzeButtonState();
  }

  function moveStageTo(container) {
    if (!container || !el.calibStage || el.calibStage.parentNode === container) return;
    if (typeof container.moveBefore === 'function') {
      try {
        container.moveBefore(el.calibStage, null);
        return;
      } catch (_) {}
    }
    container.appendChild(el.calibStage);
  }

  function setActiveCalibPin(idx) {
    const clamped = Math.max(0, Math.min(3, Number(idx) || 0));
    state.calibActivePin = clamped;
    document.querySelectorAll('.calib-pin-select-btn').forEach((btn) => {
      const active = Number(btn.getAttribute('data-pin-idx')) === clamped;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (el.calibExpandDialog && el.calibExpandDialog.open) {
      drawCalibrationOverlay();
    }
  }

  function resetCourtPinsToDefault() {
    state.courtCorners = DEFAULT_COURT_CORNERS.map((pt) => [...pt]);
    state.courtConfirmed = false;
    state.courtDetectSource = 'reset';
    setCalibBadge('manual', 'Reset · Verify Pins');
    drawCalibrationOverlay();
    updateAnalyzeButtonState();
  }

  function lockAdjustedCourtCorners(confirmAutoIfUnadjusted = false) {
    state.courtConfirmed = true;
    if (confirmAutoIfUnadjusted) {
      if (state.courtDetectSource !== 'adjusted') {
        state.courtDetectSource = state.courtDetectSource === 'auto_preview' ? 'auto_confirmed' : 'manual_confirmed';
      }
      setCalibBadge('locked', 'Court Locked ✓');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Court corners locked. Ready to analyze pickleball video.';
      }
    } else {
      state.courtDetectSource = 'adjusted';
      setCalibBadge('locked', 'Adjusted & Locked ✓');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Custom corner adjustment locked. Ready to analyze pickleball video.';
      }
    }
    updateAnalyzeButtonState();
  }

  function setInlineScrubberVisible(visible) {
    const label = el.calibFrameSlider && el.calibFrameSlider.closest('.calib-scrubber-label');
    if (label) label.classList.toggle('view-hidden', !visible);
    const hint = el.courtCalibCard && el.courtCalibCard.querySelector('.calib-hint');
    if (hint) {
      hint.textContent = visible
        ? "Scrub to a clear frame or drag the 4 pins onto your court's outer corners."
        : "Switch preview angle if needed, drag the 4 pins onto your court's outer corners, then click Looks Good · Lock Court.";
    }
  }

  function setCalibPreviewLoading(visible, opts = {}) {
    if (!el.calibPreviewLoading) return;
    el.calibPreviewLoading.classList.toggle('view-hidden', !visible);
    const toolbar = el.courtCalibCard && el.courtCalibCard.querySelector('.calib-toolbar');
    const legend = el.courtCalibCard && el.courtCalibCard.querySelector('.calib-legend-row');
    if (visible) {
      if (el.calibInlineWrap) el.calibInlineWrap.classList.add('view-hidden');
      if (toolbar) toolbar.classList.add('view-hidden');
      if (legend) legend.classList.add('view-hidden');
      if (typeof opts.title === 'string' && el.calibPreviewLoadingTitle) {
        el.calibPreviewLoadingTitle.textContent = opts.title;
      }
      if (typeof opts.detail === 'string' && el.calibPreviewLoadingDetail) {
        el.calibPreviewLoadingDetail.textContent = opts.detail;
      }
      if (Number.isFinite(opts.pct)) {
        const p = Math.max(0, Math.min(100, Math.round(opts.pct)));
        if (el.calibPreviewLoadingBar) el.calibPreviewLoadingBar.style.width = `${p}%`;
        if (el.calibPreviewLoadingPct) el.calibPreviewLoadingPct.textContent = `${p}%`;
      }
    } else {
      if (toolbar) toolbar.classList.remove('view-hidden');
      if (legend) legend.classList.remove('view-hidden');
    }
  }

  function renderServerAnglePickers() {
    const frames = Array.isArray(state.serverPreviewFrames) ? state.serverPreviewFrames : [];
    const show = frames.length > 1;
    [el.calibAnglePicker, el.calibModalAnglePicker].forEach((container) => {
      if (!container) return;
      container.innerHTML = '';
      container.classList.toggle('view-hidden', !show);
      if (!show) return;
      frames.forEach((_, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'calib-angle-btn' + (idx === state.serverPreviewActiveIdx ? ' active' : '');
        btn.textContent = `Angle ${idx + 1}`;
        btn.setAttribute('aria-pressed', idx === state.serverPreviewActiveIdx ? 'true' : 'false');
        btn.addEventListener('click', () => {
          selectServerPreviewAngle(idx, { initialLoad: false });
        });
        container.appendChild(btn);
      });
    });
  }

  function selectServerPreviewAngle(idx, { initialLoad = false } = {}) {
    const frames = Array.isArray(state.serverPreviewFrames) ? state.serverPreviewFrames : [];
    if (!frames.length || !el.courtCalibCard || !el.courtCalibCanvas) return;
    const clamped = Math.max(0, Math.min(frames.length - 1, Number(idx) || 0));
    state.serverPreviewActiveIdx = clamped;
    renderServerAnglePickers();

    const baseUrl = frames[clamped];
    const refUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    const loadSeq = state.calibLoadSeq;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      if (state.calibLoadSeq !== loadSeq) return;
      if (state.serverPreviewActiveIdx !== clamped) return;
      const nw = img.naturalWidth || 1280;
      const nh = img.naturalHeight || 720;
      state.calibNaturalW = nw;
      state.calibNaturalH = nh;
      const maxDim = 1440;
      const scale = Math.min(1, maxDim / Math.max(nw, nh));
      const cw = Math.max(2, Math.round(nw * scale));
      const ch = Math.max(2, Math.round(nh * scale));
      const off = document.createElement('canvas');
      off.width = cw;
      off.height = ch;
      const octx = off.getContext('2d');
      if (octx) octx.drawImage(img, 0, 0, cw, ch);
      state.calibFrameCanvas = off;
      state.calibFrameCaptured = true;
      el.courtCalibCanvas.width = cw;
      el.courtCalibCanvas.height = ch;
      if (el.calibStage) el.calibStage.style.aspectRatio = `${nw} / ${nh}`;
      if (el.calibInlineWrap) el.calibInlineWrap.classList.remove('view-hidden');
      setInlineScrubberVisible(false);
      el.courtCalibCard.classList.remove('view-hidden');
      setCalibrationMode('manual');
      if (initialLoad) {
        state.courtConfirmed = false;
      }
      fitCalibStageSize();
      drawCalibrationOverlay();
      requestAnimationFrame(() => {
        fitCalibStageSize();
        drawCalibrationOverlay();
      });

      const shouldAutoDetect = initialLoad || !state.courtConfirmed;
      if (shouldAutoDetect && window.AnalyticsCourtDetect) {
        try {
          const res = await window.AnalyticsCourtDetect.detectCourtFromSource(off);
          if (state.calibLoadSeq === loadSeq && state.serverPreviewActiveIdx === clamped && res && res.detected && Array.isArray(res.corners) && res.corners.length === 4) {
            state.courtCorners = res.corners.map((pt) => [...pt]);
            state.courtDetectSource = 'auto_preview';
            drawCalibrationOverlay();
          }
        } catch (_) {}
      }
      if (state.calibLoadSeq !== loadSeq) return;
      const angleLabel = frames.length > 1 ? `Angle ${clamped + 1}/${frames.length} · ` : '';
      setCalibBadge('detected', `${angleLabel}Preview Ready · Verify Pins`);
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = frames.length > 1
          ? 'Pick the cleanest preview angle, adjust or lock the 4 court corners, then click "Start Analysis (Video Uploaded ✓)".'
          : 'Preview frame extracted right after upload. Adjust or lock the 4 pins, then click "Start Analysis (Video Uploaded ✓)".';
      }
      updateAnalyzeButtonState();
      if (initialLoad) {
        el.courtCalibCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    img.onerror = () => {
      if (state.calibLoadSeq !== loadSeq) return;
      setCalibBadge('manual', 'Frame Load Failed · Dynamic Auto');
      setCalibrationMode('auto');
      updateAnalyzeButtonState();
    };
    img.src = refUrl;
  }

  async function extractMp4PreviewSlice(file) {
    const MAX_TOTAL = 10 * 1024 * 1024;
    const DEFAULT_HEAD = 6 * 1024 * 1024;
    const MIN_HEAD = 2 * 1024 * 1024;
    const fileSize = file.size;

    if (fileSize <= MAX_TOTAL) {
      return {
        headBlob: file,
        tailBlob: null,
        headLen: fileSize,
        tailOffset: 0,
        tailLen: 0,
        totalSize: fileSize,
      };
    }

    let moovBox = null;
    try {
      let offset = 0;
      for (let i = 0; i < 256 && offset + 8 <= fileSize; i++) {
        const hdrBuf = await file.slice(offset, Math.min(fileSize, offset + 16)).arrayBuffer();
        if (hdrBuf.byteLength < 8) break;
        const dv = new DataView(hdrBuf);
        const size32 = dv.getUint32(0, false);
        const type = String.fromCharCode(
          dv.getUint8(4), dv.getUint8(5), dv.getUint8(6), dv.getUint8(7)
        );
        if (!/^[a-zA-Z0-9 _-]{4}$/.test(type)) break;

        let boxSize = size32;
        let hdrSize = 8;
        if (size32 === 1) {
          if (hdrBuf.byteLength < 16) break;
          const high = dv.getUint32(8, false);
          const low = dv.getUint32(12, false);
          boxSize = high * 0x100000000 + low;
          hdrSize = 16;
        } else if (size32 === 0) {
          boxSize = fileSize - offset;
        }
        if (!Number.isFinite(boxSize) || boxSize < hdrSize || offset + boxSize > fileSize + 16) break;

        if (type === 'moov') {
          moovBox = { offset, size: Math.min(boxSize, fileSize - offset) };
          break;
        }
        offset += boxSize;
      }
    } catch (_) {
      moovBox = null;
    }

    let headLen;
    let tailOffset = 0;
    let tailLen = 0;

    if (moovBox) {
      if (moovBox.offset + moovBox.size <= 8 * 1024 * 1024) {
        headLen = Math.min(fileSize, 8 * 1024 * 1024);
        tailLen = 0;
      } else if (moovBox.size <= MAX_TOTAL - MIN_HEAD) {
        tailOffset = moovBox.offset;
        tailLen = moovBox.size;
        headLen = Math.min(moovBox.offset, Math.max(MIN_HEAD, MAX_TOTAL - tailLen));
      } else {
        return null;
      }
    } else {
      headLen = DEFAULT_HEAD;
      tailLen = Math.min(2 * 1024 * 1024, fileSize - headLen);
      tailOffset = fileSize - tailLen;
    }

    return {
      headBlob: file.slice(0, headLen),
      tailBlob: tailLen > 0 ? file.slice(tailOffset, tailOffset + tailLen) : null,
      headLen,
      tailOffset,
      tailLen,
      totalSize: fileSize,
    };
  }

  async function requestInstantPreviewSlice(file) {
    if (!file || state.previewUploadActive || state.activeXhr || state.activeChunkUploadAbort || state.activePreviewSliceXhr) return;
    const loadSeq = state.calibLoadSeq;
    state.previewUploadActive = true;
    state.previewSliceReady = false;
    state.previewNeedsServerFrame = true;
    state.pendingDeferredJobId = null;
    state.serverPreviewFrames = [];
    state.serverPreviewActiveIdx = 0;
    renderServerAnglePickers();

    el.courtCalibCard.classList.remove('view-hidden');
    setCalibrationMode('manual');
    setCalibBadge('detecting', 'Quick Preview...');
    if (el.calibSubtitle) {
      el.calibSubtitle.textContent =
        'Reading only the first few MB for an instant court preview — the full video will upload only after you click Analyze.';
    }
    setCalibPreviewLoading(true, {
      title: 'Getting Instant Court Preview...',
      detail: 'Reading video header...',
      pct: 5,
    });
    updateAnalyzeButtonState();
    el.courtCalibCard.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const slice = await extractMp4PreviewSlice(file);
    if (state.calibLoadSeq !== loadSeq) return;
    if (!slice) {
      state.previewUploadActive = false;
      autoUploadForCourtPreview(file);
      return;
    }

    const payloadBlob = slice.tailBlob ? new Blob([slice.headBlob, slice.tailBlob]) : slice.headBlob;
    const params = new URLSearchParams({
      filename: file.name || 'preview.mp4',
      totalSize: String(slice.totalSize),
      headLen: String(slice.headLen),
      tailOffset: String(slice.tailOffset),
      tailLen: String(slice.tailLen),
    });

    await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      state.activePreviewSliceXhr = xhr;
      let userCancelled = false;

      xhr.open('POST', `/api/analytics/preview-slice?${params.toString()}`, true);
      xhr.responseType = 'blob';
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (evt) => {
        if (state.calibLoadSeq !== loadSeq || !evt.lengthComputable) return;
        const rawPct = Math.round((evt.loaded / evt.total) * 100);
        const uiPct = Math.min(88, Math.max(5, Math.round(5 + rawPct * 0.83)));
        setCalibPreviewLoading(true, {
          title: 'Getting Instant Court Preview...',
          detail: `Quick preview ${formatBytes(evt.loaded)} / ${formatBytes(evt.total)} (full video waits until Analyze)`,
          pct: uiPct,
        });
      };

      xhr.upload.onload = () => {
        if (state.calibLoadSeq !== loadSeq) return;
        setCalibPreviewLoading(true, {
          title: 'Decoding Court Frame...',
          detail: 'Extracting clear court preview frame on server...',
          pct: 92,
        });
      };

      xhr.onload = () => {
        if (state.activePreviewSliceXhr === xhr) state.activePreviewSliceXhr = null;
        if (state.calibLoadSeq !== loadSeq) {
          resolve();
          return;
        }
        if (xhr.status === 200 && xhr.response && xhr.response.size > 500) {
          const wHdr = Number(xhr.getResponseHeader('X-Video-Width')) || 0;
          const hHdr = Number(xhr.getResponseHeader('X-Video-Height')) || 0;
          const dHdr = Number(xhr.getResponseHeader('X-Video-Duration')) || 0;
          if (wHdr > 0 && hHdr > 0) {
            state.selectedMeta = {
              ...(state.selectedMeta || {}),
              readable: true,
              videoReadable: false,
              width: wHdr,
              height: hHdr,
              duration: dHdr > 0 ? dHdr : (state.selectedMeta && state.selectedMeta.duration) || null,
            };
            if (el.previewResolution) el.previewResolution.textContent = `${wHdr} × ${hHdr}`;
          }
          if (dHdr > 0) {
            state.selectedDurationSec = dHdr;
            if (el.previewDuration) el.previewDuration.textContent = formatDuration(dHdr);
          }
          if (wHdr > 0 || dHdr > 0) revalidateSelectedFile();

          const blobUrl = URL.createObjectURL(xhr.response);
          const img = new Image();
          img.onload = async () => {
            try { URL.revokeObjectURL(blobUrl); } catch (_) {}
            if (state.calibLoadSeq !== loadSeq) {
              resolve();
              return;
            }
            const nw = img.naturalWidth || wHdr || 1280;
            const nh = img.naturalHeight || hHdr || 720;
            state.calibNaturalW = nw;
            state.calibNaturalH = nh;
            const maxDim = 1440;
            const scale = Math.min(1, maxDim / Math.max(nw, nh));
            const cw = Math.max(2, Math.round(nw * scale));
            const ch = Math.max(2, Math.round(nh * scale));
            const off = document.createElement('canvas');
            off.width = cw;
            off.height = ch;
            const octx = off.getContext('2d');
            if (octx) octx.drawImage(img, 0, 0, cw, ch);

            state.calibFrameCanvas = off;
            state.calibFrameCaptured = true;
            state.previewUploadActive = false;
            state.previewNeedsServerFrame = false;
            state.previewSliceReady = true;
            state.courtConfirmed = false;

            el.courtCalibCanvas.width = cw;
            el.courtCalibCanvas.height = ch;
            if (el.calibStage) el.calibStage.style.aspectRatio = `${nw} / ${nh}`;
            setCalibPreviewLoading(false);
            if (el.calibInlineWrap) el.calibInlineWrap.classList.remove('view-hidden');
            setInlineScrubberVisible(false);
            el.courtCalibCard.classList.remove('view-hidden');
            setCalibrationMode('manual');
            fitCalibStageSize();
            drawCalibrationOverlay();
            requestAnimationFrame(() => {
              fitCalibStageSize();
              drawCalibrationOverlay();
            });

            if (window.AnalyticsCourtDetect) {
              try {
                const res = await window.AnalyticsCourtDetect.detectCourtFromSource(off);
                if (state.calibLoadSeq === loadSeq && res && res.detected && Array.isArray(res.corners) && res.corners.length === 4) {
                  state.courtCorners = res.corners.map((pt) => [...pt]);
                  state.courtDetectSource = 'auto_preview';
                  drawCalibrationOverlay();
                }
              } catch (_) {}
            }
            if (state.calibLoadSeq !== loadSeq) {
              resolve();
              return;
            }
            setCalibBadge('detected', 'Quick Preview Ready · Verify Pins');
            if (el.calibSubtitle) {
              el.calibSubtitle.textContent =
                'Instant court preview ready (full video has not uploaded yet). Drag or lock the 4 pins, then click "Analyze Pickleball Video".';
            }
            updateAnalyzeButtonState();
            resolve();
          };
          img.onerror = () => {
            try { URL.revokeObjectURL(blobUrl); } catch (_) {}
            if (state.calibLoadSeq !== loadSeq) {
              resolve();
              return;
            }
            state.previewUploadActive = false;
            autoUploadForCourtPreview(file);
            resolve();
          };
          img.src = blobUrl;
          return;
        }

        state.previewUploadActive = false;
        autoUploadForCourtPreview(file);
        resolve();
      };

      xhr.onerror = () => {
        if (state.activePreviewSliceXhr === xhr) state.activePreviewSliceXhr = null;
        if (state.calibLoadSeq !== loadSeq || userCancelled) {
          resolve();
          return;
        }
        state.previewUploadActive = false;
        autoUploadForCourtPreview(file);
        resolve();
      };

      xhr.onabort = () => {
        userCancelled = true;
        if (state.activePreviewSliceXhr === xhr) state.activePreviewSliceXhr = null;
        resolve();
      };

      xhr.send(payloadBlob);
    });
  }

  async function autoUploadForCourtPreview(file) {
    if (!file || state.previewUploadActive || state.activeXhr || state.activeChunkUploadAbort) return;
    const loadSeq = state.calibLoadSeq;
    state.previewUploadActive = true;
    state.previewNeedsServerFrame = true;
    state.pendingDeferredJobId = null;
    state.serverPreviewFrames = [];
    state.serverPreviewActiveIdx = 0;
    renderServerAnglePickers();
    el.courtCalibCard.classList.remove('view-hidden');
    setCalibrationMode('manual');
    setCalibBadge('detecting', 'Uploading Preview...');
    if (el.calibSubtitle) {
      el.calibSubtitle.textContent =
        'Uploading your video once so you can see the court angle and lock the 4 corners immediately before analysis.';
    }
    setCalibPreviewLoading(true, {
      title: 'Preparing Court Preview...',
      detail: `Uploading 0 MB / ${formatBytes(file.size)}...`,
      pct: 0,
    });
    updateAnalyzeButtonState();
    el.courtCalibCard.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const filters = getSelectedFilters();
    const result = await uploadFileInChunks(file, {
      filters,
      courtCorners: null,
      skipServerDownsize: file.size <= AUTO_DOWNSIZE_BYTES,
      deferStart: true,
      compressedNote: null,
      inlinePreviewMode: true,
    });
    if (state.calibLoadSeq !== loadSeq) return;
    if (result === false) {
      state.previewUploadActive = false;
      setCalibPreviewLoading(false);
      if (el.calibInlineWrap) el.calibInlineWrap.classList.add('view-hidden');
      setCalibBadge('manual', 'Preview Upload Cancelled');
      if (el.calibSubtitle) {
        el.calibSubtitle.textContent = 'Click "Retry Court Preview Upload" below, or switch to Dynamic Auto to proceed without pinning.';
      }
      updateAnalyzeButtonState();
    }
  }

  function fitCalibStageSize() {
    if (!el.calibStage) return;
    const nw = state.calibNaturalW || (el.courtCalibCanvas && el.courtCalibCanvas.width) || 16;
    const nh = state.calibNaturalH || (el.courtCalibCanvas && el.courtCalibCanvas.height) || 9;
    const aspect = Math.max(0.2, nw / Math.max(1, nh));

    if (el.calibExpandDialog && el.calibExpandDialog.open && el.calibModalStageHost) {
      const hostRect = el.calibModalStageHost.getBoundingClientRect();
      const availW = Math.max(160, (hostRect.width || el.calibModalStageHost.clientWidth || window.innerWidth) - 8);
      const availH = Math.max(120, (hostRect.height || el.calibModalStageHost.clientHeight || (window.innerHeight - 160)) - 8);
      let fitW = availW;
      let fitH = fitW / aspect;
      if (fitH > availH) {
        fitH = availH;
        fitW = fitH * aspect;
      }
      el.calibStage.style.width = `${Math.floor(fitW)}px`;
      el.calibStage.style.height = `${Math.floor(fitH)}px`;
      return;
    }

    const wrapW = (el.calibInlineWrap && el.calibInlineWrap.clientWidth)
      ? (el.calibInlineWrap.clientWidth - 16)
      : 0;
    if (wrapW > 40) {
      const maxH = 480;
      let fitW = wrapW;
      let fitH = fitW / aspect;
      if (fitH > maxH) {
        fitH = maxH;
        fitW = fitH * aspect;
      }
      el.calibStage.style.width = `${Math.floor(fitW)}px`;
      el.calibStage.style.height = `${Math.floor(fitH)}px`;
    } else {
      el.calibStage.style.width = '';
      el.calibStage.style.height = '';
    }
  }

  function openCalibrationExpandModal() {
    if (!el.calibExpandDialog || !el.calibModalStageHost || !el.calibStage) return;
    if (el.calibModalFrameSlider && el.calibFrameSlider) {
      el.calibModalFrameSlider.value = el.calibFrameSlider.value;
    }
    if (el.calibModalFrameTime && el.calibFrameTime) {
      el.calibModalFrameTime.textContent = el.calibFrameTime.textContent;
    }
    const modalScrubber = el.calibModalFrameSlider && el.calibModalFrameSlider.closest('.calib-modal-scrubber');
    if (modalScrubber) {
      const hasScrubVideo = Boolean(state.calibVideoEl && state.calibDuration > 0);
      modalScrubber.classList.toggle('view-hidden', !hasScrubVideo);
    }
    moveStageTo(el.calibModalStageHost);
    if (!el.calibExpandDialog.open) {
      if (typeof el.calibExpandDialog.showModal === 'function') {
        el.calibExpandDialog.showModal();
      } else {
        el.calibExpandDialog.setAttribute('open', '');
      }
    }
    fitCalibStageSize();
    setActiveCalibPin(state.calibActivePin);
    if (state.calibFrameCanvas || (state.calibVideoEl && state.calibVideoEl.readyState >= 2)) {
      drawCalibrationOverlay();
    }
    requestAnimationFrame(() => {
      fitCalibStageSize();
      if (state.calibFrameCanvas || (state.calibVideoEl && state.calibVideoEl.readyState >= 2)) {
        drawCalibrationOverlay();
      }
    });
  }

  const COURT_PRESETS_KEY = 'ljp_court_presets_v1';

  function loadSavedCourtPresets() {
    try {
      const raw = window.localStorage ? window.localStorage.getItem(COURT_PRESETS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item) => item && typeof item.name === 'string' && item.name.trim()
          && Array.isArray(item.corners) && item.corners.length === 4
          && item.corners.every((pt) => Array.isArray(pt) && pt.length === 2
            && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
      );
    } catch (_) {
      return [];
    }
  }

  function saveCourtPresets(presets) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(COURT_PRESETS_KEY, JSON.stringify(presets.slice(0, 25)));
      }
    } catch (_) {}
  }

  function renderCourtPresetOptions(selectedName) {
    if (!el.calibPresetSelect) return;
    const presets = loadSavedCourtPresets();
    el.calibPresetSelect.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = presets.length ? `Saved Courts (${presets.length})` : 'Saved Courts...';
    el.calibPresetSelect.appendChild(placeholder);
    for (const preset of presets) {
      const opt = document.createElement('option');
      opt.value = preset.name;
      opt.textContent = preset.name;
      el.calibPresetSelect.appendChild(opt);
    }
    const hasMatch = Boolean(selectedName && presets.some((p) => p.name === selectedName));
    el.calibPresetSelect.value = hasMatch ? selectedName : '';
    if (el.calibDeletePresetBtn) {
      el.calibDeletePresetBtn.classList.toggle('view-hidden', !hasMatch);
    }
  }

  function initCalibrationControls() {
    if (!el.courtCalibCanvas) return;

    renderCourtPresetOptions('');

    if (el.calibModeAuto) {
      el.calibModeAuto.addEventListener('click', () => setCalibrationMode('auto'));
    }
    if (el.calibModeManual) {
      el.calibModeManual.addEventListener('click', () => setCalibrationMode('manual'));
    }
    if (el.calibResetBtn) {
      el.calibResetBtn.addEventListener('click', resetCourtPinsToDefault);
    }
    if (el.calibPresetSelect) {
      el.calibPresetSelect.addEventListener('change', () => {
        const name = el.calibPresetSelect.value;
        if (el.calibDeletePresetBtn) {
          el.calibDeletePresetBtn.classList.toggle('view-hidden', !name);
        }
        if (!name) return;
        const preset = loadSavedCourtPresets().find((p) => p.name === name);
        if (!preset) return;
        state.courtCorners = preset.corners.map((pt) => [Number(pt[0]), Number(pt[1])]);
        state.courtConfirmed = true;
        state.courtDetectSource = 'adjusted';
        setCalibBadge('locked', `Preset: ${preset.name} ✓`);
        if (el.calibSubtitle) {
          el.calibSubtitle.textContent = `Loaded preset "${preset.name}". Ready to analyze or fine-tune pins.`;
        }
        drawCalibrationOverlay();
        updateAnalyzeButtonState();
      });
    }
    if (el.calibSavePresetBtn) {
      el.calibSavePresetBtn.addEventListener('click', () => {
        if (!Array.isArray(state.courtCorners) || state.courtCorners.length !== 4) return;
        const current = el.calibPresetSelect ? el.calibPresetSelect.value : '';
        const entered = window.prompt(
          'Save these 4 court corners as a preset (e.g. KWC Court 3 Diagonal):',
          current || 'KWC Court'
        );
        if (!entered) return;
        const cleanName = entered.trim();
        if (!cleanName) return;
        const normalizedCorners = state.courtCorners.map((pt) => [
          Number(Number(pt[0]).toFixed(4)),
          Number(Number(pt[1]).toFixed(4)),
        ]);
        const next = loadSavedCourtPresets().filter(
          (p) => p.name.toLowerCase() !== cleanName.toLowerCase()
        );
        next.unshift({ name: cleanName, corners: normalizedCorners, savedAt: Date.now() });
        saveCourtPresets(next);
        renderCourtPresetOptions(cleanName);
        state.courtConfirmed = true;
        state.courtDetectSource = 'adjusted';
        setCalibBadge('locked', `Saved: ${cleanName} ✓`);
        if (el.calibSubtitle) {
          el.calibSubtitle.textContent = `Saved preset "${cleanName}" and locked court corners.`;
        }
        updateAnalyzeButtonState();
      });
    }
    if (el.calibDeletePresetBtn) {
      el.calibDeletePresetBtn.addEventListener('click', () => {
        if (!el.calibPresetSelect || !el.calibPresetSelect.value) return;
        const targetName = el.calibPresetSelect.value;
        const next = loadSavedCourtPresets().filter((p) => p.name !== targetName);
        saveCourtPresets(next);
        renderCourtPresetOptions('');
      });
    }
    if (el.calibRedetectBtn) {
      el.calibRedetectBtn.addEventListener('click', () => {
        runBrowserCourtAutoDetect();
      });
    }
    if (el.calibConfirmBtn) {
      el.calibConfirmBtn.addEventListener('click', () => {
        lockAdjustedCourtCorners(true);
        if (el.analyzeBtn && !el.analyzeBtn.disabled) {
          el.analyzeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
    if (el.calibFrameSlider) {
      el.calibFrameSlider.addEventListener('input', (e) => {
        if (el.calibModalFrameSlider) el.calibModalFrameSlider.value = e.target.value;
        seekCalibrationFrame(e.target.value);
      });
    }
    if (el.calibExpandBtn) {
      el.calibExpandBtn.addEventListener('click', openCalibrationExpandModal);
    }
    if (el.calibPreviewCancelBtn) {
      el.calibPreviewCancelBtn.addEventListener('click', () => {
        if (state.activePreviewSliceXhr) {
          try { state.activePreviewSliceXhr.abort(); } catch (_) {}
          state.activePreviewSliceXhr = null;
        }
        if (state.activeChunkUploadAbort) {
          state.activeChunkUploadAbort();
          state.activeChunkUploadAbort = null;
        }
        state.previewUploadActive = false;
        state.previewSliceReady = false;
        setCalibPreviewLoading(false);
        setCalibBadge('manual', 'Preview Cancelled');
        if (el.calibSubtitle) {
          el.calibSubtitle.textContent = 'Click "Retry Court Preview Upload" below, or switch to Dynamic Auto to run without pinning.';
        }
        updateAnalyzeButtonState();
      });
    }
    if (el.calibStageExpandBtn) {
      el.calibStageExpandBtn.addEventListener('click', openCalibrationExpandModal);
    }
    if (el.calibExpandDialog) {
      el.calibExpandDialog.addEventListener('close', () => {
        moveStageTo(el.calibInlineWrap);
        el.calibExpandDialog.returnValue = '';
        fitCalibStageSize();
        drawCalibrationOverlay();
        requestAnimationFrame(() => {
          fitCalibStageSize();
          drawCalibrationOverlay();
        });
      });
    }
    let calibResizeRaf = 0;
    window.addEventListener('resize', () => {
      if (calibResizeRaf) return;
      calibResizeRaf = requestAnimationFrame(() => {
        calibResizeRaf = 0;
        const modalOpen = Boolean(el.calibExpandDialog && el.calibExpandDialog.open);
        const cardVisible = Boolean(el.courtCalibCard && !el.courtCalibCard.classList.contains('view-hidden'));
        if (el.calibStage && (modalOpen || cardVisible)) {
          fitCalibStageSize();
          drawCalibrationOverlay();
        }
      });
    });
    if (el.calibModalCloseBtn && el.calibExpandDialog) {
      el.calibModalCloseBtn.addEventListener('click', () => {
        el.calibExpandDialog.close('cancel');
      });
    }
    if (el.calibModalDoneBtn && el.calibExpandDialog) {
      el.calibModalDoneBtn.addEventListener('click', () => {
        lockAdjustedCourtCorners(true);
        el.calibExpandDialog.close('done');
      });
    }
    if (el.calibModalFrameSlider) {
      el.calibModalFrameSlider.addEventListener('input', (e) => {
        if (el.calibFrameSlider) el.calibFrameSlider.value = e.target.value;
        seekCalibrationFrame(e.target.value);
      });
    }
    if (el.calibModalRedetectBtn) {
      el.calibModalRedetectBtn.addEventListener('click', () => {
        runBrowserCourtAutoDetect();
      });
    }
    if (el.calibModalResetBtn) {
      el.calibModalResetBtn.addEventListener('click', resetCourtPinsToDefault);
    }

    document.querySelectorAll('.calib-pin-select-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActiveCalibPin(btn.getAttribute('data-pin-idx'));
      });
    });

    const nudgeActivePin = (dx, dy) => {
      const idx = state.calibActivePin;
      if (idx < 0 || idx > 3 || !Array.isArray(state.courtCorners[idx])) return;
      const step = 0.003;
      const nx = Math.max(0.01, Math.min(0.99, state.courtCorners[idx][0] + dx * step));
      const ny = Math.max(0.01, Math.min(0.99, state.courtCorners[idx][1] + dy * step));
      state.courtCorners[idx] = [nx, ny];
      state.calibNudgeLoupeUntil = Date.now() + 2200;
      if (state.calibNudgeLoupeTimer) clearTimeout(state.calibNudgeLoupeTimer);
      state.calibNudgeLoupeTimer = setTimeout(() => {
        state.calibNudgeLoupeTimer = null;
        drawCalibrationOverlay();
      }, 2250);
      lockAdjustedCourtCorners(false);
      drawCalibrationOverlay();
    };

    document.querySelectorAll('.calib-nudge-btn').forEach((btn) => {
      const dx = Number(btn.getAttribute('data-nudge-dx')) || 0;
      const dy = Number(btn.getAttribute('data-nudge-dy')) || 0;
      let holdTimer = null;
      let holdInterval = null;
      let lastPointerNudgeAt = 0;

      const stopHold = () => {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
        if (holdInterval) { clearInterval(holdInterval); holdInterval = null; }
      };

      btn.addEventListener('pointerdown', (evt) => {
        evt.preventDefault();
        lastPointerNudgeAt = Date.now();
        nudgeActivePin(dx, dy);
        stopHold();
        holdTimer = setTimeout(() => {
          holdInterval = setInterval(() => nudgeActivePin(dx, dy), 55);
        }, 280);
      });
      btn.addEventListener('pointerup', stopHold);
      btn.addEventListener('pointercancel', stopHold);
      btn.addEventListener('pointerleave', stopHold);
      btn.addEventListener('click', () => {
        // Support keyboard activation (Enter/Space) without double-firing pointer taps
        if (Date.now() - lastPointerNudgeAt < 350) return;
        nudgeActivePin(dx, dy);
      });
    });

    bindCornerPinCanvas(
      el.courtCalibCanvas,
      () => state.courtCorners,
      (idx, pt) => { state.courtCorners[idx] = pt; },
      () => state.calibDragIdx,
      (idx) => { state.calibDragIdx = idx; },
      drawCalibrationOverlay,
      () => {
        lockAdjustedCourtCorners(false);
      },
      setActiveCalibPin
    );

    bindCornerPinCanvas(
      el.repinCalibCanvas,
      () => state.repinCorners,
      (idx, pt) => { state.repinCorners[idx] = pt; },
      () => state.repinDragIdx,
      (idx) => { state.repinDragIdx = idx; },
      drawRepinOverlay
    );
  }

  function openRepinModal() {
    const job = state.selectedResultJob;
    if (!job || !job.canRecalibrate || !el.repinModal || !el.repinCalibCanvas) return;

    state.repinCorners = Array.isArray(job.courtCorners) && job.courtCorners.length === 4
      ? job.courtCorners.map((pt) => [Number(pt[0]), Number(pt[1])])
      : DEFAULT_COURT_CORNERS.map((pt) => [...pt]);
    state.repinImageLoaded = false;
    state.repinDragIdx = -1;
    el.repinCalibCanvas.width = 640;
    el.repinCalibCanvas.height = 360;
    drawRepinOverlay();

    el.repinModal.classList.remove('view-hidden');
    document.body.style.overflow = 'hidden';

    const refUrl = job.urls && job.urls.referenceFrame;
    if (refUrl) {
      const img = new Image();
      state.repinImageEl = img;
      img.onload = () => {
        if (state.repinImageEl !== img) return;
        const iw = img.naturalWidth || 640;
        const ih = img.naturalHeight || 360;
        el.repinCalibCanvas.width = iw;
        el.repinCalibCanvas.height = ih;
        state.repinImageLoaded = true;
        drawRepinOverlay();
      };
      img.src = `${refUrl}${refUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    }
  }

  function closeRepinModal() {
    if (!el.repinModal) return;
    el.repinModal.classList.add('view-hidden');
    document.body.style.overflow = '';
    state.repinDragIdx = -1;
  }

  async function applyRepinCalibration() {
    const job = state.selectedResultJob;
    if (!job || state.repinBusy) return;
    state.repinBusy = true;
    const origHtml = el.repinApplyBtn.innerHTML;
    el.repinApplyBtn.disabled = true;
    el.repinApplyBtn.innerHTML = '<span class="material-symbols-outlined">sync</span><span>Recalculating...</span>';

    try {
      const res = await fetch(`/api/analytics/jobs/${encodeURIComponent(job.id)}/recalibrate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courtCorners: state.repinCorners })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.job) {
        throw new Error(data.error || `Recalibration failed (HTTP ${res.status})`);
      }
      closeRepinModal();
      renderResults(data.job);
      fetchRecentJobs(false);
    } catch (err) {
      showAlert('Recalibration Failed', err.message || 'Unable to recalculate court geometry.');
    } finally {
      state.repinBusy = false;
      el.repinApplyBtn.disabled = false;
      el.repinApplyBtn.innerHTML = origHtml;
    }
  }

  // --- File Selection & Client-Side Metadata Probe ---
  function clearSelectedFile() {
    if (state.activePreviewSliceXhr) {
      try { state.activePreviewSliceXhr.abort(); } catch (_) {}
      state.activePreviewSliceXhr = null;
    }
    if (state.previewUploadActive && state.activeChunkUploadAbort) {
      state.activeChunkUploadAbort();
      state.activeChunkUploadAbort = null;
    }
    state.selectedFile = null;
    state.selectedMeta = null;
    state.selectedDurationSec = 0;
    state.fileValid = false;
    state.courtConfirmed = false;
    state.courtDetecting = false;
    state.previewNeedsServerFrame = false;
    state.previewUploadActive = false;
    state.previewSliceReady = false;
    state.serverPreviewFrames = [];
    state.serverPreviewActiveIdx = 0;
    renderServerAnglePickers();
    setCalibPreviewLoading(false);
    state.pendingDeferredJobId = null;
    state.courtDetectRunId += 1;
    state.courtDetectSource = 'none';
    setCalibBadge('', '');
    destroyCalibVideo();
    if (el.courtCalibCard) el.courtCalibCard.classList.add('view-hidden');
    el.fileInput.value = '';
    el.filePreviewCard.classList.add('view-hidden');
    el.filePreviewCard.classList.remove('is-invalid', 'is-warning');
    updateAnalyzeButtonState();
  }

  function readVideoMetadata(file) {
    return new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      const objectUrl = URL.createObjectURL(file);
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(objectUrl);
        video.removeAttribute('src');
        video.load();
        resolve(result);
      };

      const timeoutId = setTimeout(() => {
        finish({ readable: false, videoReadable: false, duration: null, width: null, height: null });
      }, 6000);

      video.onloadedmetadata = () => {
        clearTimeout(timeoutId);
        const w = Number(video.videoWidth) || 0;
        const h = Number(video.videoHeight) || 0;
        const hasVideoFrame = w > 0 && h > 0;
        finish({
          readable: true,
          videoReadable: hasVideoFrame,
          duration: Number.isFinite(video.duration) ? video.duration : null,
          width: hasVideoFrame ? w : null,
          height: hasVideoFrame ? h : null
        });
      };

      video.onerror = () => {
        clearTimeout(timeoutId);
        finish({ readable: false, videoReadable: false, duration: null, width: null, height: null });
      };

      video.src = objectUrl;
    });
  }

  function updateLimitsPillText() {
    if (!el.uploadLimitsPill) return;
    el.uploadLimitsPill.textContent = 'MP4 / MOV / WebM · ≤ 4 GB (Auto-Downsize) · ≤ 15 min';
  }

  function revalidateSelectedFile() {
    const file = state.selectedFile;
    if (!file) return false;
    const meta = state.selectedMeta;
    const maxDurSec = MAX_DURATION_FULL_SEC;

    el.filePreviewCard.classList.remove('is-invalid', 'is-warning');

    if (file.size > MAX_RAW_FILE_BYTES) {
      el.filePreviewCard.classList.add('is-invalid');
      el.previewValidationMsg.textContent = `File exceeds 4 GB maximum limit (${formatBytes(file.size)}). Please trim it first.`;
      state.fileValid = false;
      el.analyzeBtn.disabled = true;
      return false;
    }

    if (meta && meta.readable && meta.duration !== null && meta.duration > maxDurSec) {
      el.filePreviewCard.classList.add('is-invalid');
      el.previewValidationMsg.textContent = `Duration (${formatDuration(meta.duration)}) exceeds the 15-minute limit. Please trim your video to ≤ 15 minutes.`;
      state.fileValid = false;
      el.analyzeBtn.disabled = true;
      return false;
    }

    const willAutoDownsize = file.size > AUTO_DOWNSIZE_BYTES;
    const targetResLabel = state.preset === 'full' ? '1080p' : '720p';

    if (willAutoDownsize) {
      el.filePreviewCard.classList.add('is-warning');
      el.previewValidationMsg.textContent = `Large file (${formatBytes(file.size)}) — will auto-downsize to ${targetResLabel} before analysis.`;
    } else if (meta && meta.readable && !meta.videoReadable) {
      el.filePreviewCard.classList.add('is-warning');
      el.previewValidationMsg.textContent = 'Codec preview unavailable in this browser (e.g. HEVC/H.265) — GPU worker will decode & auto-detect court.';
    } else if (meta && !meta.readable) {
      el.filePreviewCard.classList.add('is-warning');
      el.previewValidationMsg.textContent = 'Browser could not preview codec metadata; server will validate duration (≤ 15 min).';
    } else {
      el.previewValidationMsg.textContent = 'Ready for analysis';
    }

    state.fileValid = true;
    updateAnalyzeButtonState();
    return true;
  }

  async function handleFileSelected(file) {
    if (!file) return;
    hideAlert();
    if (state.activePreviewSliceXhr) {
      try { state.activePreviewSliceXhr.abort(); } catch (_) {}
      state.activePreviewSliceXhr = null;
    }
    if (state.previewUploadActive && state.activeChunkUploadAbort) {
      state.activeChunkUploadAbort();
      state.activeChunkUploadAbort = null;
    }
    state.previewUploadActive = false;
    state.previewSliceReady = false;
    state.pendingDeferredJobId = null;
    state.serverPreviewFrames = [];
    state.serverPreviewActiveIdx = 0;
    renderServerAnglePickers();
    setCalibPreviewLoading(false);

    const ext = getFileExtension(file.name);
    state.selectedFile = file;
    state.selectedMeta = null;
    state.fileValid = false;

    el.filePreviewCard.classList.remove('view-hidden', 'is-invalid', 'is-warning');
    el.previewFilename.textContent = file.name;
    el.previewSize.textContent = formatBytes(file.size);
    el.previewResolution.textContent = 'Reading...';
    el.previewDuration.textContent = 'Reading...';
    el.previewValidationMsg.textContent = 'Inspecting video metadata...';
    el.analyzeBtn.disabled = true;

    if (!ALLOWED_EXTENSIONS.has(ext)) {
      el.filePreviewCard.classList.add('is-invalid');
      el.previewResolution.textContent = '—';
      el.previewDuration.textContent = '—';
      el.previewValidationMsg.textContent = 'Unsupported format. Please select an MP4, MOV, or WebM video.';
      return;
    }

    if (file.size <= 0) {
      el.filePreviewCard.classList.add('is-invalid');
      el.previewResolution.textContent = '—';
      el.previewDuration.textContent = '—';
      el.previewValidationMsg.textContent = 'Selected file is empty.';
      return;
    }

    if (file.size > MAX_RAW_FILE_BYTES) {
      el.filePreviewCard.classList.add('is-invalid');
      el.previewResolution.textContent = '—';
      el.previewDuration.textContent = '—';
      el.previewValidationMsg.textContent = `File exceeds 4 GB maximum limit (${formatBytes(file.size)}). Please trim it first.`;
      return;
    }

    const meta = await readVideoMetadata(file);
    if (state.selectedFile !== file) return;
    state.selectedMeta = meta;
    state.selectedDurationSec = meta.duration || 0;

    if (meta.readable) {
      el.previewResolution.textContent = meta.videoReadable === false
        ? 'HEVC / Auto'
        : (meta.width && meta.height ? `${meta.width} × ${meta.height}` : 'Unknown');
      el.previewDuration.textContent = meta.duration !== null ? formatDuration(meta.duration) : 'Unknown';
    } else {
      el.previewResolution.textContent = 'Auto';
      el.previewDuration.textContent = 'Auto';
    }

    const isValid = revalidateSelectedFile();
    if (!isValid) return;

    initCalibrationVideo(file, meta);
  }

  // --- Preset & Filter Helpers ---
  function getSelectedFilters() {
    const checkboxes = document.querySelectorAll('#upload-config-section input[data-filter]');
    const active = [];
    checkboxes.forEach((cb) => {
      if (cb.checked) active.push(cb.dataset.filter);
    });
    return active;
  }

  function updateLayersCountPill() {
    const pill = document.getElementById('analytics-layers-count');
    if (!pill) return;
    const checkboxes = document.querySelectorAll('#upload-config-section input[data-filter]');
    const total = checkboxes.length;
    let checkedCount = 0;
    checkboxes.forEach((cb) => {
      if (cb.checked) checkedCount += 1;
    });
    pill.textContent = `${checkedCount} / ${total} ON`;
  }

  function initConfigControls() {
    updateLayersCountPill();
    document.querySelectorAll('#upload-config-section input[data-filter]').forEach((cb) => {
      cb.addEventListener('change', updateLayersCountPill);
    });

    el.presetSelector.addEventListener('click', (e) => {
      const card = e.target.closest('.preset-card');
      if (!card) return;
      const preset = card.dataset.preset;
      if (!preset) return;
      state.preset = preset;
      el.presetSelector.querySelectorAll('.preset-card').forEach((btn) => {
        const isCurrent = btn === card;
        btn.classList.toggle('active', isCurrent);
        btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
      });
      if (state.selectedFile) {
        revalidateSelectedFile();
      }
    });

    el.browseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      el.fileInput.click();
    });

    el.dropZone.addEventListener('click', () => {
      el.fileInput.click();
    });

    el.dropZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleFileSelected(file);
    });

    ['dragenter', 'dragover'].forEach((evt) => {
      el.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropZone.classList.add('drag-over');
      });
    });

    ['dragleave', 'drop'].forEach((evt) => {
      el.dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropZone.classList.remove('drag-over');
      });
    });

    el.dropZone.addEventListener('drop', (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFileSelected(file);
    });

    el.clearFileBtn.addEventListener('click', clearSelectedFile);
    el.alertClose.addEventListener('click', hideAlert);
    el.analyzeBtn.addEventListener('click', startUploadAndAnalyze);
  }

  // --- Progress & Stepper UI ---
  const STEP_ORDER = ['optimizing', 'uploading', 'queued', 'analyzing', 'transcoding', 'completed'];
  const PROGRESS_PHASE_CLASSES = ['is-optimizing', 'is-uploading', 'is-analyzing', 'is-completed', 'is-indeterminate'];
  const VALID_PROGRESS_PHASES = new Set(['optimizing', 'uploading', 'analyzing', 'completed']);

  function setProgressBar(percent, { instant = false, phase = 'uploading', indeterminate = false } = {}) {
    if (!el.progressBarFill) return;
    const fill = el.progressBarFill;
    const wasIndeterminate = fill.classList.contains('is-indeterminate');

    fill.classList.remove(...PROGRESS_PHASE_CLASSES);
    const safePhase = VALID_PROGRESS_PHASES.has(phase) ? phase : 'uploading';
    fill.classList.add(`is-${safePhase}`);

    if (indeterminate) {
      fill.classList.add('is-indeterminate');
      fill.style.width = '';
      return;
    }

    const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    const useInstant = Boolean(instant || wasIndeterminate);
    if (useInstant) {
      fill.classList.add('is-instant');
      fill.style.width = `${clamped}%`;
      void fill.offsetWidth;
      requestAnimationFrame(() => {
        fill.classList.remove('is-instant');
      });
    } else {
      fill.style.width = `${clamped}%`;
    }
  }

  function setOptimizingStepVisible(visible) {
    if (!el.stepOptimizing) return;
    el.stepOptimizing.classList.toggle('view-hidden', !visible);
  }

  function resetProgressSavingsPill() {
    if (!el.progressSavingsPill) return;
    el.progressSavingsPill.textContent = '';
    el.progressSavingsPill.classList.add('view-hidden');
  }

  function formatJobErrorText(rawError) {
    const msg = String(rawError || '').trim();
    if (!msg) return 'Analysis failed';
    if (msg === 'Server restarted before analysis completed.') {
      return 'Interrupted by server restart — retry with Balanced or Fast Preview';
    }
    return msg;
  }

  function updateStepper(activeStep, job = null) {
    const activeIdx = STEP_ORDER.indexOf(activeStep);
    const steps = el.stageStepper.querySelectorAll('.stage-step');
    steps.forEach((stepEl) => {
      const stepName = stepEl.dataset.step;
      const idx = STEP_ORDER.indexOf(stepName);
      stepEl.classList.remove('active', 'done');
      if (activeStep === 'completed' || idx < activeIdx) {
        stepEl.classList.add('done');
      } else if (idx === activeIdx) {
        stepEl.classList.add('active');
      }
    });

    if (el.stepOptimizingLabel) {
      el.stepOptimizingLabel.textContent = 'Optimizing';
    }

    if (job && job.queuePosition && job.status === 'queued') {
      el.stepQueuedLabel.textContent = `Queued (#${job.queuePosition})`;
    } else {
      el.stepQueuedLabel.textContent = 'Queued';
    }

    if (job && job.stage === 'rendering') {
      el.stepAnalyzingLabel.textContent = 'Rendering Overlays...';
    } else if (job && job.totalFrames > 0 && (job.stage === 'analyzing' || job.status === 'processing')) {
      const cur = job.processedFrames || 0;
      el.stepAnalyzingLabel.textContent = `Analyzing (${cur}/${job.totalFrames})`;
    } else {
      el.stepAnalyzingLabel.textContent = 'Analyzing';
    }
  }

  function showProgressPanel(filename, preset) {
    const label = filename || 'Video Upload';
    el.progressFilename.textContent = label;
    el.progressFilename.title = label;
    el.progressPresetPill.textContent = preset || 'balanced';
    el.progressSection.classList.remove('view-hidden');
    el.analyzeBtn.disabled = true;
  }

  function hideProgressPanel() {
    el.progressSection.classList.add('view-hidden');
    updateAnalyzeButtonState();
  }

  function resetStepperLabels() {
    const labels = {
      optimizing: 'Optimizing',
      uploading: 'Uploading',
      queued: 'Queued',
      analyzing: 'Analyzing',
      transcoding: 'Encoding H.264',
      completed: 'Ready'
    };
    el.stageStepper.querySelectorAll('.stage-step').forEach((stepEl) => {
      const name = stepEl.dataset.step;
      const lbl = stepEl.querySelector('.stage-label');
      if (lbl && labels[name]) lbl.textContent = labels[name];
    });
  }

  function renderJobProgress(job) {
    let pct = Number.isFinite(job.percent) ? Math.max(0, Math.min(100, job.percent)) : 0;

    showProgressPanel(job.filename, job.preset);
    el.progressStatusBadge.className = 'status-badge';
    if (el.queueAnotherBtn) {
      el.queueAnotherBtn.classList.toggle('view-hidden', !(job.status === 'queued' || job.status === 'processing'));
    }

    if (job.stage === 'extracting_preview') {
      setOptimizingStepVisible(true);
      resetStepperLabels();
      el.progressStatusBadge.classList.add('status-processing');
      el.progressStatusBadge.textContent = 'Extracting Frame';
      updateStepper('optimizing', job);
      setProgressBar(95, { phase: 'optimizing' });
      el.progressStageDetail.textContent = 'Extracting a clear court preview frame so you can pin the 4 corners...';
      el.progressEtaText.textContent = '95%';
      return;
    }

    if (job.status === 'awaiting_corners') {
      el.progressStatusBadge.classList.add('status-detected');
      el.progressStatusBadge.textContent = 'Frame Ready · Pin Court';
      setProgressBar(100, { phase: 'completed' });
      el.progressStageDetail.textContent = 'Preview frame extracted! Confirm the 4 court corners in Step 2 above, then click Start Analysis.';
      el.progressEtaText.textContent = 'Ready';
      return;
    }

    if (job.stage === 'optimizing') {
      state.optimizingUsed = true;
      if (job.id) state.optimizingJobId = job.id;
      setOptimizingStepVisible(true);
      resetStepperLabels();
      el.progressStatusBadge.classList.add('status-processing');
      el.progressStatusBadge.textContent = 'Optimizing';
      updateStepper('optimizing', job);
      const optPct = Math.max(2, Math.min(99, pct || 2));
      setProgressBar(optPct, { phase: 'optimizing' });
      el.progressStageDetail.textContent = state.executionMode === 'remote'
        ? `Auto-downsizing large video on ${state.workerName || 'Windows PC'}... ${optPct.toFixed(0)}%`
        : `Auto-downsizing large video via EC2 ffmpeg... ${optPct.toFixed(0)}%`;
      el.progressEtaText.textContent = `${optPct.toFixed(0)}%`;
      return;
    }

    const showOptStep = (job.id && job.id === state.optimizingJobId)
      || (!job.id && state.optimizingUsed)
      || (Number(job.fileSizeBytes) > AUTO_DOWNSIZE_BYTES);
    setOptimizingStepVisible(Boolean(showOptStep));

    resetStepperLabels();
    if (job.status === 'queued') {
      el.progressStatusBadge.classList.add('status-queued');
      updateStepper('queued', job);
      if (state.executionMode === 'remote') {
        if (!state.workerOnline) {
          el.progressStatusBadge.textContent = 'Waiting for PC';
          setProgressBar(8, { instant: true, phase: 'uploading', indeterminate: true });
          el.progressStageDetail.textContent = 'Saved in Cloud R2 · Will auto-start when your Windows PC comes online.';
          el.progressEtaText.textContent = 'Waiting';
        } else {
          el.progressStatusBadge.textContent = `Queued #${job.queuePosition || 1}`;
          setProgressBar(8, { instant: true, phase: 'uploading' });
          el.progressStageDetail.textContent = `Queued for ${state.workerName || 'Windows PC'} (position #${job.queuePosition || 1})...`;
          el.progressEtaText.textContent = 'Queued';
        }
      } else {
        el.progressStatusBadge.textContent = `Queued #${job.queuePosition || 1}`;
        setProgressBar(5, { instant: true, phase: 'uploading' });
        el.progressStageDetail.textContent = `Waiting in queue (position #${job.queuePosition || 1})...`;
        el.progressEtaText.textContent = 'Queued';
      }
    } else if (job.status === 'processing') {
      el.progressStatusBadge.classList.add('status-processing');
      if (job.stage === 'transcoding') {
        el.progressStatusBadge.textContent = 'Encoding H.264';
        updateStepper('transcoding', job);
        pct = Math.max(92, pct);
        setProgressBar(pct, { phase: 'analyzing' });
        el.progressStageDetail.textContent = 'Transcoding composite overlay to H.264 MP4...';
        el.progressEtaText.textContent = job.etaSec ? `${pct.toFixed(0)}% · ETA ~${Math.ceil(job.etaSec)}s` : `${pct.toFixed(0)}%`;
      } else if (job.stage === 'rendering') {
        el.progressStatusBadge.textContent = 'Rendering Overlays';
        updateStepper('analyzing', job);
        setProgressBar(pct, { phase: 'analyzing' });
        el.progressStageDetail.textContent = job.totalFrames > 0
          ? `Rendering bounce & player overlays (${job.processedFrames || 0}/${job.totalFrames} frames)...`
          : 'Rendering bounce & player trail overlays...';
        el.progressEtaText.textContent = job.etaSec && job.etaSec > 0
          ? `${pct.toFixed(0)}% · ETA ~${formatDuration(job.etaSec)}`
          : `${pct.toFixed(0)}%`;
      } else {
        el.progressStatusBadge.textContent = 'Analyzing';
        updateStepper('analyzing', job);
        if (pct > 0) {
          setProgressBar(pct, { phase: 'analyzing' });
        } else {
          setProgressBar(0, { phase: 'analyzing', indeterminate: true });
        }
        const frameInfo = job.totalFrames > 0
          ? `Analyzing frame ${job.processedFrames || 0} of ${job.totalFrames}...`
          : 'Initializing ONNX court, player & ball models...';
        el.progressStageDetail.textContent = frameInfo;
        el.progressEtaText.textContent = job.etaSec && job.etaSec > 0
          ? `${pct.toFixed(0)}% · ETA ~${formatDuration(job.etaSec)}`
          : `${pct.toFixed(0)}%`;
      }
    } else if (job.status === 'completed') {
      el.progressStatusBadge.classList.add('status-completed');
      el.progressStatusBadge.textContent = 'Ready';
      updateStepper('completed', job);
      setProgressBar(100, { phase: 'completed' });
      el.progressStageDetail.textContent = 'Analysis complete! Results loaded below.';
      el.progressEtaText.textContent = '100%';
    }
  }

  // --- Upload & Job Submission ---
  function getFriendlyHttpError(status, serverMsg) {
    if (status === 413) return serverMsg || 'Video exceeds the 4 GB maximum file size.';
    if (status === 429) return serverMsg || 'Upload rate limit reached (10 uploads per 15 minutes). Please wait a few minutes.';
    if (status === 502 || status === 504) {
      return serverMsg || 'Server gateway interrupted the upload connection (502). Please retry — large clips automatically upload in 12 MB parallel chunks.';
    }
    if (status === 503) return serverMsg || 'Analysis queue is currently full (max 10 queued jobs). Please try again shortly.';
    if (status === 400) return serverMsg || 'Invalid video file or request parameters.';
    return serverMsg || `Request failed with status ${status}.`;
  }

  const RETRYABLE_UPLOAD_STATUSES = new Set([408, 502, 503, 504]);

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchJsonWithRetry(url, fetchOpts, { retries = 2, isCancelled = () => false } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (isCancelled()) throw Object.assign(new Error('Cancelled by user.'), { cancelled: true });
      try {
        const res = await fetch(url, fetchOpts);
        const data = await res.json().catch(() => ({}));
        if (res.ok) return { res, data };
        if (attempt < retries && RETRYABLE_UPLOAD_STATUSES.has(res.status)) {
          await sleepMs(1000 * Math.pow(2, attempt));
          continue;
        }
        throw new Error(getFriendlyHttpError(res.status, data && data.error));
      } catch (err) {
        if (err && err.cancelled) throw err;
        lastErr = err;
        const isNetErr = err && err.name === 'TypeError';
        if (attempt < retries && isNetErr) {
          await sleepMs(1000 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error('Request failed.');
  }

  function sendChunkXhr({ url, blob, onProgress }) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      state.activeXhr = xhr;
      xhr.open('PUT', url, true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && typeof onProgress === 'function') {
          onProgress(evt.loaded, evt.total);
        }
      };

      xhr.onload = () => {
        if (state.activeXhr === xhr) state.activeXhr = null;
        let payload = null;
        try { payload = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({ status: xhr.status, data: payload || {} });
        } else {
          reject(Object.assign(new Error(getFriendlyHttpError(xhr.status, payload && payload.error)), {
            httpStatus: xhr.status,
            retryable: RETRYABLE_UPLOAD_STATUSES.has(xhr.status)
          }));
        }
      };

      xhr.onerror = () => {
        if (state.activeXhr === xhr) state.activeXhr = null;
        reject(Object.assign(new Error('Network interruption while uploading chunk.'), { retryable: true }));
      };

      xhr.onabort = () => {
        if (state.activeXhr === xhr) state.activeXhr = null;
        reject(Object.assign(new Error('Cancelled by user.'), { cancelled: true }));
      };

      xhr.send(blob);
    });
  }

  function sendDirectXhrUpload(uploadFile, { url, compressedNote }, attempt = 0) {
    if (attempt === 0) {
      el.progressStatusBadge.className = 'status-badge status-uploading';
      el.progressStatusBadge.textContent = 'Uploading';
      updateStepper('uploading');
      setProgressBar(0, { instant: true, phase: 'uploading', indeterminate: true });
      el.progressStageDetail.textContent = compressedNote
        ? `Uploading 0 MB / ${formatBytes(uploadFile.size)} (${compressedNote})...`
        : `Uploading 0 MB / ${formatBytes(uploadFile.size)}...`;
      el.progressEtaText.textContent = '0%';
    }

    const xhr = new XMLHttpRequest();
    state.activeXhr = xhr;
    const startMs = performance.now();

    xhr.open('POST', url, true);
    xhr.setRequestHeader('Content-Type', uploadFile.type || 'application/octet-stream');

    xhr.upload.onprogress = (evt) => {
      if (!evt.lengthComputable) return;
      const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
      const elapsedSec = Math.max(0.1, (performance.now() - startMs) / 1000);
      const mbps = (evt.loaded / (1024 * 1024)) / elapsedSec;
      if (pct > 0) {
        setProgressBar(pct, { phase: 'uploading' });
      } else {
        setProgressBar(0, { phase: 'uploading', indeterminate: true });
      }
      el.progressStageDetail.textContent = compressedNote
        ? `Uploading ${formatBytes(evt.loaded)} / ${formatBytes(evt.total)} · ${mbps.toFixed(1)} MB/s (${compressedNote})`
        : `Uploading ${formatBytes(evt.loaded)} / ${formatBytes(evt.total)} · ${mbps.toFixed(1)} MB/s`;
      el.progressEtaText.textContent = `${pct}%`;
    };

    const scheduleDirectRetry = () => {
      const nextAttempt = attempt + 1;
      const waitMs = 1000 * nextAttempt;
      el.progressStageDetail.textContent = `Connection hiccup — retrying upload (${nextAttempt}/2)...`;
      setTimeout(() => {
        if (state.activeJobId) return;
        sendDirectXhrUpload(uploadFile, { url, compressedNote }, nextAttempt);
      }, waitMs);
    };

    xhr.onload = () => {
      state.activeXhr = null;
      let payload = null;
      try {
        payload = JSON.parse(xhr.responseText || '{}');
      } catch (_) {
        payload = null;
      }

      if (xhr.status >= 200 && xhr.status < 300 && payload && payload.job) {
        if (state.optimizingUsed) {
          state.optimizingJobId = payload.job.id;
        }
        state.activeJobId = payload.job.id;
        renderJobProgress(payload.job);
        startPolling(payload.job.id);
        fetchRecentJobs();
      } else if (attempt < 2 && (xhr.status === 502 || xhr.status === 504)) {
        scheduleDirectRetry();
      } else {
        const msg = getFriendlyHttpError(xhr.status, payload && payload.error);
        showAlert('Upload Rejected', msg, xhr.status === 429 || xhr.status === 503);
        hideProgressPanel();
      }
    };

    xhr.onerror = () => {
      state.activeXhr = null;
      if (attempt < 2) {
        scheduleDirectRetry();
        return;
      }
      showAlert('Network Error', 'Upload failed due to a network interruption. Please check your connection and try again.');
      hideProgressPanel();
    };

    xhr.onabort = () => {
      state.activeXhr = null;
      hideProgressPanel();
    };

    xhr.send(uploadFile);
  }

  async function uploadFileInChunks(file, {
    filters,
    courtCorners,
    skipServerDownsize = true,
    deferStart = false,
    compressedNote = null,
    inlinePreviewMode = false
  }) {
    let uploadId = null;
    let cancelled = false;
    state.activeChunkUploadAbort = () => {
      cancelled = true;
      if (state.activeXhr) {
        try { state.activeXhr.abort(); } catch {}
        state.activeXhr = null;
      }
      if (uploadId) {
        fetch(`/api/analytics/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
      }
    };

    const keepAudio = filters.includes('keep_audio');
    const estimatedChunks = Math.max(1, Math.ceil(file.size / CHUNK_UPLOAD_THRESHOLD_BYTES));
    if (inlinePreviewMode) {
      setCalibPreviewLoading(true, {
        title: 'Preparing Court Preview...',
        detail: `Uploading 0 MB / ${formatBytes(file.size)}...`,
        pct: 0,
      });
    } else {
      el.progressStatusBadge.className = 'status-badge status-uploading';
      el.progressStatusBadge.textContent = 'Uploading';
      updateStepper('uploading');
      setProgressBar(0, { instant: true, phase: 'uploading', indeterminate: true });
      el.progressStageDetail.textContent = compressedNote
        ? `Uploading 0 MB / ${formatBytes(file.size)} (${compressedNote})...`
        : `Uploading 0 MB / ${formatBytes(file.size)}...`;
      el.progressEtaText.textContent = '0%';
    }

    try {
      const { data: initData } = await fetchJsonWithRetry('/api/analytics/uploads/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          fileSizeBytes: file.size,
          totalChunks: estimatedChunks,
          skipServerDownsize: Boolean(skipServerDownsize),
          analysisMode: 'full',
          preset: state.preset,
          filters,
          courtCorners,
          deferStart: Boolean(deferStart),
          keepAudio,
        }),
      }, { retries: 2, isCancelled: () => cancelled });

      if (!initData || !initData.uploadId) {
        throw new Error((initData && initData.error) || 'Failed to initialize chunked upload.');
      }
      uploadId = initData.uploadId;
      const chunkSize = Number(initData.chunkSizeBytes) || CHUNK_UPLOAD_THRESHOLD_BYTES;
      const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
      const uploadStartMs = performance.now();
      const concurrency = Math.min(3, totalChunks);
      const inFlightBytes = new Map();
      let completedBytes = 0;
      let nextChunkIdx = 0;
      let firstError = null;

      const reportUploadProgress = () => {
        if (cancelled) return;
        let inFlightTotal = 0;
        for (const b of inFlightBytes.values()) inFlightTotal += b;
        const totalLoaded = Math.min(file.size, completedBytes + inFlightTotal);
        const pct = Math.min(99, Math.round((totalLoaded / file.size) * 100));
        const elapsedSec = Math.max(0.15, (performance.now() - uploadStartMs) / 1000);
        const bytesPerSec = totalLoaded / elapsedSec;
        const mbps = bytesPerSec / (1024 * 1024);
        const etaSec = bytesPerSec > 1024 ? Math.max(0, (file.size - totalLoaded) / bytesPerSec) : 0;
        const etaTag = etaSec >= 1 ? ` · ~${formatDuration(etaSec)} left` : '';
        const suffix = compressedNote ? ` (${compressedNote})` : '';
        const detailMsg = `Uploading ${formatBytes(totalLoaded)} / ${formatBytes(file.size)} · ${mbps.toFixed(1)} MB/s${etaTag}${suffix}`;
        if (inlinePreviewMode) {
          setCalibPreviewLoading(true, {
            title: 'Preparing Court Preview...',
            detail: detailMsg,
            pct,
          });
          return;
        }
        if (pct > 0) {
          setProgressBar(pct, { phase: 'uploading' });
        } else {
          setProgressBar(0, { phase: 'uploading', indeterminate: true });
        }
        el.progressStageDetail.textContent = detailMsg;
        el.progressEtaText.textContent = `${pct}%`;
      };

      const runChunkWorker = async () => {
        while (!cancelled && !firstError) {
          const i = nextChunkIdx++;
          if (i >= totalChunks) return;
          const start = i * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const slice = file.slice(start, end);
          const sliceLen = end - start;
          const maxRetries = 3;

          for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (cancelled || firstError) return;
            inFlightBytes.set(i, 0);
            try {
              await sendChunkXhr({
                url: `/api/analytics/uploads/${encodeURIComponent(uploadId)}/chunk?index=${i}`,
                blob: slice,
                onProgress: (chunkLoaded) => {
                  if (cancelled || firstError) return;
                  inFlightBytes.set(i, Math.min(sliceLen, chunkLoaded));
                  reportUploadProgress();
                }
              });
              inFlightBytes.delete(i);
              completedBytes += sliceLen;
              reportUploadProgress();
              break;
            } catch (chunkErr) {
              inFlightBytes.delete(i);
              if (cancelled || (chunkErr && chunkErr.cancelled)) return;
              if (!chunkErr || !chunkErr.retryable || attempt >= maxRetries) {
                firstError = chunkErr || new Error('Chunk upload failed.');
                return;
              }
              const backoffMs = 1000 * Math.pow(2, attempt - 1);
              const retryMsg = `Connection hiccup on part ${i + 1}/${totalChunks} — retrying (${attempt}/${maxRetries})...`;
              if (inlinePreviewMode) {
                setCalibPreviewLoading(true, { detail: retryMsg });
              } else {
                el.progressStageDetail.textContent = retryMsg;
              }
              await sleepMs(backoffMs);
            }
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => runChunkWorker()));
      if (firstError) throw firstError;

      if (cancelled) return false;
      if (inlinePreviewMode) {
        setCalibPreviewLoading(true, {
          title: 'Extracting Court Preview Angles...',
          detail: 'Pulling up to 3 clear court frames so you can position corners immediately...',
          pct: 96,
        });
      } else {
        setProgressBar(100, { phase: 'uploading' });
        el.progressEtaText.textContent = '100%';
        el.progressStageDetail.textContent = skipServerDownsize
          ? 'Finalizing uploaded video...'
          : 'Starting EC2 ffmpeg auto-downsize...';
      }

      const { data: compData } = await fetchJsonWithRetry(
        `/api/analytics/uploads/${encodeURIComponent(uploadId)}/complete`,
        { method: 'POST' },
        { retries: 2, isCancelled: () => cancelled }
      );
      if (!compData || !compData.job) {
        throw new Error((compData && compData.error) || 'Failed to finalize upload.');
      }

      state.activeChunkUploadAbort = null;
      const job = compData.job;

      if (job.status === 'awaiting_corners') {
        state.previewUploadActive = false;
        setCalibPreviewLoading(false);
        loadAwaitingCornersFrame(job);
        fetchRecentJobs();
        return true;
      }

      if (inlinePreviewMode) {
        state.activeJobId = job.id;
        setCalibPreviewLoading(true, {
          title: 'Extracting Court Preview Angles...',
          detail: 'Finalizing court preview on worker (~10s)...',
          pct: 97,
        });
        startPolling(job.id);
        fetchRecentJobs();
        return true;
      }

      if (skipServerDownsize && job.stage !== 'optimizing') {
        if (state.optimizingUsed) {
          state.optimizingJobId = job.id;
        }
        state.activeJobId = job.id;
        renderJobProgress(job);
        startPolling(job.id);
        fetchRecentJobs();
        return true;
      }

      state.activeJobId = job.id;
      state.optimizingUsed = true;
      state.optimizingJobId = job.id;
      el.progressStatusBadge.className = 'status-badge status-processing';
      el.progressStatusBadge.textContent = 'Optimizing';
      setOptimizingStepVisible(true);
      updateStepper('optimizing');
      setProgressBar(2, { instant: true, phase: 'optimizing' });
      renderJobProgress(job);

      startPolling(job.id);
      fetchRecentJobs();
      return true;
    } catch (err) {
      state.activeChunkUploadAbort = null;
      if (uploadId) {
        fetch(`/api/analytics/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
      }
      if (!cancelled && !(err && err.cancelled)) {
        showAlert('Upload Rejected', err.message || 'Unable to upload video.');
        if (!inlinePreviewMode) hideProgressPanel();
      }
      return false;
    }
  }

  async function startUploadAndAnalyze() {
    if (state.activeXhr || state.activeCompressionCancel || state.activeChunkUploadAbort) return;

    const filters = getSelectedFilters();
    const keepAudio = filters.includes('keep_audio');
    const manualCorners = state.courtCalibration === 'manual' && Array.isArray(state.courtCorners) && state.courtCorners.length === 4
      ? state.courtCorners
      : null;

    // Branch A: deferred job already uploaded & court frame pinned -> start analysis directly!
    if (state.pendingDeferredJobId) {
      hideAlert();
      const jobId = state.pendingDeferredJobId;
      el.analyzeBtn.disabled = true;
      try {
        const res = await fetch(`/api/analytics/jobs/${encodeURIComponent(jobId)}/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            courtCorners: manualCorners,
            preset: state.preset,
            filters,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.job) {
          throw new Error(data.error || `Failed to start analysis (HTTP ${res.status}).`);
        }
        state.pendingDeferredJobId = null;
        state.activeJobId = data.job.id;
        renderJobProgress(data.job);
        startPolling(data.job.id);
        fetchRecentJobs();
      } catch (err) {
        showAlert('Start Failed', err.message || 'Could not start analysis for uploaded video.');
        updateAnalyzeButtonState();
      }
      return;
    }

    if (!state.selectedFile || !state.fileValid) return;

    hideAlert();
    const origFile = state.selectedFile;
    const filtersParam = filters.length > 0 ? filters.join(',') : 'none';

    let url = `/api/analytics/jobs?filename=${encodeURIComponent(origFile.name)}&preset=${encodeURIComponent(state.preset)}&filters=${encodeURIComponent(filtersParam)}`;
    if (manualCorners) {
      url += `&courtCorners=${encodeURIComponent(JSON.stringify(manualCorners))}`;
    }

    // Branch B: retry instant slice preview if cancelled/failed
    if (state.previewNeedsServerFrame && state.courtCalibration === 'manual') {
      await requestInstantPreviewSlice(origFile);
      return;
    }

    const needsOptimize = origFile.size > AUTO_DOWNSIZE_BYTES;
    state.optimizingUsed = needsOptimize;
    state.optimizingJobId = null;
    resetProgressSavingsPill();
    setOptimizingStepVisible(needsOptimize);
    showProgressPanel(origFile.name, state.preset);
    el.progressFilename.title = origFile.name;
    resetStepperLabels();

    if (!needsOptimize) {
      if (origFile.size > CHUNK_UPLOAD_THRESHOLD_BYTES) {
        await uploadFileInChunks(origFile, {
          filters,
          courtCorners: manualCorners,
          skipServerDownsize: true,
          compressedNote: null,
        });
      } else {
        sendDirectXhrUpload(origFile, { url, compressedNote: null });
      }
      return;
    }

    // Hybrid Step 1: Browser WebCodecs downsize first (only when browser can decode the video track locally)
    const browserCanDecodeVideo = Boolean(
      !state.previewSliceReady &&
      state.selectedMeta &&
      state.selectedMeta.readable &&
      state.selectedMeta.videoReadable !== false
    );
    const compressor = window.AnalyticsCompress;
    if (browserCanDecodeVideo && compressor && compressor.isWebCodecsSupported()) {
      const targetResLabel = state.preset === 'full' ? '1080p' : '720p';
      el.progressStatusBadge.className = 'status-badge status-processing';
      el.progressStatusBadge.textContent = 'Optimizing';
      updateStepper('optimizing');
      setProgressBar(0, { instant: true, phase: 'optimizing', indeterminate: true });
      el.progressStageDetail.textContent = `Auto-downsizing ${formatBytes(origFile.size)} → ${targetResLabel} H.264 in browser...`;
      el.progressEtaText.textContent = '0%';

      let userCancelled = false;
      try {
        const res = await compressor.compressVideoFile(
          origFile,
          {
            durationSec: state.selectedDurationSec || 180,
            width: state.selectedMeta && state.selectedMeta.width,
            height: state.selectedMeta && state.selectedMeta.height,
            preset: state.preset,
            analysisMode: 'full',
            keepAudio,
          },
          {
            onController: (ctrl) => {
              state.activeCompressionCancel = async () => {
                userCancelled = true;
                if (ctrl && typeof ctrl.cancel === 'function') await ctrl.cancel();
              };
            },
            onProgress: (ratio) => {
              const pct = Math.max(0, Math.min(99, Math.round(ratio * 100)));
              if (pct > 0) {
                setProgressBar(pct, { phase: 'optimizing' });
              } else {
                setProgressBar(0, { phase: 'optimizing', indeterminate: true });
              }
              el.progressStageDetail.textContent = `Auto-downsizing ${formatBytes(origFile.size)} → ${targetResLabel} H.264... ${pct}%`;
              el.progressEtaText.textContent = `${pct}%`;
            },
          }
        );

        state.activeCompressionCancel = null;
        if (userCancelled) {
          hideProgressPanel();
          return;
        }

        const outFile = res.file;
        const outMeta = outFile ? await readVideoMetadata(outFile) : null;
        if (
          !outFile ||
          !outFile.size ||
          !outMeta ||
          !outMeta.readable ||
          !outMeta.videoReadable ||
          !outMeta.width ||
          !outMeta.height
        ) {
          throw new Error('Browser compression produced no readable video track; falling back to GPU worker transcode.');
        }
        if (el.progressSavingsPill && outFile && outFile.size > 0) {
          const ratio = (origFile.size / outFile.size).toFixed(1);
          el.progressSavingsPill.textContent = `${formatBytes(outFile.size)} · ${ratio}× smaller`;
          el.progressSavingsPill.classList.remove('view-hidden');
        }
        if (el.progressFilename) {
          el.progressFilename.title = origFile.name;
        }

        const compressedNote = `shrunk from ${formatBytes(origFile.size)}`;
        if (outFile.size > CHUNK_UPLOAD_THRESHOLD_BYTES) {
          await uploadFileInChunks(outFile, {
            filters,
            courtCorners: manualCorners,
            skipServerDownsize: true,
            compressedNote,
          });
        } else {
          let outUrl = `/api/analytics/jobs?filename=${encodeURIComponent(outFile.name)}&preset=${encodeURIComponent(state.preset)}&filters=${encodeURIComponent(filtersParam)}`;
          if (manualCorners) {
            outUrl += `&courtCorners=${encodeURIComponent(JSON.stringify(manualCorners))}`;
          }
          sendDirectXhrUpload(outFile, {
            url: outUrl,
            compressedNote,
          });
        }
        return;
      } catch (compErr) {
        state.activeCompressionCancel = null;
        if (userCancelled || (compErr && compErr.cancelled)) {
          hideProgressPanel();
          return;
        }
        console.warn('Browser auto-downsize falling back to server ffmpeg:', compErr && compErr.message);
      }
    }

    // Hybrid Step 2: Chunked 8 MB upload + EC2 ffmpeg auto-downsize fallback
    await uploadFileInChunks(origFile, {
      filters,
      courtCorners: manualCorners,
      skipServerDownsize: false,
      compressedNote: 'server auto-downsize',
    });
  }

  // --- Polling & Cancellation ---
  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function loadAwaitingCornersFrame(job) {
    stopPolling();
    state.activeJobId = null;
    state.previewUploadActive = false;
    state.pendingDeferredJobId = job.id;
    state.previewNeedsServerFrame = false;
    setCalibPreviewLoading(false);
    hideProgressPanel();

    const frameList = (job.urls && Array.isArray(job.urls.referenceFrames) && job.urls.referenceFrames.length > 0)
      ? job.urls.referenceFrames
      : (job.urls && job.urls.referenceFrame ? [job.urls.referenceFrame] : []);

    if (frameList.length > 0 && el.courtCalibCard && el.courtCalibCanvas) {
      state.serverPreviewFrames = frameList;
      state.serverPreviewActiveIdx = 0;
      renderServerAnglePickers();
      selectServerPreviewAngle(0, { initialLoad: true });
    } else {
      state.serverPreviewFrames = [];
      state.serverPreviewActiveIdx = 0;
      renderServerAnglePickers();
      setCalibrationMode('auto');
      updateAnalyzeButtonState();
    }
  }

  function startPolling(jobId) {
    stopPolling();

    const pollOnce = async () => {
      if (state.activeJobId !== jobId) return;
      try {
        const res = await fetch(`/api/analytics/jobs/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
        if (res.status === 404) {
          stopPolling();
          state.activeJobId = null;
          hideProgressPanel();
          fetchRecentJobs();
          return;
        }
        if (!res.ok) {
          throw new Error(`Status ${res.status}`);
        }
        const data = await res.json();
        const job = data && data.job;
        if (!job) throw new Error('Missing job payload');

        if (job.status === 'awaiting_corners') {
          loadAwaitingCornersFrame(job);
          fetchRecentJobs();
          return;
        }

        if (job.status === 'completed') {
          stopPolling();
          state.activeJobId = null;
          renderJobProgress(job);
          renderResults(job);
          fetchRecentJobs();
          el.analyzeBtn.disabled = !(state.selectedFile && state.fileValid);
          return;
        }

        if (job.status === 'failed') {
          stopPolling();
          state.activeJobId = null;
          state.previewUploadActive = false;
          setCalibPreviewLoading(false);
          hideProgressPanel();
          showAlert('Analysis Failed', formatJobErrorText(job.error || 'Video analysis failed during processing.'));
          updateAnalyzeButtonState();
          fetchRecentJobs();
          return;
        }

        if (state.previewUploadActive) {
          setCalibPreviewLoading(true, {
            title: 'Extracting Court Preview Angles...',
            detail: job.status === 'queued'
              ? 'Waiting for worker to extract court preview angles (~5s)...'
              : 'Worker is pulling clear court preview frames...',
            pct: Math.max(92, Math.min(99, Math.round(job.percent || 95))),
          });
        } else {
          renderJobProgress(job);
        }
        state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS);
      } catch (err) {
        console.warn('Polling error:', err);
        state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS * 2);
      }
    };

    pollOnce();
  }

  async function cancelActiveJob() {
    if (state.activeCompressionCancel) {
      const fn = state.activeCompressionCancel;
      state.activeCompressionCancel = null;
      try { await fn(); } catch {}
      hideProgressPanel();
      return;
    }

    if (state.activeChunkUploadAbort) {
      const fn = state.activeChunkUploadAbort;
      state.activeChunkUploadAbort = null;
      try { fn(); } catch {}
      hideProgressPanel();
      return;
    }

    if (state.activeXhr) {
      state.activeXhr.abort();
      state.activeXhr = null;
      return;
    }

    const jobId = state.activeJobId;
    if (!jobId) {
      hideProgressPanel();
      return;
    }

    el.cancelJobBtn.disabled = true;
    try {
      await fetch(`/api/analytics/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
    } catch (err) {
      console.warn('Failed to cancel job:', err);
    } finally {
      el.cancelJobBtn.disabled = false;
      stopPolling();
      state.activeJobId = null;
      hideProgressPanel();
      fetchRecentJobs();
    }
  }

  // --- Results Studio Rendering ---
  function seekVideoTo(seconds, activeChip) {
    if (!el.resultVideo) return;
    const target = Math.max(0, Number(seconds) || 0);
    document.querySelectorAll('#timeline-moments-card .moment-chip.is-active').forEach((btn) => {
      btn.classList.remove('is-active');
    });
    if (activeChip) activeChip.classList.add('is-active');

    const doSeekAndPlay = () => {
      try {
        el.resultVideo.currentTime = target;
      } catch (_) {}
      const playPromise = el.resultVideo.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    };

    if (el.resultVideo.readyState >= 1) {
      doSeekAndPlay();
    } else {
      el.resultVideo.addEventListener('loadedmetadata', doSeekAndPlay, { once: true });
      el.resultVideo.load();
    }
  }

  function formatScoreReason(reason) {
    switch (reason) {
      case 'next_server': return 'Next serve';
      case 'match_point_14_logic': return '14-pt logic';
      case 'out_bounce': return 'Out';
      case 'double_bounce': return '2x bounce';
      case 'net_fault': return 'Net';
      case 'winner_shot': return 'Winner';
      case 'manual': return 'Edited';
      default: return 'Est.';
    }
  }

  function sideToTeamJs(side, swapped) {
    if (side === 'near') return swapped ? 'far_team' : 'near_team';
    if (side === 'far') return swapped ? 'near_team' : 'far_team';
    return null;
  }

  function recomputeClientScoreboard() {
    const raw = state.scoreboardRaw;
    if (!raw || !Array.isArray(raw.rallies) || raw.rallies.length === 0) return null;

    const mode = state.scoreboardMode || 'rally_15_serve_to_win';
    const target = mode === 'rally_21' ? 21 : 15;
    const serveToWin = mode === 'rally_15_serve_to_win';
    const mp = target - 1;
    const startNear = Math.max(0, Math.min(30, Number(state.scoreboardStartNear) || 0));
    const startFar = Math.max(0, Math.min(30, Number(state.scoreboardStartFar) || 0));
    const switchAt = state.scoreboardSwitchAt8 ? 8 : null;

    const scores = { near_team: startNear, far_team: startFar };
    let swapped = switchAt !== null && Math.max(scores.near_team, scores.far_team) >= switchAt;
    const rallies = raw.rallies;
    const rows = [];

    for (let i = 0; i < rallies.length; i++) {
      const r = rallies[i];
      const rIdx = Number(r.index ?? (i + 1));
      const srvTeam = sideToTeamJs(r.server_side, swapped);
      const overrideTeam = state.scoreboardOverrides[String(rIdx)] || null;
      const nextSrvSide = i + 1 < rallies.length ? rallies[i + 1].server_side : null;

      let winnerTeam = null;
      let reason = 'unknown';

      if (overrideTeam === 'near_team' || overrideTeam === 'far_team') {
        winnerTeam = overrideTeam;
        reason = 'manual';
      } else if (i + 1 < rallies.length && (nextSrvSide === 'near' || nextSrvSide === 'far')) {
        winnerTeam = sideToTeamJs(nextSrvSide, swapped);
        reason = 'next_server';
      } else if (i === rallies.length - 1) {
        const nearAtMp = scores.near_team === mp;
        const farAtMp = scores.far_team === mp;
        if (serveToWin && srvTeam && scores[srvTeam] === mp) {
          winnerTeam = srvTeam;
          reason = 'match_point_14_logic';
        } else if (nearAtMp !== farAtMp) {
          winnerTeam = nearAtMp ? 'near_team' : 'far_team';
          reason = 'match_point_14_logic';
        } else if (r.ending_winner_side === 'near' || r.ending_winner_side === 'far') {
          winnerTeam = sideToTeamJs(r.ending_winner_side, swapped);
          reason = r.ending_reason || 'unknown';
        }
      } else if (r.ending_winner_side === 'near' || r.ending_winner_side === 'far') {
        winnerTeam = sideToTeamJs(r.ending_winner_side, swapped);
        reason = r.ending_reason || 'unknown';
      }

      let pointAwarded = false;
      if (winnerTeam === 'near_team' || winnerTeam === 'far_team') {
        if (serveToWin && scores[winnerTeam] === mp && srvTeam && winnerTeam !== srvTeam) {
          pointAwarded = false;
        } else {
          scores[winnerTeam] += 1;
          pointAwarded = true;
        }
      }

      if (switchAt !== null && !swapped && Math.max(scores.near_team, scores.far_team) >= switchAt) {
        swapped = true;
      }

      rows.push({
        index: rIdx,
        start_sec: Number(r.start_sec) || 0,
        winner_team: winnerTeam,
        reason,
        point_awarded: pointAwarded,
        score_after: { near_team: scores.near_team, far_team: scores.far_team },
        is_override: Boolean(overrideTeam),
      });
    }

    let matchWinner = null;
    if (scores.near_team >= target && scores.near_team > scores.far_team) {
      matchWinner = 'near_team';
    } else if (scores.far_team >= target && scores.far_team > scores.near_team) {
      matchWinner = 'far_team';
    }

    return {
      target_points: target,
      serve_to_win: serveToWin,
      final_score: scores,
      match_winner: matchWinner,
      rallies: rows,
    };
  }

  function paintScoreboard() {
    if (!el.scoreboardCard) return;
    const computed = recomputeClientScoreboard();
    if (!computed) {
      el.scoreboardCard.classList.add('view-hidden');
      return;
    }

    el.scoreboardCard.classList.remove('view-hidden');
    const nearScore = computed.final_score.near_team;
    const farScore = computed.final_score.far_team;
    const nearName = state.scoreboardNearName || 'Near Team';
    const farName = state.scoreboardFarName || 'Far Team';

    if (el.scoreboardNearScore) el.scoreboardNearScore.textContent = String(nearScore);
    if (el.scoreboardFarScore) el.scoreboardFarScore.textContent = String(farScore);

    const nearWon = computed.match_winner === 'near_team';
    const farWon = computed.match_winner === 'far_team';
    if (el.scoreboardNearBox) el.scoreboardNearBox.classList.toggle('is-winner', nearWon);
    if (el.scoreboardFarBox) el.scoreboardFarBox.classList.toggle('is-winner', farWon);
    if (el.scoreboardNearBadge) el.scoreboardNearBadge.classList.toggle('view-hidden', !nearWon);
    if (el.scoreboardFarBadge) el.scoreboardFarBadge.classList.toggle('view-hidden', !farWon);

    if (el.scoreboardMetaPill) {
      const nR = computed.rallies.length;
      const ruleTxt = computed.serve_to_win
        ? `Rally ${computed.target_points} · Serve-to-Win`
        : `Rally ${computed.target_points}`;
      el.scoreboardMetaPill.textContent = `${ruleTxt} · ${nR} ${nR === 1 ? 'rally' : 'rallies'}`;
    }

    if (!el.scoreboardRalliesRow) return;
    el.scoreboardRalliesRow.innerHTML = '';
    const frag = document.createDocumentFragment();
    computed.rallies.forEach((row) => {
      const chip = document.createElement('div');
      const isNear = row.winner_team === 'near_team';
      const isFar = row.winner_team === 'far_team';
      chip.className = 'scoreboard-rally-chip'
        + (isNear ? ' is-near' : isFar ? ' is-far' : '')
        + (row.is_override ? ' is-override' : '');

      const seekBtn = document.createElement('button');
      seekBtn.type = 'button';
      seekBtn.className = 'scoreboard-rally-seek';
      const teamLabel = isNear ? nearName : isFar ? farName : '?';
      const ptsTag = !row.winner_team
        ? '?'
        : (row.point_awarded ? `${row.score_after.near_team}-${row.score_after.far_team}` : `${row.score_after.near_team}-${row.score_after.far_team}*`);

      const mainTxt = document.createElement('span');
      mainTxt.textContent = `R${row.index} · ${teamLabel} (${ptsTag})`;
      const reasonTxt = document.createElement('span');
      reasonTxt.className = 'scoreboard-rally-reason';
      reasonTxt.textContent = formatScoreReason(row.reason);

      seekBtn.appendChild(mainTxt);
      seekBtn.appendChild(reasonTxt);
      seekBtn.addEventListener('click', () => {
        const useHighlights = state.activeVideoTab === 'highlights';
        const rmap = state.selectedResultJob?.summary?.highlights?.rally_reel_map;
        const mapped = useHighlights && rmap && rmap[String(row.index)];
        const targetSec = mapped ? Number(mapped.reel_start_sec) : row.start_sec;
        seekVideoTo(targetSec, null);
      });

      const flipBtn = document.createElement('button');
      flipBtn.type = 'button';
      flipBtn.className = 'scoreboard-flip-btn';
      flipBtn.title = `Flip winner for Rally ${row.index}`;
      flipBtn.setAttribute('aria-label', `Flip winner for Rally ${row.index}`);
      flipBtn.textContent = '⇄';
      flipBtn.addEventListener('click', () => {
        const nextWinner = isNear ? 'far_team' : 'near_team';
        state.scoreboardOverrides[String(row.index)] = nextWinner;
        saveJobScoreboardEdits();
        paintScoreboard();
      });

      chip.appendChild(seekBtn);
      chip.appendChild(flipBtn);
      frag.appendChild(chip);
    });
    el.scoreboardRalliesRow.appendChild(frag);
  }

  const SCOREBOARD_EDITS_KEY = 'ljp_scoreboard_edits_v1';

  function loadAllScoreboardEdits() {
    try {
      const raw = window.localStorage ? window.localStorage.getItem(SCOREBOARD_EDITS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveJobScoreboardEdits() {
    const jobId = state.selectedResultJobId;
    if (!jobId || !window.localStorage) return;
    try {
      const all = loadAllScoreboardEdits();
      all[jobId] = {
        mode: state.scoreboardMode,
        startNear: state.scoreboardStartNear,
        startFar: state.scoreboardStartFar,
        switchAt8: Boolean(state.scoreboardSwitchAt8),
        nearName: state.scoreboardNearName,
        farName: state.scoreboardFarName,
        overrides: state.scoreboardOverrides,
      };
      window.localStorage.setItem(SCOREBOARD_EDITS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function clearJobScoreboardEdits() {
    const jobId = state.selectedResultJobId;
    if (!jobId || !window.localStorage) return;
    try {
      const all = loadAllScoreboardEdits();
      delete all[jobId];
      window.localStorage.setItem(SCOREBOARD_EDITS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function renderScoreboard(scoreboard) {
    state.scoreboardRaw = scoreboard && Array.isArray(scoreboard.rallies) && scoreboard.rallies.length > 0
      ? scoreboard
      : null;

    const saved = state.selectedResultJobId ? loadAllScoreboardEdits()[state.selectedResultJobId] : null;
    if (saved && typeof saved === 'object') {
      state.scoreboardMode = saved.mode || 'rally_15_serve_to_win';
      state.scoreboardStartNear = Math.max(0, Math.min(30, Number(saved.startNear) || 0));
      state.scoreboardStartFar = Math.max(0, Math.min(30, Number(saved.startFar) || 0));
      state.scoreboardSwitchAt8 = Boolean(saved.switchAt8);
      state.scoreboardNearName = saved.nearName || 'Near Team';
      state.scoreboardFarName = saved.farName || 'Far Team';
      state.scoreboardOverrides = (saved.overrides && typeof saved.overrides === 'object') ? { ...saved.overrides } : {};
    } else {
      state.scoreboardMode = 'rally_15_serve_to_win';
      state.scoreboardStartNear = 0;
      state.scoreboardStartFar = 0;
      state.scoreboardSwitchAt8 = false;
      state.scoreboardNearName = 'Near Team';
      state.scoreboardFarName = 'Far Team';
      state.scoreboardOverrides = {};
    }

    if (el.scoreboardModeSelect) el.scoreboardModeSelect.value = state.scoreboardMode;
    if (el.scoreboardStartNear) el.scoreboardStartNear.value = String(state.scoreboardStartNear);
    if (el.scoreboardStartFar) el.scoreboardStartFar.value = String(state.scoreboardStartFar);
    if (el.scoreboardSwitch8) el.scoreboardSwitch8.checked = state.scoreboardSwitchAt8;
    if (el.scoreboardNearName) el.scoreboardNearName.value = state.scoreboardNearName;
    if (el.scoreboardFarName) el.scoreboardFarName.value = state.scoreboardFarName;
    paintScoreboard();
  }

  function initScoreboardControls() {
    if (!el.scoreboardCard) return;
    if (el.scoreboardModeSelect) {
      el.scoreboardModeSelect.addEventListener('change', () => {
        state.scoreboardMode = el.scoreboardModeSelect.value;
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardStartNear) {
      el.scoreboardStartNear.addEventListener('input', () => {
        state.scoreboardStartNear = Math.max(0, Math.min(30, Number(el.scoreboardStartNear.value) || 0));
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardStartFar) {
      el.scoreboardStartFar.addEventListener('input', () => {
        state.scoreboardStartFar = Math.max(0, Math.min(30, Number(el.scoreboardStartFar.value) || 0));
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardSwitch8) {
      el.scoreboardSwitch8.addEventListener('change', () => {
        state.scoreboardSwitchAt8 = Boolean(el.scoreboardSwitch8.checked);
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardNearName) {
      el.scoreboardNearName.addEventListener('input', () => {
        state.scoreboardNearName = el.scoreboardNearName.value.trim() || 'Near Team';
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardFarName) {
      el.scoreboardFarName.addEventListener('input', () => {
        state.scoreboardFarName = el.scoreboardFarName.value.trim() || 'Far Team';
        saveJobScoreboardEdits();
        paintScoreboard();
      });
    }
    if (el.scoreboardCopyBtn) {
      el.scoreboardCopyBtn.addEventListener('click', async () => {
        const computed = recomputeClientScoreboard();
        if (!computed) return;
        const nearName = state.scoreboardNearName || 'Near Team';
        const farName = state.scoreboardFarName || 'Far Team';
        const ruleTxt = computed.serve_to_win
          ? `Rally ${computed.target_points} · Serve-to-Win`
          : `Rally ${computed.target_points}`;
        const nR = computed.rallies.length;
        const summaryText = `${nearName} ${computed.final_score.near_team} - ${computed.final_score.far_team} ${farName} (${ruleTxt} · ${nR} ${nR === 1 ? 'rally' : 'rallies'})`;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(summaryText);
          }
          if (el.scoreboardCopyLabel) {
            el.scoreboardCopyLabel.textContent = 'Copied ✓';
            setTimeout(() => {
              if (el.scoreboardCopyLabel) el.scoreboardCopyLabel.textContent = 'Copy Score';
            }, 1600);
          }
        } catch (_) {}
      });
    }
    if (el.scoreboardResetBtn) {
      el.scoreboardResetBtn.addEventListener('click', () => {
        clearJobScoreboardEdits();
        state.scoreboardOverrides = {};
        state.scoreboardStartNear = 0;
        state.scoreboardStartFar = 0;
        state.scoreboardSwitchAt8 = false;
        state.scoreboardMode = 'rally_15_serve_to_win';
        state.scoreboardNearName = 'Near Team';
        state.scoreboardFarName = 'Far Team';
        if (el.scoreboardStartNear) el.scoreboardStartNear.value = '0';
        if (el.scoreboardStartFar) el.scoreboardStartFar.value = '0';
        if (el.scoreboardSwitch8) el.scoreboardSwitch8.checked = false;
        if (el.scoreboardModeSelect) el.scoreboardModeSelect.value = 'rally_15_serve_to_win';
        if (el.scoreboardNearName) el.scoreboardNearName.value = 'Near Team';
        if (el.scoreboardFarName) el.scoreboardFarName.value = 'Far Team';
        paintScoreboard();
      });
    }
  }

  function renderTimelineMoments(rallies, bounces) {
    const hasRallyEvents = Array.isArray(rallies && rallies.events);
    const hasBounceEvents = Array.isArray(bounces && bounces.events);

    if (!hasRallyEvents && !hasBounceEvents) {
      el.timelineMomentsCard.classList.add('view-hidden');
      el.rallyChipsRow.innerHTML = '';
      el.bounceChipsRow.innerHTML = '';
      return;
    }

    el.timelineMomentsCard.classList.remove('view-hidden');
    const rallyEvents = hasRallyEvents ? rallies.events : [];
    const bounceEvents = hasBounceEvents ? bounces.events : [];
    el.timelineSummaryPill.textContent = `${rallyEvents.length} rallies · ${bounceEvents.length} bounces`;

    el.rallyChipsRow.innerHTML = '';
    if (rallyEvents.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'moment-empty-hint';
      empty.textContent = 'No rally segments detected in this clip.';
      el.rallyChipsRow.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      rallyEvents.forEach((ev, idx) => {
        const rallyNum = ev.index ?? (idx + 1);
        const startSec = Number(ev.start_sec) || 0;
        const durSec = Number(ev.duration_sec);
        const shotsNum = Number(ev.shots);
        const hasShots = Number.isFinite(shotsNum) && shotsNum > 0;
        const shotsText = hasShots ? `${shotsNum} ${shotsNum === 1 ? 'shot' : 'shots'}` : '';
        const durText = Number.isFinite(durSec)
          ? (hasShots ? ` (${durSec.toFixed(1)}s · ${shotsText})` : ` (${durSec.toFixed(1)}s)`)
          : (hasShots ? ` (${shotsText})` : '');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'moment-chip rally-chip';

        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined moment-chip-play';
        icon.textContent = 'play_arrow';

        const txt = document.createElement('span');
        txt.textContent = `Rally #${rallyNum} · ${formatTimestampTenths(startSec)}${durText}`;

        btn.appendChild(icon);
        btn.appendChild(txt);
        btn.addEventListener('click', () => {
          const activeJob = state.activeVideoJob || state.selectedResultJob;
          const rallyKey = ev.index != null ? String(ev.index) : String(rallyNum);
          const reelEntry = state.activeVideoTab === 'highlights'
            && activeJob
            && activeJob.summary
            && activeJob.summary.highlights
            && activeJob.summary.highlights.rally_reel_map
            ? activeJob.summary.highlights.rally_reel_map[rallyKey]
            : null;
          const targetSec = reelEntry && Number.isFinite(Number(reelEntry.reel_start_sec))
            ? Number(reelEntry.reel_start_sec)
            : startSec;
          seekVideoTo(targetSec, btn);
        });
        frag.appendChild(btn);
      });
      el.rallyChipsRow.appendChild(frag);
    }

    el.bounceChipsRow.innerHTML = '';
    if (bounceEvents.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'moment-empty-hint';
      empty.textContent = 'No bounce events detected in this clip.';
      el.bounceChipsRow.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      bounceEvents.forEach((ev, idx) => {
        const bounceNum = ev.index ?? (idx + 1);
        const timeSec = Number(ev.time_sec) || 0;
        const isIn = ev.in_bounds !== false;
        const zoneLabel = formatZoneLabel(ev.zone);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `moment-chip bounce-chip ${isIn ? 'is-in' : 'is-out'}`;

        const metaTxt = document.createElement('span');
        metaTxt.textContent = `#${bounceNum} · ${formatTimestampTenths(timeSec)}`;

        const badge = document.createElement('span');
        badge.className = 'bounce-badge';
        badge.textContent = isIn ? 'IN' : 'OUT';

        btn.appendChild(metaTxt);
        btn.appendChild(badge);

        if (zoneLabel && (isIn || zoneLabel !== 'Out')) {
          const zoneTxt = document.createElement('span');
          zoneTxt.textContent = `· ${zoneLabel}`;
          btn.appendChild(zoneTxt);
        }

        btn.addEventListener('click', () => seekVideoTo(Math.max(0, timeSec - 0.4), btn));
        frag.appendChild(btn);
      });
      el.bounceChipsRow.appendChild(frag);
    }
  }

  function renderMovementSection(movement) {
    if (!movement || (!movement.sides && !movement.players)) {
      el.movementCard.classList.add('view-hidden');
      return;
    }

    el.movementCard.classList.remove('view-hidden');
    const sides = movement.sides || {};
    const far = sides.far || {};
    const near = sides.near || {};

    const fillSide = (sideData, distEl, avgEl, peakEl, nvzEl) => {
      const dist = Number(sideData.distance_m);
      const avgMs = Number(sideData.avg_speed_ms);
      const avgKmh = Number.isFinite(Number(sideData.avg_speed_kmh))
        ? Number(sideData.avg_speed_kmh)
        : (Number.isFinite(avgMs) ? avgMs * 3.6 : NaN);
      const peakMs = Number(sideData.peak_speed_ms);
      const peakKmh = Number.isFinite(Number(sideData.peak_speed_kmh))
        ? Number(sideData.peak_speed_kmh)
        : (Number.isFinite(peakMs) ? peakMs * 3.6 : NaN);
      const nvz = Number(sideData.kitchen_pct);

      distEl.textContent = Number.isFinite(dist) ? `${dist.toFixed(1)} m` : '—';
      avgEl.textContent = Number.isFinite(avgMs)
        ? `${avgMs.toFixed(1)} m/s (${avgKmh.toFixed(1)} km/h)`
        : '—';
      peakEl.textContent = Number.isFinite(peakMs)
        ? `${peakMs.toFixed(1)} m/s (${peakKmh.toFixed(1)} km/h)`
        : '—';
      nvzEl.textContent = Number.isFinite(nvz) ? `${nvz.toFixed(1)}%` : '—';
    };

    fillSide(far, el.farDistance, el.farAvgSpeed, el.farPeakSpeed, el.farKitchenPct);
    fillSide(near, el.nearDistance, el.nearAvgSpeed, el.nearPeakSpeed, el.nearKitchenPct);

    // Normalize players (supports either array of objects or { 'Far-1': {...} } map)
    let playerList = [];
    if (Array.isArray(movement.players)) {
      playerList = movement.players.map((p, i) => ({
        id: p.id || p.label || `Player ${i + 1}`,
        ...p
      }));
    } else if (movement.players && typeof movement.players === 'object') {
      playerList = Object.entries(movement.players).map(([id, p]) => ({
        id,
        ...(p || {})
      }));
    }

    el.playerBreakdownList.innerHTML = '';
    if (playerList.length > 0) {
      el.playerBreakdownWrap.classList.remove('view-hidden');
      el.movementSummaryPill.textContent = `${playerList.length} ${playerList.length === 1 ? 'player' : 'players'} tracked`;

      const frag = document.createDocumentFragment();
      playerList.forEach((p) => {
        const card = document.createElement('div');
        card.className = 'player-pill-card';

        const isFar = String(p.side || p.id || '').toLowerCase().includes('far');
        const dotClass = isFar ? 'side-far-dot' : 'side-near-dot';

        const top = document.createElement('div');
        top.className = 'player-pill-top';

        const idBadge = document.createElement('span');
        idBadge.className = 'player-id-badge';
        const dot = document.createElement('span');
        dot.className = `side-dot ${dotClass}`;
        const idTxt = document.createElement('span');
        idTxt.textContent = String(p.id);
        idBadge.appendChild(dot);
        idBadge.appendChild(idTxt);

        const nvz = document.createElement('span');
        nvz.className = 'player-pill-nvz';
        nvz.textContent = Number.isFinite(Number(p.kitchen_pct))
          ? `NVZ ${Number(p.kitchen_pct).toFixed(1)}%`
          : 'NVZ —';

        top.appendChild(idBadge);
        top.appendChild(nvz);

        const metrics = document.createElement('div');
        metrics.className = 'player-pill-metrics';

        const avgMs = Number(p.avg_speed_ms);
        const avgKmh = Number.isFinite(Number(p.avg_speed_kmh))
          ? Number(p.avg_speed_kmh)
          : (Number.isFinite(avgMs) ? avgMs * 3.6 : NaN);
        const peakMs = Number(p.peak_speed_ms);
        const peakKmh = Number.isFinite(Number(p.peak_speed_kmh))
          ? Number(p.peak_speed_kmh)
          : (Number.isFinite(peakMs) ? peakMs * 3.6 : NaN);

        const addMetric = (k, v) => {
          const item = document.createElement('div');
          item.className = 'player-metric-item';
          const kEl = document.createElement('span');
          kEl.className = 'player-metric-k';
          kEl.textContent = k;
          const vEl = document.createElement('span');
          vEl.className = 'player-metric-v';
          vEl.textContent = v;
          item.appendChild(kEl);
          item.appendChild(vEl);
          metrics.appendChild(item);
        };

        addMetric('Dist', Number.isFinite(Number(p.distance_m)) ? `${Number(p.distance_m).toFixed(1)} m` : '—');
        addMetric('Avg', Number.isFinite(avgKmh) ? `${avgKmh.toFixed(1)} km/h` : '—');
        addMetric('Peak', Number.isFinite(peakKmh) ? `${peakKmh.toFixed(1)} km/h` : '—');

        card.appendChild(top);
        card.appendChild(metrics);
        frag.appendChild(card);
      });
      el.playerBreakdownList.appendChild(frag);
    } else {
      el.playerBreakdownWrap.classList.add('view-hidden');
      const totalD = Number(movement.total_distance_m);
      el.movementSummaryPill.textContent = Number.isFinite(totalD) ? `Total ${totalD.toFixed(1)} m` : 'Far vs Near court';
    }
  }

  function renderSnapshotImage(imgEl, dlEl, url, fallbackLabel) {
    if (url) {
      imgEl.src = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
      imgEl.alt = fallbackLabel;
      dlEl.href = `${url}${url.includes('?') ? '&' : '?'}download=1`;
      dlEl.style.pointerEvents = 'auto';
      dlEl.style.opacity = '1';
    } else {
      imgEl.removeAttribute('src');
      dlEl.href = '#';
      dlEl.style.pointerEvents = 'none';
      dlEl.style.opacity = '0.5';
    }
  }

  function switchVideoViewTab(tab, job) {
    const targetJob = job || state.activeVideoJob || state.selectedResultJob;
    const urls = (targetJob && targetJob.urls) || {};
    const hasHighlights = Boolean(urls.highlights) && (targetJob?.summary?.highlights?.generated !== false);
    const resolvedTab = (tab === 'highlights' && hasHighlights) ? 'highlights' : 'composite';
    state.activeVideoTab = resolvedTab;

    if (el.videoTabComposite) {
      const isComp = resolvedTab === 'composite';
      el.videoTabComposite.classList.toggle('active', isComp);
      el.videoTabComposite.setAttribute('aria-selected', isComp ? 'true' : 'false');
    }
    if (el.videoTabHighlights) {
      const isHi = resolvedTab === 'highlights';
      el.videoTabHighlights.classList.toggle('active', isHi);
      el.videoTabHighlights.setAttribute('aria-selected', isHi ? 'true' : 'false');
    }

    if (!el.resultVideo) return;
    const targetUrl = resolvedTab === 'highlights' ? urls.highlights : urls.video;
    const prevMuted = Boolean(el.resultVideo.muted);
    const prevVolume = Number.isFinite(el.resultVideo.volume) ? el.resultVideo.volume : 1;

    try {
      el.resultVideo.pause();
    } catch (_) {}

    if (targetUrl) {
      if (el.resultVideo.getAttribute('src') !== targetUrl) {
        el.resultVideo.src = targetUrl;
        el.resultVideo.load();
      }
    } else if (el.resultVideo.hasAttribute('src')) {
      el.resultVideo.removeAttribute('src');
      el.resultVideo.load();
    }

    el.resultVideo.muted = prevMuted;
    el.resultVideo.volume = prevVolume;
  }

  function renderResults(job) {
    if (!job) return;
    state.selectedResultJobId = job.id;
    state.selectedResultJob = job;
    state.activeVideoJob = job;
    const s = job.summary || {};
    const rallies = s.rallies || {};
    const kitchen = s.kitchen || {};
    const zones = s.zones || {};
    const zoneCounts = zones.counts || {};
    const dq = s.detection_quality || {};
    const urls = job.urls || {};

    document.querySelectorAll('.cv-results-only').forEach((node) => {
      node.classList.remove('view-hidden');
    });

    el.resultFilename.textContent = job.filename || 'Match Analysis';
    el.metaPresetPill.textContent = `Preset: ${job.preset || s.preset || 'balanced'}`;
    if (el.metaCourtPill) {
      const calMode = s.court_calibration || job.courtCalibration;
      if (calMode) {
        el.metaCourtPill.textContent = calMode === 'manual' ? 'Court: Manual Pin' : 'Court: Auto';
        el.metaCourtPill.classList.remove('view-hidden');
      } else {
        el.metaCourtPill.classList.add('view-hidden');
      }
    }
    el.metaDurationPill.textContent = `Duration: ${formatDuration(s.duration_sec)}`;
    el.metaProcPill.textContent = `Processed in ${formatSeconds(s.processing_time_sec, 1)}`;

    if (typeof s.audio_preserved === 'boolean') {
      el.metaAudioPill.textContent = s.audio_preserved ? 'Audio: Preserved' : 'Audio: Muted';
      el.metaAudioPill.classList.remove('view-hidden');
    } else {
      el.metaAudioPill.classList.add('view-hidden');
    }

    if (urls.downloadVideo) {
      el.downloadVideoLink.href = urls.downloadVideo;
      el.downloadVideoLink.style.display = 'inline-flex';
      if (el.downloadVideoLabel) {
        el.downloadVideoLabel.textContent = 'Download Composite MP4';
      }
    } else {
      el.downloadVideoLink.style.display = 'none';
    }

    if (el.repinCourtBtn) {
      el.repinCourtBtn.classList.toggle('view-hidden', !job.canRecalibrate);
    }

    const hasHighlights = Boolean(urls.highlights) && (s.highlights?.generated !== false);
    if (el.downloadHighlightsLink) {
      el.downloadHighlightsLink.classList.toggle('view-hidden', !hasHighlights);
      el.downloadHighlightsLink.href = hasHighlights ? (urls.downloadHighlights || urls.highlights) : '#';
    }
    if (el.videoViewBar) {
      el.videoViewBar.classList.toggle('view-hidden', !hasHighlights);
    }
    if (el.highlightsSavingsPill) {
      const h = s.highlights;
      if (hasHighlights && h && Number.isFinite(Number(h.highlight_duration_sec))) {
        const clipCount = Number(h.clip_count) || 0;
        const rallyLabel = clipCount === 1 ? 'rally' : 'rallies';
        const durLabel = formatDuration(h.highlight_duration_sec);
        if (Number(h.time_saved_pct) >= 5) {
          el.highlightsSavingsPill.textContent = `${durLabel} reel · ${Math.round(h.time_saved_pct)}% dead time cut · ${clipCount} ${rallyLabel}`;
        } else {
          el.highlightsSavingsPill.textContent = `${durLabel} reel · ${clipCount} ${rallyLabel}`;
        }
      } else {
        el.highlightsSavingsPill.textContent = hasHighlights ? 'Highlight reel ready' : '';
      }
    }

    switchVideoViewTab('composite', job);

    if (el.resultQualityTip && el.resultQualityTipText) {
      const tips = [];
      const ballPct = Number(dq.ball_detected_pct);
      const courtPct = Number(dq.court_lock_pct);
      const audioMuted = (s.audio_preserved === false) || (s.highlights && Number(s.highlights.audio_hits_detected) === 0);
      if (Number.isFinite(ballPct) && ballPct < 15) {
        tips.push(`Low ball visibility (${Math.round(ballPct)}%) — original phone footage (not WhatsApp-compressed) or brighter lighting improves rally cuts.`);
      }
      if (Number.isFinite(courtPct) && courtPct < 90) {
        tips.push(`Court lock was ${Math.round(courtPct)}% — use Re-pin Court to lock all 4 outer court corners.`);
      }
      if (audioMuted) {
        tips.push('No match audio detected — keeping original court sound helps separate live rallies from dead pauses.');
      }
      if (tips.length > 0) {
        el.resultQualityTipText.textContent = tips.join(' ');
        el.resultQualityTip.classList.remove('view-hidden');
      } else {
        el.resultQualityTipText.textContent = '';
        el.resultQualityTip.classList.add('view-hidden');
      }
    }

    // Match Scoreboard (Rally 15 Serve-to-Win + Next-Server Logic)
    renderScoreboard(s.scoreboard);

    // Interactive Timeline (Rallies + Bounces)
    renderTimelineMoments(rallies, s.bounces);

    // 10 KPI Cards (6 core + 4 v2)
    const rallyCount = Number.isFinite(Number(rallies.count)) ? Number(rallies.count) : 0;
    el.kpiRalliesCount.textContent = String(rallyCount);
    const avgShots = Number(rallies.avg_shots);
    if (Number.isFinite(avgShots) && avgShots > 0) {
      el.kpiRalliesSub.textContent = `${rallyCount === 1 ? '1 rally' : `${rallyCount} rallies`} · avg ${avgShots.toFixed(1)} shots/pt`;
    } else {
      el.kpiRalliesSub.textContent = rallyCount === 1 ? '1 rally detected' : `${rallyCount} rallies detected`;
    }

    el.kpiAvgRally.textContent = formatSeconds(rallies.avg_sec, 1);
    el.kpiShortestRally.textContent = `Shortest: ${formatSeconds(rallies.shortest_sec, 1)}`;
    el.kpiLongestRally.textContent = formatSeconds(rallies.longest_sec, 1);
    el.kpiRallyTempo.textContent = `${formatNum(rallies.tempo_per_min, 1)} / min`;

    el.kpiKitchenPresence.textContent = `${formatNum(kitchen.kitchen_presence_pct, 1)}%`;
    el.kpiKitchenSub.textContent = `Avg ${formatNum(kitchen.avg_players_in_kitchen, 2)} players at NVZ`;

    el.kpiDetectionLock.textContent = `Court ${formatNum(dq.court_lock_pct, 0)}% · Ball ${formatNum(dq.ball_detected_pct, 0)}%`;
    el.kpiDetectionSub.textContent = `Avg ${formatNum(dq.avg_players_detected, 1)} players tracked`;

    // KPI 7: Bounces Detected
    const bounces = s.bounces;
    if (bounces && Number.isFinite(Number(bounces.total))) {
      const totalB = Number(bounces.total);
      const inB = Number(bounces.in_bounds) || 0;
      const outB = Number(bounces.out_of_bounds) || 0;
      const inPct = Number.isFinite(Number(bounces.in_pct))
        ? Math.round(Number(bounces.in_pct))
        : (totalB > 0 ? Math.round((inB / totalB) * 100) : 0);
      el.kpiBouncesCount.textContent = String(totalB);
      el.kpiBouncesSub.textContent = totalB > 0 ? `${inB} In · ${outB} Out (${inPct}%)` : '0 In · 0 Out';
    } else {
      el.kpiBouncesCount.textContent = '—';
      el.kpiBouncesSub.textContent = 'No bounce telemetry';
    }

    // KPI 8: Peak Ball Speed
    const ballSpeed = s.ball_speed;
    if (ballSpeed && Number.isFinite(Number(ballSpeed.peak_kmh)) && (ballSpeed.samples === undefined || Number(ballSpeed.samples) > 0)) {
      const peakKmh = Number(ballSpeed.peak_kmh);
      const avgKmh = Number.isFinite(Number(ballSpeed.avg_kmh)) ? Number(ballSpeed.avg_kmh) : null;
      const peakMph = Number.isFinite(Number(ballSpeed.peak_mph))
        ? Number(ballSpeed.peak_mph)
        : peakKmh * 0.621371;
      el.kpiBallSpeed.textContent = `${peakKmh.toFixed(1)} km/h`;
      el.kpiBallSpeedSub.textContent = avgKmh !== null
        ? `Avg ${avgKmh.toFixed(1)} km/h · ${Math.round(peakMph)} mph`
        : `${Math.round(peakMph)} mph peak`;
    } else {
      el.kpiBallSpeed.textContent = '—';
      el.kpiBallSpeedSub.textContent = ballSpeed ? 'Insufficient ball samples' : 'No ball speed telemetry';
    }

    // KPI 9 & 10: Distance Covered & Peak Player Speed
    const movement = s.movement;
    const sides = movement && movement.sides ? movement.sides : null;
    const farSide = sides && sides.far ? sides.far : null;
    const nearSide = sides && sides.near ? sides.near : null;

    if (movement && (Number.isFinite(Number(movement.total_distance_m)) || farSide || nearSide)) {
      const farDist = farSide && Number.isFinite(Number(farSide.distance_m)) ? Number(farSide.distance_m) : 0;
      const nearDist = nearSide && Number.isFinite(Number(nearSide.distance_m)) ? Number(nearSide.distance_m) : 0;
      const totalDist = Number.isFinite(Number(movement.total_distance_m))
        ? Number(movement.total_distance_m)
        : (farDist + nearDist);
      el.kpiDistanceCovered.textContent = `${totalDist.toFixed(1)} m`;
      el.kpiDistanceSub.textContent = `Far ${Math.round(farDist)}m · Near ${Math.round(nearDist)}m`;

      const farPeak = farSide && Number.isFinite(Number(farSide.peak_speed_ms)) ? Number(farSide.peak_speed_ms) : 0;
      const nearPeak = nearSide && Number.isFinite(Number(nearSide.peak_speed_ms)) ? Number(nearSide.peak_speed_ms) : 0;
      const peakMs = Number.isFinite(Number(movement.peak_speed_ms))
        ? Number(movement.peak_speed_ms)
        : Math.max(farPeak, nearPeak);
      const peakKmh = peakMs * 3.6;
      el.kpiPlayerSpeed.textContent = `${peakMs.toFixed(1)} m/s`;
      el.kpiPlayerSpeedSub.textContent = `${peakKmh.toFixed(1)} km/h sprint`;
    } else {
      el.kpiDistanceCovered.textContent = '—';
      el.kpiDistanceSub.textContent = 'No player tracking data';
      el.kpiPlayerSpeed.textContent = '—';
      el.kpiPlayerSpeedSub.textContent = 'No player tracking data';
    }

    // Team & Player Movement Card
    renderMovementSection(movement);

    // Zone Occupancy Bar
    const topPct = Number(zones.backcourt_top_pct) || 0;
    const kitchenPct = Number(zones.kitchen_pct) || 0;
    const bottomPct = Number(zones.backcourt_bottom_pct) || 0;
    const totalPct = topPct + kitchenPct + bottomPct;

    if (totalPct > 0) {
      el.zoneBarTop.style.width = `${(topPct / totalPct) * 100}%`;
      el.zoneBarKitchen.style.width = `${(kitchenPct / totalPct) * 100}%`;
      el.zoneBarBottom.style.width = `${(bottomPct / totalPct) * 100}%`;
    } else {
      el.zoneBarTop.style.width = '33.3%';
      el.zoneBarKitchen.style.width = '33.4%';
      el.zoneBarBottom.style.width = '33.3%';
    }

    const totalHits = (Number(zoneCounts.backcourt_top) || 0) + (Number(zoneCounts.kitchen) || 0) + (Number(zoneCounts.backcourt_bottom) || 0);
    el.zoneTotalHits.textContent = `${totalHits} zone samples`;
    el.zoneValTop.textContent = `${formatNum(topPct, 1)}% (${zoneCounts.backcourt_top ?? 0})`;
    el.zoneValKitchen.textContent = `${formatNum(kitchenPct, 1)}% (${zoneCounts.kitchen ?? 0})`;
    el.zoneValBottom.textContent = `${formatNum(bottomPct, 1)}% (${zoneCounts.backcourt_bottom ?? 0})`;

    // Snapshots (3 core + 2 v2)
    renderSnapshotImage(el.imgPlayerHeatmap, el.dlPlayerHeatmap, urls.playerHeatmap, 'Player Movement Heatmap');
    renderSnapshotImage(el.imgBallHeatmap, el.dlBallHeatmap, urls.ballHeatmap, 'Ball Trajectory Heatmap');
    renderSnapshotImage(el.imgKitchenZones, el.dlKitchenZones, urls.kitchenZones, 'Kitchen & Court Zones');

    if (urls.bounceMap) {
      el.snapshotCardBounceMap.classList.remove('view-hidden');
      renderSnapshotImage(el.imgBounceMap, el.dlBounceMap, urls.bounceMap, 'Bounce & Shot Map');
    } else {
      el.snapshotCardBounceMap.classList.add('view-hidden');
      renderSnapshotImage(el.imgBounceMap, el.dlBounceMap, null, 'Bounce & Shot Map');
    }

    if (urls.playerScatter) {
      el.snapshotCardPlayerScatter.classList.remove('view-hidden');
      renderSnapshotImage(el.imgPlayerScatter, el.dlPlayerScatter, urls.playerScatter, 'Player Trails & Scatter');
    } else {
      el.snapshotCardPlayerScatter.classList.add('view-hidden');
      renderSnapshotImage(el.imgPlayerScatter, el.dlPlayerScatter, null, 'Player Trails & Scatter');
    }

    el.resultsSection.classList.remove('view-hidden');
    highlightSelectedRecentCard();
  }

  // --- Lightbox ---
  function openLightbox(src, title, downloadHref) {
    if (!src) return;
    el.lightboxTitle.textContent = title || 'Snapshot';
    el.lightboxImg.src = src;
    el.lightboxDownload.href = downloadHref || src;
    el.lightboxModal.classList.remove('view-hidden');
    void el.lightboxModal.offsetWidth;
    document.body.classList.add('modal-open');
  }

  function closeLightbox() {
    document.body.classList.remove('modal-open');
    setTimeout(() => {
      el.lightboxModal.classList.add('view-hidden');
      el.lightboxImg.removeAttribute('src');
    }, 300);
  }

  // --- Recent Analyses Gallery ---
  function highlightSelectedRecentCard() {
    el.recentJobsList.querySelectorAll('.recent-job-card').forEach((card) => {
      card.classList.toggle('is-selected', card.dataset.jobId === state.selectedResultJobId);
    });
  }

  function renderRecentJobs(jobs, activeJobId, queueLength, storageMode, workerMeta = null) {
    state.jobs = Array.isArray(jobs) ? jobs : [];
    if (workerMeta) {
      state.executionMode = workerMeta.executionMode || 'local';
      state.workerOnline = Boolean(workerMeta.workerOnline);
      state.workerName = workerMeta.workerName || null;
    }

    if (el.queueStatusPill) {
      el.queueStatusPill.classList.remove('is-online', 'is-offline', 'is-busy');
    }

    if (state.executionMode === 'remote') {
      const workerLabel = state.workerName || 'Windows Worker';
      if (activeJobId) {
        if (el.queueStatusPill) el.queueStatusPill.classList.add('is-busy', 'is-online');
        el.queueStatusText.textContent = queueLength > 0
          ? `${workerLabel} Active · ${queueLength} in queue`
          : `${workerLabel} Active · Live`;
      } else if (state.workerOnline) {
        if (el.queueStatusPill) el.queueStatusPill.classList.add('is-online');
        el.queueStatusText.textContent = queueLength > 0
          ? `${workerLabel} Online · ${queueLength} queued`
          : `${workerLabel} Online · Cloud R2`;
      } else {
        if (el.queueStatusPill) el.queueStatusPill.classList.add('is-offline');
        el.queueStatusText.textContent = queueLength > 0
          ? `Windows Worker Offline · ${queueLength} queued in R2`
          : 'Windows Worker Offline · Uploads Queue to R2';
      }
    } else if (activeJobId || queueLength > 0) {
      if (el.queueStatusPill) el.queueStatusPill.classList.add('is-busy');
      el.queueStatusText.textContent = queueLength > 0
        ? `Analyzing · ${queueLength} in queue`
        : 'Analysis Running · Live';
    } else {
      if (el.queueStatusPill) el.queueStatusPill.classList.add('is-online');
      el.queueStatusText.textContent = storageMode === 'r2'
        ? 'Engine Ready · Cloud R2'
        : 'Engine Ready · Local Disk';
    }
    const retentionKicker = document.getElementById('recent-retention-kicker');
    if (retentionKicker) {
      retentionKicker.textContent = storageMode === 'r2'
        ? 'HISTORY · CLOUD R2 · MANUAL DELETE'
        : 'HISTORY · SAVED UNTIL DELETED';
    }

    if (state.jobs.length === 0) {
      el.recentJobsList.innerHTML = `
        <div class="recent-empty-state">
          <span class="material-symbols-outlined">video_library</span>
          <p>No recent video analyses yet. Upload a pickleball clip above to get started.</p>
        </div>
      `;
      return;
    }

    el.recentJobsList.innerHTML = '';
    const fragment = document.createDocumentFragment();

    state.jobs.slice(0, 10).forEach((job) => {
      const card = document.createElement('div');
      card.className = 'recent-job-card';
      card.dataset.jobId = job.id;
      if (job.id === state.selectedResultJobId) {
        card.classList.add('is-selected');
      }
      if (job.status === 'failed') {
        card.classList.add('is-failed');
      } else if (job.status === 'processing' || job.status === 'queued') {
        card.classList.add('is-processing');
      }

      const thumbBox = document.createElement('div');
      thumbBox.className = 'recent-thumb-box';
      if (job.status === 'failed') {
        thumbBox.classList.add('is-failed');
      } else if (job.status === 'processing' || job.status === 'queued') {
        thumbBox.classList.add('is-processing');
      }
      if (job.status === 'completed' && job.urls && job.urls.thumbnail) {
        const img = document.createElement('img');
        img.src = job.urls.thumbnail;
        img.alt = job.filename || 'Video thumbnail';
        img.loading = 'lazy';
        img.onerror = () => {
          thumbBox.innerHTML = '<span class="material-symbols-outlined">movie</span>';
        };
        thumbBox.appendChild(img);
      } else {
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined';
        icon.textContent = job.status === 'failed' ? 'error' : 'movie';
        thumbBox.appendChild(icon);
      }

      const body = document.createElement('div');
      body.className = 'recent-job-body';

      const top = document.createElement('div');
      top.className = 'recent-job-top';

      const nameEl = document.createElement('div');
      nameEl.className = 'recent-job-name';
      const displayName = job.filename || 'Untitled video';
      nameEl.textContent = displayName;
      nameEl.title = displayName;

      const badge = document.createElement('span');
      badge.className = `status-badge status-${escapeHtml(job.status || 'queued')}`;
      badge.textContent = job.status || 'queued';

      top.appendChild(nameEl);
      top.appendChild(badge);
      if (job.storage === 'r2') {
        const storageChip = document.createElement('span');
        storageChip.className = 'storage-chip';
        storageChip.textContent = 'Cloud R2';
        top.appendChild(storageChip);
      }

      const meta = document.createElement('div');
      meta.className = 'recent-job-meta';
      const ts = formatTimestamp(job.createdAt);
      const preset = job.preset || 'balanced';
      const metaParts = [preset];
      if (Number.isFinite(job.fileSizeBytes) && job.fileSizeBytes > 0) {
        metaParts.push(formatBytes(job.fileSizeBytes));
      }
      if (ts) metaParts.push(ts);
      meta.textContent = metaParts.join(' · ');

      const snippet = document.createElement('div');
      snippet.className = 'recent-job-snippet';
      if (job.status === 'completed' && job.summary && job.summary.rallies) {
        const r = job.summary.rallies;
        snippet.textContent = `${r.count ?? 0} rallies · ${formatNum(r.tempo_per_min, 1)}/min · ${formatDuration(job.summary.duration_sec)}`;
      } else if (job.status === 'completed') {
        snippet.textContent = 'Analysis complete · Click to view';
      } else if (job.status === 'processing' || job.status === 'queued') {
        snippet.textContent = job.status === 'queued'
          ? `Queued (#${job.queuePosition || 1}) · Click to monitor`
          : `Processing (${Math.round(job.percent || 0)}%) · Click to monitor`;
      } else if (job.status === 'failed') {
        const rawErr = job.error || 'Analysis failed';
        snippet.textContent = formatJobErrorText(rawErr);
        snippet.title = rawErr;
        snippet.style.color = 'var(--red)';
      }

      body.appendChild(top);
      body.appendChild(meta);
      body.appendChild(snippet);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn recent-delete-btn';
      delBtn.setAttribute('aria-label', `Delete ${job.filename || 'analysis'}`);
      delBtn.innerHTML = '<span class="material-symbols-outlined">delete</span>';

      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        delBtn.disabled = true;
        try {
          const res = await fetch(`/api/analytics/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
          if (res.ok) {
            if (state.activeJobId === job.id) {
              stopPolling();
              state.activeJobId = null;
              hideProgressPanel();
            }
            if (state.selectedResultJobId === job.id) {
              state.selectedResultJobId = null;
              el.resultsSection.classList.add('view-hidden');
            }
            await fetchRecentJobs();
          } else {
            delBtn.disabled = false;
          }
        } catch (err) {
          console.warn('Delete failed:', err);
          delBtn.disabled = false;
        }
      });

      card.addEventListener('click', async () => {
        if (job.status === 'awaiting_corners') {
          loadAwaitingCornersFrame(job);
          return;
        }

        if (job.status === 'completed') {
          try {
            const res = await fetch(`/api/analytics/jobs/${encodeURIComponent(job.id)}`, { cache: 'no-store' });
            const data = res.ok ? await res.json() : null;
            renderResults((data && data.job) || job);
            el.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } catch (_) {
            renderResults(job);
            el.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        } else if (job.status === 'processing' || job.status === 'queued') {
          if (state.activeJobId !== job.id && state.optimizingJobId !== job.id) {
            state.optimizingUsed = (job.stage === 'optimizing') || (Number(job.fileSizeBytes) > AUTO_DOWNSIZE_BYTES);
            state.optimizingJobId = state.optimizingUsed ? job.id : null;
            resetProgressSavingsPill();
          }
          state.activeJobId = job.id;
          renderJobProgress(job);
          startPolling(job.id);
          el.progressSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (job.status === 'failed') {
          showAlert('Previous Job Failed', formatJobErrorText(job.error || 'This analysis run failed.'));
        }
      });

      card.appendChild(thumbBox);
      card.appendChild(body);
      card.appendChild(delBtn);
      fragment.appendChild(card);
    });

    el.recentJobsList.appendChild(fragment);
  }

  async function fetchRecentJobs(reconnectActive = false) {
    try {
      const res = await fetch('/api/analytics/jobs', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      renderRecentJobs(jobs, data.activeJobId, data.queueLength || 0, data.storageMode || 'local', {
        executionMode: data.executionMode || 'local',
        workerOnline: Boolean(data.workerOnline),
        workerName: data.workerName || null,
      });

      const hasActiveQueue = jobs.some((j) => j.status === 'queued' || j.status === 'processing');
      if (state.queueRefreshTimer) {
        clearTimeout(state.queueRefreshTimer);
        state.queueRefreshTimer = null;
      }
      if (hasActiveQueue && document.visibilityState === 'visible') {
        state.queueRefreshTimer = setTimeout(() => {
          state.queueRefreshTimer = null;
          if (!state.activeXhr && !state.activeCompressionCancel && !state.activeChunkUploadAbort) {
            fetchRecentJobs(false);
          }
        }, 5000);
      }

      if (data.executionMode === 'remote' && !state.workerStatusTimer) {
        state.workerStatusTimer = setInterval(() => {
          if (document.visibilityState === 'visible' && !state.activeXhr && !state.activeCompressionCancel && !state.activeChunkUploadAbort) {
            fetchRecentJobs(false);
          }
        }, 20000);
      }

      if (reconnectActive && !state.activeJobId && !state.activeXhr) {
        const running = jobs.find((j) => j.status === 'processing' || j.status === 'queued');
        if (running) {
          state.activeJobId = running.id;
          renderJobProgress(running);
          startPolling(running.id);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch recent analyses:', err);
      el.recentJobsList.innerHTML = `
        <div class="recent-empty-state">
          <span class="material-symbols-outlined">cloud_off</span>
          <p>Could not load recent analyses. Click Refresh to retry.</p>
        </div>
      `;
    }
  }

  // --- Initialization ---
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initConfigControls();
    initCalibrationControls();
    initScoreboardControls();

    el.cancelJobBtn.addEventListener('click', cancelActiveJob);
    if (el.queueAnotherBtn) {
      el.queueAnotherBtn.addEventListener('click', () => {
        clearSelectedFile();
        hideAlert();
        el.uploadSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    el.refreshJobsBtn.addEventListener('click', () => fetchRecentJobs(false));

    if (el.videoTabComposite) {
      el.videoTabComposite.addEventListener('click', () => switchVideoViewTab('composite'));
    }
    if (el.videoTabHighlights) {
      el.videoTabHighlights.addEventListener('click', () => switchVideoViewTab('highlights'));
    }

    el.analyzeAnotherBtn.addEventListener('click', () => {
      clearSelectedFile();
      hideAlert();
      el.uploadSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Lightbox bindings
    document.querySelectorAll('.snapshot-thumb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const img = btn.querySelector('img');
        const src = img && img.getAttribute('src');
        if (!src) return;
        const card = btn.closest('.snapshot-card');
        const dl = card ? card.querySelector('.snapshot-dl-btn') : null;
        openLightbox(src, btn.dataset.title, dl ? dl.getAttribute('href') : src);
      });
    });

    el.lightboxCloseBtn.addEventListener('click', closeLightbox);
    el.lightboxModal.addEventListener('click', (e) => {
      if (e.target === el.lightboxModal) closeLightbox();
    });

    if (el.repinCourtBtn) el.repinCourtBtn.addEventListener('click', openRepinModal);
    if (el.repinCloseBtn) el.repinCloseBtn.addEventListener('click', closeRepinModal);
    if (el.repinCancelBtn) el.repinCancelBtn.addEventListener('click', closeRepinModal);
    if (el.repinResetBtn) {
      el.repinResetBtn.addEventListener('click', () => {
        state.repinCorners = DEFAULT_COURT_CORNERS.map((pt) => [...pt]);
        drawRepinOverlay();
      });
    }
    if (el.repinApplyBtn) el.repinApplyBtn.addEventListener('click', applyRepinCalibration);
    if (el.repinModal) {
      el.repinModal.addEventListener('click', (e) => {
        if (e.target === el.repinModal) closeRepinModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!el.lightboxModal.classList.contains('view-hidden')) closeLightbox();
        if (el.repinModal && !el.repinModal.classList.contains('view-hidden')) closeRepinModal();
      }
    });

    // Load recent runs and reconnect any active/queued job
    fetchRecentJobs(true);
  });
})();
