// Bowral, Mittagong and Moss Vale POs (all on Nisarg's login, Mon-Fri only) run one after
// another, each a single ~1 minute session (check in, check out ~1 min later, same job).
// Abhi (2026-12-02): the first starts at 5:30pm daily, then each next site starts a random
// 50-70 min after the previous one (deterministic hash of the date, same pattern as the
// other schedule libs). Order: Bowral -> Mittagong -> Moss Vale.
function simpleHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

function sydneyNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
}

const ORDER = ['bowral', 'mittagong', 'moss-vale'];

// `base` is a "Sydney wall-clock" Date (see the other schedule libs).
function computeChain(base) {
  const dateKey = `${base.getFullYear()}-${base.getMonth() + 1}-${base.getDate()}`;
  let t = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 17, 30, 0).getTime();
  const out = {};
  ORDER.forEach((site, i) => {
    if (i > 0) {
      const gapSec = 50 * 60 + (simpleHash(`${dateKey}-${site}-gap`) % (20 * 60 + 1)); // 50:00-70:00
      t += gapSec * 1000;
    }
    const checkinTarget = new Date(t);
    const delayMin = 1; // check out within ~1 minute of check-in (Abhi, 2026-12-02)
    out[site] = { checkinTarget, checkoutTarget: new Date(t + delayMin * 60_000), delayMin, dateKey };
  });
  return out;
}

function makeLib(site) {
  return { sydneyNow, simpleHash, computeTargets: (base) => computeChain(base)[site] };
}

module.exports = { sydneyNow, simpleHash, computeChain, makeLib, ORDER };
