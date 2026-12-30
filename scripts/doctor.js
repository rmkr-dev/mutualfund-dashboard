// Machine check for MF Compass. Read-only: it installs, starts and changes nothing in the repo or
// your data. It uses the app's own Claude detection, so it checks exactly what the app will use.
//   npm run doctor               checklist
//   npm run doctor -- --json     the same as JSON (for Claude)
//   npm run doctor -- --offline  skip the one network check (is AMFI reachable?)
// Respects PORT and MF_DATA_DIR like the app. Exit 0 when nothing blocks `npm start`, else 1.
// Testing the launch flow: MF_DOCTOR_SIMULATE=old-node,no-claude,signed-out,amfi-down
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.MF_DATA_DIR ? path.resolve(process.env.MF_DATA_DIR) : path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 4321);
const MIN_NODE = [22, 13, 0];
const AMFI = 'https://portal.amfiindia.com/spages/NAVAll.txt';
const UA = 'MFCompass-doctor/1.0 (local machine check)';
const args = new Set(process.argv.slice(2));
const SIM = new Set((process.env.MF_DOCTOR_SIMULATE || '').split(',').map((s) => s.trim()).filter(Boolean));

const checks = [];
const add = (id, status, label, fix = null) => checks.push({ id, status, label, fix });
const home = os.homedir();
const tidy = (p) => {
  if (!p) return p;
  const rel = path.relative(ROOT, p);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  return home && p.toLowerCase().startsWith(home.toLowerCase()) ? `~${p.slice(home.length)}` : p;
};
function run(cmd, argv, opts = {}) {
  try {
    return execFileSync(cmd, argv, { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], ...opts }).trim();
  } catch {
    return null;
  }
}
const gte = (v, min) => {
  for (let i = 0; i < 3; i++) if ((v[i] || 0) !== min[i]) return (v[i] || 0) > min[i];
  return true;
};

