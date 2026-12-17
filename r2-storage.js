'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { URL } = require('url');

function getConfig() {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  let endpoint = (process.env.R2_ENDPOINT || '').trim();
  if (!endpoint && accountId) {
    endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  }
  endpoint = endpoint.replace(/\/+$/, '');

  const bucket = (process.env.R2_BUCKET || '').trim();
  const prefix = (process.env.R2_PREFIX !== undefined ? String(process.env.R2_PREFIX) : 'analytics')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const region = (process.env.R2_REGION || 'auto').trim() || 'auto';

  return { endpoint, bucket, prefix, accessKeyId, secretAccessKey, region };
}

function isEnabled() {
  const cfg = getConfig();
  return Boolean(cfg.endpoint && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
}

function getStatus() {
  const cfg = getConfig();
  let endpointHost = null;
  if (cfg.endpoint) {
    try {
      endpointHost = new URL(cfg.endpoint).host;
    } catch {
      endpointHost = cfg.endpoint;
    }
  }
  return {
    enabled: isEnabled(),
    bucket: cfg.bucket || null,
    prefix: cfg.prefix || '',
    endpointHost,
  };
}

function objectKey(...parts) {
  const cfg = getConfig();
  const cleaned = [];
  if (cfg.prefix) cleaned.push(cfg.prefix);
  for (const part of parts) {
    if (part === null || part === undefined) continue;
    const str = String(part).trim().replace(/^\/+|\/+$/g, '');
    if (!str) continue;
    for (const seg of str.split('/')) {
      if (seg && seg !== '.' && seg !== '..') {
        cleaned.push(seg);
      }
    }
  }
  return cleaned.join('/');
}

function encodeRfc3986(str) {
  return encodeURIComponent(String(str)).replace(
    /[!'()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase()
  );
}

function encodeS3Path(key) {
  const clean = String(key || '').replace(/^\/+/, '');
  if (!clean) return '/';
  return (
    '/' +
    clean
      .split('/')
      .map((seg) => encodeRfc3986(seg))
      .join('/')
  );
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function deriveSigningKey(secretKey, dateStamp, region, service = 's3') {
  const kDate = hmacSha256('AWS4' + secretKey, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function formatAmzDates(now = new Date()) {
  const iso = now.toISOString(); // e.g. 2026-12-17T07:15:00.123Z
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const amzDate = dateStamp + 'T' + iso.slice(11, 19).replace(/:/g, '') + 'Z';
  return { dateStamp, amzDate };
}

function buildCanonicalQuery(queryParams) {
  if (!queryParams || typeof queryParams !== 'object') return '';
  const entries = [];
  for (const [k, v] of Object.entries(queryParams)) {
    if (v === undefined || v === null) continue;
    entries.push([encodeRfc3986(k), encodeRfc3986(v)]);
  }
  entries.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

function buildTargetPath(cfg, key) {
  const bucketPart = '/' + encodeRfc3986(cfg.bucket);
  const keyPart = key ? encodeS3Path(key) : '';
  return keyPart ? bucketPart + keyPart : bucketPart;
}

function signHeaders({
  method,
  key = '',
  queryParams = null,
  headers = {},
  payloadHash = 'UNSIGNED-PAYLOAD',
  now = new Date(),
}) {
  const cfg = getConfig();
  if (!isEnabled()) {
    throw new Error('Cloudflare R2 is not configured.');
  }
  const parsed = new URL(cfg.endpoint);
  const { dateStamp, amzDate } = formatAmzDates(now);

  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined || v === null) continue;
    lowerHeaders[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  }
  lowerHeaders['host'] = parsed.host;
  lowerHeaders['x-amz-date'] = amzDate;
  lowerHeaders['x-amz-content-sha256'] = payloadHash;

  const sortedHeaderKeys = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');
  const canonicalUri = buildTargetPath(cfg, key);
  const canonicalQuerystring = buildCanonicalQuery(queryParams);

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuerystring,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, cfg.region, 's3');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const outHeaders = { ...lowerHeaders };
  outHeaders['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const reqPath = canonicalQuerystring ? `${canonicalUri}?${canonicalQuerystring}` : canonicalUri;
  return { parsed, reqPath, headers: outHeaders };
}

function presignUrl(
  method,
  key,
  { expiresSec = 900, queryParams: extraQuery = null, now = new Date() } = {}
) {
  const cfg = getConfig();
  if (!isEnabled()) {
    throw new Error('Cloudflare R2 is not configured.');
  }
  const parsed = new URL(cfg.endpoint);
  const { dateStamp, amzDate } = formatAmzDates(now);
  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const ttl = Math.max(1, Math.min(604800, Math.round(Number(expiresSec) || 900)));

  const queryParams = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttl),
    'X-Amz-SignedHeaders': 'host',
    ...(extraQuery || {}),
  };

  const canonicalUri = buildTargetPath(cfg, key);
  const canonicalQuerystring = buildCanonicalQuery(queryParams);
  const canonicalRequest = [
    String(method || 'GET').toUpperCase(),
    canonicalUri,
    canonicalQuerystring,
    `host:${parsed.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, cfg.region, 's3');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return `${parsed.origin}${canonicalUri}?${canonicalQuerystring}&X-Amz-Signature=${signature}`;
}

function presignGetUrl(
  key,
  { expiresSec = 900, downloadFilename = null, contentType = null, now = new Date() } = {}
) {
  const extraQuery = {};
  if (downloadFilename) {
    const safeName = String(downloadFilename).replace(/["\r\n]/g, '_');
    extraQuery['response-content-disposition'] = `attachment; filename="${safeName}"`;
  }
  if (contentType) {
    extraQuery['response-content-type'] = contentType;
  }
  return presignUrl('GET', key, { expiresSec, queryParams: extraQuery, now });
}

function presignPutUrl(key, { expiresSec = 3600, now = new Date() } = {}) {
  return presignUrl('PUT', key, { expiresSec, now });
}

function sendSignedRequest({ method, key = '', queryParams = null, headers = {}, bodyBuffer = null, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    const buf =
      bodyBuffer === null || bodyBuffer === undefined
        ? null
        : Buffer.isBuffer(bodyBuffer)
          ? bodyBuffer
          : Buffer.from(String(bodyBuffer), 'utf8');
    const payloadHash = buf ? sha256Hex(buf) : sha256Hex('');
    const reqHeaders = { ...(headers || {}) };
    if (buf) {
      reqHeaders['content-length'] = String(buf.length);
    }

    const { parsed, reqPath, headers: signedHeaders } = signHeaders({
      method,
      key,
      queryParams,
      headers: reqHeaders,
      payloadHash,
    });

    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        method: method.toUpperCase(),
        path: reqPath,
        headers: signedHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`R2 ${method} request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (buf && buf.length > 0) {
      req.write(buf);
    }
    req.end();
  });
}

async function putBuffer(key, bufferOrString, contentType = 'application/octet-stream') {
  const buf = Buffer.isBuffer(bufferOrString) ? bufferOrString : Buffer.from(String(bufferOrString), 'utf8');
  const res = await sendSignedRequest({
    method: 'PUT',
    key,
    headers: { 'content-type': contentType },
    bodyBuffer: buf,
  });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`R2 PUT ${key} failed (${res.statusCode}): ${res.body.toString('utf8').slice(0, 300)}`);
  }
  return true;
}

