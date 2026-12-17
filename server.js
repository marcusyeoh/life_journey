const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 8082;

// Robust crash protection process listeners
process.on('uncaughtException', (err) => {
  console.error('🔥 Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('🔥 Unhandled Rejection at:', promise, 'reason:', reason);
});

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

// Zero-dependency .env parser
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach(line => {
      // Ignore comments and empty lines
      if (!line || line.trim().startsWith('#')) return;
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (match) {
        const key = match[1];
        let value = match[2] || '';
        // Strip quotes if present
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        } else if (value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        }
        process.env[key] = value.trim();
      }
    });
    console.log("🔒 Loaded environment credentials from .env file successfully.");
  }
} catch (err) {
  console.warn("⚠️ Failed to read .env file:", err.message);
}

const MAX_BODY_BYTES = 20 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const extractRateLimits = new Map();

const ALLOWED_STATIC_FILES = new Set([
  '/index.html',
  '/history.html',
  '/admin/index.html',
  '/app.js',
  '/history.js',
  '/index.css',
  '/market_insights.html',
  '/market_insights.css',
  '/market_insights.js',
  '/market_insights_data.json'
]);
const ALLOWED_ROOT_MEDIA_RE = /^\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf)$/i;
const ROOT_DIR = path.resolve(__dirname);

function isRateLimited(req) {
  const now = Date.now();
  if (extractRateLimits.size > 1000) {
    for (const [ip, entry] of extractRateLimits.entries()) {
      if (now > entry.resetAt) extractRateLimits.delete(ip);
    }
  }
  const forwarded = req.headers['x-forwarded-for'];
  const clientIp = (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';
  const entry = extractRateLimits.get(clientIp);
  if (!entry || now > entry.resetAt) {
    extractRateLimits.set(clientIp, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX_REQUESTS;
}

const server = http.createServer((req, res) => {
  // Add robust stream error handling
  req.on('error', err => {
    console.error('Incoming Request stream error:', err);
  });
  res.on('error', err => {
    console.error('Outgoing Response stream error:', err);
  });

  // Restrict CORS to same-origin requests matching the Host header
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host && (origin === `http://${host}` || origin === `https://${host}`)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, X-AI-Provider');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // Handle the proxy extraction endpoint
  if (pathname === '/api/extract' && req.method === 'POST') {
    if (isRateLimited(req)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Too many requests. Please try again later.' }));
      return;
    }
    handleAIProxy(req, res);
    return;
  }

  // Handle static file serving
  handleStaticFiles(pathname, res);
});

function handleStaticFiles(pathname, res) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }

  // Default to index.html if pointing to root or admin root
  let filePath = decodedPath === '/' ? '/index.html' : decodedPath;
  if (filePath === '/admin' || filePath === '/admin/') {
    filePath = '/admin/index.html';
  } else if (filePath === '/history' || filePath === '/history/') {
    filePath = '/history.html';
  } else if (filePath === '/market_insights' || filePath === '/market_insights/') {
    filePath = '/market_insights.html';
  } else if (/^\/\d+\/?$/.test(filePath)) {
    filePath = '/index.html';
  }

  // Block hidden dotfiles/directories (e.g. /.env, /.git/config) and directory traversal
  const normalizedPosix = path.posix.normalize(filePath);
  const segments = normalizedPosix.split('/').filter(Boolean);
  if (segments.some(seg => seg.startsWith('.') || seg === '..')) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  // Enforce explicit allowlist of public static assets
  if (!ALLOWED_STATIC_FILES.has(normalizedPosix) && !ALLOWED_ROOT_MEDIA_RE.test(normalizedPosix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  const absolutePath = path.resolve(ROOT_DIR, '.' + normalizedPosix);

  // Security check: ensure file path is inside workspace directory
  if (!absolutePath.startsWith(ROOT_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.stat(absolutePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // 404 Fallback
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(absolutePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    // Disable caching for local development to ensure modified app.js is always loaded instantly
    res.writeHead(200, { 
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    const stream = fs.createReadStream(absolutePath);
    stream.pipe(res);
  });
}

function handleAIProxy(req, res) {
  const chunks = [];
  let totalBytes = 0;
  let aborted = false;

  req.on('data', chunk => {
    if (aborted) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      aborted = true;
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payload Too Large. Maximum request size is 20MB.' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    if (aborted) return;
    try {
      const body = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.parse(body);
      let apiKey = req.headers['x-api-key'] || '';
      let provider = 'gemini';

      // Ignore legacy OpenAI keys sent from browser localStorage
      if (apiKey.trim().startsWith('sk-')) {
        apiKey = '';
      }

      // Fallback to environment variables if header key is missing or empty
      if (!apiKey || apiKey.trim() === '') {
        apiKey = process.env.GEMINI_API_KEY || process.env.gemini || '';
      }

      if (!apiKey || apiKey.trim() === '') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing Gemini API Key. Please supply a key in the settings panel or write GEMINI_API_KEY into a local .env file.' }));
        return;
      }

      // Clean and sanitize API key to remove trailing spaces, newlines, or carriage returns
      apiKey = apiKey.trim().replace(/[\r\n]+/g, '');

      if (provider === 'gemini') {
        proxyGemini(apiKey, payload, res);
      } else if (provider === 'openai') {
        proxyOpenAI(apiKey, payload, res);
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unsupported AI Provider: ${provider}` }));
      }
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Invalid JSON payload: ${err.message}` }));
    }
  });
}

function proxyOpenAI(apiKey, clientPayload, clientRes) {
  try {
    let model = clientPayload.model || 'gpt-4o';
    if (!model.startsWith('gpt-')) {
      model = 'gpt-4o'; // Force fallback to gpt-4o if a Gemini model is passed to OpenAI
    }

    // Reconstruct standard OpenAI request payload
    const openaiPayload = JSON.stringify({
      model: model,
      response_format: { type: "json_object" },
      messages: clientPayload.messages,
      max_tokens: clientPayload.max_tokens || 2000
    });

    const options = {
      hostname: 'api.openai.com',
      port: 443,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(openaiPayload)
      }
    };

    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        clientRes.writeHead(res.statusCode, { 'Content-Type': 'application/json' });
        clientRes.end(data);
      });
    });

    req.on('error', err => {
      console.error("OpenAI Server Proxy Error:", err);
      clientRes.writeHead(500, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: `OpenAI proxy error: ${err.message}` }));
    });

    req.write(openaiPayload);
    req.end();
  } catch (err) {
    clientRes.writeHead(500, { 'Content-Type': 'application/json' });
    clientRes.end(JSON.stringify({ error: `OpenAI payload assembly failed: ${err.message}` }));
  }
}

