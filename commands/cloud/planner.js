// Runs each morning (see jobs.js): computes today's random check-in/out targets for every
// dedicated site, resolves clashes, and schedules one Cloud Task per action at the exact
// moment, which then starts a short-lived Cloud Run Job execution. No container sits
// sleeping. Safe to run repeatedly: task names are deterministic (site-action-date), so an
// existing task is left alone, and targets already in the past are skipped.
//
// Clash rules (a later event is pushed back; order is preserved):
//   * SAME login: two actions on different sites sharing one account stay >= SAME_ACCOUNT_GAP
//     apart, so they always happen strictly one after the other. The weekday evening batch
//     and the nightly Bega-Medical job are treated as reserved slots for their accounts.
//   * ANY login: no two actions closer than GLOBAL_GAP, so logins don't bunch up.
//   * RANDOM_GAP_ACCOUNTS logins additionally get whole-session non-overlap: see
//     sequenceAccountBlocks() below — one site's checkin->checkout session can't start
//     until the previous site's session (same login) has ended plus a 25-37 min gap,
//     not just a point-in-time gap between nearest events.
const { SITES } = require('./jobs');
const { sendTelegramText } = require('../scripts/lib/notify');

// Sites kept in jobs.js (scripts + secret stay, can be run manually) but not
// scheduled by the planner. Reversible: remove from this set.
// 2026-11-19 (Abhi): old Kinley `city-post` GPO entry finds no shift every
// night; the live plan is Rajat then Mohammed only.
// 2026-11-19 (Abhi): Merimbula moved fully to Shashika (`merimbula-shashika`, after her
// Bega PO session) once Daniel approved RQ40820 and DAS rostered her on schedule 2525.
// Dhanesh's old `merimbula` entry is no longer planned (else two people check in there).
// 2026-12-02 (Abhi): Cooma Vale St (`cooma`) is not an active Post Office (Google Maps);
// keep Sharp St (`cooma-sharp`) only. Scripts + secret entry stay for manual use.
const DISABLED_SITES = new Set(['city-post', 'merimbula', 'cooma']);
const PLAN_SITES = SITES.filter((s) => !DISABLED_SITES.has(s));

// Check-in job also checks out immediately (~1 min session). Still sequenced as a short
// block for same-login spacing, but no separate checkout Cloud Task (a second job 1 min
// later would overlap the first, same login).
const IMMEDIATE_CHECKOUT = new Set(['ulladulla', 'bowral', 'mittagong', 'moss-vale']);

const PROJECT = process.env.GCP_PROJECT || 'cbr-automation-510513';
const REGION = process.env.GCP_REGION || 'australia-southeast1';
const QUEUE = 'dimeo-actions';
const SA = `dimeo-scheduler@${PROJECT}.iam.gserviceaccount.com`;
// Container start + browser launch + login takes ~30-40s before the click happens.
const LEAD_MS = 45_000;
const MIN = 60_000;
const SAME_ACCOUNT_GAP = 10 * MIN;
const GLOBAL_GAP = 3 * MIN;
// Wider, randomised per-account gaps: owner asked (2026-10-08) for 25-37 min between
// different sites sharing one of these specific shared logins (not the default 10 min,
// and not one fixed number either — a different random-but-deterministic value per
// incoming event, same hash-of-the-date pattern as the per-site schedule libs use, so
// re-running the planner the same day always lands on the same gap). `resolve()` enforces
// this between EVERY pair of same-account actions (not just checkout->checkin), which is
// a superset guarantee and simpler to reason about.
// 2026-10-30 (Abhi): EVERY login now gets a 27-34 min gap between different sites,
// whole sessions included (shared helper in scripts/lib/batch-plan.js).
const { planBatch, gapMs, CHECKIN_ONLY } = require('../scripts/lib/batch-plan');
const { hhmmKey, differMinute, addDays, isWeekday } = require('../scripts/lib/daily-vary');
const begaMedical = require('../scripts/lib/bega-medical-schedule');
const jindabyne = require('../scripts/lib/jindabyne-schedule');
function accountGap(e) { return gapMs(e.dateKey, e.account, e.site, e.action); }

