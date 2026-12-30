// Maintenance: run a full data sync without the web server.
//   node --disable-warning=ExperimentalWarning scripts/sync.js
import { closeDb, openDb } from '../src/db.js';
import { getSyncState, runSync } from '../src/data/sync.js';

openDb();
const t = setInterval(() => {
  const s = getSyncState();
  if (s.running) console.log(`[${s.phase}] ${s.message} ${s.total ? `${s.done}/${s.total}` : ''}`);
}, 5000);
const ok = await runSync('cli');
clearInterval(t);
console.log(ok ? 'Sync complete' : `Sync failed: ${getSyncState().error}`);
closeDb();
process.exit(ok ? 0 : 1);
