# Security

MF Compass is a local, single-user app. Its protections:
- **Only this computer can reach it.** The server listens on 127.0.0.1 and rejects requests whose
  Host header isn't `localhost` or `127.0.0.1` on its port (a DNS-rebinding guard). Every API call
  that changes something must carry an `x-mf: 1` header (a cross-site request guard).
- **No credentials.** Claude runs through the official Claude Code CLI with the user's own sign-in.
  The app passes no API keys, strips `CLAUDE*` and `ANTHROPIC*` environment variables from that
  child process and gives it no shell or file tools.
- **No broker logins.** Portfolio data arrives only as files the user exports and uploads.
- **Private data stays private.** The database, uploads, settings and logs live in `data/`, which
  git ignores. `npm run check:public` checks a copy for private data, secrets, email addresses and
  personal paths before it is published.

## Reporting a vulnerability
Please report it privately through GitHub: open this repository's **Security** tab and choose
**Report a vulnerability**. Please:
- don't open a public issue for a security problem;
- leave anyone's real portfolio data out of the report.

If that option isn't there, open an issue that says only that you have a security problem to report,
without details, and wait for a reply.

## Scope
**In scope:**
- anything that lets another computer, a website or another user reach the app or its data;
- anything that moves data out of `data/` unexpectedly;
- anything that makes the app use credentials it shouldn't.

**Out of scope:**
- problems that need someone who already controls the user's computer or account;
- the public data sources themselves.
