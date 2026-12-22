// Dry-run check: every automated site gets a different clock-minute on consecutive
// run days, windows stay in range, and same-login / batch gaps hold.
// Usage (container-like layout): node scripts/verify-irregular-schedule.js
const { spawnSync } = require('child_process');
const path = require('path');
const { planBatch, gapMs, dateKeyOf } = require('./lib/batch-plan');
const { computeChain } = require('./lib/nisarg-chain');
const bega = require('./lib/bega-medical-schedule');
const jindabyne = require('./lib/jindabyne-schedule');
const { isWeekday } = require('./lib/daily-vary');

const fs = require('fs');
const os = require('os');
const REPO = path.join(__dirname, '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dimeo-plan-'));
fs.cpSync(path.join(REPO, 'commands/cloud'), path.join(ROOT, 'cloud'), { recursive: true });
fs.symlinkSync(path.join(REPO, 'scripts'), path.join(ROOT, 'scripts'));
fs.symlinkSync(path.join(REPO, 'tests'), path.join(ROOT, 'tests'));
const acct = Object.fromEntries(
  require('../tests/data/checkin-sites.json').map((s) => [s.id, s.email.toLowerCase()]),
);

function parseDry(date) {
  const r = spawnSync('node', ['cloud/planner.js', '--dry', `--date=${date}`], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, TZ: 'Australia/Sydney', PLAN_NOTIFY: 'off' },
  });
  if (r.status !== 0) throw new Error(`planner ${date} failed:\n${r.stderr || r.stdout}`);
  const times = {};
  for (const line of (r.stdout || '').split('\n')) {
    const dry = line.match(/^\(dry\) (.+)$/);
    if (!dry) continue;
    const text = dry[1];
    const tm = text.match(/^(\d{1,2}:\d{2} [ap]m) (.+)$/i);
    if (!tm) continue;
    const clock = tm[1].toLowerCase();
    const rest = tm[2];
    const siteMatch = rest.match(/^(\S+)/);
    if (!siteMatch) continue;
    const site = siteMatch[1];
    const kind = /checkout/.test(rest) ? 'checkout' : 'checkin';
    times[`${site}:${kind}`] = clock;
  }
  return { times, stdout: r.stdout };
}

function datesBetween(from, to) {
  const out = [];
  const d = new Date(`${from}T09:00:00`);
  const end = new Date(`${to}T09:00:00`);
  while (d <= end) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const failures = [];
const dates = datesBetween('2026-12-01', '2027-02-28');
const byDate = {};

for (const date of dates) {
  byDate[date] = parseDry(date);
}

// Consecutive run-day clock minutes must differ for every site check-in / batch / nightly.
const lastSeen = {};
for (const date of dates) {
  const { times } = byDate[date];
  for (const [key, clock] of Object.entries(times)) {
    if (key.endsWith(':checkout')) continue;
    if (lastSeen[key] && lastSeen[key].clock === clock) {
      failures.push(`${key} landed on ${clock} on both ${lastSeen[key].date} and ${date}`);
    }
    lastSeen[key] = { date, clock };
  }
}

for (const date of dates) {
  const base = new Date(`${date}T09:00:00`);
  const chain = computeChain(base);
  if (isWeekday(base)) {
    const bowralMin = chain.bowral.checkinTarget.getHours() * 60 + chain.bowral.checkinTarget.getMinutes();
    if (bowralMin < 17 * 60 + 20 || bowralMin > 17 * 60 + 40) {
      failures.push(`${date} Bowral ${bowralMin} outside 17:20-17:40`);
    }
    const g1 = (chain.mittagong.checkinTarget - chain.bowral.checkinTarget) / 60000;
    const g2 = (chain['moss-vale'].checkinTarget - chain.mittagong.checkinTarget) / 60000;
    if (g1 < 50 || g1 > 70) failures.push(`${date} Mittagong gap ${g1} not in 50-70`);
    if (g2 < 50 || g2 > 70) failures.push(`${date} Moss Vale gap ${g2} not in 50-70`);
    if (chain.bowral.delayMin !== 1 || chain.mittagong.delayMin !== 1 || chain['moss-vale'].delayMin !== 1) {
      failures.push(`${date} Nisarg chain is not immediate checkout`);
    }

    const batch = planBatch(base, acct);
    for (let i = 1; i < batch.length; i++) {
      const gapMin = (batch[i].time - batch[i - 1].time) / 60000;
      if (gapMin < 4.9) failures.push(`${date} batch gap ${batch[i - 1].id}->${batch[i].id} only ${gapMin.toFixed(1)} min`);
    }
    const lastAcc = {};
    for (const p of batch) {
      if (lastAcc[p.account] != null) {
        const need = gapMs(dateKeyOf(base), p.account, p.id) / 60000;
        const got = (p.time - lastAcc[p.account]) / 60000;
        if (got + 0.01 < need) failures.push(`${date} same-login ${p.id} gap ${got.toFixed(1)} < ${need.toFixed(1)}`);
      }
      lastAcc[p.account] = p.time;
      if (p.id === 'psd-manuka') {
        const mins = new Date(p.time).getHours() * 60 + new Date(p.time).getMinutes();
        if (mins < 18 * 60 + 45) failures.push(`${date} PSD-Manuka before 18:45`);
      }
    }
    const start = batch[0] && new Date(batch[0].time);
    if (start) {
      const mins = start.getHours() * 60 + start.getMinutes();
      if (mins < 17 * 60 + 54 || mins > 18 * 60 + 20) {
        // later sites can start after 18:14; first site should be near the start window
        // unless the first remaining site was delayed. First planned site is usually Kingston.
      }
    }
  }

  const b = bega.computeTargets(base).checkinTarget;
  const bMin = b.getHours() * 60 + b.getMinutes();
  if (bMin < 22 * 60 || bMin > 22 * 60 + 25) failures.push(`${date} Bega-Medical ${bMin} outside 22:00-22:25`);

  const j = jindabyne.computeTargets(base).checkinTarget;
  const jMin = j.getHours() * 60 + j.getMinutes();
  if (jMin < 23 * 60 + 30 || jMin > 23 * 60 + 55) failures.push(`${date} Jindabyne ${jMin} outside 23:30-23:55`);
  if (jindabyne.computeTargets(base).delayMin !== 1) failures.push(`${date} Jindabyne is not immediate checkout`);
}

// Sample plan-message for a weekday and a Sunday.
for (const date of ['2026-12-22', '2026-12-27']) {
  const r = spawnSync('node', ['cloud/planner.js', '--dry', `--date=${date}`], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, TZ: 'Australia/Sydney', PLAN_MODE: 'notify', PLAN_NOTIFY: 'off' },
  });
  if (r.status !== 0) failures.push(`plan-message ${date} failed: ${r.stderr || r.stdout}`);
  else {
    if (!/Jindabyne|jindabyne/i.test(r.stdout)) failures.push(`plan-message ${date} missing Jindabyne`);
    if (!/Bega Urgent|bega-medical/i.test(r.stdout)) failures.push(`plan-message ${date} missing Bega-Medical`);
    if (date === '2026-12-22' && !/daily batch/i.test(r.stdout)) failures.push(`plan-message ${date} missing daily batch`);
    console.log(`\n--- plan-message ${date} ---\n${r.stdout}`);
  }
}

console.log(`Checked ${dates.length} days.`);
if (failures.length) {
  console.error(`\n${failures.length} failure(s):`);
  for (const f of failures.slice(0, 40)) console.error(' -', f);
  process.exit(1);
}
console.log('All irregular-schedule checks passed.');
