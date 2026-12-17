(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AnalyticsCourtDetect = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ORT_VERSION = '1.20.1';
  const ORT_CDN_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
  const MODEL_URL = '/api/analytics/models/court_detection.onnx';

  // Canonical 12-keypoint court coordinates (4 rows x 3 cols) matching CourtDetectorONNX
  const CANONICAL_POINTS = [
    [0, 0], [200, 0], [400, 0],
    [0, 300], [200, 300], [400, 300],
    [0, 580], [200, 580], [400, 580],
    [0, 880], [200, 880], [400, 880],
  ];
  const OUTER_CORNERS_CANON = [
    [0, 0],
    [400, 0],
    [400, 880],
    [0, 880],
  ];

  let ortLoadPromise = null;
  let sessionPromise = null;
  let canvasEl = null;

  function clamp01Corner(v) {
    return Math.max(0.01, Math.min(0.99, v));
  }

  function solve4PtHomography(srcPts, dstPts) {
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
        const tmpRow = A[col];
        A[col] = A[maxRow];
        A[maxRow] = tmpRow;
        const tmpB = b[col];
        b[col] = b[maxRow];
        b[maxRow] = tmpB;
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

  function normalizePoints2D(pts) {
    let mx = 0;
    let my = 0;
    for (let i = 0; i < pts.length; i++) {
      mx += pts[i][0];
      my += pts[i][1];
    }
    mx /= pts.length;
    my /= pts.length;

    let meanDist = 0;
    for (let i = 0; i < pts.length; i++) {
      meanDist += Math.hypot(pts[i][0] - mx, pts[i][1] - my);
    }
    meanDist /= pts.length;
    if (meanDist < 1e-9) return null;
    const s = Math.SQRT2 / meanDist;
    const normPts = pts.map(([x, y]) => [(x - mx) * s, (y - my) * s]);
    const T = [
      [s, 0, -s * mx],
      [0, s, -s * my],
      [0, 0, 1],
    ];
    const Tinv = [
      [1 / s, 0, mx],
      [0, 1 / s, my],
      [0, 0, 1],
    ];
    return { normPts, T, Tinv };
  }

  function mul3x3(A, B) {
    const out = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        out[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
      }
    }
    return out;
  }

  function smallestEigenvector9x9(M) {
    // Copy symmetric 9x9 matrix M and initialize V = I
    const n = 9;
    const A = M.map((row) => row.slice());
    const V = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (__, j) => (i === j ? 1 : 0))
    );

    for (let iter = 0; iter < 80; iter++) {
      let p = 0;
      let q = 1;
      let maxOff = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const val = Math.abs(A[i][j]);
          if (val > maxOff) {
            maxOff = val;
            p = i;
            q = j;
          }
        }
      }
      if (maxOff < 1e-12) break;

      const app = A[p][p];
      const aqq = A[q][q];
      const apq = A[p][q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;

      A[p][p] = app - t * apq;
      A[q][q] = aqq + t * apq;
      A[p][q] = 0;
      A[q][p] = 0;

      for (let k = 0; k < n; k++) {
        if (k === p || k === q) continue;
        const akp = A[k][p];
        const akq = A[k][q];
        A[k][p] = c * akp - s * akq;
        A[p][k] = A[k][p];
        A[k][q] = s * akp + c * akq;
        A[q][k] = A[k][q];
      }

      for (let k = 0; k < n; k++) {
        const vkp = V[k][p];
        const vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq;
        V[k][q] = s * vkp + c * vkq;
      }
    }

    let minIdx = 0;
    let minVal = A[0][0];
    for (let i = 1; i < n; i++) {
      if (A[i][i] < minVal) {
        minVal = A[i][i];
        minIdx = i;
      }
    }
    return V.map((row) => row[minIdx]);
  }

  function solveDLTHomography(srcPts, dstPts) {
    if (srcPts.length < 4) return null;
    if (srcPts.length === 4) return solve4PtHomography(srcPts, dstPts);

    const nSrc = normalizePoints2D(srcPts);
    const nDst = normalizePoints2D(dstPts);
    if (!nSrc || !nDst) return null;

    // Accumulate M = A^T * A (9x9)
    const M = Array.from({ length: 9 }, () => new Array(9).fill(0));
    for (let i = 0; i < srcPts.length; i++) {
      const x = nSrc.normPts[i][0];
      const y = nSrc.normPts[i][1];
      const u = nDst.normPts[i][0];
      const v = nDst.normPts[i][1];

      const row1 = [-x, -y, -1, 0, 0, 0, u * x, u * y, u];
      const row2 = [0, 0, 0, -x, -y, -1, v * x, v * y, v];
      for (let r = 0; r < 9; r++) {
        for (let c = r; c < 9; c++) {
          M[r][c] += row1[r] * row1[c] + row2[r] * row2[c];
        }
      }
    }
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < r; c++) {
        M[r][c] = M[c][r];
      }
    }

    const h = smallestEigenvector9x9(M);
    const Hnorm = [
      [h[0], h[1], h[2]],
      [h[3], h[4], h[5]],
      [h[6], h[7], h[8]],
    ];
    const Hmat = mul3x3(nDst.Tinv, mul3x3(Hnorm, nSrc.T));
    if (Math.abs(Hmat[2][2]) < 1e-12) return null;
    const scale = Hmat[2][2];
    const flat = [
      Hmat[0][0] / scale, Hmat[0][1] / scale, Hmat[0][2] / scale,
      Hmat[1][0] / scale, Hmat[1][1] / scale, Hmat[1][2] / scale,
      Hmat[2][0] / scale, Hmat[2][1] / scale, 1,
    ];
    return flat.every(Number.isFinite) ? flat : null;
  }

  function projectPt(H, x, y) {
    const denom = H[6] * x + H[7] * y + H[8];
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-6) return null;
    const px = (H[0] * x + H[1] * y + H[2]) / denom;
    const py = (H[3] * x + H[4] * y + H[5]) / denom;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    return [px, py];
  }

  function isValidCourtGeometry(pts) {
    for (let r = 0; r < 4; r++) {
      const lx = pts[r * 3][0];
      const mx = pts[r * 3 + 1][0];
      const rx = pts[r * 3 + 2][0];
      if (!(lx < mx && mx < rx)) return false;
    }
    const rowYs = [];
    for (let r = 0; r < 4; r++) {
      const avgY = (pts[r * 3][1] + pts[r * 3 + 1][1] + pts[r * 3 + 2][1]) / 3;
      rowYs.push(avgY);
    }
    if (!(rowYs[0] < rowYs[1] && rowYs[1] < rowYs[2] && rowYs[2] < rowYs[3])) {
      return false;
    }
    const topW = pts[2][0] - pts[0][0];
    const botW = pts[11][0] - pts[9][0];
    if (botW <= 1.0 || (topW / botW) < 0.18) {
      return false;
    }
    return true;
  }

  function areNotCollinear(p0, p1, p2, p3) {
    const area2 = (pts) => {
      let s = 0;
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        s += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
      }
      return Math.abs(s) * 0.5;
    };
    return area2([p0, p1, p2, p3]) > 25;
  }

  function buildCandidateQuads(validIndices) {
    const validSet = new Set(validIndices);
    const quads = [];
    const seen = new Set();
    const pushQuad = (a, b, c, d) => {
      if (!validSet.has(a) || !validSet.has(b) || !validSet.has(c) || !validSet.has(d)) return;
      const key = `${a},${b},${c},${d}`;
      if (seen.has(key)) return;
      seen.add(key);
      quads.push([a, b, c, d]);
    };

    // High-value deterministic court quadrilaterals first
    pushQuad(0, 2, 11, 9);
    pushQuad(3, 5, 8, 6);
    pushQuad(0, 2, 8, 6);
    pushQuad(3, 5, 11, 9);
    pushQuad(0, 5, 11, 6);
    pushQuad(1, 2, 11, 10);
    pushQuad(0, 1, 10, 9);
    pushQuad(1, 4, 8, 6);
    pushQuad(3, 4, 10, 9);

    // Deterministic spread across remaining valid 4-tuples up to 64 models
    const n = validIndices.length;
    for (let i = 0; i < n && quads.length < 64; i++) {
      for (let j = i + 1; j < n && quads.length < 64; j++) {
        for (let k = j + 1; k < n && quads.length < 64; k++) {
          for (let l = k + 1; l < n && quads.length < 64; l++) {
            pushQuad(validIndices[i], validIndices[j], validIndices[k], validIndices[l]);
          }
        }
      }
    }
    return quads;
  }

  function decodeCourtOutput(outputData, { scale, padX, padY, origW, origH, minConf = 0.35 }) {
    const numAnchors = 8400;
    if (!outputData || outputData.length < 41 * numAnchors) {
      return { detected: false, confidence: 0, reason: 'Invalid ONNX output tensor.' };
    }

    let bestIdx = -1;
    let bestConf = -1;
    for (let i = 0; i < numAnchors; i++) {
      const score = outputData[4 * numAnchors + i];
      if (score > bestConf) {
        bestConf = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0 || bestConf < minConf) {
      return {
        detected: false,
        confidence: Math.max(0, bestConf),
        reason: 'Court lines not clearly visible on this frame. Try another frame or adjust pins manually.',
      };
    }

    const srcPts = [];
    const kptConfs = [];
    const validIndices = [];
    for (let k = 0; k < 12; k++) {
      const rx = outputData[(5 + k * 3) * numAnchors + bestIdx];
      const ry = outputData[(5 + k * 3 + 1) * numAnchors + bestIdx];
      const rc = outputData[(5 + k * 3 + 2) * numAnchors + bestIdx];
      const ix = (rx - padX) / scale;
      const iy = (ry - padY) / scale;
      srcPts.push([ix, iy]);
      kptConfs.push(rc);
      if (rc >= 0.25) {
        validIndices.push(k);
      }
    }

    if (validIndices.length < 6 || !isValidCourtGeometry(srcPts)) {
      return {
        detected: false,
        confidence: bestConf,
        reason: 'Partial court keypoints detected on this frame. Scrub to another frame or drag pins manually.',
      };
    }

    const maxErrPx = Math.max(10, Math.min(origW, origH) * 0.025);
    const quads = buildCandidateQuads(validIndices);

    let bestModel = null;
    for (const quad of quads) {
      const cQuad = quad.map((idx) => CANONICAL_POINTS[idx]);
      const iQuad = quad.map((idx) => srcPts[idx]);
      if (!areNotCollinear(iQuad[0], iQuad[1], iQuad[2], iQuad[3])) continue;

      const Hcand = solve4PtHomography(cQuad, iQuad);
      if (!Hcand) continue;

      const inlierIndices = [];
      let errSum = 0;
      for (const idx of validIndices) {
        const proj = projectPt(Hcand, CANONICAL_POINTS[idx][0], CANONICAL_POINTS[idx][1]);
        if (!proj) continue;
        const err = Math.hypot(proj[0] - srcPts[idx][0], proj[1] - srcPts[idx][1]);
        if (err <= maxErrPx) {
          inlierIndices.push(idx);
          errSum += err;
        }
      }

      if (inlierIndices.length >= 6) {
        if (
          !bestModel ||
          inlierIndices.length > bestModel.inliers.length ||
          (inlierIndices.length === bestModel.inliers.length && errSum < bestModel.errSum)
        ) {
          bestModel = { H: Hcand, inliers: inlierIndices, errSum };
        }
      }
    }

    if (!bestModel) {
      return {
        detected: false,
        confidence: bestConf,
        reason: 'Could not fit consistent court perspective on this frame. Adjust pins manually.',
      };
    }

    const refinedH = solveDLTHomography(
      bestModel.inliers.map((idx) => CANONICAL_POINTS[idx]),
      bestModel.inliers.map((idx) => srcPts[idx])
    );
    const finalH = refinedH || bestModel.H;

    const cornersPx = [];
    for (const [cx, cy] of OUTER_CORNERS_CANON) {
      const pt = projectPt(finalH, cx, cy);
      if (!pt) {
        return {
          detected: false,
          confidence: bestConf,
          reason: 'Projected court corners out of bounds.',
        };
      }
      cornersPx.push(pt);
    }

    const normCorners = cornersPx.map(([px, py]) => [
      Number(clamp01Corner(px / origW).toFixed(5)),
      Number(clamp01Corner(py / origH).toFixed(5)),
    ]);

    return {
      detected: true,
      confidence: Number(bestConf.toFixed(3)),
      inliers: bestModel.inliers.length,
      corners: normCorners,
    };
  }

  function loadOrtRuntime() {
    if (typeof window === 'undefined') {
      return Promise.reject(new Error('onnxruntime-web only runs in browser.'));
    }
    if (window.ort) {
      return Promise.resolve(window.ort);
    }
    if (ortLoadPromise) return ortLoadPromise;

    ortLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${ORT_CDN_BASE}ort.wasm.min.js`;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => {
        if (!window.ort) {
          ortLoadPromise = null;
          return reject(new Error('ONNX Runtime script loaded without window.ort.'));
        }
        window.ort.env.wasm.wasmPaths = ORT_CDN_BASE;
        window.ort.env.wasm.numThreads = 1;
        window.ort.env.wasm.proxy = false;
        resolve(window.ort);
      };
      script.onerror = () => {
        ortLoadPromise = null;
        reject(new Error('Failed to load onnxruntime-web runtime from CDN.'));
      };
      document.head.appendChild(script);
    });
    return ortLoadPromise;
  }

  function getSession() {
    if (sessionPromise) return sessionPromise;
    sessionPromise = loadOrtRuntime()
      .then((ort) =>
        ort.InferenceSession.create(MODEL_URL, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        })
      )
      .catch((err) => {
        sessionPromise = null;
        throw err;
      });
    return sessionPromise;
  }

  function prepareInputTensor(source, ort) {
    const origW = source.videoWidth || source.naturalWidth || source.width || 640;
    const origH = source.videoHeight || source.naturalHeight || source.height || 360;
    const size = 640;

    if (!canvasEl) {
      canvasEl = document.createElement('canvas');
      canvasEl.width = size;
      canvasEl.height = size;
    }
    const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
    const scale = Math.min(size / origH, size / origW);
    const newW = Math.round(origW * scale);
    const newH = Math.round(origH * scale);
    const padX = (size - newW) / 2;
    const padY = (size - newH) / 2;

    ctx.fillStyle = 'rgb(114, 114, 114)';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(source, Math.round(padX), Math.round(padY), newW, newH);

    const imgData = ctx.getImageData(0, 0, size, size).data;
    const totalPx = size * size;
    const floatData = new Float32Array(3 * totalPx);
    for (let i = 0; i < totalPx; i++) {
      const base = i * 4;
      floatData[i] = imgData[base] / 255.0;
      floatData[totalPx + i] = imgData[base + 1] / 255.0;
      floatData[2 * totalPx + i] = imgData[base + 2] / 255.0;
    }

    const tensor = new ort.Tensor('float32', floatData, [1, 3, size, size]);
    return { tensor, scale, padX, padY, origW, origH };
  }

  async function detectCourtFromSource(source) {
    if (!source) {
      return { detected: false, confidence: 0, reason: 'No video frame loaded yet.' };
    }
    const ort = await loadOrtRuntime();
    const session = await getSession();
    const { tensor, scale, padX, padY, origW, origH } = prepareInputTensor(source, ort);

    const inputName = session.inputNames[0] || 'images';
    const outputs = await session.run({ [inputName]: tensor });
    const outputName = session.outputNames[0] || Object.keys(outputs)[0];
    const outTensor = outputs[outputName];
    return decodeCourtOutput(outTensor.data, { scale, padX, padY, origW, origH });
  }

  return {
    MODEL_URL,
    CANONICAL_POINTS,
    decodeCourtOutput,
    detectCourtFromSource,
    warmup: getSession,
  };
}));
