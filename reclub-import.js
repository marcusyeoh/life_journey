const https = require('https');
const zlib = require('zlib');

const RECLUB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 10000;
const IMPORT_BUDGET_MS = 22000;
const MIN_PROFILE_TIMEOUT_MS = 1500;
const PROFILE_CONCURRENCY = 8;
const MAX_PROFILE_FETCHES = 64;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const PICKLEBALL_SPORT_ID = 36;
const DEFAULT_DUPR = 2.5;

const MAX_CACHE_ENTRIES = 500;
const PROFILE_CACHE_TTL_MS = 15 * 60 * 1000;
const MEET_CACHE_TTL_MS = 30 * 1000;

function createTtlCache(maxEntries = MAX_CACHE_ENTRIES) {
  const store = new Map();

  function pruneExpired(now) {
    for (const [key, entry] of store.entries()) {
      if (now >= entry.expiresAt) {
        store.delete(key);
      }
    }
  }

  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() >= entry.expiresAt) {
        store.delete(key);
        return undefined;
      }
      // Refresh recency
      store.delete(key);
      store.set(key, entry);
      return entry.value;
    },
    set(key, value, ttlMs) {
      if (ttlMs <= 0) return;
      const now = Date.now();
      if (store.has(key)) {
        store.delete(key);
      } else if (store.size >= maxEntries) {
        pruneExpired(now);
        while (store.size >= maxEntries) {
          const oldestKey = store.keys().next().value;
          if (oldestKey === undefined) break;
          store.delete(oldestKey);
        }
      }
      store.set(key, { value, expiresAt: now + ttlMs });
    },
    clear() {
      store.clear();
    },
    get size() {
      return store.size;
    }
  };
}

const profileDuprCache = createTtlCache(MAX_CACHE_ENTRIES);
const meetImportCache = createTtlCache(MAX_CACHE_ENTRIES);
const inFlightProfileFetches = new Map();