function proxyGemini(apiKey, clientPayload, clientRes) {
  try {
    let model = clientPayload.model || 'gemini-3-flash-preview';
    if (!model.startsWith('gemini-')) {
      model = 'gemini-3-flash-preview'; // Force fallback to gemini-3-flash-preview if an OpenAI model is passed to Gemini
    }

    // 1. Extract prompt and images from OpenAI-style payload
    let promptText = '';
    const imagesParts = [];

    const messages = clientPayload.messages || [];
    messages.forEach(msg => {
      if (Array.isArray(msg.content)) {
        msg.content.forEach(part => {
          if (part.type === 'text') {
            promptText += part.text + '\n';
          } else if (part.type === 'image_url' && part.image_url && part.image_url.url) {
            const urlStr = part.image_url.url;
            if (urlStr.startsWith('data:')) {
              // Extract MIME type and Base64 data: e.g. "data:image/jpeg;base64,abc..."
              const match = urlStr.match(/^data:([^;]+);base64,(.+)$/);
              if (match) {
                imagesParts.push({
                  inlineData: {
                    mimeType: match[1],
                    data: match[2]
                  }
                });
              }
            }
          }
        });
      } else if (typeof msg.content === 'string') {
        promptText += msg.content + '\n';
      }
    });

    // 2. Build standard Gemini contents payload
    const geminiPayload = JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: promptText.trim() },
            ...imagesParts
          ]
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: "OBJECT",
          properties: {
            chain_of_thought: { type: "STRING" },
            players: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  name: { type: "STRING" },
                  dupr: { type: "NUMBER" }
                },
                required: ["name", "dupr"]
              }
            }
          },
          required: ["chain_of_thought", "players"]
        }
      }
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      port: 443,
      path: `/v1beta/models/${model}:generateContent`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Content-Length': Buffer.byteLength(geminiPayload)
      }
    };

    const req = https.request(options, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        if (res.statusCode !== 200) {
          clientRes.writeHead(res.statusCode, { 'Content-Type': 'application/json' });
          clientRes.end(data);
          return;
        }

        try {
          const geminiResult = JSON.parse(data);
          let innerJson = '{}';

          // Extract non-thought content from Gemini response candidates
          const parts = geminiResult.candidates?.[0]?.content?.parts || [];
          const textPart = parts
            .filter(p => !p.thought && typeof p.text === 'string')
            .map(p => p.text)
            .join('');
          if (textPart) {
            innerJson = textPart;
          }

          // Re-map back to standard OpenAI Chat Completion response format
          const formattedOpenAIResponse = {
            choices: [
              {
                message: {
                  content: innerJson
                }
              }
            ]
          };

          clientRes.writeHead(200, { 'Content-Type': 'application/json' });
          clientRes.end(JSON.stringify(formattedOpenAIResponse));
        } catch (e) {
          clientRes.writeHead(500, { 'Content-Type': 'application/json' });
          clientRes.end(JSON.stringify({ error: `Failed to format Gemini response: ${e.message}`, raw: data }));
        }
      });
    });

    req.on('error', err => {
      console.error("Gemini Server Proxy Error:", err);
      clientRes.writeHead(500, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: `Gemini proxy error: ${err.message}` }));
    });

    req.write(geminiPayload);
    req.end();

  } catch (err) {
    clientRes.writeHead(500, { 'Content-Type': 'application/json' });
    clientRes.end(JSON.stringify({ error: `Gemini payload assembly failed: ${err.message}` }));
  }
}

server.listen(PORT, () => {
  console.log(`==================================================`);
  console.log(`🚀 PickleMix Secure Proxy Server started!`);
  console.log(`👉 Access URL: http://localhost:${PORT}`);
  console.log(`🔒 Secure local API proxy listening at /api/extract`);
  console.log(`==================================================`);
});
