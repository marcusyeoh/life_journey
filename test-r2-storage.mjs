import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const r2 = require('./r2-storage.js');

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL  ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function createMockS3Server() {
  const store = new Map(); // key -> { body: Buffer, contentType: string }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const parts = url.pathname.replace(/^\/+/, '').split('/');
    const bucket = decodeURIComponent(parts[0] || '');
    const key = parts.slice(1).map((s) => decodeURIComponent(s)).join('/');

    if (bucket !== 'life-journey-videos') {
      res.writeHead(404);
      res.end('<Error><Code>NoSuchBucket</Code></Error>');
      return;
    }

    // ListObjectsV2
    if (req.method === 'GET' && !key && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || '';
      const matched = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort();
      const contents = matched
        .map((k) => `<Contents><Key>${escapeXml(k)}</Key><Size>${store.get(k).body.length}</Size></Contents>`)
        .join('');
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
      return;
    }

    if (req.method === 'PUT' && key) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        store.set(key, {
          body: Buffer.concat(chunks),
          contentType: req.headers['content-type'] || 'application/octet-stream',
        });
        res.writeHead(200, { ETag: '"mock-etag"' });
        res.end();
      });
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && key) {
      const item = store.get(key);
      if (!item) {
        res.writeHead(404);
        res.end();
        return;
      }
      const total = item.body.length;
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(String(rangeHeader));
        if (m) {
          const start = Number(m[1]);
          const end = m[2] === '' ? total - 1 : Math.min(total - 1, Number(m[2]));
          const slice = item.body.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Type': item.contentType,
            'Content-Length': String(slice.length),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
          });
          res.end(req.method === 'HEAD' ? undefined : slice);
          return;
        }
      }

      res.writeHead(200, {
        'Content-Type': item.contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
      });
      res.end(req.method === 'HEAD' ? undefined : item.body);
      return;
    }

    if (req.method === 'DELETE' && key) {
      store.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(400);
    res.end();
  });

  return { server, store };
}