function extractReclubMeetCode(rawInput) {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(
    /(?:^|[\s(]|https?:\/\/)(?:[a-z0-9-]+\.)*reclub\.co\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?m\/([A-Za-z0-9_-]{4,24})/i
  );
  if (urlMatch && urlMatch[1]) {
    const code = urlMatch[1].trim();
    return { code, url: `https://reclub.co/m/${code}` };
  }

  if (/^[A-Za-z0-9_-]{4,24}$/.test(trimmed)) {
    return { code: trimmed, url: `https://reclub.co/m/${trimmed}` };
  }

  return null;
}

function sanitizeAvatarUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function fetchHttpsText(urlString, timeoutMs = REQUEST_TIMEOUT_MS, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const effectiveTimeoutMs = Math.max(100, Number(timeoutMs) || REQUEST_TIMEOUT_MS);
    const deadline = Date.now() + effectiveTimeoutMs;

    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return reject(new Error(`Invalid URL: ${urlString}`));
    }

    if (parsed.protocol !== 'https:' || (parsed.hostname !== 'reclub.co' && !parsed.hostname.endsWith('.reclub.co'))) {
      return reject(new Error(`Blocked host: ${parsed.hostname}`));
    }

    let settled = false;
    let req = null;
    let decoder = null;

    const wallTimer = setTimeout(() => {
      fail(new Error('Timed out fetching Reclub page'));
    }, effectiveTimeoutMs);
    if (typeof wallTimer.unref === 'function') {
      wallTimer.unref();
    }

    function cleanupTimer() {
      clearTimeout(wallTimer);
    }

    function finish(text) {
      if (settled) return;
      settled = true;
      cleanupTimer();
      resolve(text);
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      cleanupTimer();
      if (decoder && !decoder.destroyed) {
        try { decoder.destroy(); } catch {}
      }
      if (req && !req.destroyed) {
        try { req.destroy(); } catch {}
      }
      reject(err);
    }

    req = https.get(
      {
        hostname: parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        headers: {
          'User-Agent': RECLUB_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate'
        }
      },
      (res) => {
        if (settled) {
          res.resume();
          return;
        }

        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsed).toString();
          } catch {
            return fail(new Error('Invalid redirect URL from Reclub'));
          }
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) {
            return fail(new Error('Timed out fetching Reclub page'));
          }
          cleanupTimer();
          settled = true;
          fetchHttpsText(nextUrl, remainingMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          return fail(new Error(`Reclub responded with HTTP ${status}`));
        }

        const encoding = String(res.headers['content-encoding'] || '').trim().toLowerCase();
        let stream = res;
        if (encoding === 'gzip' || encoding === 'x-gzip') {
          decoder = zlib.createGunzip();
          stream = res.pipe(decoder);
        } else if (encoding === 'deflate') {
          decoder = zlib.createInflate();
          stream = res.pipe(decoder);
        } else if (encoding && encoding !== 'identity') {
          res.resume();
          return fail(new Error(`Unsupported Content-Encoding from Reclub: ${encoding}`));
        }

        let wireBytes = 0;
        let decodedBytes = 0;
        let resEnded = false;
        let resAborted = false;
        const chunks = [];

        if (decoder) {
          res.on('data', (chunk) => {
            wireBytes += chunk.length;
            if (wireBytes > MAX_HTML_BYTES) {
              fail(new Error('Reclub response exceeded maximum size'));
            }
          });
          decoder.on('error', (err) => {
            fail(new Error(`Failed to decompress Reclub response: ${err.message}`));
          });
        }

        res.on('error', (err) => {
          fail(err);
        });

        res.on('aborted', () => {
          resAborted = true;
          fail(new Error('Reclub response was aborted prematurely'));
        });

        res.on('end', () => {
          resEnded = true;
        });

        res.on('close', () => {
          if (!settled && (!resEnded || !res.complete)) {
            fail(new Error('Reclub connection closed before response completed'));
          }
        });

        stream.on('data', (chunk) => {
          if (settled) return;
          decodedBytes += chunk.length;
          if (decodedBytes > MAX_HTML_BYTES) {
            fail(new Error('Reclub response exceeded maximum size'));
            return;
          }
          chunks.push(chunk);
        });

        stream.on('end', () => {
          if (settled) return;
          if (resAborted || !res.complete) {
            fail(new Error('Incomplete Reclub response'));
            return;
          }
          finish(Buffer.concat(chunks).toString('utf8'));
        });
      }
    );

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function parseNuxtData(html, targetKeyPredicate = null) {
  const match = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match || !match[1]) {
    throw new Error('Could not locate Reclub embedded page data.');
  }

  const arr = JSON.parse(match[1]);
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new Error('Reclub page data was empty.');
  }

  const cache = new Map();
  const visiting = new Set();
  const WRAPPER_TAGS = new Set(['ShallowReactive', 'Reactive', 'Ref', 'ShallowRef']);
  const EMPTY_TAGS = new Set(['EmptyRef', 'EmptyShallowRef']);
  const SCALAR_TAGS = new Set(['Date', 'URL', 'RegExp', 'BigInt']);

  function unwrapIndex(idx) {
    const seen = new Set();
    let cur = idx;
    while (typeof cur === 'number' && Number.isInteger(cur) && cur >= 0 && cur < arr.length && !seen.has(cur)) {
      seen.add(cur);
      const val = arr[cur];
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && WRAPPER_TAGS.has(val[0])) {
        cur = val[1];
        continue;
      }
      return cur;
    }
    return cur;
  }

  function resolve(idx) {
    if (typeof idx !== 'number' || !Number.isInteger(idx)) {
      return idx;
    }
    if (idx < 0 || idx >= arr.length) {
      return null;
    }
    if (cache.has(idx)) {
      return cache.get(idx);
    }
    if (visiting.has(idx)) {
      return null;
    }

    visiting.add(idx);
    try {
      const val = arr[idx];
      let result;

      if (Array.isArray(val)) {
        const tag = typeof val[0] === 'string' ? val[0] : null;
        if (val.length === 1 && tag === 'Undefined') {
          result = undefined;
        } else if (val.length === 2 && tag && WRAPPER_TAGS.has(tag)) {
          result = resolve(val[1]);
        } else if (tag && EMPTY_TAGS.has(tag)) {
          result = null;
        } else if (val.length === 2 && tag && SCALAR_TAGS.has(tag)) {
          result = val[1];
        } else if (tag === 'Set') {
          result = val.slice(1).map((item) => (typeof item === 'number' ? resolve(item) : item));
        } else if (tag === 'Map') {
          const outMap = {};
          for (let i = 1; i + 1 < val.length; i += 2) {
            const rawK = val[i];
            const rawV = val[i + 1];
            const resolvedK = typeof rawK === 'number' ? resolve(rawK) : rawK;
            const resolvedV = typeof rawV === 'number' ? resolve(rawV) : rawV;
            if (resolvedK !== null && resolvedK !== undefined) {
              outMap[String(resolvedK)] = resolvedV;
            }
          }
          result = outMap;
        } else {
          result = val.map((item) => (typeof item === 'number' ? resolve(item) : item));
        }
      } else if (val && typeof val === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
          out[k] = typeof v === 'number' ? resolve(v) : v;
        }
        result = out;
      } else {
        result = val;
      }

      cache.set(idx, result);
      return result;
    } finally {
      visiting.delete(idx);
    }
  }

  // Fast path: resolve only target keys inside root.data when a predicate is provided
  if (typeof targetKeyPredicate === 'function') {
    const rootIdx = unwrapIndex(0);
    const rootVal = typeof rootIdx === 'number' ? arr[rootIdx] : null;
    if (rootVal && typeof rootVal === 'object' && !Array.isArray(rootVal) && typeof rootVal.data === 'number') {
      const dataIdx = unwrapIndex(rootVal.data);
      const dataVal = typeof dataIdx === 'number' ? arr[dataIdx] : null;
      if (dataVal && typeof dataVal === 'object' && !Array.isArray(dataVal)) {
        const partialData = {};
        for (const [k, v] of Object.entries(dataVal)) {
          if (targetKeyPredicate(k)) {
            partialData[k] = typeof v === 'number' ? resolve(v) : v;
          }
        }
        return { data: partialData };
      }
    }
  }

  return resolve(0);
}

