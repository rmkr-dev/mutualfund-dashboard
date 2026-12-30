# MF Compass: product decisions (v1.0, Dec 2026)

## Problem
Investors who put ad-hoc lump sums into direct mutual funds every month (through Zerodha Coin or
similar) want one place that shows which funds are likely to do best, tracks what they own, tells
them when to change course, and keeps them on track for their goal.

**Goal it was built around:** keep investing and keep capital safe while booking about ₹1.2L of
long-term gains every financial year without paying tax. ₹1.2L is the default goal; Settings (or
the first-run questions) change it.

## Decisions (v1)
| Topic | Decision |
|---|---|
| AI access | The user's own Claude plan (Pro or Max) through the Claude Code CLI on their computer (no API key, no extra billing; uses the plan's limits) |
| Model | Claude Opus 5.6 (`claude-opus-5-6`) for Refresh AI, reviews and the sweep; editable |
| Stack | Node.js with near-zero dependencies (actually zero): built-in sqlite, fetch, zlib; vanilla JS UI |
| Prediction approach | Both: (A) a hybrid of a quant model for all funds plus Claude with web research on the top ~40, holdings and watchlist; and (B) a Claude "full sweep" projecting every qualifying fund in batches |
| Universe | Equity + Hybrid + Index/FoF, Direct-Growth only (no debt, no ETFs) |
| Track record | 3 years minimum, **plus** "Rising stars" (1–3 years old, top 25% of category on 1-year return), tagged ★ |
| Return floor | Funds projected below the floor on the selected horizon are hidden from the Market list. Default 5% over 5 years, set at first run or in Settings. A 5% floor hides almost nothing; about the FD rate (7%) or higher trims the list to funds worth considering over a deposit. For example, at 9% the 2-year Blend view hid 103 of 845 funds (Dec 2026): every arbitrage (31), gold/silver FoF (24) and conservative hybrid (17) fund, 20 equity savings funds and 11 others, while every bucket with a target share still had funds to buy |
| Risk profile | Growth with guardrails (flags plus caps on sectoral, small cap, single fund, single AMC, international) |
| Portfolio input | Upload Zerodha Console exports (holdings XLSX; tradebook recommended). The newest upload counts as current; all history is kept indefinitely; a fund counts as sold only when a newer holdings upload no longer lists it |
| Coaching features | Monthly deployment planner, portfolio health checks, goal + tax view, watchlist + dip alerts |
| Setup | Local git repo, CLAUDE.md, `/launch-dashboard` for setup and operations, optional desktop shortcut. Any permission allowlist is the user's own: Claude doesn't change its own permissions and the repo ships none |
| Operating model | The user needn't use a CLI or edit config. Claude starts, stops, updates and maintains the app on request |
| Data sources | Public only: AMFI NAVAll + history report, mfapi.in. No broker credentials |

## How projections work
1. **Quant model** (every fund, every recompute): category expectation = blend of the category's recent
   rolling h-year median and a long-run anchor for the asset class; plus partial persistence of the fund's
   own excess; bear/bull from shrunk rolling-return spread (capped); probability of beating the floor
   from a normal approximation. A 1- and 2-year **back-test** is shown on the Market page as-is,
   including when it lags.
2. **Claude** (Refresh AI / full sweep): given each fund's metrics, quant range and category context,
   plus web research on current conditions (Refresh AI only), returns bear/base/bull for 1/2/5 years,
   confidence, stance (accumulate/hold/watch/avoid), reasoning and risks. Fresh Claude projections
   (≤45 days) override the quant ones. Every prediction is logged and graded when it matures.

## Tax-free ₹1.2L engine (default goal)
- Section 112A: equity LTCG up to ₹1.25L per FY is tax-free (Budget 2024). Target ₹1.2L leaves a ₹5K buffer.
- The harvest plan redeems only the oldest long-term (>12 months), unlocked units (FIFO), weakest
  outlook first, sized so the gain matches what's left of the target. The cost portion is reinvested.
- Realised LTCG for the FY comes from the tradebook, or a manual figure the user enters.
- The goal tracker simulates bear/base/bull corpus paths with monthly investing and annual ₹1.2L
  withdrawals to show the first FY it becomes sustainable.

