# Splunk Synthetics Extractor

Desktop tool (Electron) that connects to **Splunk Observability Cloud Synthetic Monitoring**, pulls run results for one or many tests over a Service Period, computes downtime and availability per the HMRC Schedule 3 KPI 8/9 formula, and exports CSV + JSON for customer reports.

Why Electron: Node has built-in `fetch`, the OS credential store (`safeStorage`) is one call away, and the UI is plain HTML. No JavaFX/JDK toolchain needed.

## Setup

Requires Node.js 18+ (tested on 26).

```
npm install
npm start
```

If `npm install` leaves Electron without a binary (`node_modules\electron\dist\electron.exe` missing; seen on very new Node versions), unzip the cached `electron-v33*-win32-x64.zip` from `%LOCALAPPDATA%\electron\Cache` into `node_modules\electron\dist` and put `electron.exe` in `node_modules\electron\path.txt`.

## Usage

0. **Settings** (gear icon, top right; opens automatically if no token) - enter realm (e.g. `eu0`) and an API token (org access token with API permission, or user API token; read-only use). Click *Save*; a header chip shows the connection state. The token is encrypted with the OS secure store (DPAPI on Windows) and never written in clear text. Alternatively set the `SPLUNK_TOKEN` environment variable. The base URL defaults to `https://api.<realm>.observability.splunkcloud.com/v2/synthetics`; `https://api.<realm>.signalfx.com/v2/synthetics` also works and can be set in *Base URL override*.
2. **Tests** - *Load tests*, filter by name/id/type/custom property, tick the ones you want.
3. **Service Period** - pick a month or set start/end (UTC, end exclusive). Choose the downtime rule, optional gap handling, and add Permitted Maintenance windows (UTC). Windows overlapping Mon-Fri 09:00-17:00 GMT raise a warning.
3. **Fetch** - gets the data and opens the **Report & analysis** pane with tabs: *Summary* (KPI cards, TM/WD/availability per test), *Trends* (daily availability, downtime and response-time charts per test), *Incidents*, *Locations & errors* and *Failed runs*.`n4. **Export** - *Export PDF report* creates a customer-ready PDF (cover, KPIs, per-test charts, incidents, method; optional title and customer name). *Export CSV + JSON* writes to a folder you choose:
   - `<prefix>_runs.csv` - raw runs (timestamp, location, success, duration, message, ...)
   - `<prefix>_summary.csv` - per test: TM, WD, availability %, incidents, run stats, data gaps
   - `<prefix>_downtime.csv` - each downtime period (start, end, minutes, cause, errors)
   - `<prefix>_daily.csv` - per test per UTC day: availability %, downtime, runs, response time (good for Power BI trend visuals)`n   - `<prefix>.json` - everything above, including maintenance windows and settings.

**Demo mode** (in Settings) uses generated sample data - no token needed.

Headless alternative: `set SPLUNK_TOKEN=...` then `node cli.js --realm eu0 --list` or `node cli.js --realm eu0 --tests 24186,24187 --start 2026-10-01 --end 2026-11-01 --out exports`. Behind a TLS-inspecting proxy, set `NODE_OPTIONS=--use-system-ca` for the CLI (the GUI uses Chromium networking and honours system certificates).

## Calculation

`Availability % = (TM - WD) / TM * 100`

- **TM** = minutes in the period minus Permitted Maintenance.
- **WD** = minutes of downtime minus any overlap with Permitted Maintenance.
- Each test run represents one interval (default = the test's frequency in minutes; overridable). Runs are bucketed into intervals from the period start. By default an interval is *down* when **every** location run in it failed (alternative: *any*). Consecutive down intervals merge into one downtime period.
- A **data gap** is a span with no runs longer than the threshold (default 30 min). Gaps are always reported; tick *Count data gaps as downtime* to include them in WD (mirrors the KPI 9 rule that the interface is unavailable if data upload exceeds 30 minutes).
- Manual / run-now runs are ignored unless *Include manual runs* is ticked.

## Tests

`npm test` (Node's built-in runner) covers the availability maths, maintenance exclusion, gaps, CSV escaping, and the API client's pagination/retry/error handling.

## Assumptions / needs confirmation

- Splunk reports run durations as numbers or numeric strings; both are handled. `frequency` is treated as minutes (consistent with live data: frequency 60 = one run per hour).
- Splunk round-robin tests run from one location per interval, so with the "all locations" rule one failed run = one down interval (up to `frequency` minutes). Agree with the customer whether that granularity is acceptable, and whether "any location" or "all locations" defines Service Downtime.
- Maintenance windows are entered manually; business hours are evaluated in UTC (= GMT, no BST adjustment). Confirm how BST should be treated.
- Run history retention in Splunk is limited; extract promptly after each Service Period.
- Annex 1 KPI targets are not encoded; the tool reports the percentage only.

## WSL / Linux

- Never copy 
ode_modules between Windows and WSL; run 
pm install inside WSL (a copied .bin/electron caused Permission denied).
- Behind a TLS-inspecting proxy, run export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt before 
pm install so Electron's binary can download.
- Use 
pm run start:wsl (adds --no-sandbox --disable-gpu) if the window fails to open under WSLg.

## Packaging & CI

`npm run dist:win | dist:mac | dist:linux` builds installers into `dist/` (electron-builder; build each on its own OS). `.github/workflows/build.yml` runs the tests and builds all three on GitHub Actions for every push/PR (download from the run's *Artifacts*). Pushing a tag such as `v1.0.0` also publishes them as a GitHub Release. Builds are unsigned: Windows shows a SmartScreen warning, macOS needs right-click > Open (add signing secrets to avoid this).
