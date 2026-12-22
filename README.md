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
4. **Fetch** - gets the data (up to *Parallel fetches* tests at once, 4 by default, max 8; pages are also fetched in parallel with a shared request cap and automatic retry on 429/5xx) and opens the **Report & analysis** pane with tabs: *Summary* (KPI cards, TM/WD/availability per test), *Trends* (daily availability, downtime and response-time charts per test), *Incidents*, *Locations & errors* and *Failed runs*. Use **Breakdown** on the Trends tab (by day, week, month, quarter, biannually or year) to avoid crowded charts on long periods; the choice applies to the PDF and exports too. Periods are UTC, weeks start Monday, halves are H1 Jan-Jun / H2 Jul-Dec, and partial periods are clipped to the Service Period.
5. **Export** - *Report header...* sets the PDF title, subtitle, customer and an optional icon (saved between sessions). *Export PDF report* creates a customer-ready PDF (cover, KPIs, per-test charts and a period table for the chosen breakdown, incidents, method). *Export CSV + JSON* writes to a folder you choose, or uploads to SharePoint if that is your default destination (see below):
   - `<prefix>_runs.csv` - raw runs (timestamp, location, success, duration, message, ...)
   - `<prefix>_summary.csv` - per test: TM, WD, availability %, incidents, run stats, data gaps
   - `<prefix>_downtime.csv` - each downtime period (start, end, minutes, cause, errors)
   - `<prefix>_daily.csv` - per test per UTC day: availability %, downtime, runs, response time (good for Power BI trend visuals)
   - `<prefix>_periods.csv` - same, aggregated by the chosen breakdown (availability = summed TM/WD, not an average of daily %)
   - `<prefix>.json` - everything above, including maintenance windows and settings.

**Demo mode** (in Settings) uses generated sample data - no token needed.

### Export to SharePoint (desktop app)

In **Settings > Default export destination** choose *SharePoint (upload automatically)* and fill in:

| Field | Meaning |
|---|---|
| SharePoint site URL | e.g. `https://contoso.sharepoint.com/sites/Reports`. A pasted library/folder URL such as `.../sites/Reports/Shared%20Documents/Monthly` also works (library and folder are picked out of it). |
| Document library | Optional. Library name as shown in SharePoint (`Documents`, `Shared Documents`, ...). Blank = the site's default library. |
| Folder in library | Optional, e.g. `Synthetics/Monthly`. Created automatically if missing. |
| Azure AD application (client) ID | From your app registration (below). Also read from env `MS_CLIENT_ID`. |
| Tenant ID | Your tenant GUID or domain; leave blank for `organizations` (any work/school account). Also `MS_TENANT_ID`. |
| Permissions (scopes) | Advanced. Default `Sites.ReadWrite.All`. |

Click *Save destination*, then *Sign in* (your browser opens; you sign in with your own account) and *Test location* to check the site, library and folder. After that every **Export CSV + JSON** uploads `<prefix>_*.csv` and `<prefix>.json` automatically. The **Destination** drop-down next to the export button overrides the default for a single export (Default / Local folder / SharePoint).

- **Status:** the export panel shows a green success line with the SharePoint link of each file, an amber line if the upload failed and the files were saved locally instead, or a red line if both failed.
- **Fallback:** if the upload fails for any reason (not signed in, no access, network, throttling), the files are saved to `Documents/Synthetics Exports/<prefix>/` and that folder opens. Nothing is lost.
- **Overwrite:** a file with the same name in the target folder is replaced (re-exporting a month updates it).
- **Upload method:** files up to 4 MB use a single request; larger files use a resumable upload session in 3.75 MiB chunks. HTTP 429/5xx and network errors are retried with back-off (honouring `Retry-After`), and an expired token is refreshed once.
- **Sign-in and token storage:** Microsoft Graph with delegated permissions, authorization code + PKCE through your system browser (loopback redirect). The token cache is encrypted with Electron `safeStorage`; if OS secure storage is unavailable it is kept in memory only (sign in again after a restart). No secret is stored: this is a public client with no client secret, and the client/tenant IDs are plain configuration, not secrets. The upload runs as you, so it only works for sites you can already write to.