function putFile(key, filePath, contentType = 'application/octet-stream') {
  return new Promise((resolve, reject) => {
    fs.stat(filePath, (statErr, stats) => {
      if (statErr || !stats.isFile()) {
        return reject(statErr || new Error(`Not a file: ${filePath}`));
      }
      let signed;
      try {
        signed = signHeaders({
          method: 'PUT',
          key,
          headers: {
            'content-type': contentType,
            'content-length': String(stats.size),
          },
          payloadHash: 'UNSIGNED-PAYLOAD',
        });
      } catch (err) {
        return reject(err);
      }

      const { parsed, reqPath, headers: signedHeaders } = signed;
      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
          method: 'PUT',
          path: reqPath,
          headers: signedHeaders,
          timeout: 15 * 60 * 1000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const bodyTxt = Buffer.concat(chunks).toString('utf8');
            if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
              return reject(
                new Error(`R2 PUT file ${key} failed (${res.statusCode}): ${bodyTxt.slice(0, 300)}`)
              );
            }
            resolve(true);
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`R2 PUT file ${key} timed out`));
      });
      req.on('error', reject);

      const stream = fs.createReadStream(filePath);
      stream.on('error', (streamErr) => {
        req.destroy(streamErr);
      });
      stream.pipe(req);
    });
  });
}

async function getBuffer(key) {
  const res = await sendSignedRequest({ method: 'GET', key });
  if (res.statusCode === 404) return null;
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`R2 GET ${key} failed (${res.statusCode}): ${res.body.toString('utf8').slice(0, 300)}`);
  }
  return res.body;
}

function downloadToFile(key, destPath) {
  return new Promise((resolve, reject) => {
    let signed;
    try {
      signed = signHeaders({
        method: 'GET',
        key,
        payloadHash: sha256Hex(''),
      });
    } catch (err) {
      return reject(err);
    }

    const { parsed, reqPath, headers: signedHeaders } = signed;
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        method: 'GET',
        path: reqPath,
        headers: signedHeaders,
        timeout: 10 * 60 * 1000,
      },
      (res) => {
        if (res.statusCode === 404) {
          res.resume();
          return resolve(false);
        }
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            reject(
              new Error(
                `R2 download ${key} failed (${res.statusCode}): ${Buffer.concat(chunks).toString('utf8').slice(0, 300)}`
              )
            );
          });
          return;
        }

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const tmpPath = `${destPath}.tmp_${crypto.randomBytes(4).toString('hex')}`;
        const ws = fs.createWriteStream(tmpPath);
        let failed = false;

        const cleanupTmp = () => {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
        };

        ws.on('error', (err) => {
          if (failed) return;
          failed = true;
          res.destroy();
          cleanupTmp();
          reject(err);
        });
        res.on('error', (err) => {
          if (failed) return;
          failed = true;
          ws.destroy();
          cleanupTmp();
          reject(err);
        });
        ws.on('finish', () => {
          if (failed) return;
          try {
            fs.renameSync(tmpPath, destPath);
            resolve(true);
          } catch (renameErr) {
            cleanupTmp();
            reject(renameErr);
          }
        });
        res.pipe(ws);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`R2 download ${key} timed out`));
    });
    req.on('error', reject);
    req.end();
  });
}

