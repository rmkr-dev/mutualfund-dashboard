// Prints whether MF Compass is running, data freshness, Claude sign-in and AI job state.
const port = Number(process.env.PORT || 4321);
try {
  const s = await (await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(4000) })).json();
  const iso = (d) => (d == null ? '-' : new Date(d * 86400000).toISOString().slice(0, 10));
  console.log(`MF Compass ${s.version} is RUNNING at http://localhost:${port}`);
  console.log(`  NAV data as of: ${iso(s.navDay)}  |  funds tracked: ${s.funds}`);
  console.log(`  Data sync: ${s.sync.running ? `${s.sync.phase} - ${s.sync.message} ${s.sync.done}/${s.sync.total}` : 'idle'}${s.sync.error ? `  (last error: ${s.sync.error})` : ''}`);
  console.log(`  Claude Code: ${s.claude.installed ? (s.claude.loggedIn ? `signed in (${s.claude.method})` : 'installed, NOT signed in') : 'not installed'}`);
  console.log(`  AI job: ${s.ai.job ? `${s.ai.job.kind} - ${s.ai.job.message} (${s.ai.job.done}/${s.ai.job.total})` : 'none running'}`);
} catch {
  console.log(`MF Compass is NOT running (nothing answered on port ${port}).`);
  process.exitCode = 1;
}
