// Shared plan for the weekday evening batch, used by the morning planner (which queues
// one Cloud Task per site) and by the fallback runner run-checkin-final.js.
//
// Rule (Abhi, 2026-10-30): a cleaner's login never acts at two different sites within
// 27-34 min of each other (random but deterministic per day), whether the site is
// check-in + check-out or check-in only. The batch therefore runs every site as its own
// login session and interleaves sites so same-login sites are spread >= that gap apart.
//
// 2026-12-22: start time and inter-site gaps are irregular each weekday (not a fixed
// 18:00 / 6-minute grid). Check-in+check-out sites check out immediately in the same
// session; check-in-only sites stay check-in only.
// Times are "Sydney wall-clock" Dates (same convention as scripts/lib/*-schedule.js).
const { simpleHash, dateKeyOf, resolvedOffsetSec, isWeekday, differMinute, addDays } = require('./daily-vary');

const MIN = 60_000;
const GAP_MIN = 27, GAP_SPAN_SEC = 7 * 60; // 27..34 min
const SLOT_MIN_SEC = 5 * 60, SLOT_SPAN_SEC = 6 * 60; // 5:00-11:00 between sites
const START_WINDOW_SEC = 20 * 60; // 5:54pm-6:14pm
const MANUKA_EXTRA_SEC = 12 * 60; // PSD-Manuka not before 6:45pm, plus 0-12 min

const ORDER = ['kingston-gallagher', 'psd-woden', 'psd-queenbeyan', 'suncorp-phillip', 'ph-ainslie', 'ph-jerrabomberra',
  'qbe', 'psd-tuggeranong', 'psd-manuka', 'ph-kingston', 'westfield-woden-hcf'];
const PSD_DAYS = [1, 3, 5];
const NOT_BEFORE_MIN = { 'psd-manuka': 18 * 60 + 45 };
const CHECKIN_ONLY = new Set(['kingston-gallagher', 'qbe', 'suncorp-phillip', 'westfield-woden-hcf', 'ph-ainslie', 'ph-kingston', 'ph-jerrabomberra']);

function gapMs(dateKey, account, site, action = 'checkin') {
  return GAP_MIN * MIN + (simpleHash(`${dateKey}-gap-${account}-${site}-${action}`) % (GAP_SPAN_SEC + 1)) * 1000;
}
function slotMs(dateKey, afterId) {
  return (SLOT_MIN_SEC + (simpleHash(`${dateKey}-batch-slot-${afterId}`) % (SLOT_SPAN_SEC + 1))) * 1000;
}
function sitesFor(dow) {
  if (dow < 1 || dow > 5) return [];
  return ORDER.filter((id) => !id.startsWith('psd-') || PSD_DAYS.includes(dow));
}

function batchStartMs(base) {
  const lo = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 17, 54, 0).getTime();
  const off = resolvedOffsetSec(base, 'batch-start', START_WINDOW_SEC, 28, isWeekday);
  return lo + off * 1000;
}

function previousWeekday(base) {
  let d = addDays(base, -1);
  while (!isWeekday(d)) d = addDays(d, -1);
  return d;
}

function previousRunDay(base, id) {
  let d = addDays(base, -1);
  for (let i = 0; i < 8; i++) {
    if (sitesFor(d.getDay()).includes(id)) return d;
    d = addDays(d, -1);
  }
  return previousWeekday(base);
}

function atMin(base, mins) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(mins / 60), mins % 60, 0).getTime();
}

// Raw placement: randomized start, randomized 5-11 min gaps, same-login 27-34 min,
// PSD-Manuka not before 6:45pm plus a 0-12 min daily offset.
function placeBatch(base, acct) {
  const dk = dateKeyOf(base);
  const remaining = sitesFor(base.getDay()).filter((id) => acct[id]);
  const last = {};
  const out = [];
  let t = batchStartMs(base);
  while (remaining.length) {
    let best = null, bestT = Infinity;
    for (const id of remaining) {
      const a = acct[id];
      let e = t;
      if (NOT_BEFORE_MIN[id]) {
        const extra = simpleHash(`${dk}-not-before-${id}`) % (MANUKA_EXTRA_SEC + 1);
        e = Math.max(e, atMin(base, NOT_BEFORE_MIN[id]) + extra * 1000);
      }
      if (last[a] != null) e = Math.max(e, last[a] + gapMs(dk, a, id));
      if (e < bestT) { bestT = e; best = id; }
      if (e === t) break;
    }
    out.push({ id: best, account: acct[best], time: bestT });
    last[acct[best]] = bestT;
    t = bestT + slotMs(dk, best);
    remaining.splice(remaining.indexOf(best), 1);
  }
  return out;
}

const PLAN_CACHE = new Map();
// Returns [{ id, account, time }] in run order. `lookback` walks previous run days so
// each site's clock-minute differs from the previous day it ran.
function planBatch(base, acct, lookback = 16) {
  const cacheKey = `${dateKeyOf(base)}:${lookback}:${Object.keys(acct).sort().join(',')}`;
  if (PLAN_CACHE.has(cacheKey)) return PLAN_CACHE.get(cacheKey).map((p) => ({ ...p }));
  const out = placeBatch(base, acct);
  if (!isWeekday(base) || !out.length || lookback <= 0) {
    PLAN_CACHE.set(cacheKey, out.map((p) => ({ ...p })));
    return out;
  }
  const prevCache = {};
  const prevTime = (id) => {
    const prevDay = previousRunDay(base, id);
    const key = dateKeyOf(prevDay);
    if (!prevCache[key]) prevCache[key] = planBatch(prevDay, acct, lookback - 1);
    const hit = prevCache[key].find((x) => x.id === id);
    return hit ? hit.time : null;
  };
  const dk = dateKeyOf(base);
  const lastAcc = {};
  let prevSiteTime = null;
  for (const p of out) {
    const lo = NOT_BEFORE_MIN[p.id] ? atMin(base, NOT_BEFORE_MIN[p.id]) : batchStartMs(base);
    let time = differMinute(p.time, prevTime(p.id), lo, p.time + 15 * MIN);
    if (prevSiteTime != null) time = Math.max(time, prevSiteTime + 5 * MIN);
    if (lastAcc[p.account] != null) time = Math.max(time, lastAcc[p.account] + gapMs(dk, p.account, p.id));
    if (prevTime(p.id) != null) time = differMinute(time, prevTime(p.id), Math.max(lo, time), time + 15 * MIN);
    p.time = time;
    lastAcc[p.account] = time;
    prevSiteTime = time;
  }
  PLAN_CACHE.set(cacheKey, out.map((p) => ({ ...p })));
  return out;
}

module.exports = { planBatch, gapMs, dateKeyOf, sitesFor, MIN, CHECKIN_ONLY, ORDER, batchStartMs };