// For a RANDOM_GAP_ACCOUNTS login, a plain pairwise gap between nearest events isn't
// enough: two sites' checkin->checkout sessions can still overlap in time even when
// their checkin times are individually spaced apart (e.g. Greenway open 7:48-8:51pm,
// Phillip checkin 8:20pm — 32 min after Greenway's checkin, which looks "spaced", but
// Phillip's session starts while Greenway's is still open). Owner flagged this
// 2026-10-08: the two sites' sessions must not overlap at all, with the gap measured
// from one checkout to the next checkin. Fix: sequence each account's sites as
// non-overlapping blocks (ordered by original checkin time) BEFORE the generic
// resolve() pass below runs — each site keeps its own checkin->checkout duration, only
// shifted forward as a whole when it would otherwise start before the previous site's
// checkout+gap.
function sequenceAccountBlocks(rawTargets, sites, acct, blocks) {
  const byAccount = new Map();
  for (const site of sites) {
    const t = rawTargets[site];
    if (!t) continue;
    const account = acct[site];
    if (!byAccount.has(account)) byAccount.set(account, []);
    byAccount.get(account).push(site);
  }
  for (const [account, group] of byAccount) {
    const fixed = blocks.filter((b) => b.account === account);
    group.sort((a, b) => rawTargets[a].checkinTarget - rawTargets[b].checkinTarget);
    let prevCheckout = null;
    for (const site of group) {
      const t = rawTargets[site];
      const gap = accountGap({ account, site, action: 'checkin', dateKey: t.dateKey });
      const origCheckin = t.checkinTarget.getTime();
      const dur = t.checkoutTarget.getTime() - origCheckin;
      let start = prevCheckout !== null ? Math.max(origCheckin, prevCheckout + gap) : origCheckin;
      for (let guard = 0; guard < 50; guard++) {
        const hit = fixed.find((f) => start - gap < f.hi && start + dur + gap > f.lo);
        if (!hit) break;
        start = hit.hi + gap;
      }
      t.checkinTarget = new Date(start);
      t.checkoutTarget = new Date(start + dur);
      prevCheckout = start + dur;
    }
  }
}
const DRY = process.argv.includes('--dry');
const dateArg = (process.argv.find((a) => a.startsWith('--date=')) || '').slice(7); // dry-run only
// These sites work Mon-Fri only (their schedule libs have no day-type of their own).
// Public holidays are NOT special-cased: the script still runs and the live portal
// reports no-active-shift when there's no shift.
const MON_FRI_ONLY = new Set(['yass', 'cooma', 'macquarie', 'bega-po', 'merimbula', 'merimbula-shashika', 'griffith', 'narooma', 'mawson', 'phillip', 'mitchell', 'dickson', 'batemans-bay', 'bowral', 'mittagong', 'moss-vale']);

const runUrl = `https://run.googleapis.com/v2/projects/${PROJECT}/locations/${REGION}/jobs/dimeo-checkin:run`;
// Normal 12-hour clock for Telegram (5:19 pm), and a sortable HHMM for task names.
const fmt = (ms) => new Date(ms).toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: 'numeric', minute: '2-digit', hour12: true });
const hhmm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '');
const NOTIFY_ONLY = process.env.PLAN_MODE === 'notify'; // the 7am run: send today's plan, queue nothing

function siteNames() {
  const list = require('../tests/data/checkin-sites.json');
  return Object.fromEntries(list.map((s) => [s.id, s.site]));
}

function accounts() {
  const list = require('../tests/data/checkin-sites.json');
  return Object.fromEntries(list.map((s) => [s.id, s.email.toLowerCase()]));
}

// Reserved slots that also use logins: the weekday evening batch (randomized start and
// gaps; PSD sites Mon/Wed/Fri only; PSD-Manuka never before 6:45pm) and Bega-Medical
// every night around 10pm. Jindabyne is queued separately and is not a reserved block
// (owner asked that it run regardless of other sites on the same login).
function reservedBlocks(base, acct) {
  const blocks = [];
  if (isWeekday(base)) {
    for (const p of planBatch(base, acct)) {
      blocks.push({ label: `batch:${p.id}`, account: p.account, lo: p.time - MIN, hi: p.time + 3 * MIN, time: p.time });
    }
  }
  if (acct['bega-medical']) {
    const t = begaMedical.computeTargets(base).checkinTarget.getTime();
    blocks.push({ label: 'bega-medical', account: acct['bega-medical'], lo: t - MIN, hi: t + 3 * MIN, time: t });
  }
  return blocks;
}

