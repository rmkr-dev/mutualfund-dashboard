# MF Compass: notes for Claude

A local, single-user web app for the Indian mutual fund market. You build, run and maintain it for
the person using this copy, who may never touch a terminal or a config file. Setup and day-to-day
operations live in `/launch-dashboard` (`.claude/skills/launch-dashboard/`). Read `docs/PRD.md` for
the product decisions; this file is how to work on it. Notes about one particular machine go in the
gitignored `CLAUDE.local.md`, never here.

## Product constitution (keep these, whoever asks)
1. **Local and private.** The server binds 127.0.0.1, checks the Host header and requires `x-mf: 1`
   on every non-GET API call. `data/` never leaves this computer and is never committed.
2. **No credentials.** No broker logins. Never ask for passwords, OTPs, API keys or tokens.
   Portfolio data arrives only as Console exports the user uploads.
3. **The user's own Claude.** Claude runs only through the user's Claude Code CLI sign-in
   (`src/ai/claudeCli.js`). There's no API key in the app and no token handling.
4. **Estimates, not advice.** Not a SEBI-registered adviser. Never place orders; only Zerodha Coin
   deep links.
5. **Zero npm dependencies.** Node ≥ 22.13 built-ins only.
6. **Honest engines.** Three tracks (Math | AI | Blend), blind AI, zero hindsight, an append-only
   ledger, and a backtest shown beside the naive baseline.
7. **Stable outputs.** Monthly SIP output stays identical, and the tests stay green.

## Change protocol (features and fixes)
- Read `docs/PRD.md` and this file first. Then propose the change before coding: what, why, which
  files.
- Keep changes additive, add or extend tests, and run `npm test`.
- Add no new dependencies, and never weaken a guard or anything in the constitution.
- If the user asks to drop one of the basics, explain what it protects and what would break. Go
  ahead only on an explicit, informed yes, and record the decision in `docs/PRD.md`.
- `/launch-dashboard` is operations only. Feature work is always a separate, deliberate change.

## Lifecycle (Claude does all of this on request)

| Task | How |
|---|---|
| Set up, start, open | `/launch-dashboard` (also `stop`, `status`, `update`, `doctor`) |
| Start | `npm start` with `run_in_background: true` (never `Start-Process`/`nohup`). App: http://localhost:4321 (`PORT` overrides) |
| Stop | `npm run stop` (POSTs /api/admin/shutdown, falls back to the PID in `data/app.pid`) |
| Status | `npm run status` (running?, NAV date, sync, Claude sign-in, AI job) |
| Machine check | `npm run doctor` (read-only; `--json` for you, `--offline` skips the network check) |
| Full data sync by hand | `node --disable-warning=ExperimentalWarning scripts/sync.js` (about 5 min on first run) |
| Tests | `npm test` (synthetic temp DBs, never `data/`, no network; spawns an offline server on :4398) |
| Release guard | `npm run check:public` (this repo) or `npm run check:public -- <folder>` before anything is published |
| Backtest | Settings > Re-run backtest, or `POST /api/backtest/run` (~10 s). Retune only on purpose: `{retune:true}` |
| Rebuild test fixtures | `python test/fixtures/make_fixtures.py` (developers only) |
| Try something risky | Copy the DB (`sqlite3 ... .backup`) to a temp folder and run a second instance: `MF_DATA_DIR=<dir> PORT=4399 node --disable-warning=ExperimentalWarning server.js` |

After editing `src/**` or `server.js`, restart the app. Frontend files (`public/**`) need only a
browser reload.

## Hard rules
- `data/` is private: holdings, uploads, settings, DB and logs. It is gitignored (`/data/`, only at
  the top; `src/data/` is source code) and must never be committed, shared or sent anywhere.
- Never log in to Zerodha or any broker, and never ask the user for passwords, OTPs, API keys or
  tokens. Portfolio data arrives only as Console exports they upload.
- Claude runs through the **Claude Code CLI with the user's own login** (`src/ai/claudeCli.js`).
  `cleanEnv()` strips every `CLAUDE*`/`ANTHROPIC*` env var, so the child never uses an API key or
  this session's credentials. Don't add `--bare` (it needs an API key). If it isn't signed in, the
  user runs `claude auth login` in their own terminal and approves in their browser; you never
  handle the code.
