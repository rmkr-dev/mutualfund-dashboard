// Stops a running MF Compass: graceful API shutdown, then the PID as a fallback.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pidFile = path.join(process.env.MF_DATA_DIR || path.join(root, 'data'), 'app.pid');
const port = Number(process.env.PORT || 4321);

let info = null;
try {
  info = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
} catch {
  /* no pid file */
}

try {
  const res = await fetch(`http://127.0.0.1:${info?.port || port}/api/admin/shutdown`, { method: 'POST', headers: { 'x-mf': '1' }, signal: AbortSignal.timeout(4000) });
  if (res.ok) {
    console.log('MF Compass is shutting down.');
    process.exit(0);
  }
} catch {
  /* not reachable */
}

if (info?.pid) {
  try {
    process.kill(info.pid);
    console.log(`Stopped MF Compass (pid ${info.pid}).`);
  } catch {
    console.log('MF Compass was not running.');
  }
  try {
    fs.unlinkSync(pidFile);
  } catch {
    /* gone */
  }
} else console.log('MF Compass is not running.');