function previousRunBase(base, site) {
  let d = addDays(base, -1);
  for (let i = 0; i < 8; i++) {
    if (MON_FRI_ONLY.has(site) && !isWeekday(d)) { d = addDays(d, -1); continue; }
    const lib = require(`../scripts/lib/${site}-schedule`);
    if (lib.computeTargets(d)) return d;
    d = addDays(d, -1);
  }
  return null;
}

// Walk previous run days so today's raw check-in is compared with yesterday's
// already-nudged minute, not yesterday's un-nudged hash. Checkout moves with
// check-in so the stay length is unchanged.
function variedCheckinMs(site, base, lookback = 21) {
  const lib = require(`../scripts/lib/${site}-schedule`);
  let prev = null;
  let today = null;
  for (let i = lookback; i >= 0; i--) {
    const d = addDays(base, -i);
    if (MON_FRI_ONLY.has(site) && !isWeekday(d)) continue;
    const t = lib.computeTargets(d);
    if (!t) continue;
    const dayLo = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0).getTime();
    const dayHi = dayLo + 24 * 60 * MIN - 1;
    today = differMinute(t.checkinTarget.getTime(), prev, dayLo, dayHi);
    prev = today;
  }
  return today;
}

function varyRawTargets(rawTargets, base) {
  const skip = new Set(['bowral', 'mittagong', 'moss-vale', 'merimbula-shashika', 'city-post-mohammed', 'city-post-rajat']);
  for (const site of PLAN_SITES) {
    const t = rawTargets[site];
    if (!t || skip.has(site)) continue;
    const next = variedCheckinMs(site, base);
    if (next == null) continue;
    const dur = t.checkoutTarget.getTime() - t.checkinTarget.getTime();
    t.checkinTarget = new Date(next);
    t.checkoutTarget = new Date(next + dur);
  }
}

// Sites whose schedule-lib times are used EXACTLY, never pushed by clash-spacing.
// 2026-11-17 (Abhi): Rajat at Canberra GPO must check in 6:04-6:32pm and stay 287-301 min (140-162 since 2026-11-18),
// so the 3-min GLOBAL_GAP must not nudge him outside that. Safe because his login is used
// at no other site (no same-account gap to keep); other sites still space around him.
// 2026-12-02 (Abhi): Bowral/Mittagong/Moss Vale (Nisarg) stay on their chain times (Bowral 5:20-5:40pm, then 50-70 min apart).
const EXACT_SITES = new Set(['city-post-rajat', 'bowral', 'mittagong', 'moss-vale']);

// Events whose time is tied to an earlier event and must stay within a window of it
// (2026-11-19, Abhi's rules): Merimbula on Shashika's login starts 27-34 min after her
// Bega PO check-out and stays 90-105 min; Mohammed checks in 4-9 min after Rajat at GPO
// and stays 139-162 min. Each starts from its anchor's FINAL time plus the schedule lib's
// own offset (so it moves with the anchor), is then clash-spaced as usual, but if spacing
// would push it past `max` after the anchor it stays on the lib offset instead (a <3 min
// GLOBAL_GAP overlap with another login is acceptable; breaking the rule is not).
const CHAINED = {
  'merimbula-shashika:checkin': { anchor: 'bega-po:checkout', max: 34 * MIN },
  'merimbula-shashika:checkout': { anchor: 'merimbula-shashika:checkin', max: 105 * MIN },
  'city-post-mohammed:checkin': { anchor: 'city-post-rajat:checkin', max: 9 * MIN },
  'city-post-mohammed:checkout': { anchor: 'city-post-mohammed:checkin', max: 162 * MIN },
};