// ---- system --------------------------------------------------------------------------------
function osName() {
  if (process.platform === 'win32') return `Windows ${Number(os.release().split('.')[2]) >= 22000 ? 11 : 10}`;
  if (process.platform === 'darwin') return `macOS ${run('sw_vers', ['-productVersion']) || os.release()}`;
  try {
    const m = fs.readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?([^"\n]+)/m);
    if (m) return m[1];
  } catch {
    /* not there */
  }
  return `${os.type()} ${os.release()}`;
}
let freeGb = null;
try {
  const s = fs.statfsSync(ROOT);
  freeGb = (s.bavail * s.bsize) / 1e9;
} catch {
  /* older Node */
}
const system = { os: osName(), arch: os.arch(), freeGb: freeGb == null ? null : Math.round(freeGb) };
add('system', freeGb != null && freeGb < 1 ? 'warn' : 'ok', `${system.os} ${system.arch}${freeGb == null ? '' : ` · ${system.freeGb} GB free`}`, freeGb != null && freeGb < 1 ? 'Free up some disk space: the data grows to about 100 MB' : null);

// ---- files ---------------------------------------------------------------------------------
const needed = ['package.json', 'server.js', 'src/config.js', 'src/db.js', 'src/data/sync.js', 'src/engine/math.js', 'public/index.html', 'public/js/app.js'];
const missing = needed.filter((f) => !fs.existsSync(path.join(ROOT, f)));
if (missing.length) add('files', 'fail', `App files missing: ${missing.join(', ')}`, 'Download or clone the repo again');

// ---- Node and npm --------------------------------------------------------------------------
const nodeVer = SIM.has('old-node') ? '20.11.0' : process.versions.node;
const nodeOk = gte(nodeVer.split('.').map(Number), MIN_NODE);
let sqlite = false;
if (nodeOk && !SIM.has('old-node')) {
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (String(rest[0]?.type ?? rest[0]) === 'ExperimentalWarning' ? undefined : emit.call(process, w, ...rest));
  try {
    await import('node:sqlite');
    sqlite = true;
  } catch {
    /* missing */
  }
  process.emitWarning = emit;
}
const node = { version: nodeVer, ok: nodeOk && sqlite, sqlite };
if (!nodeOk) add('node', 'fail', `Node.js ${nodeVer}: MF Compass needs ${MIN_NODE.slice(0, 2).join('.')} or newer`, 'Install Node.js 24 LTS (or newer LTS)');
else if (!sqlite) add('node', 'fail', `Node.js ${nodeVer}: built-in SQLite (node:sqlite) not available`, 'Install the official Node.js 24 LTS build');
else add('node', 'ok', `Node.js ${nodeVer} · built-in SQLite OK`);

let npmVer = null;
try {
  npmVer = execSync('npm --version', { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {
  /* missing */
}
add('npm', npmVer ? 'ok' : 'warn', npmVer ? `npm ${npmVer}` : 'npm not found', npmVer ? null : 'npm comes with Node.js; reinstall Node, or run: node --disable-warning=ExperimentalWarning server.js');

// ---- git -----------------------------------------------------------------------------------
const gitRaw = run('git', ['--version']);
const git = { version: gitRaw?.match(/\d+\.\d+(\.\d+)?/)?.[0] || null, clone: false, changes: null, dataIgnored: null };
if (git.version) {
  const top = run('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT });
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  git.clone = !!top && same(path.resolve(top), ROOT);
  if (git.clone) {
    git.changes = (run('git', ['status', '--porcelain'], { cwd: ROOT }) || '').split('\n').filter(Boolean).length;
    try {
      execFileSync('git', ['check-ignore', '-q', '--no-index', 'data/mf.db'], { cwd: ROOT, stdio: 'ignore', windowsHide: true });
      git.dataIgnored = true;
    } catch {
      git.dataIgnored = false;
    }
  }
}
if (!git.version) add('git', 'warn', 'Git not installed: fine, but updates mean downloading the repo again', 'Optional: install Git for one-command updates');
else if (!git.clone) add('git', 'ok', `Git ${git.version} · this copy is a download, not a clone: updates mean downloading again`);
else if (git.dataIgnored === false) add('git', 'fail', `Git ${git.version} · data/ is NOT ignored by git: your portfolio could be committed`, 'Restore the repo .gitignore (it must contain /data/)');
else add('git', 'ok', `Git ${git.version} · ${git.changes ? `${git.changes} local change${git.changes > 1 ? 's' : ''}` : 'repo unmodified'}`);

// ---- data folder ---------------------------------------------------------------------------
function folderBytes(dir) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      n += e.isDirectory() ? folderBytes(p) : fs.statSync(p).size;
    }
  } catch {
    /* none */
  }
  return n;
}
const data = {
  dir: tidy(DATA_DIR),
  hasDb: fs.existsSync(path.join(DATA_DIR, 'mf.db')),
  hasSettings: fs.existsSync(path.join(DATA_DIR, 'settings.json')),
  mb: Math.round(folderBytes(DATA_DIR) / 1e6),
};
let settings = {};
try {
  settings = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8'));
} catch {
  /* first run */
}

// ---- Claude Code (the app's own detection and sign-in check) --------------------------------
const claude = { installed: false, path: null, version: null, loggedIn: false, method: null, subscription: null };
if (!SIM.has('no-claude')) {
  try {
    const cli = await import('../src/ai/claudeCli.js');
    const st = await cli.authStatus(settings);
    Object.assign(claude, { installed: st.installed, path: st.path, loggedIn: st.loggedIn, method: st.method, subscription: st.subscription });
    if (st.path) claude.version = run(st.path, ['--version'], { cwd: cli.SANDBOX, env: cli.cleanEnv() })?.match(/\d+\.\d+\.\d+/)?.[0] || null;
  } catch {
    /* treat as not installed */
  }
}
if (SIM.has('signed-out')) Object.assign(claude, { loggedIn: false, method: null, subscription: null });
if (!claude.installed) add('claude', 'warn', 'Claude Code CLI not found: the dashboard works, AI features stay off', 'Install Claude Code (native installer), then sign in');
else {
  add('claude', 'ok', `Claude Code ${claude.version || ''} · ${tidy(claude.path)}`.replace('  ', ' '));
  const plan = [claude.method, claude.subscription].filter(Boolean).join(' · ');
  if (!claude.loggedIn) add('signin', 'warn', 'Claude Code is not signed in: AI features stay off', 'You run in your own terminal: claude auth login (approve in your browser)');
  else if (claude.method && claude.method !== 'claude.ai') add('signin', 'warn', `Signed in to Claude (${plan}): AI runs use that account, not a Pro/Max plan`, 'To use your plan instead: claude auth login');
  else add('signin', 'ok', `Signed in to Claude (${plan})`);
}

// ---- the app's port ------------------------------------------------------------------------
const app = { running: false, url: `http://localhost:${PORT}`, version: null, navDate: null, syncing: null, portBusy: false };
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/status`, { signal: AbortSignal.timeout(2500) });
  const s = await r.json();
  if (s?.app === 'MF Compass') {
    Object.assign(app, { running: true, version: s.version, navDate: s.navDay == null ? null : new Date(s.navDay * 86400000).toISOString().slice(0, 10), syncing: s.sync?.running ? `${s.sync.phase}: ${s.sync.message || ''}`.trim() : null });
  } else app.portBusy = true;
} catch {
  app.portBusy = !(await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(PORT, '127.0.0.1', () => srv.close(() => resolve(true)));
  }));
}
if (app.running) add('app', 'ok', `MF Compass ${app.version} running at ${app.url}${app.navDate ? ` · NAV ${app.navDate}` : ''}${app.syncing ? ` · syncing (${app.syncing})` : ''}`);
else if (app.portBusy) add('app', 'fail', `Port ${PORT} is used by another program`, `Close that program, or start MF Compass on another port (PORT=${PORT + 1})`);
else add('app', 'ok', `Port ${PORT} free · MF Compass not running`);

// ---- network: one HEAD request to AMFI -----------------------------------------------------
const network = { amfi: null };
if (!args.has('--offline')) {
  if (SIM.has('amfi-down')) network.amfi = false;
  else {
    try {
      await fetch(AMFI, { method: 'HEAD', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
      network.amfi = true;
    } catch {
      network.amfi = false;
    }
  }
  add('amfi', network.amfi ? 'ok' : 'warn', network.amfi ? 'AMFI reachable (daily fund prices)' : 'AMFI not reachable: the first data sync needs internet', network.amfi ? null : 'Check your internet connection; the app retries on its own');
}

// ---- report --------------------------------------------------------------------------------
const ready = !checks.some((c) => c.status === 'fail');
const firstRun = !data.hasDb;
if (args.has('--json')) {
  console.log(JSON.stringify({ ready, firstRun, setupDone: data.hasSettings, port: PORT, url: app.url, checks, system, node, npm: { version: npmVer }, git, claude: { ...claude, path: tidy(claude.path) }, app, data, network }, null, 2));
} else {
  const icon = { ok: '✓', warn: '!', fail: '✗' };
  console.log('MF Compass · machine check');
  for (const c of checks) console.log(`${icon[c.status]} ${c.label}${c.fix ? `\n    → ${c.fix}` : ''}`);
  console.log(firstRun ? 'First run: no data yet (the first sync takes about 5 minutes)' : `Data: ${data.mb} MB in ${data.dir}${path.isAbsolute(data.dir) || data.dir.startsWith("~") ? "" : "/"}${data.hasSettings ? '' : ' · setup questions not answered yet'}`);
  console.log(!ready ? 'Fix the ✗ items before starting.' : app.running ? `Ready: open ${app.url}` : 'Ready to start: npm start (or ask Claude: /launch-dashboard)');
}
process.exitCode = ready ? 0 : 1;
