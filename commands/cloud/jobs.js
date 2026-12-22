// Single source of truth for every Cloud Run Job invocation. run-job.js uses it to know
// what to run; deploy-scheduler.js creates a Cloud Scheduler job for each entry with a
// `cron`; planner.js enqueues a Cloud Task at the exact random target time for each
// `now-*` entry. Times are Australia/Sydney (Scheduler handles DST itself).
//
// Design: instead of starting each job early and sleeping inside the container (billed
// the whole time), a planner runs once each morning, computes today's deterministic
// targets from scripts/lib/<site>-schedule.js, and schedules one short job per action.
// Those jobs set MANUAL_RUN=true so the script acts immediately rather than sleeping.
const SITES = ['yass', 'cooma', 'cooma-sharp', 'ulladulla', 'macquarie', 'queenbeyan', 'kingston', 'fyshwick', 'belconnen', 'weston', 'greenway',
  'bega-po', 'merimbula', 'merimbula-shashika', 'griffith', 'narooma', 'mawson', 'phillip', 'mitchell', 'city-post', 'city-post-rajat', 'city-post-mohammed', 'dickson', 'batemans-bay', 'bowral', 'mittagong', 'moss-vale'];

// Keep in sync with ORDER in scripts/lib/batch-plan.js. jobs.js does not require that
// file so `node commands/cloud/deploy-scheduler.js` still works from the repo root.
const BATCH_SITES = ['kingston-gallagher', 'psd-woden', 'psd-queenbeyan', 'suncorp-phillip', 'ph-ainslie', 'ph-jerrabomberra',
  'qbe', 'psd-tuggeranong', 'psd-manuka', 'ph-kingston', 'westfield-woden-hcf'];

const jobs = {};
for (const site of SITES) {
  for (const action of ['checkin', 'checkout']) {
    jobs[`now-${site}-${action}`] = { script: `scripts/run-${site}-${action}.js`, env: { MANUAL_RUN: 'true' } };
  }
}

// Weekday evening batch sites: one short job per site, queued by the planner at a
// randomized time. The old 6:00pm Scheduler cron is gone so a site cannot fire twice.
for (const id of BATCH_SITES) {
  jobs[`batch-${id}`] = { script: 'scripts/run-batch-site.js', env: { SITE_ID: id } };
}

// Kept as a manual fallback (no cron). The planner queues each batch site separately.
jobs['daily-batch'] = { script: 'scripts/run-checkin-final.js', env: {} };
// Daily check-in only; the planner queues this at a randomized time around 10pm.
jobs['bega-medical'] = { script: 'scripts/run-bega-medical.js', env: {} };

// Jindabyne PO: check-in then immediate check-out, queued by the planner at a
// randomized late-night time (11:30-11:55pm). Kept out of the planner SITES list so
// it is not held for same-login spacing — Abhi asked (2026-11-30) that this run
// regardless of whether that login is still checked in or out at other sites.
jobs['jindabyne-nightly'] = { script: 'scripts/run-manual.js', env: { SITE_ID: 'jindabyne' } };
// BMD (Whitlam Site Shed): real shift is Tue/Wed/Fri 9am-2pm only, but this fires every
// day on purpose at a fixed midday time — see run-bmd-checkin.js for why.
// 2026-10-30: Abhi asked to limit it to Tue/Wed/Fri only (the real shift days).
// Leave these Scheduler entries unchanged; do not re-enable if they are paused.
jobs['bmd-checkin'] = { script: 'scripts/run-bmd-checkin.js', env: {}, cron: '0 12 * * 2,3,5' };
jobs['bmd-checkout'] = { script: 'scripts/run-bmd-checkout.js', env: {}, cron: '15 12 * * 2,3,5' };

// Morning planner (second run is a safety net — task names are deterministic so re-runs
// never duplicate anything, and targets already in the past are skipped).
// PLAN_NOTIFY=off: the queuing runs are silent unless something fails; the 7am job sends the day's plan.
jobs['planner'] = { script: 'cloud/planner.js', env: { PLAN_NOTIFY: 'off' }, cron: '5 0 * * *' };
jobs['planner-retry'] = { script: 'cloud/planner.js', env: { PLAN_NOTIFY: 'off' }, cron: '0 3 * * *' };
// 7:00am every day: send the day's check-in plan to Telegram (queues nothing).
jobs['plan-message'] = { script: 'cloud/planner.js', env: { PLAN_MODE: 'notify' }, cron: '0 7 * * *' };

// Manual-only test jobs (no schedule).
jobs['cloud-test'] = { script: 'scripts/run-cloud-test.js', env: {} };
jobs['cloud-test-bega'] = { script: 'scripts/run-cloud-test.js', env: { TEST_SITE: 'Bega-Medical' } };

module.exports = { jobs, SITES, BATCH_SITES };