const RESOLVE_CACHE = new Map();
function resolveDay(base, acct, lookback = 10) {
  const cacheKey = `${base.getFullYear()}-${base.getMonth()}-${base.getDate()}:${lookback}`;
  if (RESOLVE_CACHE.has(cacheKey)) return RESOLVE_CACHE.get(cacheKey);
  const weekend = base.getDay() === 0 || base.getDay() === 6;
  const rawTargets = {};
  for (const site of PLAN_SITES) {
    const lib = require(`../scripts/lib/${site}-schedule`);
    rawTargets[site] = MON_FRI_ONLY.has(site) && weekend ? null : lib.computeTargets(base);
  }
  varyRawTargets(rawTargets, base);
  const blocks = reservedBlocks(base, acct);
  sequenceAccountBlocks(rawTargets, PLAN_SITES, acct, blocks);

  const events = [];
  for (const site of PLAN_SITES) {
    const t = rawTargets[site];
    if (!t) continue;
    if (!acct[site]) throw new Error(`no account for ${site} in checkin-sites.json`);
    for (const [action, target] of [['checkin', t.checkinTarget], ['checkout', t.checkoutTarget]]) {
      if (action === 'checkout' && IMMEDIATE_CHECKOUT.has(site)) continue;
      events.push({ site, action, account: acct[site], orig: target.getTime(), dateKey: t.dateKey });
    }
  }

  let final = resolve(events.map((e) => ({ ...e })), blocks);
  if (lookback > 0) {
    const prevCache = {};
    const prevPlan = (d) => {
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!prevCache[key]) prevCache[key] = resolveDay(d, acct, lookback - 1);
      return prevCache[key];
    };
    for (let pass = 0; pass < 12; pass++) {
      let bumped = false;
      for (const e of events) {
        const prevBase = previousRunBase(base, e.site);
        if (!prevBase) continue;
        const prevE = prevPlan(prevBase).final.find((p) => p.site === e.site && p.action === e.action);
        const cur = final.find((p) => p.site === e.site && p.action === e.action);
        if (prevE && cur && hhmmKey(cur.time) === hhmmKey(prevE.time)) {
          // Clash-spacing may have already pushed this event past its raw orig, so
          // bump from the later of orig and the colliding final time.
          e.orig = Math.max(e.orig, cur.time) + 60_000;
          bumped = true;
        }
      }
      if (!bumped) break;
      final = resolve(events.map((ev) => ({ ...ev })), blocks);
    }
  }
  final = final.sort((a, b) => a.time - b.time);
  const built = { rawTargets, blocks, events, final };
  RESOLVE_CACHE.set(cacheKey, built);
  return built;
}

// Pushes events (forward only) until every rule holds. Returns events with `time` final.
function resolve(events, blocks) {
  const placed = [];
  for (const e of events.sort((a, b) => a.orig - b.orig)) {
    let t = e.orig;
    if (EXACT_SITES.has(e.site)) { e.time = t; placed.push(e); continue; }
    const chain = CHAINED[`${e.site}:${e.action}`];
    const anchor = chain && placed.find((p) => `${p.site}:${p.action}` === chain.anchor);
    if (anchor) t = anchor.time + (e.orig - anchor.orig);
    const base = t;
    for (let guard = 0; guard < 200; guard++) {
      let moved = false;
      for (const p of placed) {
        const gap = p.account === e.account && p.site !== e.site ? accountGap(e) : GLOBAL_GAP;
        if (Math.abs(t - p.time) < gap) { t = p.time + gap; moved = true; }
      }
      for (const b of blocks) {
        if (b.account === e.account && t > b.lo - accountGap(e) && t < b.hi + accountGap(e)) { t = b.hi + accountGap(e); moved = true; }
      }
      if (!moved) break;
    }
    if (anchor && t - anchor.time > chain.max) t = base;
    e.time = t;
    placed.push(e);
  }
  return placed;
}

async function accessToken() {
  const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`metadata token ${r.status}`);
  return (await r.json()).access_token;
}