function sanitizeDisplayName(rawName) {
  const cleaned = String(rawName || '')
    .replace(/\s*\(\d+(?:\.\d+)?\)\s*$/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  return cleaned || 'Reclub Player';
}

function parseDoublesDupr(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number.parseFloat(String(value).trim());
  if (!Number.isFinite(num) || num <= 0 || num > 9) return null;
  return num;
}

function isUuidLike(value) {
  const str = String(value || '').trim();
  if (!str) return true;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str) ||
    /^[0-9a-f]{24,}$/i.test(str)
  );
}

async function fetchPlayerDoublesDupr(username, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (!username) {
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
  }
  const safeUsername = String(username).trim();
  if (!safeUsername || !/^[A-Za-z0-9._-]+$/.test(safeUsername)) {
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
  }

  const cacheKey = safeUsername.toLowerCase();
  const cached = profileDuprCache.get(cacheKey);
  if (cached) {
    return { ...cached };
  }

  if (inFlightProfileFetches.has(cacheKey)) {
    const shared = await inFlightProfileFetches.get(cacheKey);
    return { ...shared };
  }

  const fetchPromise = (async () => {
    try {
      const html = await fetchHttpsText(
        `https://reclub.co/players/@${encodeURIComponent(safeUsername)}`,
        timeoutMs
      );
      const targetKey = `player-@${cacheKey}`;
      const root = parseNuxtData(html, (k) => k.toLowerCase() === targetKey || k.startsWith('player-@'));
      const data = (root && root.data) || {};
      const playerKey =
        Object.keys(data).find((k) => k.toLowerCase() === targetKey) ||
        Object.keys(data).find((k) => k.startsWith('player-@'));
      if (!playerKey || !data[playerKey] || typeof data[playerKey] !== 'object') {
        return { dupr: DEFAULT_DUPR, duprSource: 'error' };
      }

      const playerData = data[playerKey];
      const sports = Array.isArray(playerData.sports) ? playerData.sports : [];

      const pickleballSport =
        sports.find((s) => s && Number(s.sportId) === PICKLEBALL_SPORT_ID) ||
        sports.find((s) => s && s.ratings && s.ratings.dupr && s.ratings.dupr.doubles != null);

      const rawDoubles = pickleballSport?.ratings?.dupr?.doubles;
      const parsedDoubles = parseDoublesDupr(rawDoubles);
      const result =
        parsedDoubles !== null
          ? { dupr: parsedDoubles, duprSource: 'reclub' }
          : { dupr: DEFAULT_DUPR, duprSource: 'default' };

      profileDuprCache.set(cacheKey, result, PROFILE_CACHE_TTL_MS);
      return result;
    } catch {
      return { dupr: DEFAULT_DUPR, duprSource: 'error' };
    }
  })();

  inFlightProfileFetches.set(cacheKey, fetchPromise);
  try {
    const result = await fetchPromise;
    return { ...result };
  } finally {
    inFlightProfileFetches.delete(cacheKey);
  }
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

function disambiguateGroup(groupPlayers, existingUsed) {
  const counts = new Map();
  const shortTagCountsByName = new Map();

  for (const p of groupPlayers) {
    const key = p.name.toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
    if (p.reclubUsername) {
      const shortTag = p.reclubUsername.split(/[-_]/)[0].toLowerCase();
      if (shortTag) {
        let tagMap = shortTagCountsByName.get(key);
        if (!tagMap) {
          tagMap = new Map();
          shortTagCountsByName.set(key, tagMap);
        }
        tagMap.set(shortTag, (tagMap.get(shortTag) || 0) + 1);
      }
    }
  }

  // Seed used with all existing names + all names in this group upfront
  const used = new Set(existingUsed);
  for (const p of groupPlayers) {
    used.add(p.name.toLowerCase());
  }

  const resolved = groupPlayers.map((p) => {
    const key = p.name.toLowerCase();
    const needsDisambiguation = (counts.get(key) || 0) > 1 || existingUsed.has(key);
    if (!needsDisambiguation) {
      return { ...p };
    }

    const candidates = [];
    if (p.reclubUsername) {
      const fullUsername = p.reclubUsername;
      const shortTag = fullUsername.split(/[-_]/)[0];
      const tagMap = shortTagCountsByName.get(key);
      const hasPrefixCollision = shortTag && tagMap && (tagMap.get(shortTag.toLowerCase()) || 0) > 1;
      if (shortTag && !hasPrefixCollision) {
        candidates.push(`${p.name} [${shortTag}]`);
      }
      if (fullUsername && fullUsername !== shortTag) {
        candidates.push(`${p.name} [${fullUsername}]`);
      } else if (fullUsername && hasPrefixCollision) {
        candidates.push(`${p.name} [${fullUsername}]`);
      }
    } else if (p.reclubUserId != null) {
      candidates.push(`${p.name} [${p.reclubUserId}]`);
    }

    let finalName = null;
    for (const candidate of candidates) {
      if (!used.has(candidate.toLowerCase())) {
        finalName = candidate;
        break;
      }
    }

    if (!finalName) {
      let suffix = existingUsed.has(key) ? 2 : 1;
      let candidate = `${p.name} #${suffix}`;
      while (used.has(candidate.toLowerCase())) {
        suffix += 1;
        candidate = `${p.name} #${suffix}`;
      }
      finalName = candidate;
    }

    used.add(finalName.toLowerCase());
    return { ...p, name: finalName };
  });

  const finalUsed = new Set(existingUsed);
  for (const p of resolved) {
    finalUsed.add(p.name.toLowerCase());
  }

  return { resolved, finalUsed };
}

function disambiguateDuplicateNames(players) {
  const confirmedEntries = [];
  const waitlistEntries = [];

  players.forEach((p, index) => {
    if (p.group === 'waitlist') {
      waitlistEntries.push({ p, index });
    } else {
      confirmedEntries.push({ p, index });
    }
  });

  const confirmedPass = disambiguateGroup(
    confirmedEntries.map((e) => e.p),
    new Set()
  );
  const waitlistPass = disambiguateGroup(
    waitlistEntries.map((e) => e.p),
    confirmedPass.finalUsed
  );

  const output = new Array(players.length);
  confirmedEntries.forEach((e, i) => {
    output[e.index] = confirmedPass.resolved[i];
  });
  waitlistEntries.forEach((e, i) => {
    output[e.index] = waitlistPass.resolved[i];
  });

  return output;
}

function cloneImportResult(result) {
  return {
    meet: { ...result.meet },
    counts: { ...result.counts },
    confirmed: result.confirmed.map((p) => ({ ...p })),
    waitlist: result.waitlist.map((p) => ({ ...p }))
  };
}

async function importReclubMeet(rawInput) {
  const extracted = extractReclubMeetCode(rawInput);
  if (!extracted) {
    const err = new Error('No Reclub meet link found. Paste a link like https://reclub.co/m/GFEXXT or the full invite message.');
    err.statusCode = 400;
    throw err;
  }

  const meetCacheKey = extracted.code.toLowerCase();
  const cachedMeet = meetImportCache.get(meetCacheKey);
  if (cachedMeet) {
    return cloneImportResult(cachedMeet);
  }

  const importDeadline = Date.now() + IMPORT_BUDGET_MS;

  let html;
  try {
    html = await fetchHttpsText(extracted.url, Math.min(REQUEST_TIMEOUT_MS, IMPORT_BUDGET_MS));
  } catch (err) {
    const wrapped = new Error(`Could not load Reclub meet ${extracted.code}: ${err.message}`);
    wrapped.statusCode = 502;
    throw wrapped;
  }

  let root;
  try {
    root = parseNuxtData(html, (k) => k.startsWith('meet-'));
  } catch (err) {
    const wrapped = new Error(`Could not parse Reclub meet ${extracted.code}: ${err.message}`);
    wrapped.statusCode = 502;
    throw wrapped;
  }

  const data = (root && root.data) || {};
  const meetKey = Object.keys(data).find((k) => k.startsWith('meet-'));
  const meetPayload = meetKey ? data[meetKey] : null;
  const meet = meetPayload?.meet;
  const usersMap = meetPayload?.usersMap || {};

  if (!meet || !Array.isArray(meet.participants)) {
    const err = new Error(`Meet ${extracted.code} was not found or is private on Reclub.`);
    err.statusCode = 404;
    throw err;
  }

  const confirmedRaw = [];
  const waitlistRaw = [];
  const counts = {
    totalParticipants: meet.participants.length,
    confirmed: 0,
    waitlistedOrRequested: 0,
    nonPlayingHosts: 0,
    cancelledOrOther: 0,
    duprLookupFailures: 0
  };

  for (const participant of meet.participants) {
    if (!participant || typeof participant !== 'object') continue;
    const status = Number(participant.status);

    if (status === 1) {
      counts.confirmed++;
    } else if (status === 2 || status === 4) {
      counts.waitlistedOrRequested++;
    } else if (status === 0 && participant.isHost) {
      counts.nonPlayingHosts++;
      continue;
    } else {
      counts.cancelledOrOther++;
      continue;
    }

    const refId = participant.referenceId != null ? String(participant.referenceId) : '';
    const user = refId && usersMap[refId] ? usersMap[refId] : null;
    const extRef = participant.externalReference != null ? String(participant.externalReference).trim() : '';
    const isGuest = !user || Boolean(extRef);

    let rawName;
    if (isGuest) {
      if (extRef && !isUuidLike(extRef)) {
        rawName = extRef;
      } else if (user?.name) {
        rawName = `${user.name}'s +1`;
      } else {
        rawName = 'Guest Player';
      }
    } else {
      rawName = user?.name || 'Reclub Player';
    }

    const record = {
      participantId: participant.id || `${refId}-${status}`,
      group: status === 1 ? 'confirmed' : 'waitlist',
      status,
      statusLabel: status === 1 ? 'Confirmed' : status === 2 ? 'Waitlisted' : 'Requested',
      isHost: Boolean(participant.isHost),
      isGuest,
      name: sanitizeDisplayName(rawName),
      reclubUserId: !isGuest && user?.userId != null ? Number(user.userId) : null,
      reclubUsername: !isGuest && user?.username ? String(user.username) : '',
      avatarUrl: !isGuest ? sanitizeAvatarUrl(user?.imageUrl) : '',
      gender: !isGuest && user?.gender ? user.gender : null
    };

    if (record.group === 'confirmed') {
      confirmedRaw.push(record);
    } else {
      waitlistRaw.push(record);
    }
  }

  // Enrich confirmed players first, then waitlist within remaining time/fetch budget
  let outboundFetches = 0;

  async function enrichPlayer(player) {
    if (player.isGuest || !player.reclubUsername) {
      return { ...player, dupr: DEFAULT_DUPR, duprSource: 'default' };
    }

    const cacheKey = player.reclubUsername.trim().toLowerCase();
    const cached = profileDuprCache.get(cacheKey);
    if (cached) {
      return { ...player, dupr: cached.dupr, duprSource: cached.duprSource };
    }

    const remainingMs = importDeadline - Date.now();
    if (remainingMs < MIN_PROFILE_TIMEOUT_MS || outboundFetches >= MAX_PROFILE_FETCHES) {
      counts.duprLookupFailures++;
      return { ...player, dupr: DEFAULT_DUPR, duprSource: 'error' };
    }

    outboundFetches++;
    const perReqTimeout = Math.min(REQUEST_TIMEOUT_MS, remainingMs);
    const { dupr, duprSource } = await fetchPlayerDoublesDupr(player.reclubUsername, perReqTimeout);
    if (duprSource === 'error') {
      counts.duprLookupFailures++;
    }
    return { ...player, dupr, duprSource };
  }

  const enrichedConfirmed = await mapWithConcurrency(confirmedRaw, PROFILE_CONCURRENCY, enrichPlayer);
  const enrichedWaitlist = await mapWithConcurrency(waitlistRaw, PROFILE_CONCURRENCY, enrichPlayer);
  const disambiguated = disambiguateDuplicateNames([...enrichedConfirmed, ...enrichedWaitlist]);

  const sortPlayers = (a, b) => {
    if (b.dupr !== a.dupr) return b.dupr - a.dupr;
    if (a.duprSource !== b.duprSource) return a.duprSource === 'reclub' ? -1 : 1;
    return a.name.localeCompare(b.name);
  };

  const confirmed = disambiguated.filter((p) => p.group === 'confirmed').sort(sortPlayers);
  const waitlist = disambiguated.filter((p) => p.group === 'waitlist').sort(sortPlayers);

  const meetCode = String(meet.referenceCode || extracted.code).trim();

  const result = {
    meet: {
      code: meetCode,
      url: `https://reclub.co/m/${meetCode}`,
      name: String(meet.name || `Reclub Meet ${meetCode}`).trim(),
      startDatetime: meet.startDatetime || null,
      duration: meet.duration || null,
      numPlayers: meet.numPlayers ?? confirmed.length,
      isPast: Boolean(meet.isPast)
    },
    counts,
    confirmed,
    waitlist
  };

  if (counts.duprLookupFailures === 0) {
    meetImportCache.set(meetCacheKey, result, MEET_CACHE_TTL_MS);
    if (meetCode.toLowerCase() !== meetCacheKey) {
      meetImportCache.set(meetCode.toLowerCase(), result, MEET_CACHE_TTL_MS);
    }
  }

  return cloneImportResult(result);
}

function _clearCaches() {
  profileDuprCache.clear();
  meetImportCache.clear();
}

module.exports = {
  extractReclubMeetCode,
  importReclubMeet,
  parseNuxtData,
  disambiguateDuplicateNames,
  sanitizeAvatarUrl,
  isUuidLike,
  DEFAULT_DUPR,
  _clearCaches
};
