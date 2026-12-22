// Shared helpers so every automated site lands on a different clock-minute than the
// previous day it ran. Offsets stay inside the site's own window; if today's hash
// would reuse yesterday's minute, the time walks forward (then backward) by 1 minute.
function simpleHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

function dateKeyOf(base) {
  return `${base.getFullYear()}-${base.getMonth() + 1}-${base.getDate()}`;
}

function addDays(base, n) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + n, 12, 0, 0);
}

function hhmmKey(ms) {
  const d = new Date(ms);
  return `${d.getHours()}:${d.getMinutes()}`;
}

function hashedOffsetSec(dateKey, salt, windowSec) {
  return simpleHash(`${dateKey}-${salt}`) % (windowSec + 1);
}

function nudgeOffset(off, prevOff, windowSec) {
  if (prevOff == null) return off;
  const minuteOf = (sec) => Math.floor(sec / 60);
  let next = off;
  let guard = 0;
  while (minuteOf(next) === minuteOf(prevOff) && guard++ < windowSec + 2) {
    if (next + 60 <= windowSec) next += 60;
    else if (next - 60 >= 0) next -= 60;
    else break;
  }
  return next;
}

// Walk back `lookback` days so yesterday's FINAL offset (after its own nudge) is
// what today compares against. Deterministic and idempotent for a given date.
// `runsOn(date)` skips days the site does not run (e.g. weekends).
function resolvedOffsetSec(base, salt, windowSec, lookback = 21, runsOn = () => true) {
  let prev = null;
  let today = hashedOffsetSec(dateKeyOf(base), salt, windowSec);
  for (let i = lookback; i >= 0; i--) {
    const d = addDays(base, -i);
    if (!runsOn(d)) continue;
    const raw = hashedOffsetSec(dateKeyOf(d), salt, windowSec);
    today = nudgeOffset(raw, prev, windowSec);
    prev = today;
  }
  return today;
}

function isWeekday(d) {
  const dow = d.getDay();
  return dow >= 1 && dow <= 5;
}

// Nudge `timeMs` so its clock-minute differs from `prevMs`, staying within [lo, hi].
function differMinute(timeMs, prevMs, lo, hi) {
  if (prevMs == null) return timeMs;
  let t = timeMs;
  let guard = 0;
  while (hhmmKey(t) === hhmmKey(prevMs) && guard++ < 40) {
    if (t + 60_000 <= hi) t += 60_000;
    else if (t - 60_000 >= lo) t -= 60_000;
    else break;
  }
  return t;
}

module.exports = {
  simpleHash, dateKeyOf, addDays, hhmmKey, hashedOffsetSec, resolvedOffsetSec, differMinute, isWeekday,
};