- Not a SEBI-registered adviser: keep "estimates, not advice" wording in the UI and prompts. Never
  place orders; the app only deep-links to Zerodha Coin (`https://coin.zerodha.com/mf/fund/<ISIN>`).
- Zero npm dependencies. Node ≥ 22.13 built-ins only (`node:sqlite`, `fetch`, `zlib`). Keep it that
  way unless the user agrees.
- The server binds 127.0.0.1 only, checks the Host header and requires `x-mf: 1` on non-GET API
  calls. Keep those guards.
- Nothing is published until `npm run check:public` passes. Never publish `data/`,
  `CLAUDE.local.md`, or a git history whose commits carry a personal email.

## Architecture (v2)

```
server.js                 http server, routes (/api/*), static SPA. MF_OFFLINE=1 skips scheduler/feeds/backfill (tests)
src/config.js             paths, PORT, MF_DATA_DIR, DEFAULT_SETTINGS (+ engines, sim, macro, tax.slabPct/cessPct)
src/db.js                 node:sqlite (WAL) + additive migrations. v2 tables: macro, feeds, forecast_ledger,
                          backtest_points, alerts, sandbox_holdings; schemes.dead marks closed/merged funds
src/data/                 amfi.js, mfapi.js, universe.js, sync.js (+ post-sync hooks), macro.js (feeds with TTL,
                          stale flags, point-in-time valueAt/valuationAt/inrDriftAt), backfill.js (one-time, ~1 req/14 s)
src/engine/               math.js (Math v2 engine + weekly panel), backtest.js (walk-forward, tuning on <=2019,
                          OOS from 2021), ledger.js (frozen forecasts, exact-window grading, on-track z, auto blend
                          weight), tracks.js (Math|AI|Blend + divergence), market.js (cache, payload, fund detail),
                          overlap.js (raw + active-return corr), simulator.js (SIP Monte Carlo vs post-tax FD),
                          plan.js (Simulate One-time / Yearly / Withdraw: Monte Carlo, basket finder, STP,
                          history check, year-by-year tax), taxcalc.js (FY rules, new/old regime, rebate,
                          unused-exemption shield, weekly-check schema)
src/portfolio/            importer.js, portfolio.js (book sources: real | sample | draft), sandbox.js, sellplan.js
                          (flags, zero-tax combos, least-tax optimizer, FY split, set-off rules), health.js, planner.js
src/ai/                   claudeCli.js, prompts.js (BLIND fact sheets + macro + catalogue counts), jobs.js
                          (stratified quick sample, blind sweep, ledger pairing Math/AI/Blend on every run)
src/alerts.js             stored, de-duplicated transition alerts (dip, stance, jump, conf, diverge, cap, stale,
                          digest) + live system alerts
public/js/                core.js (engines, tags, compare), charts.js (zoomable scatter, heat colours), app.js,
                          market.js, fund.js, compare.js, simulate.js (mode switch + Monthly SIP), simplan.js
                          (One-time / Yearly / Withdraw), portfolio.js, settings.js
scripts/                  stop.js, status.js, sync.js, doctor.js (read-only machine check), check-public.js
                          (release guard: private data, secrets, emails, personal paths, ignore rules)
.claude/skills/           launch-dashboard/ (setup and operations for a new user; never edits product code)
.github/workflows/        test.yml (npm test + release guard on Windows/macOS/Linux x Node 22/24/26)
```

### Key behaviours to preserve (v2)
- **Three tracks.** Math (deterministic, 0 tokens) | AI (Claude, *blind*: prompts never contain Math
  numbers) | Blend = w*Math + (1-w)*AI (default 50/50; auto-reweights by inverse MAE once
  `autoMinMatured` Math/AI pairs mature). Blend falls back to Math (`math only`). Divergence:
  |AI-Math| >= 3/2.5/2 pts at 1/2/5Y -> `diverges`; < 1 -> `aligned`.
- **Math v2** (`src/engine/math.js`): cash = 10Y (seen >= 45 days earlier) - 1; category = cash +
  beta_cat*(10Y + ERP 4.5 - cash) + size premium + valuation regime (P/E+P/B vs own history, tau
  8y); fund = + half-credit beta vs leave-one-out peers + rho*credibility*alpha (cap +-3) +
  kappa*momentum (1Y; half at 2Y). Ranges: seeded 13-week block bootstrap + parameter noise.
  rho/kappa1 are tuned ONLY on origins <= 2019 and frozen in kv `math_params`; everything else is
  fixed theory. Do not tune on 2021+.
