// Release guard: run it before anything goes public. It only reads; it changes nothing.
//   npm run check:public               the files git would publish from this repo
//   npm run check:public -- <folder>   every file in a release folder (which must have no .git)
// Exits 1 if it finds private data, secrets, email addresses, personal paths or names. It names the
// file and line, never the secret itself.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FOLDER = process.argv[2] ? path.resolve(process.argv[2]) : null;
const BASE = FOLDER || ROOT;
const MAX_BYTES = 1024 * 1024;
const problems = [];
const flag = (file, line, what) => problems.push({ file, line, what });
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function git(args, input) {
  return execFileSync('git', args, { cwd: ROOT, input, encoding: 'utf8', stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 });
}
function tryGit(args) {
  try {
    return git(args).trim();
  } catch {
    return '';
  }
}
const nulList = (s) => s.split('\0').filter(Boolean);

// ---- which files ---------------------------------------------------------------------------
function filesGitWouldPublish() {
  const all = [...new Set([...nulList(git(['ls-files', '-z'])), ...nulList(git(['ls-files', '-z', '--others', '--exclude-standard']))])];
  // Files marked export-ignore (for example in this copy's private .git/info/attributes) never leave it
  const attrs = git(['check-attr', '-z', '--stdin', 'export-ignore'], all.join('\0') + '\0').split('\0');
  const skip = new Set();
  for (let i = 0; i + 2 < attrs.length; i += 3) if (attrs[i + 2] === 'set') skip.add(attrs[i]);
  return all.filter((f) => !skip.has(f) && fs.existsSync(path.join(ROOT, f)));
}

function filesInFolder(dir) {
  const out = [];
  (function walk(rel) {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (ent.name === '.git') flag(`${r}/`, null, 'git history: a release folder must have none');
        else if (ent.name === 'node_modules') flag(`${r}/`, null, 'node_modules: not part of a release');
        else walk(r);
      } else out.push(r);
    }
  })('');
  return out;
}

// ---- rules ---------------------------------------------------------------------------------
const PATH_RULES = [
  [/^data\//, 'private data folder (data/)'],
  [/(^|\/)\.git$/, 'git link file'],
  [/\.(db|db-wal|db-shm|sqlite|sqlite3)$/i, 'database file'],
  [/(^|\/)\.env(\.|$)/, 'environment file (may hold secrets)'],
  [/\.(pem|key|p12|pfx)$/i, 'key or certificate file'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)/, 'SSH key'],
  [/(^|\/)CLAUDE\.local\.md$/, 'personal Claude notes (CLAUDE.local.md)'],
  [/(^|\/)\.claude\/settings\.local\.json$/, 'local Claude settings'],
  [/\.(log|pid)$/i, 'log or pid file'],
  [/\.(xlsx|xls|csv)$/i, 'spreadsheet outside test/fixtures (a broker export?)', (f) => !f.startsWith('test/fixtures/')],
];

