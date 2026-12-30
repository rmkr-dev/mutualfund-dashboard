// Runs Claude through the locally installed Claude Code CLI in headless (-p) mode, signed in
// with the user's Claude Pro account. No API key involved.
//
// Safety: the child gets only WebSearch/WebFetch (no shell, no file edits), runs in an empty temp
// folder (so no project CLAUDE.md is picked up), and gets an environment stripped of every
// CLAUDE*/ANTHROPIC* variable so it uses its own Pro login - never an API key or a parent session.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude';
export const SANDBOX = path.join(os.tmpdir(), 'mf-compass-ai');
fs.mkdirSync(SANDBOX, { recursive: true });

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function locateClaude(settings) {
  const cands = [];
  if (settings?.ai?.claudePath) cands.push(settings.ai.claudePath);
  cands.push(path.join(os.homedir(), '.local', 'bin', EXE));
  for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir) cands.push(path.join(dir, EXE));
  if (process.env.APPDATA) {
    // Copy bundled with the Claude desktop app (versioned folders) as a last resort
    const base = path.join(process.env.APPDATA, 'Claude', 'claude-code');
    try {
      const versions = fs.readdirSync(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) {
        const vdir = path.join(base, v);
        for (const sub of fs.readdirSync(vdir)) cands.push(path.join(vdir, sub, EXE));
      }
    } catch {
      /* not installed */
    }
  }
  return cands.find(isFile) || null;
}

export function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC)/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

export function authStatus(settings) {
  const exe = locateClaude(settings);
  if (!exe) return Promise.resolve({ installed: false, loggedIn: false, path: null });
  return new Promise((resolve) => {
    execFile(exe, ['auth', 'status', '--json'], { cwd: SANDBOX, env: cleanEnv(), timeout: 25000, windowsHide: true }, (err, stdout) => {
      let j = null;
      try {
        j = JSON.parse(stdout);
      } catch {
        /* not JSON */
      }
      resolve({
        installed: true,
        path: exe,
        loggedIn: !!j?.loggedIn,
        method: j?.authMethod || null,
        subscription: j?.subscriptionType || j?.subscription || null,
        error: !j && err ? String(err.message).slice(0, 200) : null,
      });
    });
  });
}

/** Pull a JSON object out of a model reply (handles ```json fences and surrounding prose). */
export function extractJson(text) {
  if (text == null) return null;
  if (typeof text === 'object') return text;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * @returns Promise<{data, text, costUsd, durationMs, usage, model, turns}>
 */
export function runClaude({ settings, prompt, systemPrompt, model, allowWeb = false, jsonSchema, timeoutMs, maxTurns, effort, onChild }) {
  const exe = locateClaude(settings);
  if (!exe) return Promise.reject(new Error('Claude Code CLI not found. Ask Claude to install it, or set its path in Settings.'));
  const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands', '--max-turns', String(maxTurns || 20)];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push('--tools', allowWeb ? 'WebSearch,WebFetch' : '');
  if (allowWeb) args.push('--allowedTools', 'WebSearch', 'WebFetch');
  if (systemPrompt) args.push('--system-prompt', systemPrompt);
  if (jsonSchema) args.push('--json-schema', JSON.stringify(jsonSchema));

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(exe, args, { cwd: SANDBOX, env: cleanEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    onChild?.(child);
    let out = '';
    let err = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill();
    }, timeoutMs || 900000);
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killed) return reject(new Error(child.cancelled ? 'Cancelled' : `Claude did not finish within ${Math.round((timeoutMs || 900000) / 60000)} minutes`));
      let j = null;
      try {
        j = JSON.parse(out.trim());
      } catch {
        const lastLine = out.trim().split(/\r?\n/).pop();
        try {
          j = JSON.parse(lastLine);
        } catch {
          /* fallthrough */
        }
      }
      if (!j) return reject(new Error(`Claude Code returned no JSON (exit ${code}). ${(err || out).trim().slice(-400)}`));
      if (j.is_error || (j.subtype && j.subtype !== 'success')) {
        const msg = String(j.result || j.error || j.subtype || 'unknown error');
        return reject(Object.assign(new Error(`Claude Code: ${msg.slice(0, 400)}`), { cli: j }));
      }
      const data = j.structured_output ?? extractJson(j.result);
      resolve({
        data,
        text: j.result,
        costUsd: j.total_cost_usd ?? null,
        durationMs: j.duration_ms ?? Date.now() - started,
        usage: j.usage || null,
        model: j.modelUsage ? Object.keys(j.modelUsage).join(', ') : model || 'default',
        turns: j.num_turns ?? null,
      });
    });
    child.stdin.end(prompt);
  });
}
