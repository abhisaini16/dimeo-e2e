// Jindabyne PO: nightly check-in then immediate check-out, late evening Sydney.
// Window 11:30-11:55pm so the run never crosses midnight. Hashed from the date and
// never the same clock-minute as the previous night. Not clash-spaced against other
// sites on the same login (owner asked 2026-11-30 that this run regardless).
const { dateKeyOf, resolvedOffsetSec } = require('./daily-vary');

function sydneyNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
}

const START_HOUR = 23;
const START_MIN = 30;
const WINDOW_SEC = 25 * 60; // 11:30pm-11:55pm

function windowBounds(base) {
  const lo = new Date(base.getFullYear(), base.getMonth(), base.getDate(), START_HOUR, START_MIN, 0).getTime();
  return { lo, hi: lo + WINDOW_SEC * 1000 };
}

function computeTargets(base) {
  const dateKey = dateKeyOf(base);
  const { lo } = windowBounds(base);
  const offsetSec = resolvedOffsetSec(base, 'jindabyne-nightly', WINDOW_SEC);
  const checkinTarget = new Date(lo + offsetSec * 1000);
  const delayMin = 1; // check out immediately in the same session
  const checkoutTarget = new Date(checkinTarget.getTime() + delayMin * 60_000);
  return { checkinTarget, checkoutTarget, delayMin, dateKey };
}

module.exports = { sydneyNow, computeTargets, windowBounds, WINDOW_SEC };