async function enqueue(token, name, whenMs, jobName) {
  const parent = `projects/${PROJECT}/locations/${REGION}/queues/${QUEUE}`;
  const body = Buffer.from(JSON.stringify({ overrides: { containerOverrides: [{ args: [jobName] }] } })).toString('base64');
  const r = await fetch(`https://cloudtasks.googleapis.com/v2/${parent}/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: {
      name: `${parent}/tasks/${name}`,
      scheduleTime: new Date(whenMs).toISOString(),
      httpRequest: { httpMethod: 'POST', url: runUrl, headers: { 'Content-Type': 'application/json' }, body, oauthToken: { serviceAccountEmail: SA } },
    } }),
  });
  if (r.status === 409) return 'exists';
  if (!r.ok) throw new Error(`enqueue ${name}: ${r.status} ${await r.text()}`);
  return 'queued';
}

(async () => {
  const now = Date.now();
  const acct = accounts();
  const lines = [];
  let failed = 0;
  const token = DRY || NOTIFY_ONLY ? null : await accessToken();

  const first = require(`../scripts/lib/${SITES[0]}-schedule`);
  const base = DRY && dateArg ? new Date(`${dateArg}T09:00:00`) : first.sydneyNow();
  const weekend = base.getDay() === 0 || base.getDay() === 6;

  const built = resolveDay(base, acct, 10);
  const { rawTargets, blocks, events, final } = built;
  for (const site of PLAN_SITES) {
    if (!rawTargets[site]) lines.push(`➖ ${site}: no shift today`);
    else if (!acct[site]) throw new Error(`no account for ${site} in checkin-sites.json`);
  }
  const names = siteNames();
  const dateKey = `${base.getFullYear()}-${base.getMonth() + 1}-${base.getDate()}`;
  const extras = [];
  for (const b of blocks) {
    if (b.label === 'bega-medical') {
      extras.push({ site: 'bega-medical', action: 'checkin', time: b.time, job: 'bega-medical', label: `${fmt(b.time)} bega-medical check-in` });
    } else if (b.label.startsWith('batch:')) {
      const id = b.label.slice(6);
      extras.push({ site: id, action: 'batch', time: b.time, job: `batch-${id}`, label: `${fmt(b.time)} ${id} batch` });
    }
  }
  const jin = jindabyne.computeTargets(base);
  extras.push({ site: 'jindabyne', action: 'nightly', time: jin.checkinTarget.getTime(), job: 'jindabyne-nightly', label: `${fmt(jin.checkinTarget.getTime())} jindabyne check-in + out` });
  for (const e of final) {
    const slip = Math.round((e.time - e.orig) / MIN);
    const label = `${fmt(e.time)} ${e.site} ${e.action}${slip >= 1 ? ` (+${slip}m clash-spacing)` : ''}`;
    const when = e.time - LEAD_MS;
    if (when <= now && !(DRY && dateArg)) { lines.push(`⏭ ${label} (already past, skipped)`); continue; }
    if (DRY) { lines.push(`(dry) ${label}`); continue; }
    if (NOTIFY_ONLY) continue;
    try {
      const res = await enqueue(token, `${e.site}-${e.action}-${e.dateKey.replace(/\W/g, '-')}-${hhmm(e.time)}`, when, `now-${e.site}-${e.action}`);
      lines.push(`${res === 'exists' ? '☑️' : '🗓'} ${label}`);
    } catch (err) { failed++; lines.push(`❌ ${label}: ${err.message}`); }
  }

  extras.sort((a, b) => a.time - b.time);
  for (const x of extras) {
    const when = x.time - LEAD_MS;
    if (when <= now && !(DRY && dateArg)) { lines.push(`⏭ ${x.label} (already past, skipped)`); continue; }
    if (DRY) { lines.push(`(dry) ${x.label}`); continue; }
    if (NOTIFY_ONLY) continue;
    try {
      const res = await enqueue(token, `${x.site}-${x.action}-${dateKey.replace(/\W/g, '-')}-${hhmm(x.time)}`, when, x.job);
      lines.push(`${res === 'exists' ? '☑️' : '🗓'} ${x.label}`);
    } catch (err) { failed++; lines.push(`❌ ${x.label}: ${err.message}`); }
  }

  let header = `Plan for ${base.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' })}`;
  if (NOTIFY_ONLY) {
    // Weekday batch, Bega-Medical, and Jindabyne: randomized times from the same plan
    // the morning planner queues.
    const batchLines = [];
    for (const b of blocks) {
      const id = b.label.replace('batch:', '');
      if (b.label === 'bega-medical') batchLines.push(`• ${fmt(b.time)}  ${names['bega-medical'] || 'bega-medical'} (${acct['bega-medical']}) check-in`);
      else batchLines.push(`• ${fmt(b.time)}  ${names[id] || id} (${acct[id]}) ${CHECKIN_ONLY.has(id) ? 'check-in' : 'check-in + check-out'} (daily batch)`);
    }
    batchLines.push(`• ${fmt(jin.checkinTarget.getTime())}  ${names.jindabyne || 'Jindabyne PO'} (${acct.jindabyne || 'jindabyne'}) check-in + check-out`);

    // Grouped-by-shared-login format (owner asked 2026-10-10): one "in -> out" line per
    // site, sites grouped under their shared-login nickname so it's obvious at a glance
    // which sites run strictly sequentially on the same account. Canberra-GPO's two
    // independent accounts get their own section. Everything else (solo accounts) is
    // listed under "Other sites".
    const GROUP_LABELS = {
      'sainishikha005@gmail.com': 'Shikha',
      'aashuahlawat2@gmail.com': 'Abrar Khan',
      'aus362@gmail.com': 'RajKumar',
      'abhiaus980@gmail.com': 'Abhi',
      'tzangpo363@gmail.com': 'Tzangpo',
      'francismarshal1989@gmail.com': 'Tom',
      'anshikasaini888@gmail.com': 'Anshika',
      'sam.milk980@gmail.com': 'Bimal Thapa',
      'shashikaprasani97@gmail.com': 'Shashika',
    };
    const GROUP_ORDER = ['Shikha', 'Abrar Khan', 'RajKumar', 'Abhi', 'Tzangpo', 'Tom', 'Anshika', 'Bimal Thapa', 'Shashika'];
    const CANBERRA_GPO = { 'city-post': 'Kinley', 'city-post-rajat': 'Rajat', 'city-post-mohammed': 'Mohammed' };

    const bySite = {};
    for (const e of final) { (bySite[e.site] ||= {})[e.action] = e.time; }
    const siteLine = (site, withEmail = false) => {
      const p = bySite[site];
      if (!p || !p.checkin) return null;
      const email = withEmail ? ` (${acct[site]})` : '';
      if (!p.checkout) {
        if (!IMMEDIATE_CHECKOUT.has(site)) return null;
        return `• ${names[site] || site}${email}: ${fmt(p.checkin)} in → out within 1 min`;
      }
      return `• ${names[site] || site}${email}: ${fmt(p.checkin)} in → ${fmt(p.checkout)} out`;
    };

    const EMAIL_FOR_GROUP = Object.fromEntries(Object.entries(GROUP_LABELS).map(([email, label]) => [label, email]));

    const byGroup = new Map(GROUP_ORDER.map((g) => [g, []]));
    const soloSites = [];
    for (const site of PLAN_SITES) {
      if (CANBERRA_GPO[site] || !bySite[site] || !bySite[site].checkin) continue;
      const groupLabel = GROUP_LABELS[acct[site]];
      if (groupLabel) byGroup.get(groupLabel).push(site);
      else soloSites.push(site);
    }

    const sections = [];
    for (const g of GROUP_ORDER) {
      const sites = byGroup.get(g);
      if (!sites.length) continue;
      sites.sort((a, b) => bySite[a].checkin - bySite[b].checkin);
      sections.push(`${g} (${EMAIL_FOR_GROUP[g]})${g === 'Tzangpo' ? ' (Belconnen, solo)' : ''}:`, ...sites.map((s) => siteLine(s)), '');
    }
    const gpoLines = Object.entries(CANBERRA_GPO)
      .filter(([site]) => bySite[site] && bySite[site].checkin)
      .sort(([a], [b]) => bySite[a].checkin - bySite[b].checkin)
      .map(([site, who]) => `• ${who} (${acct[site]}): ${fmt(bySite[site].checkin)} in → ${fmt(bySite[site].checkout)} out`);
    if (gpoLines.length) sections.push('Canberra GPO:', ...gpoLines, '');
    soloSites.sort((a, b) => bySite[a].checkin - bySite[b].checkin);
    if (soloSites.length) sections.push('Other sites:', ...soloSites.map((s) => siteLine(s, true)), '');
    if (batchLines.length) sections.push('Daily batch / evening jobs:', ...batchLines, '');

    const noShiftSites = lines.filter((l) => l.startsWith('➖')).map((l) => l.match(/➖ (\S+):/)[1]);
    lines.length = 0;
    if (sections.length) {
      while (sections[sections.length - 1] === '') sections.pop();
      lines.push(...sections);
      if (noShiftSites.length) lines.push('', `${noShiftSites.map((s) => names[s] || s).join(', ')}: no shift today.`);
    } else {
      lines.push('No check-ins are scheduled today.');
    }
  }
  console.log([header, ...lines].join('\n'));
  if (!DRY && (failed || process.env.PLAN_NOTIFY !== 'off')) sendTelegramText([failed ? `⚠️ ${header} — ${failed} FAILED` : header, ...lines].join('\n'));
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('planner crashed:', e);
  sendTelegramText(`⚠️ Planner crashed — today's check-ins are NOT scheduled!\n${e.message}`);
  process.exit(1);
});
