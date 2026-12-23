const { importReclubMeet } = require('../reclub-import');

const MAX_BODY_BYTES = 32 * 1024;

function readStreamBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        const err = new Error('Request payload too large.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

async function parseJsonRequestBody(req) {
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader !== undefined) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      const err = new Error('Request payload too large.');
      err.statusCode = 413;
      throw err;
    }
  }

  let rawBody;
  try {
    rawBody = req.body;
  } catch {
    const err = new Error('Invalid JSON request body.');
    err.statusCode = 400;
    throw err;
  }

  if (rawBody === undefined && req.readable && !req.readableEnded) {
    rawBody = await readStreamBody(req, MAX_BODY_BYTES);
  }

  if (rawBody === undefined || rawBody === null || rawBody === '') {
    return {};
  }

  if (Buffer.isBuffer(rawBody)) {
    if (rawBody.length > MAX_BODY_BYTES) {
      const err = new Error('Request payload too large.');
      err.statusCode = 413;
      throw err;
    }
    rawBody = rawBody.toString('utf8');
  }

  if (typeof rawBody === 'string') {
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
      const err = new Error('Request payload too large.');
      err.statusCode = 413;
      throw err;
    }
    const trimmed = rawBody.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const err = new Error('Invalid JSON request body.');
        err.statusCode = 400;
        throw err;
      }
      return parsed;
    } catch (err) {
      if (err?.statusCode) throw err;
      const wrapped = new Error('Invalid JSON request body.');
      wrapped.statusCode = 400;
      throw wrapped;
    }
  }

  if (typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    let serializedBytes = 0;
    try {
      serializedBytes = Buffer.byteLength(JSON.stringify(rawBody), 'utf8');
    } catch {
      const err = new Error('Invalid JSON request body.');
      err.statusCode = 400;
      throw err;
    }
    if (serializedBytes > MAX_BODY_BYTES) {
      const err = new Error('Request payload too large.');
      err.statusCode = 413;
      throw err;
    }
    return rawBody;
  }

  const err = new Error('Invalid JSON request body.');
  err.statusCode = 400;
  throw err;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && (origin === `http://${host}` || origin === `https://${host}`)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
    return;
  }

  try {
    const body = await parseJsonRequestBody(req);
    const input = body.input || body.url || '';
    const result = await importReclubMeet(input);
    res.status(200).json(result);
  } catch (err) {
    const status = err?.statusCode || 500;
    res.status(status).json({ error: err?.message || 'Failed to import Reclub meet.' });
  }
};
