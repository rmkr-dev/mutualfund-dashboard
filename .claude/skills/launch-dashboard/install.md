# Installing what MF Compass needs (ask first, every time)

MF Compass needs only **Node.js 22.13 or newer**. Claude Code is optional, for the AI features. Git
is optional, for one-command updates. There are no npm packages to install.

Before any install, say:
- what it is and why it's needed;
- the exact command;
- that it's the official source.

Run it only after a clear yes. If they'd rather do it themselves, give them the command or the
official download page.

Afterwards, run `npm run doctor` again. A new terminal, or restarting Claude, may be needed before
a fresh install shows up on PATH.

## Node.js (current LTS: 24 or newer)
- **Windows:** `winget install OpenJS.NodeJS.LTS`, or the Windows installer from
  https://nodejs.org.
- **macOS:** the macOS installer from https://nodejs.org. With Homebrew, `brew install node@24`
  works too; then follow Homebrew's note on putting it on PATH.
- **Linux:** follow https://nodejs.org/en/download (for example with nvm). Distro packages are often
  older than 22.13, so check `node --version` afterwards.

## Claude Code CLI (only if doctor can't find it)
People who use Claude in a terminal or VS Code already have it. Desktop-app users may not, and the
dashboard needs the CLI to run Claude in the background. Use the native installer:
- **Windows (PowerShell):** `irm https://claude.ai/install.ps1 | iex`
- **macOS, Linux, WSL:** `curl -fsSL https://claude.ai/install.sh | bash`

It installs to `~/.local/bin`, where the app looks first. On Windows, avoid the npm package: the
app can't launch its `claude.cmd` wrapper.

Then they sign in themselves, in their own terminal window: `claude auth login`, and approve in
the browser that opens. Never run it for them, and never take a code, key or token in the chat.
`npm run doctor` then shows the sign-in method and plan, never the email. Claude Code works with
a paid Claude plan such as Pro or Max.

## Git (optional)
- **Windows:** `winget install Git.Git`
- **macOS:** `xcode-select --install`, or `brew install git`.
- **Linux:** the distro's package, for example `sudo apt install git`.

Without Git everything still works; updates just mean downloading the repo again.

## Never
- No global npm packages.
- No Docker and no database server.
- No Python or browser extensions.
- No admin rights beyond what an official installer itself asks for.
