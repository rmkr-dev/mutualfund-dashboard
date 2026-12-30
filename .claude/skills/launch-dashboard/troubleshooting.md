# Troubleshooting

Start with `npm run doctor` and `npm run status`. Logs are in `data/logs/`. They're private: read
them here and never paste them anywhere public.

| Symptom | What to do |
|---|---|
| Port 4321 is used by another program | Run `npm run status`. If it's MF Compass already, just open it. If it's another program, ask before closing anything. Or use another port: `PORT=4322 npm start` (PowerShell: `$env:PORT=4322; npm start`), then that port in the URL and shortcut |
| The page doesn't load | Check that it's running (`npm run status`). Use http://localhost:4321 exactly: the app answers only on this computer, and only to localhost |
| The first sync is slow or stuck | It takes about 5 minutes and needs internet; `npm run status` shows the phase. AMFI publishes new prices around 9 pm IST, so earlier in the day yesterday's are the newest |
| Feeds show `stale` | A public source didn't answer. The app keeps the last values and retries, never more often than every 2 hours |
| Errors about `node:sqlite` | Node is older than 22.13: install the current LTS (install.md) |
| Claude Code not found | Install the CLI with the native installer (install.md). If it's somewhere unusual, enter its full path in Settings > Claude > Claude Code path |
| Claude not signed in | They run `claude auth login` in their own terminal and approve in the browser. The app checks again within a minute |
| AI run fails: model not available | The app retries with the account's default model. To choose one, type a model name such as `sonnet` in Settings > Claude > Model |
| AI run fails: usage limit | Their plan's limit is reached and resets on its own. Lighter models, and Refresh AI instead of a full sweep, use less |
| Upload rejected | Use the XLSX or CSV exactly as Console gives it (not .xls, not edited). The error names the columns it expected |
| Settings look wrong | Settings > Reset all restores every default (portfolio and Claude history stay). Ask before resetting |
| They want a clean start | Ask first. Stop the app, then they rename or delete `data/` themselves; the next start is a first run. Their uploads are inside it |

## Uninstall
1. Stop the app with `npm run stop`.
2. They delete the shortcut, if any.
3. They delete the folder. Tell them first that `data/` inside it holds their uploads and settings.

Nothing else was installed except what they approved (Node, Claude Code, Git). They can keep those
or remove them the usual way.
