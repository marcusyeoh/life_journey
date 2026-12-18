'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const INTEL_BASE = '/home/admin/pickleball-intel';
const DATA_DIR = path.join(INTEL_BASE, 'data');
const BACKUP_DIR = path.join(INTEL_BASE, 'backups');
const LOG_DIR = path.join(INTEL_BASE, 'logs');
const DB_PATH = path.join(DATA_DIR, 'reclub_kl.db');
const DAILY_STAMP = path.join(DATA_DIR, 'last_daily_run.txt');
const WEEKLY_STAMP = path.join(DATA_DIR, 'last_weekly_run.txt');

const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const SEEDED_TODAY_DATE = '2026-12-18';

function getMytClock() {
  const myt = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const dateStr = myt.toISOString().slice(0, 10);
  const hour = myt.getUTCHours();
  const weekday = myt.getUTCDay(); // 0=Sun, 1=Mon
  return { dateStr, hour, weekday };
}

function readStamp(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

function writeStamp(filePath, value) {
  try {
    fs.writeFileSync(filePath, `${value}\n`, 'utf8');
  } catch (err) {
    console.error('[market_scheduler] Failed to write stamp:', filePath, err.message);
  }
}

function startMarketScheduler({ appRoot }) {
  const enabled =
    process.platform === 'linux' &&
    (process.env.NODE_ENV === 'production' || process.env.ENABLE_MARKET_SCHEDULER === 'true');

  if (!enabled) {
    return;
  }

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.mkdirSync(LOG_DIR, { recursive: true });

    const codeDir = path.join(appRoot, 'market_intel');
    const seedDb = path.join(codeDir, 'seed_reclub_kl.db');
    const dailyScript = path.join(codeDir, 'run_daily_ec2.sh');
    const weeklyScript = path.join(codeDir, 'run_weekly_ec2.sh');
    const exporterScript = path.join(codeDir, 'export_market_json.py');
    const outJson = path.join(appRoot, 'market_insights_data.json');

    for (const sh of [dailyScript, weeklyScript]) {
      if (fs.existsSync(sh)) {
        fs.chmodSync(sh, 0o755);
      }
    }

    if (!fs.existsSync(DB_PATH) && fs.existsSync(seedDb)) {
      fs.copyFileSync(seedDb, DB_PATH);
      console.log('[market_scheduler] Seeded persistent SQLite DB from seed_reclub_kl.db');
    }

    const { dateStr: initDate } = getMytClock();
    if (!fs.existsSync(DAILY_STAMP) && initDate === SEEDED_TODAY_DATE) {
      writeStamp(DAILY_STAMP, SEEDED_TODAY_DATE);
    }

    // Refresh market_insights_data.json from persistent DB on startup so deploys never overwrite newer live data
    if (fs.existsSync(DB_PATH) && fs.existsSync(exporterScript)) {
      const exp = spawn(
        'python3',
        [exporterScript, '--db', DB_PATH, '--ref-date', 'auto', '--out', outJson],
        { cwd: appRoot, stdio: 'ignore', detached: false }
      );
      exp.on('error', (err) => {
        console.error('[market_scheduler] Startup export error:', err.message);
      });
    }

    let inFlight = false;

    const runScript = (label, scriptPath) => {
      if (inFlight || !fs.existsSync(scriptPath)) return;
      inFlight = true;
      console.log(`[market_scheduler] Launching ${label} job...`);
      const child = spawn('bash', [scriptPath], { cwd: appRoot, stdio: 'ignore' });
      child.on('exit', (code) => {
        inFlight = false;
        console.log(`[market_scheduler] ${label} job exited with code ${code}`);
      });
      child.on('error', (err) => {
        inFlight = false;
        console.error(`[market_scheduler] ${label} job spawn error:`, err.message);
      });
    };

    const tick = () => {
      if (inFlight) return;
      const { dateStr, hour, weekday } = getMytClock();

      if (hour >= 8 && readStamp(DAILY_STAMP) !== dateStr) {
        writeStamp(DAILY_STAMP, dateStr);
        runScript('daily', dailyScript);
        return;
      }

      if (weekday === 1 && hour >= 3 && readStamp(WEEKLY_STAMP) !== dateStr) {
        writeStamp(WEEKLY_STAMP, dateStr);
        runScript('weekly_discovery', weeklyScript);
      }
    };

    const timer = setInterval(tick, CHECK_INTERVAL_MS);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    console.log('[market_scheduler] Automated KL Pickleball DB scheduler active (08:00 MYT daily / Mon 03:00 MYT weekly).');
  } catch (err) {
    console.error('[market_scheduler] Initialization skipped due to error:', err.message);
  }
}

module.exports = { startMarketScheduler };