function makeMockRes() {
  const pt = new PassThrough();
  const state = { statusCode: 0, headers: {}, chunks: [], writableEnded: false };
  pt.on('data', (c) => state.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
  pt.state = state;
  pt.writeHead = (code, hdrs) => {
    state.statusCode = code;
    state.headers = hdrs || {};
  };
  const origEnd = pt.end.bind(pt);
  pt.end = (chunk, ...rest) => {
    state.writableEnded = true;
    return origEnd(chunk, ...rest);
  };
  return pt;
}

await test('r2-storage: isEnabled handles missing vs complete config', async () => {
  delete process.env.R2_ENDPOINT;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_BUCKET;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  assert.equal(r2.isEnabled(), false);

  process.env.R2_ENDPOINT = 'https://8d911d7e31eead199d1a112eae82ccc4.r2.cloudflarestorage.com';
  process.env.R2_BUCKET = 'life-journey-videos';
  process.env.R2_PREFIX = '/analytics/';
  process.env.R2_ACCESS_KEY_ID = 'test-access-key';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret-key';
  assert.equal(r2.isEnabled(), true);
  assert.equal(r2.objectKey('job_123', '/Main_overlay.mp4'), 'analytics/job_123/Main_overlay.mp4');
  assert.equal(r2.getStatus().bucket, 'life-journey-videos');
  assert.equal(r2.getStatus().prefix, 'analytics');
});

await test('r2-storage: presignGetUrl emits valid SigV4 URL & download disposition', async () => {
  const urlStr = r2.presignGetUrl('analytics/job_abc/Main_overlay.mp4', {
    expiresSec: 900,
    downloadFilename: 'match-analytics.mp4',
    now: new Date('2026-12-17T07:00:00.000Z'),
  });
  const parsed = new URL(urlStr);
  assert.equal(parsed.pathname, '/life-journey-videos/analytics/job_abc/Main_overlay.mp4');
  assert.equal(parsed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(parsed.searchParams.get('X-Amz-Credential'), 'test-access-key/20261217/auto/s3/aws4_request');
  assert.equal(parsed.searchParams.get('X-Amz-Date'), '20261217T070000Z');
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '900');
  assert.equal(parsed.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.match(parsed.searchParams.get('X-Amz-Signature') || '', /^[0-9a-f]{64}$/);
  assert.equal(
    parsed.searchParams.get('response-content-disposition'),
    'attachment; filename="match-analytics.mp4"'
  );
});

await test('r2-storage: presignPutUrl emits valid SigV4 URL and works with HTTP PUT', async () => {
  const urlStr = r2.presignPutUrl('analytics/job_put/summary.json', {
    expiresSec: 3600,
    now: new Date('2026-12-17T07:00:00.000Z'),
  });
  const parsed = new URL(urlStr);
  assert.equal(parsed.pathname, '/life-journey-videos/analytics/job_put/summary.json');
  assert.equal(parsed.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '3600');
  assert.equal(parsed.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.match(parsed.searchParams.get('X-Amz-Signature') || '', /^[0-9a-f]{64}$/);

  const { server } = createMockS3Server();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const prevEndpoint = process.env.R2_ENDPOINT;
  process.env.R2_ENDPOINT = `http://127.0.0.1:${port}`;
  try {
    const putUrl = r2.presignPutUrl('analytics/job_put/summary.json', { expiresSec: 1200 });
    const putRes = await fetch(putUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{"ok":true,"remote":1}',
    });
    assert.equal(putRes.status, 200);
    const getUrl = r2.presignGetUrl('analytics/job_put/summary.json', { expiresSec: 1200 });
    const getRes = await fetch(getUrl);
    assert.equal(getRes.status, 200);
    assert.equal(await getRes.text(), '{"ok":true,"remote":1}');
  } finally {
    process.env.R2_ENDPOINT = prevEndpoint;
    await new Promise((resolve) => server.close(resolve));
  }
});

await test('r2-storage: mock S3 server roundtrip (put/get/file/range-proxy/list/deletePrefix)', async () => {
  const { server, store } = createMockS3Server();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  process.env.R2_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.R2_BUCKET = 'life-journey-videos';
  process.env.R2_PREFIX = 'analytics';
  process.env.R2_ACCESS_KEY_ID = 'mock-key';
  process.env.R2_SECRET_ACCESS_KEY = 'mock-secret';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r2-test-'));
  try {
    const kJson = r2.objectKey('jobs.json');
    await r2.putBuffer(kJson, JSON.stringify({ jobs: [{ id: 'job_1' }] }), 'application/json');
    const fetched = await r2.getBuffer(kJson);
    assert.equal(JSON.parse(fetched.toString('utf8')).jobs[0].id, 'job_1');

    assert.equal(await r2.getBuffer('analytics/does-not-exist.json'), null);

    const srcFile = path.join(tmpDir, 'sample.mp4');
    fs.writeFileSync(srcFile, Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
    const kVid = r2.objectKey('job_1', 'Main_overlay.mp4');
    await r2.putFile(kVid, srcFile, 'video/mp4');

    const dlFile = path.join(tmpDir, 'restored.mp4');
    const okDl = await r2.downloadToFile(kVid, dlFile);
    assert.equal(okDl, true);
    assert.equal(fs.readFileSync(dlFile, 'utf8'), '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    // Range proxy check
    const mockRes = makeMockRes();
    const proxied = await r2.proxyObject(kVid, { method: 'GET', headers: { range: 'bytes=0-9' } }, mockRes, {
      contentType: 'video/mp4',
    });
    assert.equal(proxied, true);
    assert.equal(mockRes.state.statusCode, 206);
    assert.equal(mockRes.state.headers['Content-Range'], 'bytes 0-9/36');
    assert.equal(Buffer.concat(mockRes.state.chunks).toString('utf8'), '0123456789');

    // 404 proxy check returns false without writing headers
    const missRes = makeMockRes();
    const missed = await r2.proxyObject(r2.objectKey('job_1', 'missing.png'), { method: 'GET', headers: {} }, missRes);
    assert.equal(missed, false);
    assert.equal(missRes.state.statusCode, 0);

    // List & prefix deletion check
    await r2.putBuffer(r2.objectKey('job_1', 'dupr_report.json'), '{"ok":true}', 'application/json');
    const keys = await r2.listKeys(r2.objectKey('job_1') + '/');
    assert.deepEqual(keys.sort(), ['analytics/job_1/Main_overlay.mp4', 'analytics/job_1/dupr_report.json']);

    const delCount = await r2.deletePrefix(r2.objectKey('job_1') + '/');
    assert.equal(delCount, 2);
    assert.equal(store.has('analytics/job_1/Main_overlay.mp4'), false);
    assert.equal(store.has('analytics/jobs.json'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\nSummary: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length > 0 ? 1 : 0);
