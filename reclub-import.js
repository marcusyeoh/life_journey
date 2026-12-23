const https = require('https');

const RECLUB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 10000;
const PROFILE_CONCURRENCY = 8;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const PICKLEBALL_SPORT_ID = 36;
const DEFAULT_DUPR = 2.5;

function extractReclubMeetCode(rawInput) {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(
    /(?:https?:\/\/)?(?:www\.)?reclub\.co\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?m\/([A-Za-z0-9_-]{4,24})/i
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

function fetchHttpsText(urlString, timeoutMs = REQUEST_TIMEOUT_MS, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${urlString}`));
    }

    if (parsed.protocol !== 'https:' || (parsed.hostname !== 'reclub.co' && !parsed.hostname.endsWith('.reclub.co'))) {
      return reject(new Error(`Blocked host: ${parsed.hostname}`));
    }

    const req = https.get(
      {
        hostname: parsed.hostname,
        port: 443,
        path: parsed.pathname + parsed.search,
        headers: {
          'User-Agent': RECLUB_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'identity'
        }
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          fetchHttpsText(nextUrl, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          return reject(new Error(`Reclub responded with HTTP ${status}`));
        }

        let totalBytes = 0;
        const chunks = [];
        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_HTML_BYTES) {
            req.destroy(new Error('Reclub response exceeded maximum size'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Timed out fetching Reclub page'));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function parseNuxtData(html) {
  const match = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match || !match[1]) {
    throw new Error('Could not locate Reclub embedded page data.');
  }

  const arr = JSON.parse(match[1]);
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new Error('Reclub page data was empty.');
  }

  function resolve(idx, depth = 0) {
    if (depth > 14 || typeof idx !== 'number' || !Number.isInteger(idx)) {
      return idx;
    }
    if (idx < 0 || idx >= arr.length) {
      return null;
    }
    const val = arr[idx];
    if (Array.isArray(val)) {
      if (val.length === 2 && typeof val[0] === 'string') {
        if (val[0] === 'ShallowReactive' || val[0] === 'Reactive' || val[0] === 'Ref' || val[0] === 'ShallowRef') {
          return resolve(val[1], depth + 1);
        }
        if (val[0] === 'EmptyRef' || val[0] === 'EmptyShallowRef') {
          return null;
        }
        if (val[0] === 'Date' || val[0] === 'Set' || val[0] === 'Map' || val[0] === 'URL' || val[0] === 'RegExp' || val[0] === 'BigInt') {
          return val[1];
        }
      }
      return val.map((item) => (typeof item === 'number' ? resolve(item, depth + 1) : item));
    }
    if (val && typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = typeof v === 'number' ? resolve(v, depth + 1) : v;
      }
      return out;
    }
    return val;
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

async function fetchPlayerDoublesDupr(username) {
  if (!username) {
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
  }
  const safeUsername = String(username).trim();
  if (!safeUsername || !/^[A-Za-z0-9._-]+$/.test(safeUsername)) {
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
  }

  try {
    const html = await fetchHttpsText(`https://reclub.co/@${encodeURIComponent(safeUsername)}`, REQUEST_TIMEOUT_MS);
    const root = parseNuxtData(html);
    const data = (root && root.data) || {};
    const playerKey =
      Object.keys(data).find((k) => k.toLowerCase() === `player-@${safeUsername.toLowerCase()}`) ||
      Object.keys(data).find((k) => k.startsWith('player-@'));
    const playerData = playerKey ? data[playerKey] : null;
    const sports = Array.isArray(playerData?.sports) ? playerData.sports : [];

    const pickleballSport =
      sports.find((s) => s && Number(s.sportId) === PICKLEBALL_SPORT_ID) ||
      sports.find((s) => s && s.ratings && s.ratings.dupr && s.ratings.dupr.doubles != null);

    const rawDoubles = pickleballSport?.ratings?.dupr?.doubles;
    const parsedDoubles = parseDoublesDupr(rawDoubles);
    if (parsedDoubles !== null) {
      return { dupr: parsedDoubles, duprSource: 'reclub' };
    }
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
  } catch (err) {
    return { dupr: DEFAULT_DUPR, duprSource: 'default' };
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

function disambiguateDuplicateNames(players) {
  const counts = new Map();
  for (const p of players) {
    const key = p.name.toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const used = new Set();
  return players.map((p) => {
    const key = p.name.toLowerCase();
    let finalName = p.name;
    if ((counts.get(key) || 0) > 1) {
      const handleTag = p.reclubUsername ? p.reclubUsername.split(/[-_]/)[0] : String(p.reclubUserId || '');
      let candidate = handleTag ? `${p.name} [${handleTag}]` : `${p.name} #2`;
      let suffix = 2;
      while (used.has(candidate.toLowerCase())) {
        candidate = `${p.name} #${suffix++}`;
      }
      finalName = candidate;
    }
    used.add(finalName.toLowerCase());
    return { ...p, name: finalName };
  });
}

async function importReclubMeet(rawInput) {
  const extracted = extractReclubMeetCode(rawInput);
  if (!extracted) {
    const err = new Error('No Reclub meet link found. Paste a link like https://reclub.co/m/GFEXXT or the full invite message.');
    err.statusCode = 400;
    throw err;
  }

  let html;
  try {
    html = await fetchHttpsText(extracted.url, REQUEST_TIMEOUT_MS);
  } catch (err) {
    const wrapped = new Error(`Could not load Reclub meet ${extracted.code}: ${err.message}`);
    wrapped.statusCode = 502;
    throw wrapped;
  }

  let root;
  try {
    root = parseNuxtData(html);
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

  const rawIncluded = [];
  const counts = {
    totalParticipants: meet.participants.length,
    confirmed: 0,
    waitlistedOrRequested: 0,
    nonPlayingHosts: 0,
    cancelledOrOther: 0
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
    const isGuest = !user || Boolean(participant.externalReference);

    let rawName = user?.name || participant.externalReference || 'Guest Player';
    if (isGuest && user?.name && participant.externalReference) {
      rawName = `${user.name}'s +1`;
    }

    rawIncluded.push({
      participantId: participant.id || `${refId}-${status}`,
      group: status === 1 ? 'confirmed' : 'waitlist',
      status,
      statusLabel: status === 1 ? 'Confirmed' : status === 2 ? 'Waitlisted' : 'Requested',
      isHost: Boolean(participant.isHost),
      isGuest,
      name: sanitizeDisplayName(rawName),
      reclubUserId: !isGuest && user?.userId != null ? Number(user.userId) : null,
      reclubUsername: !isGuest && user?.username ? String(user.username) : '',
      avatarUrl: !isGuest && user?.imageUrl ? String(user.imageUrl) : '',
      gender: user?.gender || null
    });
  }

  // Enrich with Doubles DUPR from each player's public Reclub profile
  const enriched = await mapWithConcurrency(rawIncluded, PROFILE_CONCURRENCY, async (player) => {
    if (player.isGuest || !player.reclubUsername) {
      return { ...player, dupr: DEFAULT_DUPR, duprSource: 'default' };
    }
    const { dupr, duprSource } = await fetchPlayerDoublesDupr(player.reclubUsername);
    return { ...player, dupr, duprSource };
  });

  const disambiguated = disambiguateDuplicateNames(enriched);

  const sortPlayers = (a, b) => {
    if (b.dupr !== a.dupr) return b.dupr - a.dupr;
    if (a.duprSource !== b.duprSource) return a.duprSource === 'reclub' ? -1 : 1;
    return a.name.localeCompare(b.name);
  };

  const confirmed = disambiguated.filter((p) => p.group === 'confirmed').sort(sortPlayers);
  const waitlist = disambiguated.filter((p) => p.group === 'waitlist').sort(sortPlayers);

  const meetCode = String(meet.referenceCode || extracted.code).trim();

  return {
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
}

module.exports = {
  extractReclubMeetCode,
  importReclubMeet,
  DEFAULT_DUPR
};
