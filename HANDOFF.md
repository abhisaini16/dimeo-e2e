# Handoff: how this whole system works (read this first)

## ✅ DIMEO AUTOMATION RESUMED 2026-10-10 (owner's explicit instruction, after being paused since 2026-10-09)
All 5 Cloud Scheduler jobs + the `dimeo-actions` queue are running again. Image was rebuilt/redeployed first to pick up the
`49af76a` login-success-check fix. **Gotcha found during this resume, read before ever pausing/resuming this queue again:**
resuming a paused Cloud Tasks queue does NOT just re-enable it for new tasks — it immediately fires every task still sitting
in it from before the pause, including ones dated for a day that's now in the past. ~19 stale same-day tasks all fired in
one ~60s burst. Most were harmless no-ops (yesterday's shift already `Finished`), but running ~19 Playwright browsers at once
in the single `dimeo-checkin` container caused real timeouts (`locator.click: Timeout 30000ms exceeded` on the login button)
for several sites that never even reached a login attempt — Weston, Fyshwick, Dickson and Belconnen's checkout all failed this
way. None of them had actually touched the portal (failed before login), so they were safe to just retry individually, one at
a time, straight after — all came back clean (`done`/`checked-in`/correctly `no-shift-today`). **Lesson: before resuming a
paused queue, list its contents first (`gcloud tasks list --queue=dimeo-actions --location=australia-southeast1`) and purge
anything stale, rather than resuming into whatever backlog built up.**

For: any new Claude Code session (laptop chat or the Pi-Admin session on the Raspberry Pi) picking this project up cold.
Last updated: 2026-10-05. **Secrets are never in this repo** (public). Logins live in `tests/data/checkin-sites.json`
(gitignored; also Secret Manager `checkin-sites` on Google Cloud) and, for the Command51 bot, `~/command51-scan/accounts.json` on the Pi.

There are THREE separate systems. Don't confuse them.

## 1. Dimeo check-ins: Google Cloud (this repo)
Playwright scripts log in to the Dimeo cleaner portal (`portal.dimeo.com.au`) and check cleaners in/out at 19 dedicated sites plus a daily batch
(Canberra-GPO counts as one site but has two independent accounts/people checking in — see below).
- **Where it runs:** Google Cloud project `cbr-automation-510513`, region `australia-southeast1`. One Cloud Run Job `dimeo-checkin`
  (image `.../dimeo/checkin:latest`, built from the root `Dockerfile`; it copies `scripts/` and `commands/cloud/`).
- **Scheduling (Cloud Scheduler, Australia/Sydney, so no DST hacks):**
  - `dimeo-planner` 00:05 daily and `dimeo-planner-retry` 03:00: `commands/cloud/planner.js` computes today's random times and creates one
    Cloud Task per check-in/check-out in queue `dimeo-actions`; each task starts the job `now-<site>-<action>` 45s early. Silent unless it fails.
  - `dimeo-plan-message` **7:00am daily**: sends the day's plan to Telegram (12-hour clock, includes the weekday batch, Bega-Medical, and Jindabyne).
    Format (owner asked 2026-10-10): grouped by shared-login nickname, one `site: Xpm in -> Ypm out` line per site, sites
    within a group in chronological order — Shikha (Mitchell/Greenway/Phillip), Aashu (Macquarie/Kingston/Dickson), Aus
    (Griffith/Mawson/Weston), Abhi (Queenbeyan/Fyshwick), Tzangpo (Belconnen, solo), then a separate Canberra GPO section
    (Kinley/Rajat, independent accounts), then "Other sites" for everything else solo, then the daily batch / evening jobs
    (randomized times), then a trailing line naming any site with no shift that day. See the grouping logic in `planner.js`'s
    `NOTIFY_ONLY` branch (`GROUP_LABELS`/`GROUP_ORDER`/`CANBERRA_GPO`).
  - Weekday evening batch (Mon-Fri): the planner queues one Cloud Task per site (`batch-<id>`, `scripts/run-batch-site.js`)
    at a randomized time. Start is 5:54-6:14pm, gaps between sites are 5-11 min, same-login sites stay 27-34 min apart,
    PSD sites Mon/Wed/Fri only, PSD-Manuka not before 6:45pm plus a 0-12 min daily offset. Check-in-only sites stay
    check-in only; PSD sites check in and check out immediately. `run-checkin-final.js` remains a manual fallback with no cron.
  - Bega-Medical: every night, check-in only, planner-queued around 10:00-10:25pm (`lib/bega-medical-schedule.js`).
  - Jindabyne PO: every night, check-in then immediate check-out, planner-queued 11:30-11:55pm so it never crosses midnight
    (`lib/jindabyne-schedule.js`, job `jindabyne-nightly`). Still not in planner `SITES` and not held for same-login spacing.
  - After clash-spacing, the planner also keeps each site off the previous run day's clock-minute.
- **Per-site windows** are in `scripts/lib/<site>-schedule.js` (deterministic hash of the date). Check-in windows are 10-15 min wide on 5-minute marks.
  Mon-Fri only: yass (5:00-5:15pm), cooma (5:45-6:00pm), macquarie, bega-po, merimbula, griffith, narooma, mawson, phillip, mitchell, dickson (6:00-6:10pm).
  Weekday + Saturday: queenbeyan, kingston, fyshwick, belconnen (6:15-6:30pm, same window both day-types since 2026-10-08), weston, greenway.
  No Sunday shifts.
  **Canberra GPO has two people, two separate site IDs, same physical site:** `city-post` (Kinley, existing) and `city-post-rajat`
  (Rajat, added 2026-10-08, `rajatahuja57@gmail.com`). Kinley checks in 6:15-6:30pm, out ~2.5-2.75h later; **Rajat since 2026-11-17: in
  6:04:30-6:31:30pm, out 287-301 min later, pinned exact by `EXACT_SITES` in planner.js (see 2026-11-17 note below)** — different
  schedule-lib hash salts (`lib/city-post-schedule.js` / `lib/city-post-rajat-schedule.js`) keep their random times from landing on the
  same minute. They are NOT a shared login (two different accounts), so none of the `RANDOM_GAP_ACCOUNTS`/`sequenceAccountBlocks()`
  machinery applies — only the default 3-min `GLOBAL_GAP` keeps them from colliding, same as any two unrelated actions.
  Public holidays are NOT special-cased: the script runs and the portal answers "No active shift today".
- **Clash rules in the planner:** same login never within 10 min of itself (incl. batch/Bega slots); any two actions >= 3 min apart.
  **Five shared-login groups get a wider, randomised 25-37 min gap instead** (`RANDOM_GAP_ACCOUNTS`/`accountGap()` in `planner.js`, owner's
  request 2026-10-08, superseding an earlier flat 20-min version the same day): `sainishikha005@gmail.com` (Mitchell/Greenway/Phillip),
  `aashuahlawat2@gmail.com` (Kingston/Macquarie/Dickson), `aus362@gmail.com` (Weston/Mawson/Griffith), `abhiaus980@gmail.com`
  (Fyshwick/Queenbeyan), `tzangpo363@gmail.com` (Belconnen, currently solo). The 25-37 value is picked deterministically per
  (date, account, site, action) via a hash, same pattern as the per-site schedule libs, so it varies day to day and action to action
  without being literally random (re-running the planner the same day is still idempotent). Everyone else keeps the default 10 min.
  `resolve()` enforces the gap between every pair of same-account actions regardless of action type, which is a superset of "N min after
  a checkout before the next site's check-in." Planner clash-resolution spaces each group automatically on *future* days — verified with
  `--dry` and a real `dimeo-planner` trigger each time this changed.

  **A plain pairwise gap is NOT enough — whole sessions must not overlap either (fixed 2026-10-08).** Owner caught a real case: Greenway
  (Shikha login) was checked in 7:48-8:51pm, but Phillip (same login) checked in at 8:20pm — 32 min after Greenway's *checkin*, which
  satisfied the pairwise gap, but Phillip's session started while Greenway's was still open. `sequenceAccountBlocks()` now orders each
  `RANDOM_GAP_ACCOUNTS` login's sites by original checkin time and pushes each one's whole checkin->checkout session forward (as a
  unit, preserving its own duration) until it starts at or after the previous site's checkout + the 25-37 min gap. Runs before the
  generic `resolve()` pass, which still handles cross-account/global spacing on top. Verified with `--dry` for a weekday and Saturday:
  every site's session now starts strictly after the previous same-login site's session ends.

  **Gotcha: fixing TODAY's queue after a login or gap-rule change is genuinely hard — don't do it ad hoc.** Changing a login or the gap
  rule mid-day does NOT fix tasks already queued by the morning's planner run; those are frozen at creation. The safe procedure, learned
  the hard way on 2026-10-08:
  1. Deploy the code/credential change first (rebuild+redeploy if `planner.js` changed; just a new Secret Manager version if only
     `checkin-sites.json` changed).
  2. Compute the exact CORRECT plan for today: patch the `if (DRY) { lines.push(...) }` line in a scratch copy of `planner.js` to print
     `${e.site}-${e.action}-${e.dateKey...}-${hhmm(e.time)}` (the literal task name), then run `node cloud/planner.js --dry --date=<today>`
     from a directory laid out like the container (`scripts/`, `cloud/`, `tests/` as siblings — a plain `cd commands/cloud && node planner.js`
     breaks its relative requires).
  3. List the real queue (`gcloud tasks list --queue=dimeo-actions --location=australia-southeast1`) and diff the two **exact name** lists
     (`comm -23`/`comm -13` on sorted files) — don't eyeball it or compare by clock time, the margin for a transcription slip is too high
     once more than 2-3 sites are affected.
  4. Delete every real task that ISN'T in the expected list (stale/duplicate). Leave everything that already matches exactly alone.
  5. Re-trigger `gcloud scheduler jobs run dimeo-planner --location=australia-southeast1` once, then re-list and diff again — a single
     retrigger can still cascade a shift onto an untouched site (see below), so always re-verify, don't assume one pass is enough.
  **Why ad hoc fixes fail:** `resolve()` recomputes the WHOLE day from scratch every run, so widening one gap can shift a DIFFERENT site's
  placement too (even one you didn't touch) via the chained push-forward logic — and since that other site's old task was never deleted,
  you get a stale duplicate you didn't expect. This compounded across several re-triggers on 2026-10-08 into ~15 stray duplicate tasks
  across unrelated sites (yass, cooma, city-post, queenbeyan, griffith) that only a full name-exact diff caught.
  **Gotcha: a "✅ already exists" (409) from `enqueue()` can actually mean "rejected — name reuse blocked", not "correctly scheduled".**
  Cloud Tasks won't reuse a task name for ~1h after it was deleted, and that rejection ALSO surfaces as HTTP 409 — indistinguishable in
  the code from a real duplicate. If a fresh computation happens to reuse a name you deleted earlier the same session (plausible: the
  randomised gap can land back on a value you'd already tried), the planner logs `☑️` (looks fine) but **nothing is actually scheduled**.
  Caught this 2026-10-08 only via the exact-name diff above (two tasks silently missing from the real queue despite a clean-looking
  planner run; then FIVE more on a second round of the same fix-cycle a bit later the same day, as yet more recomputed names landed back
  on ones deleted earlier). **This will keep happening within any ~1h window where you repeatedly delete+recompute the same site's
  tasks** — budget for a second verification pass, not just one. Fix: create that one task manually with a different name, same payload:
  `gcloud tasks create-http-task <site>-<action>-<dateKey>-<hhmm>-b --queue=dimeo-actions --location=australia-southeast1 --url="https://run.googleapis.com/v2/projects/cbr-automation-510513/locations/australia-southeast1/jobs/dimeo-checkin:run" --method=POST --header="Content-Type: application/json" --body-content='{"overrides":{"containerOverrides":[{"args":["now-<site>-<action>"]}]}}' --oauth-service-account-email=dimeo-scheduler@cbr-automation-510513.iam.gserviceaccount.com --schedule-time=<ISO time, resolved time minus 45s>`
  (if `-b` is ALSO blocked because it too was tried earlier, use `-b2`, etc.). After creating manually, re-run the exact-name diff
  (ignoring any `-b`/`-b2` suffix) to confirm every expected site+action+time actually exists under some name.
- **Telegram:** bot `@Dimeo_checkin_CBR_bot` (token in Secret Manager `telegram-bot-token`, chat id `telegram-chat-id`). Results via `scripts/lib/notify.js`.
  Menu bot (tap a site to check in+out now) = Cloud Function `dimeo-telegram-bot` (`commands/cloud/telegram-bot/`).
- **Budget:** Cloud Billing budget A$20 -> alerts at A$5/10/15/20 to Telegram (function `dimeo-budget-guard`). The A$12 hard cap exists but is OFF
  (`CAP_ENABLED=false`); turning it on needs a billing-admin grant for its service account.
- **GitHub Actions** workflows are manual-only (cron removed). GitHub's scheduler was unreliable.

### Gotchas that already bit us (don't repeat)
- **Dimeo's post-login redirect changed from `/mobile/` to `/mobile/shifts/`** (found 2026-10-10, laptop session,
  via `qbe.command` reporting `LOGIN FAILED` despite Playwright actually landing on a real authenticated "My Cleans"
  page with real shift data — confirmed via a manual debug script before touching the real check, not detection/a
  block, just a URL change). `checkin-runner.js`'s login-success check only matched the exact old path
  (`/\/mobile\/?$/`), so every successful login was being misreported as a failure - this is the ONE shared check
  every site/command file/Cloud Run job goes through, so it broke everything equally. Fixed to `/\/mobile(\/|$)/`
  (accepts `/mobile` itself or any sub-path under it). Verified against both URL shapes plus the real `/login/`
  failure case, then re-ran `qbe.command` live and confirmed a real check-in succeeded end to end.
- **`abhiaus980@gmail.com`'s real Dimeo password is `Abhi@0010`, NOT `Abhisaini@0010`.** When this email was assigned to Fyshwick+Queenbeyan
  on 2026-10-08, the owner pasted the wrong password (mixing it up with the other new accounts, which genuinely do use `Abhisaini@0010`).
  Both sites' check-ins silently failed for hours (`LOGIN FAILED ... /login/password/` — the portal rejects the password and bounces back
  to the same page, no exception thrown) until caught via a login retest and fixed. If a login-group fails consistently right after being
  set up, retest with a plain `gcloud run jobs execute ... --args="now-<site>-<action>" --wait` for a second site on the same login before
  assuming it's a one-off glitch — a `LOGIN FAILED` on two different sites under one login means the password itself is wrong, not the site.
- **Never pass JSON as an argument through PowerShell to gcloud** (it strips the double quotes -> HTTP 400). Use `--message-body-from-file`
  (done in `commands/cloud/deploy-scheduler.js`). This silently broke the planner for a night.
- Cloud Tasks task names can't be reused for ~1h after deletion: names include the HHMM (`site-action-date-HHMM`).
- Daylight-saving days: use wall-clock `new Date(y,m,d,h,m,s)` arithmetic, not ms offsets from midnight.
- `pkill -f`/`pgrep -f` patterns that match the ssh command's own text kill the session. Use `[c]laude` style patterns or PIDs.
- Deploy: `gcloud builds submit --tag <image> --region australia-southeast1 .` then `gcloud run jobs update dimeo-checkin --image=<image> --region=...`,
  then `node commands/cloud/deploy-scheduler.js` (creates/updates/prunes Scheduler jobs). On Windows call `gcloud.cmd`.
- **`tests/data/sites.json` edits need a rebuild+redeploy, not just a git push.** It's `COPY`'d into the Docker image at build time
  (Dockerfile), unlike `tests/data/checkin-sites.json` which is pulled from Secret Manager `checkin-sites` fresh at container
  start (that one *does* update live just by pushing a new secret version — the job mounts `latest`). Bit us 2026-10-05/06:
  fixed Griffith-PO's wrong address in git, but the running job kept failing on the stale baked-in address until the image
  was rebuilt. Also: a site's shift-list status label (e.g. "Checked in") is not reliable live state — trust the script's
  actual check-in/check-out result, not the card label.
- Verify a change by triggering the real path: `gcloud scheduler jobs run dimeo-planner --location=australia-southeast1`, then list the tasks.
- **There's a separate on-demand tap-to-check-in Telegram bot** (`commands/cloud/telegram-bot/`, Cloud Function
  `dimeo-telegram-bot`, its own webhook/secret, service account `dimeo-bot`) — distinct from the scheduled automation
  above. Shows every site as a numbered/tappable list from its own `sites.json` (id+label only; real login still comes
  from `checkin-sites.json` via `manual-<site-id>` jobs) and triggers an immediate check-in+out through the same
  `dimeo-checkin` Job. **This list does NOT update itself when sites are added/moved/split in `checkin-sites.json`** —
  found stale 2026-10-10 (missing Dickson and Rajat's `city-post-rajat`, added earlier that same day). After any site
  addition/rename, also update `commands/cloud/telegram-bot/sites.json` and redeploy:
  `gcloud functions deploy dimeo-telegram-bot --gen2 --region=australia-southeast1 --runtime=nodejs22 --source=commands/cloud/telegram-bot --entry-point=telegramBot --trigger-http --allow-unauthenticated --service-account=dimeo-bot@cbr-automation-510513.iam.gserviceaccount.com --set-env-vars=GCP_PROJECT=cbr-automation-510513,GCP_REGION=australia-southeast1 --set-secrets=TELEGRAM_BOT_TOKEN=telegram-bot-token:latest,TELEGRAM_CHAT_ID=telegram-chat-id:latest,WEBHOOK_SECRET=telegram-webhook-secret:latest --memory=256Mi --max-instances=2`
  (the webhook URL is stable across redeploys, no need to re-run `setWebhook`). See `deploy.ps1` in that folder for the
  full one-time setup (also creates the webhook secret + service account if missing).

## 2. Command51 QR scans: Google Cloud Run (moved off the Pi 2026-10-10)
**No longer runs on the Pi at all** — migrated to its own repo, `abhisaini16/command51-cloud` (private; site names/job
structure are business-sensitive, unlike this public repo). Same project (`cbr-automation-510513`) and same
Job+Scheduler+Tasks+webhook pattern as Dimeo above. Telegram bot `@Command51_checkin_CBR_bot` (anyone with the link can
use it; tap a site button -> scan recorded) now runs as a **webhook** Cloud Run Service (`command51-bot`), not the Pi's
old long-polling `bot.js` — the Pi had no public address so polling was the only option there; Cloud Run has one, so
webhook is strictly better (no always-on container). The on-screen popup confirmation (`pi-popup/popup.js`) does NOT
carry over — no display in the cloud — scans still get logged and reported to Telegram, just without the local window.
13 sites, 6 auto-scheduled (El Jannah daily 11:01-11:58pm, Next Generation daily 9:00-9:15pm, Lilly Pilly + Monash
Mon-Fri 6:15-7:00pm, Rashays Fri/Sat/Sun 9:00pm-11:58pm, Linen Services Wednesday 5-7pm), rest manual tap-only. Full
architecture, gotchas (Playwright/image version pinning, the `run.invoker` vs `run.developer` vs
`iam.serviceAccountUser` IAM traps, the webhook shared-secret, the Pi's broken IPv6 route to Telegram) are in that
repo's own `README.md` — read it there, don't re-derive from memory. The Pi's old `~/command51-scan/` code is left in
place for reference only; its systemd service (`command51-bot`) is stopped+disabled and must NOT be restarted (Telegram
delivers to only one of polling/webhook at a time, so it would silently receive nothing anyway).

## 3. The Raspberry Pi 5 itself
Hostname `cbr-pi`, user `cbr-pi`, Debian 13, Sydney time, microSD, Wi-Fi. Passwordless sudo is ON (owner's choice).
- **Remote access:** `ssh pi` from the owner's laptop works from any network (Tailscale; Tailscale IP is in `~/.ssh/config`). Screen: Raspberry Pi Connect
  (connect.raspberrypi.com -> cbr-pi -> Screen sharing / Remote shell). A forced virtual display (`video=HDMI-A-2:1920x1080@60D` in `/boot/firmware/cmdline.txt`) keeps the desktop alive with no monitor.
- **Pi-Admin:** an always-on Claude Code session (systemd user service `claude-pi-admin`, tmux socket `claude`, folder `~/pi-admin`, full authority, no prompts,
  continues the last conversation on restart). Visible in the Claude mobile app as "Pi-Admin". Notes it must keep: `~/pi-admin/context/{STATE.md,LOG.md,history/}`.
- **Pi-Admin link after a reboot:** a resumed session (`--continue`) can lose its Remote Control link ("Remote Control disconnected"). `~/bin/claude-rc-watch.sh`
  (started by the service) opens the live `/remote-control` menu ~25s after start and re-enables it, then sends the link to Telegram. Don't judge state from
  tmux scrollback: a resumed chat replays old lines (including old "remote-control is active"). The live menu is the only trustworthy signal.
- **Google Cloud access from the Pi (so Pi-Admin can maintain the Dimeo cloud side too):** `gcloud` is installed and signed in as the service account
  `pi-admin-deployer@cbr-automation-510513.iam.gserviceaccount.com` (key file `~/.config/gcloud-keys/pi-admin-deployer.json`, chmod 600). On the owner's explicit
  instruction (2026-10-05) it holds **roles/owner on the project** plus Secret Manager admin, on top of Cloud Build / Run / Scheduler / Tasks / Artifact Registry roles.
  That means it can change IAM, read and write every secret, delete resources and unlink billing: treat it with care, back up before destructive changes, and ask the owner
  before anything that spends money, touches billing, or changes who has access. Revoke by deleting the key or the account in Google Cloud IAM.
  `~/dimeo-e2e/tests/data/checkin-sites.json` on the Pi is the pulled credentials file (gitignored, chmod 600; refresh from Secret Manager `checkin-sites`).
  gcloud is slow on the Pi (several seconds per call): run long sequences in the background writing to a file, since SSH can drop mid-command.
- **Pi notifications** use a separate bot `@piadmin_cbr_bot` (online-after-boot message, Pi-Admin link, problem/resolved alerts every 5 min via `pi-health.timer`).
- **2026-10-10: the Pi overheated and the owner had to shut it down manually — no alert fired first.** `pi-health.sh` only alerted at
  a hard 80°C, with no earlier warning tier, and (worse) had NO record that survives a reboot: `~/.pi-health.state` just gets
  overwritten each run, and journald here defaults to volatile storage (wiped on every boot) — so by the time the Pi was back up,
  there was zero forensic evidence of what actually happened leading up to the shutdown. Fixed both gaps: added a 70°C "getting
  warm" early-warning tier (alongside the existing 80°C hard alert) in `pi-health.sh`, added an always-append log
  `~/.pi-temp.log` (timestamp + temp + throttle flags, every 5 min, capped at 20k lines) that survives a reboot, and switched
  journald to `Storage=persistent` in `/etc/systemd/journald.conf` so `journalctl -b -1` works after a reboot too. **If this
  happens again, check `~/.pi-temp.log` and `journalctl -b -1` first** instead of concluding there's no evidence.
  Note: the no-battery-clock quirk (see above) also means journald's OWN timestamps for a boot are wrong until NTP catches up —
  `dmesg -T` (not `journalctl -k -b`) gives the corrected/true time for early boot messages.
- The Dimeo repo is also cloned at `~/dimeo-e2e` (`git pull` to get the latest of this file).
- **GitHub access from the Pi:** deploy key `~/.ssh/github_dimeo` (read-write, this repo only; GitHub shows it as "Pi-Admin (cbr-pi)"), remote is SSH.
  Pi-Admin and the laptop session share this repo as their memory (rules in `CLAUDE.md`). The laptop has `gh` logged in as the repo owner (revoke at github.com/settings/applications).

## Owner preferences
- Telegram times in the normal 12-hour clock. Pi screen = Raspberry Pi Connect, always. Command51 bot is for its own operations only; Pi things use the Pi-Admin bot.
- Jindabyne was out of scope until 2026-11-30; it now runs nightly in a 11:30-11:55pm Sydney window (see scheduling above). Change the weak passwords is an OPEN item (they were shared in chat); A$12 hard cap is still off.
- **BMD (Whitlam Site Shed) added 2026-10-18**, no longer out of scope: owner gave the real address/coords (Coppins Crossing
  Road, Whitlam ACT; -35.281466/149.043711, replacing the old no-street-address placeholder) and asked for a daily sign-in/out
  attempt using the abhiaus980 login (same as Fyshwick/Queenbeyan) — NOT the old Ugyenzeppa55 login checkin-sites.json had on
  file, which was replaced. The real shift (confirmed live) is only Tue/Wed/Fri 9am-2pm, but per the owner's own instruction this
  runs EVERY day at a fixed 12:00pm check-in / 12:15pm check-out (two dedicated Scheduler jobs, `dimeo-bmd-checkin`/`-checkout`,
  cron `0 12 * * 2,3,5`/`15 12 * * 2,3,5` (Tue/Wed/Fri only since 2026-10-30) — not the randomized planner, since the times are fixed, not clash-managed) — on a day with
  no real shift it just reports "no-shift-today" (the owner explicitly wants this, not an error). Verified end-to-end live
  (both legs correctly found Tuesday's shift as nearest and reported no-shift-today, logged in fine, posted to Telegram).
  First real occurrence: Tue 2026-10-20.
  **UPDATE 2026-11-11 (checked end to end, nothing broken in the automation):** the live `checkin-sites` secret's `bmd`
  entry has used **Ugyen Zeppa's login (ugyenzeppa55@), not abhiaus980**, since secret v11 (2026-10-30 ~9am Sydney);
  the "abhiaus980" note above is stale. Ugyen is assigned + registered at Whitlam (site 15678, schedule 2586), so this
  works. DIMEO shift history 20 Oct - 11 Nov: every shift (20/21/23/27/28/30 Oct, 3/6/10/11 Nov) has a real
  self-logged check-in ~12:00:30-12:01 and check-out ~12:15:30 by the automation's login, EXCEPT Wed 4 Nov, where a
  manual "Connectivity Issue" attendance (09:00-14:00, logged by the CBR office account) was entered *before* 12pm,
  so the 12:00 run saw the shift as Finished and correctly did nothing (`already-done`). On 10/11 Nov the same kind
  of early manual entry was added on top of the automation's real one. Root cause of "BMD needing manual attendance"
  = a separate 9:15am attendance-clearing routine (outside this repo) treating the still-open 9am-2pm shift as
  pending and clearing it before the 12:00 run; that routine now skips same-day shifts. **Rule: never manually
  attend a Whitlam shift before ~12:20pm on its own day; the automation needs it untouched until then.**
  Scheduler jobs `dimeo-bmd-checkin`/`-checkout` ENABLED, firing on time (Cloud Run executions all exit 0).
- **Westfield Woden - HCF (Phillip Branch) added 2026-10-18, code-only — NOT live yet.** Owner's own
  yongzindorji@gmail.com login (solo, not shared with anything else). Real shift confirmed live: Mon-Fri 6pm-6am,
  matcher `{ all: ['HCF'] }` in `site-matchers.js` (card reads "Phillip Branch / HCF"). Added to the actual "daily
  batch" (`scripts/run-checkin-final.js`'s `SELECTED_IDS`, right after suncorp-phillip) and to planner.js's
  `reservedBlocks()` order so it shows correctly in the 7am Telegram plan — confirmed via a local `--dry` run
  (shows "about 6:18 pm HCF-Phillip check-in + check-out (daily batch)" for a Tuesday). Address/coords geocoded
  (Westfield Woden, Furzer St, Phillip ACT 2606; -35.3463146/149.0857874). **Blocker: the live Dimeo portal shows
  every shift card stuck on "Pending Site Registration" — no working check-in link at all yet.** Owner is sorting
  registration out on Dimeo's side; this will start actually running once that clears, with zero further code
  changes needed. Don't be surprised by "no-checkin-control"/similar benign-looking failures in the batch log
  until then — that's expected, not a bug.
  **UPDATE 2026-10-28: this is actually failing at LOGIN, not just blocked by registration** — real log signature
  `LOGIN FAILED ... /login/password/` every weekday since it was added (Oct 19 onward), the exact same bounce-back
  signature as the known abhiaus980 wrong-password incident (see gotchas below). The password on file
  (`Abhisaini@0010`, a generic one reused across several other accounts) is very likely wrong for yongzindorji's
  real account — needs the owner to confirm/provide the real password before this can go further; registration
  status can't even be reached right now.
- **`run-checkin-final.js`'s daily batch has been exiting 1 (false "FAILED" Telegram alert) on EVERY run since at
  least 2026-10-05, even on fully successful days** — found 2026-10-28 while checking something unrelated. Root
  cause: its own `BENIGN` list didn't include `checked-in`/`already-checked-in`, the exact statuses its three
  checkin-only sites (Kingston-Gallagher/QBE/Suncorp-Phillip) report on a normal success. Confirmed by re-reading
  Oct 16's log: all 7 sites reported ✅ success, job still exited 1. **Fixed** (added both statuses to BENIGN),
  rebuilt+redeployed. The daily-batch's ⚠️ Telegram alerts up to now were not a reliable signal of a real problem —
  don't trust historical "FAILED" messages from before 2026-10-28 without rechecking the actual per-site results.

- **2026-10-30: Westfield Woden - HCF moved off yongzindorji@ (not a DIMEO cleaner; login failed every night) onto
  Kinga Wangchuk's login `wangchukkinga005@gmail.com`** (Secret Manager `checkin-sites` v10; password copied from her
  psd-manuka entry). Kinga is registered at Phillip Branch. Since PSD-Manuka uses the same login, HCF now runs LAST
  in the daily batch as its own separate session, starting 10 min after PSD-Manuka's session ends
  (`SEPARATE_SESSION`/`SAME_ACCOUNT_GAP_MS` in `run-checkin-final.js`); planner `reservedBlocks()` order updated to match.
  On Mon/Tue/Thu (no PSD) HCF just follows Suncorp-Phillip after the usual 5 min. Note: PSD-Manuka's login is
  Kinga's, not Griffith's (aus362@) — the older "shares a login with Griffith" notes are stale; and
  `NOT_BEFORE_MIN` is set but never enforced by `runGroup()`.

- **2026-11-17 (Abhi, owner message pt142u): three login/timing changes.**
  1. **Canberra GPO, Rajat (`city-post-rajat`)**: `lib/city-post-rajat-schedule.js` now checks in at 6:04pm + 30s +
     hash%(27 min) (= 6:04:30-6:31:30pm; the 30s margins absorb the 45s task lead / ~30-40s container start so the real
     click stays inside 6:04-6:32pm), same weekday and Saturday (DIMEO GPO window: Mon-Fri 4pm->9am, Sat 12:30pm->9am, so
     6:04pm is inside both). Stay = 287 + hash%15 = **287-301 whole minutes**; latest check-out 11:33pm, so never after
     midnight. New `EXACT_SITES` set in `planner.js`'s `resolve()`: these sites keep their schedule-lib times exactly and
     are never pushed by the 3-min GLOBAL_GAP (safe: Rajat's login is used nowhere else); other sites still space around
     them. Kinley (`city-post`) left as-is: his runs log in fine but find no Canberra GPO shift on his account
     (`no-shift-found`, his GPO registration isn't approved), so only Rajat actually attends. Image `dimeo-checkin:3ea7861`.
  2. **Merimbula PO: REVERTED to Dhanesh (`Dhanesh.7n@`) the same day — secret v19 (= v17 content; v18 had briefly
     put Shashika on it).** Abhi's decision: request Shashika's Merimbula site registration first and keep Dhanesh until
     it's approved. Requested 2026-11-17 via `dimeo sites assign 13161 --cleaner 4545 --submit` -> **RQ40820, Pending
     Review** (rule checks passed). **TODO: once RQ40820 is Approved (`dimeo --json cleaners show 4545 --tab sites`),
     switch Merimbula to Shashika (`shashikaprasani97@`): copy the latest secret, copy email+password from the `bega-po`
     entry into the `merimbula` entry, add a new `checkin-sites` version (no rebuild).** Expect then: one login across
     Bega PO and Merimbula, so `sequenceAccountBlocks()` runs the two sessions back to back with the 27-34 min gap
     (which site goes first varies by day; Bega PO's time moves accordingly) — re-plan that day's queue per the procedure.
  3. **Cooma PO** is still on **`abhiaus980@`** (changed from Francis to Abhi in v17, 2026-11-05 — NOT to Minh, despite
     notes elsewhere). To switch to **Minh Bui (`minhbuitom05@gmail.com`, DIMEO 2638, approved at Cooma Vale St and Sharp
     St)**: copy the latest secret, set the `cooma` entry's `email` and `password`, add a new `checkin-sites` version. No
     rebuild needed (mounted `latest`). Sharp St has no separate entry; the `Cooma-PO` matcher (`COOMA`) covers whichever
     Cooma shift the login has (Sharp St currently has no schedule). Not done yet: password not provided.
  Today's queue fixed per the procedure above (6 stale tasks deleted, planner re-run, exact-name diff clean); after the
  Merimbula revert, the 3 restored tasks (Bega PO in/out, Batemans Bay in) had names deleted <1h earlier, so they were
  created by hand with a `-b` suffix (same payload/time) instead of re-running the planner. **New gotcha:
  re-running `dimeo-planner` after 03:00 re-creates the after-midnight Fyshwick checkout that the box's daily
  `/workspace/dimeo-midnight-audit/requeue.sh` had replaced with a `midnight-fix-*` task — delete the re-created
  `fyshwick-checkout-<date>-01xx` (or re-run requeue.sh) after any manual planner re-run.**

## Open items
- Watch the first full day of real runs (first real scheduled check-in: 2026-10-05 ~5:01pm). No automatic retry exists for Dimeo check-ins yet.
- Back up the Pi-only code (`~/command51-scan`, `~/pi-popup`) to a private repo; nothing of it is in git.
- Disable Tailscale key expiry for the Pi (admin console), turn on 2-step verification on Tailscale/Claude/Raspberry Pi accounts.

## 2026-11-18 (Abhi, owner message pt62u): GPO timing, Mohammed at GPO, Merimbula on Shashika's login
Image `dimeo-checkin:3d4b853`, secret `checkin-sites` **v21**, Telegram bot redeployed (two new tappable entries).
1. **Rajat (`city-post-rajat`)**: check-in window unchanged (6:04:30-6:31:30pm, pinned by `EXACT_SITES`); stay now a
   random **140-162 min** (was 287-301). Latest check-out ~9:14pm.
2. **Mohammed Ibrahim (`city-post-mohammed`, `362aus@gmail.com`, DIMEO cleaner 4610)**: new Canberra-GPO entry
   (`lib/city-post-mohammed-schedule.js`): check-in = Rajat's target + random 4-9 min, stay 140-162 min, weekday +
   Saturday. Password = the shared one (same as Rajat's entry). **Won't work until DAS adds him to the GPO cleaning
   schedule timeslots** (schedules 1864 Mon-Fri and 1799 Sat; currently 4592 Rajat, 2772, 2599 Kinley, 1663 Abhi). His
   GPO site registration is already Approved (RQ40811), but his My Cleans only has Batemans Bay; GPO appears only under
   Available to Cover, which the runner never reads/clicks, so runs report `no-shift-found` (exit 1) until then.
   Batemans Bay on his account is not automated (the `batemans-bay` entry uses Janith's login) — left alone.
3. **Merimbula on Shashika's login (`merimbula-shashika`, same login as `bega-po`)**: check-in = Bega PO check-out
   target + 27-34 min (planner's same-login sequencing also enforces it), stay 90-105 min (same as Bega PO), Mon-Fri.
   ("Salika" in Abhi's message = Shashika; no DIMEO cleaner named Salika exists.) **Won't work until RQ40820
   (Merimbula registration, Pending Review) is approved AND she is added to Merimbula schedule 2525's timeslots**
   (currently 1663 Abhi, 4278 Dhanesh, 2527 Ramesh). The Dhanesh `merimbula` entry (5:25-5:35pm) is kept so Merimbula is
   still covered meanwhile. **Once Shashika's runs succeed, remove the Dhanesh `merimbula` entry from SITES/secret**
   (otherwise two people check in at Merimbula each night).
Today's queue: deleted `city-post-rajat-checkout-...-2259` and `fyshwick-checkin-...-2124` (1-min cascade), re-ran
`dimeo-planner`, deleted the re-created `phillip-checkout-2026-11-18-0000` (midnight-fix task covers it). Exact-name
diff vs `--dry` clean.

### 2026-11-18 11:38am update (Abhi): Canberra GPO spec — image `dimeo-checkin:0d3677e`
- Two cleaners daily, **Mon-Sat**: Rajat first (`city-post-rajat`), then Mohammed (`city-post-mohammed`).
- Rajat check-in: **Mon-Fri 6:02-6:37pm, Sat 2:48-3:48pm** (30s inner margins). Mohammed = Rajat + 4-9 min.
- Each stays a random **139-162 min**, drawn independently; Mohammed's is re-drawn (new salt) if it equals Rajat's.
  Checked over 2 years of dates: never equal, always in spec.
- Tonight only the two GPO check-in tasks changed: replaced `city-post-rajat-checkin-...-1806` -> `-1811` (6:11pm) and
  `city-post-mohammed-checkin-...-1813` -> `-1818` (6:18pm) by hand (`gcloud tasks create-http-task`, same payload/45s lead).
  Check-out task names (2048 / 2054) came out unchanged, so they were left; no other site's task was touched (the
  planner would cascade a few unrelated sites by 2-3 min tonight; deliberately not re-run). Tomorrow's 12:05am planner
  plans everything fresh.
- **Merimbula: Abhi wants it moved fully to Shashika once Daniel (area manager) approves her request** (RQ40820 +
  adding her to schedule 2525). Then delete the Dhanesh `merimbula` entry (SITES, MON_FRI_ONLY, secret, telegram list)
  and keep `merimbula-shashika`. Until then Dhanesh's entry stays.

### 2026-11-19 ~12:08am (Abhi): stop scheduling old `city-post` (Kinley) — image `dimeo-checkin:60a5a23`
- GPO plan is Rajat then Mohammed only. The old `city-post` entry (Kinley's login) was still being planned
  and failed every night with `no-shift-found`.
- Planner now skips it via `DISABLED_SITES` in `planner.js` (`PLAN_SITES` is `SITES` minus that set).
  Scripts, `jobs.js` `now-city-post-*` entries, and the secret entry are unchanged (reversible).
- Image `australia-southeast1-docker.pkg.dev/cbr-automation-510513/dimeo/dimeo-checkin:60a5a23`
  (Cloud Build `ed3420bc-aa7a-48d9-8c81-496f30a77852`) deployed to Cloud Run job `dimeo-checkin`.
  There is no separate planner Cloud Run job: `dimeo-planner` / `dimeo-planner-retry` trigger the same
  job with args `planner`, so the 3am retry will also skip `city-post`.
- 12:05am planner had already queued tonight's tasks (old image). Deleted only
  `city-post-checkin-2026-11-19-1823` and `city-post-checkout-2026-11-19-2103`. Did **not** re-run
  the live planner. Tonight (Thu 19 Nov, Sydney):
  - Rajat (`city-post-rajat`): 6:31pm in → 8:51pm out
  - Mohammed (`city-post-mohammed`): 6:40pm in → 9:19pm out
  - Merimbula Dhanesh (`merimbula`): 5:38pm in → 7:08pm out
  - Merimbula Shashika (`merimbula-shashika`): 7:44pm in → 9:14pm out
- Side effect left in place (because the planner was not re-run): Weston's check-in tonight is 9:06pm,
  3 min later than a fresh plan without `city-post` (the old checkout had been a 3-min GLOBAL_GAP bump).
  Tomorrow's 12:05am planner will plan without `city-post`.

### 2026-11-19 ~9:45pm (Abhi): Merimbula moved fully to Shashika; chained timing for Merimbula/Mohammed
- Daniel approved RQ40820; DAS Manager rostered Shashika (4545) on Merimbula schedule 2525 and Mohammed (4610)
  on GPO schedules 1864/1799. Verified read-only (login + list My Cleans cards only, no shift opened): both
  logins work; Shashika has Merimbula cards Thu 19 Nov onward (Mon-Fri), Mohammed has Canberra GPO cards
  Thu 19 Nov onward (incl. Sat 21 Nov 12:30pm window).
- Dhanesh's `merimbula` entry is no longer planned: added to `DISABLED_SITES` in `planner.js` (scripts,
  `jobs.js`, secret entry and Telegram button kept, reversible). Secret `checkin-sites` unchanged (still v21).
- New `CHAINED` rule in `resolve()`: Merimbula (Shashika) check-in stays 27-34 min after her FINAL Bega PO
  check-out and stays 90-105 min; Mohammed stays 4-9 min after Rajat and 139-162 min. Before this, the
  3-min GLOBAL_GAP clash-spacing could push them out of range (e.g. Bega->Merimbula 35-36 min on 23 Nov /
  1 Dec, Rajat->Mohammed 12 min on 27 Nov). Dry-run check of 101 days (20 Nov 2026 - 28 Feb 2027): 0 violations.
- No Dhanesh Merimbula tasks were pending in `dimeo-actions` (tonight's had already run); nothing deleted.
  Tonight's failed Shashika/Mohammed runs were NOT re-run.
- Image `dimeo-checkin:7bbb7ee` (Cloud Build `600a9a25-2a74-4b8b-9b86-e20e67881e8a`) deployed to job `dimeo-checkin`; the 12:05am planner on Fri 20 Nov is the first to use it.

### 2026-11-30 ~8:25pm (Abhi, pt207u): DIMEO-confirmed work-email logins — secret `checkin-sites` v22
DIMEO confirmed (info@ thread "Email change request – 10 CBR Facilities cleaners", 30 Nov 2:55pm) the Dimeo (DAS)
login change for 8 cleaners; tonight's runs for the ones in this automation failed at login. Each new login was
verified once (fresh session, lands on /mobile/shifts/) before the change. Password = the shared cleaner password.
- `yass`: Anshika -> `anshika@mailbx.au`
- `kingston-gallagher`, `qbe`: Rinzin Wangmo -> `rinzin.wangmo@mailbx.au`
- `psd-woden`, `psd-tuggeranong`: Chencho Pelzom -> `chencho.pelzom@mailbx.au`
- `psd-queenbeyan`: Dorji Tandin -> `dorji.tandin@mailbx.au`
No rebuild (job mounts `latest`). Today's failed runs re-queued by hand as `emailfix-*` Cloud Tasks (same payload,
`manual-<site>` / `now-yass-*`), spaced >=3 min from other tasks and ~30+ min between same-login sites.
NOT changed (DIMEO hasn't confirmed yet): Kinga (`westfield-woden-hcf`, `psd-manuka`), Ugyen Zeppa (`bmd`, `ph-*`),
Kinley, Rajat, Shikha, Shashika, Minh, Bimal, Dhanesh, Abrar (Aashu login). Birendra/Ugyen Choden: reverting to Gmail.
When DIMEO confirms more, copy latest secret, set `email`+`password` for that person's entries, add a version.

### 2026-11-30 ~8:55pm (Abhi, pt220u): Jindabyne nightly on Abhi's login — secret `checkin-sites` v23
Holly Adam (offboarded) was still the `jindabyne` login in the secret. Abhi asked to automate Jindabyne Post Office
(JINDABYNE-6, 6 GIPPSLAND ST-PO, Dimeo site 13162) with the Abhi Abhi login (`abhiaus980@gmail.com`, same password as
the `fyshwick` entry), check-in and check-out back-to-back at about 11:50pm Sydney every night, regardless of whether
that login is still checked in or out at other sites.
- Secret `checkin-sites` **v23**: `jindabyne` email+password copied from `fyshwick`. Job mounts `latest`.
- New fixed-time job `jindabyne-nightly` in `jobs.js` (`cron: '50 23 * * *'`, Australia/Sydney) running
  `scripts/run-manual.js` with `SITE_ID=jindabyne` (mode `both`). Scheduler job `dimeo-jindabyne-nightly`.
  Existing images already understand the arg `manual-jindabyne`; the named job is in the image from this commit.
- Not added to planner `SITES` / `PLAN_SITES`, so the 12:05am planner will not also queue a random Jindabyne
  check-in/out, and same-login spacing against Fyshwick/Queenbeyan/Suncorp does not apply to this run.
- Verified read-only (fresh session, list My Cleans cards only, no shift opened): Abhi's login works (lands on
  `/mobile/shifts/`); Jindabyne cards are present, including Mon 30 Nov 4:00pm → Tue 1 Dec 9:00am, not checked in.
- Image `australia-southeast1-docker.pkg.dev/cbr-automation-510513/dimeo/dimeo-checkin:eb38c44` (Cloud Build `26ff2e8d-ff9a-44aa-ab13-7b11ca38332e`) deployed to job `dimeo-checkin`.
- First run is tonight 30 Nov 11:50pm Sydney via the Scheduler cron (no extra Cloud Task, to avoid a double run).
  Note: at that minute this login may still be checked in at Fyshwick (checkout queued 11:54:33pm) and Suncorp
  Phillip (check-in only, window to 11:59pm). The runner opens the Jindabyne card specifically; if the portal
  blocks a second site while another is open, the run will fail and Fyshwick's own checkout is left untouched.

### 2026-12-02 ~12:20am (Abhi, pt238u/pt239u): Bega-Medical exit fix; Bowral/Moss Vale/Mittagong site data — secret `checkin-sites` v25, image `a263a4e`
- `scripts/run-bega-medical.js`: treat `checked-in` and `already-checked-in` as benign (same list as daily-batch). The 1 Dec 10pm Bega-Medical check-in succeeded but the job exited 1 because only `checked-in-awaiting-checkout` was listed.
- Daily-batch check-in-only sites (Kingston-Gallagher, QBE, Suncorp-Phillip, PH-Jerrabomberra, etc.) were left unchanged: 1 Dec shifts that checked in were marked **Attended** by the portal with `Check out: -`. Adding automated checkouts is not a clean change.
- Secret `checkin-sites` **v25**: added `bowral` and `mittagong` on Nisarg's working Dimeo login `nisargkumar.karnavat@mailbx.au` (Gmail no longer signs in), and `moss-vale` on Birendra's Gmail `birendrabistcv020@gmail.com`. Job mounts `latest`. Local `/home/box/secrets/dimeo-work/cs.json` synced.
- `tests/data/sites.json` + `site-matchers.js` entries for Bowral-PO, Moss-Vale-PO, Mittagong-PO (Dimeo lat/long). **Not** added to planner `SITES` yet:
  - Wed 2 Dec roster: Bowral 3015909 and Mittagong 3016171 assigned to Nisarg; Moss Vale 3016433 assigned to Birendra. All 4:00pm → 9:00am next day, Mon–Fri.
  - Nisarg's login can see Bowral and Mittagong cards, but every card is **Pending Site Registration** (not clickable). Site registrations RQ41202/41208/41211 are Service Partner Action, blocked on JLL Generic Induction RQ41203 and JLL Vendor Training RQ41204 (cannot approve, `canApprove: false`).
  - Birendra's Gmail login works but is stuck on `/app/cleaner-registration/confirm-details/` and cannot see shifts, including Moss Vale. His Moss Vale registration RQ41210 is likewise blocked on JLL inductions RQ41206/41207.
- Image `australia-southeast1-docker.pkg.dev/cbr-automation-510513/dimeo/dimeo-checkin:a263a4e` (Cloud Build `11286879-a141-4dba-825d-b70b08bd9c4a`) deployed to job `dimeo-checkin`.
- 2 Dec 12:05am planner had already queued today's PO jobs (logins in v24 all signed in). Those tasks will pick up secret `latest` (v25) when they run; existing emails unchanged. Once site registrations are approved, add the three ids to `SITES` + `MON_FRI_ONLY`, redeploy, and re-run the planner.

### 2026-12-02 ~12:50am (Abhi, pt256u/pt257u): Cooma Sharp St + Ulladulla PO — secret `checkin-sites` v26, image `0c1c9f9`
- Existing `cooma` is COOMA-VALE ST-PO (Minh, `minhbuitom05@gmail.com`), Mon–Fri. Tightened Cooma-PO matcher to require `VALE` (was `{ all: ['COOMA'] }`, which would also match Sharp St) and corrected `sites.json` to 25 Vale Street / -36.234381, 149.123410. Minh's 2 Dec times unchanged (5:48pm in, 7:02pm out). Francis's Telstra site (RQ38097) was not added.
- New planner sites, every day including weekends, check-in and check-out inside the 4:00pm–9:00am window. Neither is in `MON_FRI_ONLY`.
  - `cooma-sharp` / Cooma-Sharp-PO: Francis Fernandez, `francis.fernandez@mailbx.au` (Gmail does not sign in with the working password). 5:30–5:45pm check-in, 50–65 min later out. Dimeo site 15544, 128 Sharp Street, AM Daniel Villalobos.
  - `ulladulla` / Ulladulla-PO: Abhi Abhi, `abhiaus980@gmail.com` (same login as Jindabyne/Fyshwick/Queenbeyan/Suncorp). 5:00–5:15pm check-in, 75–90 min later out, then planner same-login spacing vs Suncorp 6pm and Queenbeyan. Dimeo site 14207, 83 Princes Highway, AM Yildiz Ergin.
- Secret `checkin-sites` **v26** (created 2026-12-01T13:43:11Z). Existing emails unchanged. Local `/home/box/secrets/dimeo-work/cs.json` synced.
- Image `australia-southeast1-docker.pkg.dev/cbr-automation-510513/dimeo/dimeo-checkin:0c1c9f9` (Cloud Build `10427e51-c2d9-4587-89b5-e6f98308d8fb`) deployed to job `dimeo-checkin`.
- Planner re-run after deploy queued 2 Dec (Wed) times (AEDT): Sharp St 5:41pm in / 6:31pm out; Ulladulla 6:56pm in / 8:07pm out (raw Ulladulla 5:06/6:22 was pushed after the Suncorp reserved block). Adding Ulladulla shifted Abhi's Queenbeyan to 8:34pm–10:23pm and Fyshwick to 10:51pm–1:27am; nine superseded 12:05am task names were deleted so those sites do not fire twice. Queue is 44 unique tasks, no duplicates. Jindabyne remains the 11:50pm scheduler job (not clash-managed).
- 1 Dec catch-up (windows still open until 9:00am Wed):
  - Ulladulla shift 2810945: **Attended**. Abhi in 12:46:37am / out 12:46:39am AEDT Wed 2 Dec (`manual-ulladulla`, execution `dimeo-checkin-xwk6n`).
  - Sharp St shift 3017022: still **Awaiting Attendance**. Login worked, but every Sharp St (and Vale St) card under Francis is **Pending Site Registration** (RQ38101 still Pending Review, no clickable shift hrefs). `manual-cooma-sharp` (`dimeo-checkin-7r85p`) exited 1 with `no-shift-found`. Tonight's 5:41pm jobs will fail the same way until the registration is approved. Do not complete JLL or submit the registration.

### 2026-12-02 ~1:00am (Abhi, pt262u): Ulladulla check-out within ~1 minute — image `4a52350`
- Ulladulla schedule delay is now a fixed 1 minute (was 75-90 min). The `ulladulla-checkin` job uses `mode: 'both'` so check-out happens in the same session when its slot comes. Planner `IMMEDIATE_CHECKOUT` skips a separate checkout Cloud Task (a second job 1 min later would overlap the first on Abhi's login). Same-login non-overlap and the 6pm Suncorp reserved block are unchanged.
- With the short session, Ulladulla no longer pushes Queenbeyan/Fyshwick later. Queenbeyan is still after the 6pm Suncorp batch (not its raw 6:12pm), back to the pre-long-stay times.
- Image `australia-southeast1-docker.pkg.dev/cbr-automation-510513/dimeo/dimeo-checkin:4a52350` (Cloud Build `fc2a9c6e-a1ae-4f50-aa1a-d1a8d40c1ff4`) deployed. Secret still **v26** (no login change).
- 2 Dec (Wed) times after re-plan (AEDT): Ulladulla **5:06 pm in → out within 1 min** (`ulladulla-checkin-2026-12-2-1706`); Queenbeyan **6:48 pm–8:38 pm**; Fyshwick **9:27 pm–12:08 am** (Thu 3 Dec). The later 6:56 pm Ulladulla in/out and pushed Queenbeyan/Fyshwick tasks were deleted. Nine restored task names had been deleted earlier today and could not be reused (Cloud Tasks 409 tombstone); they were re-created with a `-b` suffix at the same fire times. Queue is 43 unique tasks, no duplicates.

### 2026-12-02 ~10:30pm (Abhi, t280u): Bowral, Mittagong, Moss Vale POs added to the planner — secret `checkin-sites` v30
- Dimeo approved Nisarg's site registrations (Bowral/Mittagong/Moss Vale cards are clickable on `nisargkumar.karnavat@mailbx.au`; Moss Vale shifts show on his login too).
- New sites `bowral`, `mittagong`, `moss-vale` (Bowral-PO / Mittagong-PO / Moss-Vale-PO), **Mon-Fri only** (`MON_FRI_ONLY`), all on Nisarg's login. `scripts/lib/nisarg-chain.js` + per-site `<site>-schedule.js`, `scripts/run-<site>-checkin|checkout.js` (cloned from Ulladulla), ids added to `jobs.js` `SITES`.
- Timing (Abhi): each site is one ~1 min session (check-in job does `mode: 'both'`, planner `IMMEDIATE_CHECKOUT`, no separate checkout task). Bowral starts in 5:20-5:40pm (was exactly 5:30pm until 2026-12-22), Mittagong 50-70 min later, Moss Vale 50-70 min after Mittagong (deterministic hash of the date). All three are in `EXACT_SITES` so clash-spacing doesn't move them.
- Secret **v30**: `moss-vale` repointed from Birendra's Gmail to Nisarg's login (`bowral`/`mittagong` already on Nisarg since v25). 40 entries.

### 2026-12-02 ~10:45pm (Abhi, t286u): stop Cooma Vale St automation; Sharp St only
- `cooma` (COOMA-VALE ST-PO, 25 Vale Street, Dimeo site 15069) added to planner `DISABLED_SITES` (same pattern as Kinley `city-post`). Scripts and the `cooma` secret entry stay for manual use. `cooma-sharp` (site 15544, Minh's login as of secret v31) remains planned.
- No secret change (still v31). No Vale St Cloud Tasks were queued for tonight or 3 Dec (2 Dec Vale St already finished; 3 Dec planner had not run yet).

### 2026-12-22: irregular daily times for every automated site
- Owner asked that no automated site land on the same clock-minute every day, with natural gaps. The four previously fixed jobs (Bowral, Bega-Medical, Jindabyne, weekday batch) now get hashed daily times. Existing planner sites already hashed a window; the planner now also nudges a site if clash-spacing would reuse the previous run day's minute.
- Bowral starts 5:20-5:40pm; Mittagong and Moss Vale stay 50-70 min apart; all three still check out within ~1 min.
- Bega-Medical, Jindabyne, and each weekday batch site are queued by the morning planner as Cloud Tasks. Their old Cloud Scheduler crons are removed from `jobs.js`, so `deploy-scheduler.js` will delete `dimeo-daily-batch`, `dimeo-bega-medical`, and `dimeo-jindabyne-nightly`.
- Deploy order: rebuild+redeploy the `dimeo-checkin` image first, then `node commands/cloud/deploy-scheduler.js`, then `gcloud scheduler jobs run dimeo-planner --location=australia-southeast1`. Deploying the scheduler before the new image would drop the old crons before the planner can queue the replacements. Do not resume BMD or re-enable disabled sites (`city-post`, `merimbula`, `cooma`).
- Check with `TZ=Australia/Sydney node scripts/verify-irregular-schedule.js`. The script builds a temporary container-like layout and needs a local gitignored `tests/data/checkin-sites.json` (dummy accounts are enough).
