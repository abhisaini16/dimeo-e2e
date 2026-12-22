// Bowral, Mittagong and Moss Vale POs (all on Nisarg's login, Mon-Fri only) run one after
// another, each a single ~1 minute session (check in, check out ~1 min later, same job).
// Bowral starts in a 5:20-5:40pm window (hashed from the date, never the same minute as
// the previous weekday). Mittagong then starts a random 50-70 min after Bowral, and
// Moss Vale 50-70 min after Mittagong. Order: Bowral -> Mittagong -> Moss Vale.
const { dateKeyOf, resolvedOffsetSec, simpleHash, isWeekday } = require('./daily-vary');

function sydneyNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
}

const ORDER = ['bowral', 'mittagong', 'moss-vale'];
const BOWRAL_WINDOW_SEC = 20 * 60; // 5:20pm-5:40pm

function bowralStartMs(base) {
  const lo = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 17, 20, 0).getTime();
  const off = resolvedOffsetSec(base, 'bowral-checkin', BOWRAL_WINDOW_SEC, 28, isWeekday);
  return lo + off * 1000;
}

// `base` is a "Sydney wall-clock" Date (see the other schedule libs).
function computeChain(base) {
  const dateKey = dateKeyOf(base);
  let t = bowralStartMs(base);
  const out = {};
  ORDER.forEach((site, i) => {
    if (i > 0) {
      const gapSec = 50 * 60 + (simpleHash(`${dateKey}-${site}-gap`) % (20 * 60 + 1)); // 50:00-70:00
      t += gapSec * 1000;
    }
    const checkinTarget = new Date(t);
    const delayMin = 1; // check out within ~1 minute of check-in
    out[site] = { checkinTarget, checkoutTarget: new Date(t + delayMin * 60_000), delayMin, dateKey };
  });
  return out;
}

function makeLib(site) {
  return { sydneyNow, simpleHash, computeTargets: (base) => computeChain(base)[site] };
}

module.exports = { sydneyNow, simpleHash, computeChain, makeLib, ORDER, bowralStartMs };
