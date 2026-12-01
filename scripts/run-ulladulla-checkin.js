// Checks in to Ulladulla-PO at today's deterministic target (somewhere in 5:00-5:15pm Sydney
// time, derived from a hash of today's date — see lib/ulladulla-schedule.js) and checks out
// immediately in the same session (within ~1 minute). The planner does not queue a separate
// checkout task, so this is the only invocation per day.
const sitesList = require('../tests/data/checkin-sites.json');
const { runGroup } = require('./lib/checkin-runner');
const { postResultsToGitHubIssue } = require('./lib/notify');
const { sydneyNow, computeTargets } = require('./lib/ulladulla-schedule');

(async () => {
  const entry = sitesList.find((s) => s.id === 'ulladulla');
  if (!entry) throw new Error('No "ulladulla" entry in tests/data/checkin-sites.json');

  if (process.env.MANUAL_RUN !== 'true') {
    const now = sydneyNow();
    const { checkinTarget } = computeTargets(now);
    const waitMs = checkinTarget - now;
    if (waitMs > 0 && waitMs < 20 * 60_000) {
      console.log(`Waiting ${(waitMs / 60000).toFixed(1)} min to land check-in at ${checkinTarget.toTimeString().slice(0, 8)} Sydney time...`);
      await new Promise((r) => setTimeout(r, waitMs));
    } else {
      console.log(`Target (${checkinTarget.toTimeString().slice(0, 8)}) is not in the near future from now (${now.toTimeString().slice(0, 8)}) — proceeding immediately.`);
    }
  } else {
    console.log('Manual run — skipping wait, checking in immediately.');
  }

  const group = { id: 'ulladulla-checkin', label: 'Ulladulla PO (check-in + out)', email: entry.email, password: entry.password, sites: [entry.site] };
  const results = await runGroup(group, { mode: 'both' });

  console.log('\n=== Ulladulla check-in + out result ===');
  for (const r of results) console.log(`  ${r.site}: ${r.status}`);

  const nowStr = new Date().toLocaleString('en-AU', { timeZone: 'Australia/Sydney' });
  postResultsToGitHubIssue(results, 'Ulladulla Check-in + out', nowStr);

  const BENIGN = ['done', 'already-done', 'checked-in', 'already-checked-in', 'checked-in-awaiting-checkout', 'no-active-shift', 'no-shift-today'];
  process.exit(results.some((r) => !BENIGN.includes(r.status)) ? 1 : 0);
})().catch((err) => {
  console.error('ERROR:', err.message);
  postResultsToGitHubIssue([{ site: '(crash)', status: `error: ${err.message}` }], 'Ulladulla Check-in + out', new Date().toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }));
  process.exit(1);
});
