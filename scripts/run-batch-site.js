// One weekday-batch site, started by a Cloud Task at the planner's randomized time.
// Check-in-only sites stop after check-in; PSD sites check in and check out immediately
// in the same session. No waiting: the planner already chose the minute.
const sitesList = require('../tests/data/checkin-sites.json');
const { runGroup } = require('./lib/checkin-runner');
const { iconFor, postResultsToGitHubIssue } = require('./lib/notify');
const { CHECKIN_ONLY } = require('./lib/batch-plan');

const BENIGN = ['done', 'already-done', 'no-active-shift', 'no-shift-today', 'checked-in-awaiting-checkout', 'checked-in', 'already-checked-in'];

(async () => {
  const id = process.env.SITE_ID;
  const entry = sitesList.find((s) => s.id === id);
  if (!entry) throw new Error(`No "${id}" entry in tests/data/checkin-sites.json`);
  const checkinOnly = CHECKIN_ONLY.has(id);
  const group = { id: `batch-${id}`, label: entry.label, email: entry.email, password: entry.password, sites: [entry.site] };
  const results = await runGroup(group, { mode: checkinOnly ? 'checkin' : 'both' });
  for (const r of results) console.log(`  ${iconFor(r.status)} ${r.site}: ${r.status}`);
  const nowStr = new Date().toLocaleString('en-AU', { timeZone: 'Australia/Sydney' });
  postResultsToGitHubIssue(results, `Daily batch: ${entry.label}`, nowStr);
  process.exit(results.some((r) => !BENIGN.includes(r.status)) ? 1 : 0);
})().catch((err) => {
  console.error('ERROR:', err.message);
  postResultsToGitHubIssue([{ site: '(crash)', status: `error: ${err.message}` }], `Daily batch ${process.env.SITE_ID}`, new Date().toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }));
  process.exit(1);
});