- **Zero hindsight:** every engine input is read point-in-time (`valueAt(day)`, panel weeks <= t);
  `test/v2.test.js` proves a forecast from truncated history equals one from full history. Keep that
  test green.
- **Ledger** (`forecast_ledger`) is append-only (INSERT OR IGNORE). Math is frozen monthly + paired
  on every AI run; AI on every run; Blend with its weight. Grades use the NAV at exactly made_on + h
  years. Legacy v1 rows live on as `math_v1` / `ai_anchored`.
- **Backtest honesty:** universe includes closed/merged funds (dead=1, weekly NAVs, never shown in
  Market); a fund that dies earns its peer return for the missing weeks. Report IS and OOS
  separately, always next to the naive past-3Y baseline.
- **Sandbox** books (`sample`, `draft`) live only in `sandbox_holdings`/memory. A real upload always
  switches the book to `real` (`test/v2.test.js` covers isolation). Never write sandbox data into
  uploads/holdings_snap/trades.
- **Feeds** (NSE ind_close_all CSV, FRED CSV, Frankfurter, RBI homepage, World Bank) are polled no
  faster than every 2 h (a fixed rule), keep last values offline and show `stale`. Honest UA, no
  anti-bot workarounds. MOSPI's current CPI series and Kuvera metadata were unreliable: not used.
- **Tax** in sellplan.js: FIFO per scheme; equity LT 12.5% above 1.25L, ST 20%; non-equity LT 12.5%
  no exemption, ST at slab; debt-like units bought >= 1 Apr 2023 at slab; ST losses offset anything,
  LT losses only LT; +cess. Flags always carry a reason; estimates, not advice.
- **Simulate tabs.** Monthly SIP (`simulator.js` `simulate()`, `/api/simulate`) must stay
  byte-identical: the other tabs live in `plan.js` (`/api/simulate/plan`) and reuse `basketFunds()`
  only. Before changing either, compare old vs new SIP outputs (96-case check used at launch). Best
  fit = calmest basket with >= 80% chance, else highest chance. Calm baskets (Parking /
  Capital-safe / Hybrid) pick funds with 5+ years, no rising stars, vol >= 60% of the category
  median; "below floor" tags follow the global floor. Target chips 5/7/9/11 + custom, default =
  floor. Withdraw: presets 3.5%/30y and 3%/40y, rising 6% by default; flexible spending never below
  75% of starting real income.
- **Tax rules.** `taxcalc.js` ships FY 2026-27 rules; capital-gains rates/exemption come from
  Settings. A weekly Claude job (`taxrules`, official sources only) stores differences as pending +
  a bell alert; nothing changes until the user clicks Apply in Settings (which also updates the
  Settings tax fields). The official site blocks plain HTTP (403): never scrape around it.
- **UI:** minimal text, micro-tags (`aligned`, `diverges`, `AI cautious`, `math closer`, `sandbox`,
  `cap warning`, `dip zone`, `stale`...), numbers and charts first. Engine colours: Math blue, AI
  purple, Blend teal. No hidden table columns: sticky identity columns + horizontal scroll.

## Data sources
- AMFI NAVAll: https://portal.amfiindia.com/spages/NAVAll.txt (daily, about 9 pm IST)
- AMFI history range: https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=DD-Mon-YYYY&todt=DD-Mon-YYYY
- mfapi.in: https://api.mfapi.in/mf/{schemeCode} (full history; used for backfill)
- Benchmark: UTI Nifty 50 Index Fund Direct Growth (code 120716) as the Nifty 50 TRI proxy.

## Claude Code CLI
`locateClaude()` finds it in `~/.local/bin`, on PATH or inside the Windows desktop app; Settings >
Claude > Claude Code path overrides. The npm-installed `claude.cmd` on Windows can't be spawned:
recommend the native installer. Calls run in `<OS temp>/mf-compass-ai`, so this CLAUDE.md isn't
loaded into them. Default model `claude-opus-5-6`; `callWithFallback` retries without `--model` if
the account can't use it. AI use counts toward the user's own plan: never start a sweep they didn't
ask for.
