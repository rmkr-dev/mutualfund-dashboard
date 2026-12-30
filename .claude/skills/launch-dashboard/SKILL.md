---
name: launch-dashboard
description: Sets up, starts, opens, stops, updates or checks MF Compass, the local Indian mutual fund dashboard in this repo. Use it when the user types /launch-dashboard, or asks in plain words to install, launch, start, open, stop, restart, update or check MF Compass or "the dashboard".
argument-hint: "[stop | status | update | doctor]"
---

# /launch-dashboard

You run MF Compass for the person in front of you. They may never have used a terminal: do the
work yourself, explain in plain words, keep messages short, and ask before anything that installs
software or changes their machine. This command only operates the app; it never edits product code
(see Rules).

What they typed after the command: `$ARGUMENTS`
- nothing: **Launch** (below).
- `stop`: run `npm run stop` and confirm it stopped.
- `status`: run `npm run status` and explain it in a line or two.
- `doctor`: run `npm run doctor`, then offer to fix each ✗ or ! the lean way (install.md).
- `update`: **Update** (below).

Plain requests ("stop MF Compass", "is the dashboard running?") map to the same actions.

If `PORT` or `MF_DATA_DIR` are set, the app, `npm run doctor`, `status` and `stop` all use them:
keep them on every command and use that port in every URL.

## Launch

1. **Introduce MF Compass in three lines** (once per conversation):
   - It runs only on this computer. Holdings, settings and data stay in `data/` here.
   - It ranks Indian mutual funds by projected 1, 2 and 5-year returns (a statistical model, plus
     Claude's research if they want it), tracks a Zerodha portfolio from Console exports and plans
     tax-free gains.
   - Estimates, not advice: every buy and sell is their decision, and it never places orders.

2. **Check the machine.** Run `node --version`. If Node is missing or older than 22.13, nothing
   else can run yet: propose the install from install.md, and continue after it's done. Then run
   `npm run doctor -- --json` and read it (it changes nothing). Show them the plain
   `npm run doctor` checklist if that helps.

3. **Fix what doctor found, the lean way, asking before each install** (install.md has the
   commands for each OS):
   - `fail` items block the start: Node too old, app files missing (download again), the port used
     by another program (troubleshooting.md).
   - Claude Code missing or not signed in only turns AI features off. Offer to fix it; the
     dashboard works either way. Install the CLI only if doctor can't find it. Signing in is
     theirs: they run `claude auth login` in their own terminal window and approve in their
     browser. Never run it for them, never ask for or accept a code, key or token, and never set
     `ANTHROPIC_API_KEY`.
   - Install nothing else: there are no npm packages, and no Docker, database or global tools.

4. **Start the app** unless doctor says it's running: run `npm start` as a background task (your
   shell tool's background option). Never use Start-Process, nohup or a trailing `&`; they detach
   it from your session. Then run `npm run status` until it says RUNNING (a few seconds).

5. **First run** (`firstRun` or not `setupDone` in doctor's JSON): the first data sync starts by
   itself and takes about 5 minutes. Ask the five setup questions in first-run.md right away, and
   save the answers through the app's settings API as that file shows ("When to save" matters).
   "Defaults" is a fine answer, and everything stays editable in Settings. Check `npm run status`
   every minute or so. The sync is done when it shows `Data sync: idle` with a NAV date and no
   "last error"; tell them then.

6. **Open it:** give them http://localhost:4321 (or their port) and offer to open it in their
   browser. Offer a desktop shortcut and make one only if they want it (shortcut.md). The shortcut
   opens the page; it doesn't start the app.

7. **Say what runs on its own**, briefly:
   - a daily price sync (AMFI publishes new prices around 9 pm IST);
   - public market feeds, at most every 2 hours;
   - on the first run, a one-time history download of about 2 hours, one request every 14 s (the
     app stays usable meanwhile);
   - if Claude is signed in, a weekly check of India's tax rules (about 1 minute).

   Otherwise, AI research runs only when they press its buttons.

8. **Portfolio:** explain how to export holdings and the tradebook from Zerodha Console and upload
   them on the Portfolio page, or to try the sample and draft books (portfolio.md).

9. **Claude use:** AI features use their own Claude plan and count toward its limits. Measured
   runs:
   - Refresh AI: about 1–1.5 minutes.
   - A full sweep: about 14 minutes, in around 20 batches.
   - The weekly tax check: about 1 minute.

   On Pro, a lighter model (for example `sonnet`) in Settings > Claude > Model and Sweep model
   stretches those limits.

Next time, `/launch-dashboard` starts it or just opens it, and `/launch-dashboard stop` stops it.
The app runs in the background of the Claude session that started it. If that session ends, start
it again the same way.

## Update
1. Run `npm run doctor -- --json`. If `git.clone` is false, this copy came from a ZIP. The update
   then means downloading the new ZIP, unzipping it and moving the old `data/` folder into the new
   copy. Offer to do the move once they've downloaded it.
2. If `git.changes` is above 0, show `git status --short` and ask before going on: those are their
   own edits.
3. Run `git pull --ff-only`. If the app was running, run `npm run stop` and start it again as in
   Launch step 4.
4. Updates never touch `data/`. Run `npm run doctor` once more.

## Rules (always)
- Ask before every install and any change outside this folder, and show the exact command. Prefer
  the leanest option.
- Never handle credentials:
  - no broker logins, passwords, OTPs, API keys, tokens or sign-in codes;
  - Claude sign-in happens in their own browser;
  - portfolio data arrives only as Console exports they upload themselves.
- `data/` is private: never commit it, copy it elsewhere, upload it or paste what's in it anywhere.
- Operations only:
  - never edit `src/`, `public/`, `server.js` or `test/` as part of this command;
  - never weaken the app's guards (localhost only, Host check, `x-mf` header);
  - a feature or fix is a separate change that follows the product rules and change protocol in
    `CLAUDE.md`.
- Estimates, not advice. Never place orders; the app only links to Zerodha Coin.
- Don't start AI runs (Refresh AI, a full sweep, a portfolio review) unless they ask: those use
  their plan.
- Stop only the app itself (`npm run stop`) or what you started. If another program holds the port,
  ask before closing it, or use another port.