const SECRETS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic key or token'],
  [/\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/, 'API secret key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bAIza[0-9A-Za-z_-]{35}/, 'Google API key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/, 'private key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'JSON web token'],
  [/\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i, 'hard-coded credential'],
  [/\b[A-Z]{3}[ABCFGHJLPT][A-Z][0-9]{4}[A-Z]\b/, 'PAN-like number'],
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const EMAIL_OK = /^(git@github\.com|[^@]+@example\.(com|org|net))$/i;

// Folder paths under a user's home: C:\Users\<name>, /Users/<name>, /home/<name>
const HOME_PATH = /(?:\b[A-Za-z]:[\\/]+Users|\/Users|\/home)[\\/]+([^\\/\s"'`<>|*?:,;)\]]+)/g;
const PLACEHOLDER = /^(you|me|user|username|your-?name|name|public|default|shared|runner|\$.*|%.*%|<.*|\{.*|\.\.\.)$/i;

// This computer's own identity: user name, home folder, git name and email
const IDENTITY = [];
const me = os.userInfo().username;
if (me && me.length >= 3 && !/^(user|admin|administrator|root|runner|ubuntu|vscode|node|codespace)$/i.test(me)) IDENTITY.push([new RegExp(`\\b${esc(me)}\\b`, 'i'), 'your user name on this computer']);
const home = os.homedir();
if (home && home.length > 3) IDENTITY.push([new RegExp(home.split(/[\\/]+/).map(esc).join('[\\\\/]+'), 'i'), 'your home folder path']);
const gitEmail = tryGit(['config', 'user.email']);
if (gitEmail) IDENTITY.push([new RegExp(esc(gitEmail), 'i'), 'your git email']);
const gitName = tryGit(['config', 'user.name']);
if (gitName && gitName.length >= 4) IDENTITY.push([new RegExp(`\\b${esc(gitName)}\\b`, 'i'), 'your git name']);

const mask = (s) => (s.length <= 6 ? '…' : `${s.slice(0, 4)}…`);
const maskEmail = (s) => s.replace(/^[^@]+/, '***');

function scanFile(rel) {
  for (const [re, what, when] of PATH_RULES) if (re.test(rel) && (!when || when(rel))) flag(rel, null, what);
  for (const [re, what] of IDENTITY) if (re.test(rel)) flag(rel, null, `${what} in the file name`);
  const abs = path.join(BASE, rel);
  const st = fs.statSync(abs);
  if (st.size > MAX_BYTES) return flag(rel, null, `larger than 1 MB (${(st.size / 1048576).toFixed(1)} MB): is it meant to be public?`);
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) return; // binary (spreadsheet fixtures, images): only the path rules apply
  const lines = buf.toString('utf8').split(/\r?\n/);
  lines.forEach((text, i) => {
    const seen = new Set(); // each rule reports once per line
    const hit = (key, what) => {
      if (seen.has(key)) return;
      seen.add(key);
      flag(rel, i + 1, what);
    };
    for (const [re, what] of SECRETS) {
      const m = text.match(re);
      if (m) hit(`s:${what}`, `possible ${what} (${mask(m[0])})`);
    }
    for (const m of text.matchAll(EMAIL)) if (!EMAIL_OK.test(m[0])) hit(`e:${m[0]}`, `email address (${maskEmail(m[0])})`);
    for (const m of text.matchAll(HOME_PATH)) if (!PLACEHOLDER.test(m[1])) hit(`h:${m[1]}`, 'path inside a personal home folder');
    for (const [re, what] of IDENTITY) if (re.test(text)) hit(`i:${what}`, what);
  });
}

// Repo only: the ignore rules must keep private files out and let every source file in
function checkIgnoreRules() {
  const ignored = (paths) => {
    try {
      return new Set(nulList(git(['check-ignore', '--no-index', '-z', '--stdin'], paths.join('\0') + '\0')));
    } catch {
      return new Set(); // exit 1: none of them is ignored
    }
  };
  const mustIgnore = ['data/mf.db', 'data/settings.json', 'data/uploads/holdings.xlsx', 'CLAUDE.local.md', '.env', '.claude/settings.local.json', 'holdings.xlsx', 'tradebook.csv'];
  const ig = ignored(mustIgnore);
  for (const p of mustIgnore) if (!ig.has(p)) flag('.gitignore', null, `should keep ${p} out of git`);
  const source = [];
  for (const dir of ['src', 'public', 'scripts', 'test', '.claude', '.github']) {
    if (!fs.existsSync(path.join(ROOT, dir))) continue;
    for (const ent of fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })) {
      if (!ent.isFile() || !/\.(m?js|cjs|json|html|css|svg|md|py|ya?ml)$/i.test(ent.name)) continue;
      source.push(path.relative(ROOT, path.join(ent.parentPath ?? ent.path, ent.name)).split(path.sep).join('/'));
    }
  }
  const lost = ignored(source.filter((f) => f !== '.claude/settings.local.json'));
  for (const f of lost) flag(f, null, 'source file ignored by git: it would be missing from the release');
}

// ---- run -----------------------------------------------------------------------------------
let files;
if (FOLDER) {
  if (!fs.existsSync(FOLDER) || !fs.statSync(FOLDER).isDirectory()) {
    console.error(`Not a folder: ${FOLDER}`);
    process.exit(2);
  }
  files = filesInFolder(FOLDER);
  if (!files.includes('package.json')) flag('package.json', null, 'missing: is this the app folder?');
} else {
  try {
    files = filesGitWouldPublish();
  } catch {
    console.error('git is not available here. Check a folder instead: npm run check:public -- <folder>');
    process.exit(2);
  }
  checkIgnoreRules();
}
for (const f of files) scanFile(f);

console.log('MF Compass · release check');
console.log(FOLDER ? `Folder: ${FOLDER} (${files.length} files)` : `Files git would publish from this repo: ${files.length}`);
if (!problems.length) {
  console.log('✓ No private data, secrets, email addresses or personal paths found.');
} else {
  console.log(`✗ ${problems.length} problem${problems.length > 1 ? 's' : ''}:`);
  for (const p of problems.slice(0, 80)) console.log(`  ${p.file}${p.line ? `:${p.line}` : ''}  ${p.what}`);
  if (problems.length > 80) console.log(`  …and ${problems.length - 80} more`);
  console.log('Fix these before anything is published.');
  process.exitCode = 1;
}
