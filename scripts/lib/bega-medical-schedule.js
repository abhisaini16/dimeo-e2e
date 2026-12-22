// Bega-Medical (Bega Urgent Clinic): daily check-in only, around 10:00pm Sydney.
// Window 10:00-10:25pm, hashed from the date, and never the same clock-minute as
// the previous night. Check-in only — the portal finishes the shift itself.
const { dateKeyOf, resolvedOffsetSec } = require('./daily-vary');

function sydneyNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
}

const START_HOUR = 22;
const START_MIN = 0;
const WINDOW_SEC = 25 * 60; // 10:00pm-10:25pm

function windowBounds(base) {
  const lo = new Date(base.getFullYear(), base.getMonth(), base.getDate(), START_HOUR, START_MIN, 0).getTime();
  return { lo, hi: lo + WINDOW_SEC * 1000 };
}

function computeTargets(base) {
  const dateKey = dateKeyOf(base);
  const { lo } = windowBounds(base);
  const offsetSec = resolvedOffsetSec(base, 'bega-medical-checkin', WINDOW_SEC);
  const checkinTarget = new Date(lo + offsetSec * 1000);
  return { checkinTarget, checkoutTarget: checkinTarget, delayMin: 0, dateKey };
}

module.exports = { sydneyNow, computeTargets, windowBounds, WINDOW_SEC };