## Not in v1 (candidates)
- Expense ratio, AUM, manager tenure and portfolio overlap from factsheets (no clean free source yet).
- Direct CAS (CAMS/KFintech) PDF import as an alternative to Console exports.
- Scheduled overnight Claude sweeps (today they are on demand, to respect the user's plan limits).
- Hosting it as a shared web service (not planned: each person runs their own copy, signed in to their own Claude).

---

# v2 upgrade (Dec 2026): Math vs AI vs Reality

Phase 0 audit findings that shaped v2: the v1 model ranked funds barely better than chance (1-year
rank IC -0.01, 2-year -0.33 on a single origin, survivor-biased); Claude was anchored on the model's
numbers; the old prediction log overwrote same-day rows and graded against today's NAV (hindsight);
alerts were recomputed and not dismissible; the "1015px clipping" was really columns being hidden below
1100/1360 px plus the table scrollbar crowding Buy.

## Decisions (Phase 0)
| Topic | Decision |
|---|---|
| AI track | **Blind**: same facts + macro as Math, never Math's numbers |
| Blend | **50/50**, auto-reweight by inverse MAE once 200+ Math/AI pairs mature (~Dec 2027) |
| Divergence | `diverges` at 3 / 2.5 / 2 pts (1 / 2 / 5Y); `aligned` under 1 pt |
| History | Backfill NSE month-end valuations + 385 closed/merged funds, **trickled over ~2 h**; live feeds at most every 2 h |
| Snapshots | Math monthly + paired on every AI run; AI on every run |
| Overlap | 3Y **weekly** raw + **active-return** (vs Nifty 50) correlation |
| FD baseline | 30% slab (+4% cess) |
| AI after build | 1 blind full sweep + 1 Refresh AI |
| Feature 6 (added during the build) | Tax-smart sell planner: flags with reasons, units to sell, zero-LTCG combinations, least-tax optimizer (FIFO, set-off, FY split) |

## What shipped
1. **Math v2 engine** (0 tokens): CAPM-style category expectation + valuation regime + shrunk alpha + momentum, block-bootstrap ranges, factor-driver chips. Walk-forward backtest (quarterly origins from 2016, tuned on <=2019, scored on 2021+, closed funds included, naive baseline).
2. **Math | AI | Blend** everywhere (Market engine switch, drawer grid with live weight slider, risk map, compare, simulator), divergence tags, frozen ledger with exact-window grading and interim on-track tags.
3. **Compare** 2-4 funds with overlap matrix (raw vs active) and best-diversifier tag.
4. **Simulator**: SIP + step-up, horizon, target, basket, engine, real/nominal, P10-P90 vs post-tax FD, goal odds, rounded split.
5. **Smart alerts** (stored transitions, dismiss/snooze, weekly digest) and the conviction timeline in the drawer.
6. **Sandbox** (sample / manual draft), fully isolated; real uploads exit sandbox.
7. **Sell & tax planner** (Feature 6) with the Rs 1.2L goal.
8. Polish: no hidden columns (sticky fund column), Buy column clearance, Settings section nav + sticky save bar, zoomable risk map with category solo, catalogue-vs-sample fix in Claude's prompt, tracked/eligible/floor funnel.

## Scope trims (agreed)
Monthly CPI (MOSPI current series not cleanly exposed) -> 5% long-run assumption + World Bank latest print; expense ratio/AUM (Kuvera API unreliable) not shown; Brent is context only; USD/INR feeds only the international-fund INR drift.

## Launch snapshot (2026-12-23, after the full history backfill)
Walk-forward backtest, 43 quarterly origins, 678 funds incl. 65 closed/merged, tuned on origins <= 2019
(alpha persistence 0, momentum 0.5), scored on 2021+:

| Horizon | Math rank IC | Naive IC | Math MAE | Naive MAE | In P10-P90 | Top-quintile edge |
|---|---|---|---|---|---|---|
| 1Y | 0.153 | 0.096 | 12.4 | 13.8 | 87% | +1.0 pt/yr |
| 2Y | 0.211 | 0.115 | 9.4 | 10.2 | 87% | +0.8 pt/yr |
| 5Y | 0.218 | 0.030 | 5.2 | 6.0 | 93% | +0.7 pt/yr |

In-sample (2016-19) skill was near zero; Math ran conservative in the 2021+ bull market (realised exceeded
P50 by 4.5-6 pts/yr). First blind AI run: all 845 funds; median AI-Math gap -0.2 pts at 5Y; within-category
rank agreement 0.27 (independent views). First live grades mature Dec 2027 (1Y).


---

# v2.1 (Dec 2026): Simulate for one-time, yearly and retirement money

The ask: Simulate only had a monthly SIP; add one-time (lump) and yearly investing with target
returns (e.g. at least 5% or 7%), a basket suggestion, a complete tax preview by slab or income, and
make it work for retired and FIRE users. Monthly SIP had to stay exactly as it was.

## Decisions (2026-12-24)
| Topic | Decision |
|---|---|
| Tabs | Monthly SIP (unchanged, proven identical on 96 cases) · One-time · Yearly · Withdraw |
| Target | Chips 5/7/9/11% + any custom rate; default = the global floor; CAGR (one-time) or money-weighted (yearly) |
| Best fit | Calmest basket with >= 80% chance of the goal; else the highest chance |
| Calm baskets | Parking (arbitrage), Capital-safe (60 arbitrage / 40 equity savings), Hybrid (60 balanced advantage / 40 equity savings), shown in Simulate only, tagged "below floor" per the global floor |
| Extras | Lump vs STP 6/12 months, yearly tax-free booking, history check on the basket's real funds, loss chance and typical dip |
| Tax input | "I pay tax at __%" (Settings slab) or "work it out from my yearly income + age" (new vs old regime, cheaper one used, unused basic exemption shields gains) |
| Tax rules | Built-in FY 2026-27; weekly Claude check of official sources; changes wait for the user's Apply |
| Withdraw | Retiree 3.5%/30y and FIRE 3%/40y presets; withdrawals rise 6%/yr; optional flexible spending (-10%/+10% guardrails, floor 75%) |

## Research behind it
- Lump sum beat 12-month cost averaging ~68% of the time (Vanguard, 1976-2022); app data 2013-26: a
  6-month STP into the Nifty 50 index fund won 39% of 5-year starts, cost 0.9% on average and softened
  the worst 10% of starts by 3.5%. STP is a regret-reducer, not a return-booster (PrimeInvestor).
- Holding period protects capital: the Nifty 50 index fund lost money in 17% of 1-year windows, 1% of
  3-year and none of 5+ years (app data 2013-26).
- Safe withdrawal in India: 2.8% for 35 years (Balancing Acts), 3.3% for 30 years at 7% return and 7%
  inflation (Dezerv), 3.5% ~90% survival over 30 years (BasuNivesh Monte Carlo). Backtest on real Indian
  funds (regular plans, actual CPI, 2006-2026, <= 18-year windows): worst case 4.3% (Nifty 50 only) to
  6.1% (40-60% equity mixes). India CPI averaged 6.4% (1995-2025).
- Tax: Budget 2026 left FY 2026-27 slabs unchanged; the Rs 12L rebate excludes capital gains; unused
  basic exemption can absorb LTCG (nil other income: Rs 5.25L of LTCG a year tax-free). First weekly
  check (2026-12-24): rules verified against the Finance Act 2026 and Income-tax Act 2025, no changes.

---

# v2.2 (Dec 2026): release for other Claude users

Goal: anyone with a Claude Pro or Max plan clones the repo, opens it in Claude and types
`/launch-dashboard`. No change to the product itself: `src/`, `public/`, `server.js` and `test/`
stayed byte-identical.

| Topic | Decision |
|---|---|
| Command | One `/launch-dashboard` (project skill) does it all; `stop`, `status`, `update` and `doctor` as extra words; plain requests work too. Operations only: it never edits product code |
| Machine check | `npm run doctor`: read-only, uses the app's own Claude detection, reports sign-in method and plan but never the email |
| Installs | Only Node.js (if missing or older than 22.13) and, for desktop-app-only users, the Claude Code CLI; each one asked for first |
| Sign-in | The user signs in to the official Claude Code in their own browser. The app and Claude never handle codes, keys or tokens |
| First run | Five questions (monthly range, floor and horizon, tax slab or income and age, yearly tax-free goal, risk profile) saved through the app's own settings API |
| Product rules in other copies | `CLAUDE.md` opens with a product constitution and a change protocol, so feature requests keep the basics |
| Publishing hygiene | `npm run check:public` blocks private data, secrets, email addresses and personal paths; CI runs tests and the guard on Windows, macOS and Linux with Node 22, 24 and 26 |
| Claude terms | AI stays optional, uses each person's own plan and is never offered as a hosted service |
| Permissions | No pre-approved permissions and no hooks ship in the repo |
| License | MIT |
