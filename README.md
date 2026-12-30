# MF Compass

A private dashboard for Indian mutual funds that runs on your own computer, set up and run for you
by Claude. It ranks every qualifying fund by projected return over 1, 2 and 5 years, tracks your
Zerodha portfolio from Console exports, plans each month's lump sum and helps you book tax-free
long-term gains every year (₹1.2L by default). A statistical model does the ranking. Claude, through
your own Claude Code sign-in, can add market research and fund-by-fund judgement on top.

> **Estimates, not advice.** Projections are statistical and AI estimates, not guarantees. MF
> Compass is not a SEBI-registered adviser and doesn't give investment advice. Every buy and sell
> decision is yours. The app never places orders; it only links to Zerodha Coin.

## Get started
1. **Have Claude Code** with a paid Claude plan such as Pro or Max. It runs in the Claude desktop
   app (Code tab), in a terminal or in VS Code. No Claude Code yet? Follow the
   [quickstart](https://code.claude.com/docs/en/quickstart), or install it from a terminal:
   - macOS, Linux, WSL: `curl -fsSL https://claude.ai/install.sh | bash`
   - Windows PowerShell: `irm https://claude.ai/install.ps1 | iex`

   Then run `claude` once and sign in with your own Claude account in the browser.
2. **Get this repo:** `git clone https://github.com/rmkr-dev/mutualfund-dashboard`, or use
   Code > Download ZIP and unzip it.
3. **Open the folder in Claude:**
   - terminal: `cd mutualfund-dashboard`, then `claude`;
   - desktop app or VS Code: open the folder.
4. Type **`/launch-dashboard`**.

Claude then:
- checks your computer and proposes the leanest installs, asking before each one;
- helps you sign in to your own Claude in your browser (it never sees your password or tokens);
- starts the dashboard at http://localhost:4321 and asks five setup questions;
- shows you how to load your portfolio.

Later, `/launch-dashboard` starts or opens it. Add `stop`, `status`, `update` or `doctor` for the
rest, or just ask in plain words ("stop MF Compass").

## Requirements
- **Node.js 22.13 or newer** (24 LTS recommended). That's all: no npm packages, no build step, no
  Docker, no database server.
- About 100 MB of disk for data, and an internet connection for public market data.
- Windows, macOS or Linux.
- Optional:
  - Claude Code signed in to your own paid Claude plan, for the AI track. Desktop-app users may
    need the CLI; `/launch-dashboard` checks.
  - Git, for one-command updates.

## Pages
- **Market:** every Direct-Growth equity, hybrid, index and fund-of-funds scheme with 3+ years of
  history (or a ★ rising star), ranked by **Blend, Math or AI** over 1, 2 or 5 years. Funds under
  your floor are hidden. It also has:
  - a macro strip (10Y, repo, CPI, ₹/$, Brent, index P/E);
  - an honest **Math vs reality** backtest card;
  - Claude's market view and a zoomable risk map;
  - compare toggles and "Coin ↗" links.
- **Fund drawer:** Math, AI and Blend for each horizon, with a blend slider and
  `diverges`/`aligned` tags. It shows why Math says what it says, Claude's rationale, a reality check,
  a conviction timeline, growth vs Nifty, ranges and peers.
- **Compare:** 2–4 funds head to head, with an overlap matrix (shared bets vs plain co-movement).
- **Simulate:** four tabs.
  - **Monthly SIP:** step-up and goal odds.
  - **One-time:** a lump sum or an STP, the chance of beating 5/7/9/11% or any rate, and tax-free
    yearly booking.
  - **Yearly:** a lump sum each year.
  - **Withdraw:** income from a corpus for retirement or FIRE, the chance it lasts, a safe monthly
    amount and flexible spending.

  Every tab compares a post-tax FD and suggests the calmest basket that reaches your goal. It also
  checks real history and shows the tax year by year, from your slab or from your income and age
  (new vs old regime).
- **Portfolio:** your Zerodha Console uploads, or an isolated **sandbox** (a sample book or a manual
  draft). It shows:
  - holdings and drift;
  - a no-sell monthly plan;
  - the **Sell & tax** planner: zero-tax harvests, least-tax cash raising and your yearly tax-free
    goal;
  - health checks and history.
- **Settings:** everything tunable, with data health (feeds, backfill, backtest, ledger) and
  Claude's run log.

## Privacy
- **It runs only on your computer.** The server listens on 127.0.0.1, answers only to localhost and
  needs a special header for any change, so websites and other devices can't reach it.
- **Your data stays in `data/`** in this folder: database, uploads, settings, logs. Git ignores it,
  and the app never sends it anywhere.
- **No broker login, ever.** Portfolio data comes only from Zerodha Console files you export and
  upload yourself.
- **No API keys.** Claude runs through the official Claude Code CLI signed in to your own account.
  The app never sees or stores your tokens.
- **What leaves your computer:**
  - requests for public market data;
  - if you use the AI features, prompts sent to Claude through your own Claude Code. Market
    research sends fund facts, market data and your settings (floor, risk profile, monthly range,
    goal). The portfolio review, sent only when you press it, includes your holdings: fund names,
    amounts, gains and units, never your name or account ID.

## Claude use
- **AI is optional.** The Math track and every page work without it.
- **It uses your own Claude plan** and counts toward its limits. Measured runs:
  - Refresh AI: about 1–1.5 minutes.
  - A full sweep of every fund: about 14 minutes, in around 20 batches.
  - The automatic weekly check of India's tax rules: about 1 minute, only while you're signed in.

  On Pro, a lighter model in Settings > Claude stretches your limits.
- **Your own sign-in, for your own use.** Each person signs in to the official, unmodified Claude
  Code with their own subscription. Please don't host MF Compass as a service for other people or
  share a sign-in. See Anthropic's
  [Claude Code legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).

## Data sources
Public sources only:
- AMFI: daily NAVs and history;
- mfapi.in: full fund history;
- NSE: index valuation files;
- RBI, FRED, Frankfurter and the World Bank: macro data.

The benchmark is the UTI Nifty 50 Index Fund, as a stand-in for the Nifty 50 TRI. The app is polite
to every source: prices once a day, feeds at most every 2 hours, and a one-time history download of
about 2 hours at one request every 14 seconds. It uses an honest user agent and no scraping tricks.

## FAQ
**Do I need a Zerodha account?** No. Market, Compare and Simulate don't need a portfolio, and the
sample and draft books let you try the portfolio pages. Imports read Zerodha Console exports today.

**What does it cost?** The app is free and open source (MIT). AI features use your own Claude plan.

**Does it keep running when I close Claude?** It runs in the background of the Claude session that
started it. If that session ends, run `/launch-dashboard` again. You can also run `npm start` in a
terminal yourself.

**Can I open it from my phone, or share it?** No. It's local-only by design.

**Can Claude add features to my copy?** Yes. `CLAUDE.md` gives Claude the product rules to keep
(privacy, no credentials, estimates not advice, honest backtests), so new features are added without
breaking them.

**How do I update?** `/launch-dashboard update`. Your `data/` folder is never touched.

## Uninstall
1. Run `/launch-dashboard stop`.
2. Delete the desktop shortcut, if you made one.
3. Delete this folder. `data/` inside it holds your uploads and settings.

Node, Claude Code and Git stay installed unless you remove them.

## For developers
- Commands: `npm start` · `npm run stop` · `npm run status` · `npm run doctor` · `npm test` ·
  `npm run check:public`. The release guard runs before anything is published.
- Architecture and rules: [CLAUDE.md](CLAUDE.md). Product decisions:
  [docs/PRD.md](docs/PRD.md).
- Security: [SECURITY.md](SECURITY.md). License: [MIT](LICENSE).