#### Azure AD (Entra ID) app registration (one-off, per tenant)

1. Entra admin center > **App registrations > New registration**. Name it e.g. *Synthetics Extractor*; supported account types: *Accounts in this organizational directory only* (single tenant) is recommended.
2. **Authentication > Add a platform > Mobile and desktop applications**, tick/add the redirect URI `http://localhost` (the app uses a random free port on `localhost`; Microsoft ignores the port for loopback redirects on public clients). Under *Advanced settings* set **Allow public client flows = Yes**.
3. **API permissions > Add a permission > Microsoft Graph > Delegated permissions**: add **Sites.ReadWrite.All** (the default). Alternatives, set in the *Permissions (scopes)* box:
   - `Files.ReadWrite.All Sites.Read.All` - works as well and is a little narrower in intent.
   - `Sites.Selected` (least privilege) - the app can only reach sites an admin has explicitly granted it; ask the admin to grant the app *write* on the one site.
   Users can usually consent to these themselves unless your tenant blocks user consent, in which case an admin must click *Grant admin consent* once (this is a consent, not a provisioned folder or per-user setup).
4. Copy the **Application (client) ID** and **Directory (tenant) ID** from the Overview page into Settings.

**Needs your input:** tenant ID, client ID and the SharePoint site URL (and library/folder if not the default). These could not be verified without a real tenant, so the Graph calls are covered by unit tests with mocked responses only; run *Sign in* and *Test location* once against your site to confirm.

The headless Docker service is unchanged (it still delivers through the Teams webhook or a folder). The SharePoint uploader is a `SharePointDelivery` class in `src/service/delivery/sharepoint.js` with the same `deliver({ files })` shape as the other options, so it can be plugged into the service later; it needs a token provider, and unattended use would require an app-only (client credentials) registration, which is not implemented.

Headless alternative: `set SPLUNK_TOKEN=...` then `node cli.js --realm eu0 --list` or `node cli.js --realm eu0 --tests 24186,24187 --start 2026-10-01 --end 2026-11-01 --out exports`. Behind a TLS-inspecting proxy, set `NODE_OPTIONS=--use-system-ca` for the CLI (the GUI uses Chromium networking and honours system certificates).

## Calculation

`Availability % = (TM - WD) / TM * 100`