function proxyObject(key, clientReq, clientRes, { contentType = null, downloadFilename = null } = {}) {
  return new Promise((resolve, reject) => {
    const method = (clientReq.method || 'GET').toUpperCase() === 'HEAD' ? 'HEAD' : 'GET';
    const extraHeaders = {};
    if (clientReq.headers && clientReq.headers.range) {
      extraHeaders['range'] = clientReq.headers.range;
    }

    let signed;
    try {
      signed = signHeaders({
        method,
        key,
        headers: extraHeaders,
        payloadHash: sha256Hex(''),
      });
    } catch (err) {
      return reject(err);
    }

    const { parsed, reqPath, headers: signedHeaders } = signed;
    const client = parsed.protocol === 'http:' ? http : https;
    const upReq = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
        method,
        path: reqPath,
        headers: signedHeaders,
        timeout: 5 * 60 * 1000,
      },
      (upRes) => {
        const status = upRes.statusCode || 500;
        if (status === 404) {
          upRes.resume();
          return resolve(false);
        }

        const outHeaders = {
          'Content-Type': contentType || upRes.headers['content-type'] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        };
        if (upRes.headers['content-length']) {
          outHeaders['Content-Length'] = upRes.headers['content-length'];
        }
        if (upRes.headers['content-range']) {
          outHeaders['Content-Range'] = upRes.headers['content-range'];
        }
        if (upRes.headers['accept-ranges']) {
          outHeaders['Accept-Ranges'] = upRes.headers['accept-ranges'];
        } else if (status === 200 || status === 206) {
          outHeaders['Accept-Ranges'] = 'bytes';
        }
        if (downloadFilename) {
          const safeName = String(downloadFilename).replace(/["\r\n]/g, '_');
          outHeaders['Content-Disposition'] = `attachment; filename="${safeName}"`;
        }

        clientRes.writeHead(status, outHeaders);
        if (method === 'HEAD') {
          upRes.resume();
          clientRes.end();
          return resolve(true);
        }

        clientRes.on('close', () => upRes.destroy());
        upRes.on('error', () => {
          if (!clientRes.writableEnded) clientRes.end();
          resolve(true);
        });
        upRes.on('end', () => resolve(true));
        upRes.pipe(clientRes);
      }
    );

    upReq.on('timeout', () => {
      upReq.destroy(new Error(`R2 proxy ${key} timed out`));
    });
    upReq.on('error', (err) => {
      if (!clientRes.headersSent) {
        return reject(err);
      }
      if (!clientRes.writableEnded) clientRes.end();
      resolve(true);
    });
    upReq.end();
  });
}

async function deleteObject(key) {
  const res = await sendSignedRequest({ method: 'DELETE', key });
  if (res.statusCode === 404) return false;
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`R2 DELETE ${key} failed (${res.statusCode}): ${res.body.toString('utf8').slice(0, 300)}`);
  }
  return true;
}

function unescapeXml(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function listKeys(prefix = '') {
  const keys = [];
  let continuationToken = null;
  const cleanPrefix = String(prefix || '').replace(/^\/+/, '');

  do {
    const queryParams = {
      'list-type': '2',
      'max-keys': '1000',
    };
    if (cleanPrefix) queryParams['prefix'] = cleanPrefix;
    if (continuationToken) queryParams['continuation-token'] = continuationToken;

    const res = await sendSignedRequest({
      method: 'GET',
      key: '',
      queryParams,
    });
    if (res.statusCode === 404) break;
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`R2 LIST failed (${res.statusCode}): ${res.body.toString('utf8').slice(0, 300)}`);
    }

    const xml = res.body.toString('utf8');
    const keyMatches = xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g);
    for (const m of keyMatches) {
      keys.push(unescapeXml(m[1]));
    }
    const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
    const nextMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
    continuationToken = truncated && nextMatch ? unescapeXml(nextMatch[1]) : null;
  } while (continuationToken);

  return keys;
}

async function deletePrefix(prefix) {
  const keys = await listKeys(prefix);
  if (keys.length === 0) return 0;
  let deleted = 0;
  const batchSize = 8;
  for (let i = 0; i < keys.length; i += batchSize) {
    const batch = keys.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (k) => {
        try {
          if (await deleteObject(k)) deleted += 1;
        } catch (err) {
          console.warn(`R2 deleteObject(${k}) failed:`, err.message);
        }
      })
    );
  }
  return deleted;
}

module.exports = {
  getConfig,
  isEnabled,
  getStatus,
  objectKey,
  presignGetUrl,
  presignPutUrl,
  putBuffer,
  putFile,
  getBuffer,
  downloadToFile,
  proxyObject,
  deleteObject,
  listKeys,
  deletePrefix,
};