- **TM** = minutes in the period minus Permitted Maintenance.
- **WD** = minutes of downtime minus any overlap with Permitted Maintenance.
- Each test run represents one interval (default = the test's frequency in minutes; overridable). Runs are bucketed into intervals from the period start. By default an interval is *down* when **every** location run in it failed (alternative: *any*). Consecutive down intervals merge into one downtime period.
- A **data gap** is a span with no runs longer than the threshold (default 30 min). Gaps are always reported; tick *Count data gaps as downtime* to include them in WD (mirrors the KPI 9 rule that the interface is unavailable if data upload exceeds 30 minutes).
- Manual / run-now runs are ignored unless *Include manual runs* is ticked.

## Automated monthly delivery to Microsoft Teams (Docker)

A headless service (`src/service/cli.js`) shares the GUI's core library (API client, pipeline, availability maths, exporter). By default it runs at **02:00 on the 2nd of each month** (`schedule.cron`, container time zone, UTC by default), extracts the **previous calendar month (UTC)** for the configured tests, writes the CSV/JSON files plus a manifest, and hands them to a pluggable **delivery** (`delivery.type`): `teams` (Teams Workflows / Power Automate webhook, below), `folder` (copy to a local or mounted folder, as the fallback), `none` (keep local only). Re-runs overwrite/replace the same output (idempotent). The PDF report is GUI-only (it needs Electron).

On start, and after each failed run (every `retryMinutes`, default 60), it **catches up** any of the last `catchUpMonths` (default 3) completed months not yet recorded in `/data/state.json`. A month is recorded only when extraction and delivery both succeed; if any test fails to fetch, nothing is delivered for that month and it is retried. Splunk keeps limited history, so keep `catchUpMonths` short and leave the container running.

Each month produces `synthetics_YYYY-MM_{runs,summary,downtime,daily,periods}.csv`, `synthetics_YYYY-MM.json` and `synthetics_YYYY-MM_manifest.json` (test IDs and names, run counts, per-table row counts, file sizes and SHA-256 checksums, maintenance windows, delivery result), all kept under `/data/exports/YYYY-MM/`. Logs are JSON lines on stdout. On failure an alert is POSTed to `alert.webhookUrl` (or `ALERT_WEBHOOK_URL`); if that is empty and delivery is `teams`, the failure is posted to the Teams workflow URL as an `alert` message.

### What is sent to Teams, and the limits

The Teams Workflows webhook accepts roughly **28 KB per request** and has no file-upload API, so files travel as base64 text. Per month the service sends, in order:

1. one `summary` JSON message (period, overall and per-test availability/downtime, file list with name, content type, size, SHA-256 and chunk count);
2. the file chunks. All small tables (`summary`, `downtime`, `periods`, `daily` CSVs and the manifest) are zipped into `synthetics_YYYY-MM_report-data.zip` and split into `chunk` messages of at most `maxPayloadBytes` (default 24000), each with `runId`, `file{name,contentType,size,sha256}` and `chunk{index,total}`. Raw chunk sizes are multiples of 3 bytes, so the base64 pieces can be concatenated in index order and decoded once;
3. one **Adaptive Card** message (`kind: "card"`, already in the `message`/`attachments` envelope) with the overall result, per-test availability and the file-delivery status. It is sent even if file delivery failed, so the result is always visible in the channel.

Limitations (please read):

- **Large files are not sent by default.** The raw `runs.csv` and the JSON (every run) can be tens of MB; as base64 chunks of about 18 KB that is thousands of requests, so they stay in `/data/exports` (and in the `folder` fallback). `delivery.teams.includeRuns: true` adds them to the zip, but a file needing more than `maxChunksPerFile` (default 200, roughly 3.5 MB zipped) is skipped and listed on the card. For raw data use the `folder` delivery or the GUI.
- **Power Automate limits and throttling** apply (flow runs per minute, run duration, action limits, expression/string sizes). The service paces requests (`delayMs`) and retries 429/5xx with backoff, but a large bundle means many flow runs. Set the trigger's concurrency control to 1 so chunks are processed in order.
- **The webhook URL is a secret and is tied to the flow.** If the flow's owner leaves, is disabled, or the flow is deleted/re-saved with a new URL, requests fail with 401/403/404 and the failure alert fires. Make the flow owned by a service account or add co-owners, and keep the URL in the secret only.
- The flow side described below is a design, not tested against a live tenant. Verify it with `--dry-run` payloads first.

### Configure

Copy `deploy/config.example.json` to `deploy/config.json` (git-ignored). It holds no secrets: realm, tests (`{"all":true}`, `{"ids":[...]}` or `{"nameMatch":"regex"}`), options, permitted-maintenance windows (windows inside Business Hours need a `note` justification, otherwise the service refuses to start), `granularity`, `delivery` and the schedule. Config is JSON only.

```json
"delivery": {
  "type": "teams",                       // teams | folder | none
  "teams": { "includeRuns": false, "maxPayloadBytes": 24000, "maxChunksPerFile": 200, "delayMs": 500 },
  "folder": { "path": "/delivery" }      // used when type is "folder"
}
```

Secrets come from environment variables or Docker secrets (`NAME_FILE` form), never from the config:

| Secret | Env var |
|---|---|
| Splunk API token | `SPLUNK_TOKEN` / `SPLUNK_TOKEN_FILE` |
| Teams workflow URL | `TEAMS_WEBHOOK_URL` / `TEAMS_WEBHOOK_URL_FILE` |

Create `.env` from `.env.example` (git-ignored; used by `docker compose` via `env_file` and by local `cli.js` runs):

```
SPLUNK_REALM=eu0
SPLUNK_TOKEN=...                 # Splunk Observability API token
TEAMS_WEBHOOK_URL=https://...    # workflow HTTP POST URL
SCHEDULE_CRON=0 2 2 * *          # overrides schedule.cron
TZ=UTC
DELIVERY_TYPE=teams              # teams | folder | none
```

Real environment variables win over `.env`; `SPLUNK_REALM`, `SCHEDULE_CRON`, `CATCH_UP_MONTHS`, `DELIVERY_TYPE` and `TEST_IDS` override the JSON config. `TEST_IDS` is a comma-separated list of Synthetics test IDs (e.g. `TEST_IDS=1234,5678`) so each project extracts only its own tests; the run fails with an alert if an ID is not found in Splunk. In Ansible set `synth_test_ids`. `NAME_FILE` Docker secrets still work for the two secrets.

### Build the Teams workflow (Power Automate)

1. In the target Teams channel: **... > Workflows** (or Power Automate > Create > Instant cloud flow) and start from **"Post to a channel when a webhook request is received"**, or create a flow with the trigger **When a Teams webhook request is received** (Who can trigger: *Anyone* is needed for an external caller; use *Anyone in my tenant* only if the container can authenticate, which this service does not). Copy the **HTTP POST URL** into `secrets/teams_webhook_url.txt`. In the trigger settings turn on **Concurrency control = 1**.
2. Add **Parse JSON** on the trigger body. Use the sample payload below to generate the schema, and make `kind` always present.
3. Add a **Switch** on `kind`:
   - **summary**: optional; for example create a row in an Excel/Lists table, or do nothing (the card carries the summary).
   - **chunk** (the files):
     1. **Create file** (SharePoint connector, site/library behind the channel; the channel's *Files* tab is the `Shared Documents/<Channel>` folder): folder `/Shared Documents/<Channel>/_staging/@{runId}`, file name `@{file.name}.@{formatNumber(chunk.index,'00000')}.part`, content `@{dataBase64}`. This writes the base64 text of each piece.
     2. **Condition**: `chunk.index` equals `chunk.total - 1` (last piece; with concurrency 1 pieces arrive in order).
     3. If yes: **Get files (properties only)** in the staging folder (filter `startswith(Name,'<file.name>.')`), sort by name; **Initialize variable** `b64` (String), **Apply to each** (concurrency 1) sorted files: **Get file content** then **Append to string variable** `b64` with the content; finally **Create file** in `/Shared Documents/<Channel>/Synthetics/@{month}`, name `@{file.name}`, content `@{base64ToBinary(variables('b64'))}`. If the file exists use **Update file** on error (or delete first) so re-runs overwrite. Optionally delete the staging folder.
     4. For a single-chunk file (`chunk.total` = 1) skip staging and Create file directly with `@{base64ToBinary(dataBase64)}`.
     5. Verify size against `@{file.size}`; the zip has checksums inside the manifest.
   - **card** and **alert**: **Post card in a chat or channel** (Flow bot, channel) with the card JSON `@{first(triggerBody()?['attachments'])?['content']}`.
4. Save, then run `node src/service/cli.js run --month YYYY-MM` once and check the channel Files folder and the card.

Sample messages (abridged; run `node src/service/cli.js run --demo --month 2026-10 --dry-run --config ...` to write complete files to `<dataDir>/outbox/<runId>/`):

```json
{ "schema": "synthetics-extract/v1", "kind": "summary", "runId": "2026-10-4378d5c0", "month": "2026-10",
  "period": { "start": "2026-10-01T00:00:00.000Z", "end": "2026-11-01T00:00:00.000Z" },
  "overall": { "tests": 4, "TM": 178560, "WD": 860, "availabilityPct": 99.518, "incidents": 12, "runs": 62496, "failedRuns": 407 },
  "tests": [ { "id": 1001, "name": "HMRC Data Repository - Login page", "availabilityPct": 99.36, "totalMinutes": 44640, "downtimeMinutes": 285, "incidents": 3, "runCount": 17856, "failedRuns": 142 } ],
  "files": [ { "name": "synthetics_2026-10_report-data.zip", "contentType": "application/zip", "size": 5195, "sha256": "...", "chunks": 1 } ], "skipped": [] }

{ "schema": "synthetics-extract/v1", "kind": "chunk", "runId": "2026-10-4378d5c0", "month": "2026-10",
  "file": { "name": "synthetics_2026-10_report-data.zip", "contentType": "application/zip", "size": 5195, "sha256": "..." },
  "chunk": { "index": 0, "total": 1 }, "dataBase64": "UEsDBBQ..." }

{ "kind": "card", "type": "message", "attachments": [ { "contentType": "application/vnd.microsoft.card.adaptive", "content": { "type": "AdaptiveCard", "version": "1.4", "body": [ "..." ] } } ] }
```

`runId` is derived from the month and the CSV checksums, so a re-run of unchanged data produces the same `runId`, file names and zip bytes, and the flow simply overwrites.

### Fallback: local or mounted folder

Set `"delivery": { "type": "folder", "folder": { "path": "/delivery" } }` and mount a share in `docker-compose.yml` (`- /path/to/share:/delivery`). Each month is copied to `<path>/YYYY-MM/` (all CSVs, JSON, manifest; files are overwritten on re-run). This is also the route for the full raw run data.

### Dry run

`--dry-run` (or `delivery.dryRun: true`) builds every Teams message and writes them to `/data/outbox/<runId>/NNNN-<kind>.json` without any network call, so the payloads and sizes can be checked and pasted into the flow's "generate from sample". `--demo` uses built-in mock data instead of Splunk and `--no-upload` skips delivery.

### Run

```bash
docker compose up -d --build          # continuous service, restart: unless-stopped
docker compose logs -f
docker compose run --rm synthetics-extractor node src/service/cli.js run --month 2026-10   # manual/backfill run
docker compose run --rm synthetics-extractor node src/service/cli.js check                 # validate config
node src/service/cli.js run --demo --month 2026-10 --dry-run                              # try it without credentials
```

`/data` (volume `extractor-data`) holds `state.json`, `outbox/` (dry runs) and local copies of each month's exports. Behind a TLS-inspecting proxy, add the corporate CA via `NODE_EXTRA_CA_CERTS`.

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

## Packaging, CI & releases

`npm run dist:win | dist:mac | dist:linux` builds installers into `dist/` locally (build each on its own OS).

**CI** (`.github/workflows/ci.yml`) runs on every PR and push to `main`: unit tests, then an unpacked electron-builder packaging check on Windows and Linux (macOS temporarily disabled). Nothing is published.

### Cutting a release

1. Merge everything to `main`. Optionally bump `package.json`: `npm version X.Y.Z --no-git-tag-version` (via a PR).
2. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`
3. `.github/workflows/release.yml` validates the tag, runs the tests, builds all platforms, and publishes a GitHub Release with auto-generated notes, the installers and `SHA256SUMS`.

The version comes from the tag (it overrides `package.json` at build time). Tags must be `vMAJOR.MINOR.PATCH`; a suffix such as `v1.2.0-rc.1` is published as a **pre-release**. Invalid tags fail the run.

Semver policy: MAJOR = breaking change to config or export formats; MINOR = new features; PATCH = fixes.

Artifacts: Windows installer + portable `.exe` (x64); Linux `AppImage` + `.deb` (x64). macOS builds are temporarily disabled in CI (hosted runner capacity failures); `npm run dist:mac` still works on a Mac. Verify a download with `sha256sum -c SHA256SUMS`.

### Unsigned builds

By default the builds are **unsigned**: Windows SmartScreen shows "unknown publisher" (More info > Run anyway); macOS Gatekeeper blocks the app (right-click > Open, or `xattr -cr "Synthetics Extractor.app"`). To sign, add repository secrets: `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (macOS signing + notarisation) and `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` (Windows). They are picked up automatically when set.
## Ansible deployment

See [ansible/README.md](ansible/README.md) to deploy the service to a headless Linux server with secrets in Ansible Vault.
