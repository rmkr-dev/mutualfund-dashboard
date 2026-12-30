// Simulate's One-time / Yearly / Withdraw maths and the Indian tax engine.
// Synthetic temp data dir; no network; never touches data/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.MF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-plan-'));
const { openDb } = await import('../src/db.js');
openDb();
const T = await import('../src/engine/taxcalc.js');
const { runPaths } = await import('../src/engine/plan.js');

const near = (a, b, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('tax: new regime slabs, 12L rebate and marginal relief', () => {
  const R = T.BUILTIN_TAX_RULES;
  near(T.newRegimeTax(600000, R), 0);
  near(T.newRegimeTax(1200000, R), 0);
  near(T.newRegimeTax(1210000, R), 10000); // relief: no more than the income above 12L
  near(T.newRegimeTax(1600000, R), 120000);
  near(T.newRegimeTax(3000000, R), 480000);
});

test('tax: old regime by age, rebate up to 5L', () => {
  const R = T.BUILTIN_TAX_RULES;
  near(T.oldRegimeTax(600000, 0, R), 32500);
  near(T.oldRegimeTax(600000, 1, R), 30000);
  near(T.oldRegimeTax(600000, 2, R), 20000);
  near(T.oldRegimeTax(500000, 0, R), 0);
  near(T.oldRegimeTax(1500000, 0, R), 262500);
});

test('tax: profile picks the cheaper regime and shields gains with unused exemption', () => {
  const p0 = T.taxProfile({ mode: 'income', income: 0, ageBand: 1 });
  assert.equal(p0.room, 525000); // 1.25L exemption + 4L unused basic exemption
  near(p0.gainsTax({ eqLt: 525000 }), 0);
  near(p0.gainsTax({ eqLt: 625000 }), 100000 * 0.125 * 1.04);
  const p6 = T.taxProfile({ mode: 'income', income: 600000, ageBand: 1 });
  assert.equal(p6.regime, 'new');
  near(p6.interestTax(200000), 0); // stays inside the 12L rebate
  near(p6.interestTax(700000), T.newRegimeTax(1300000) * 1.04);
  const s30 = T.taxProfile({ mode: 'slab', slabPct: 30 });
  near(s30.interestTax(100000), 31200);
  near(s30.gainsTax({ eqLt: 200000 }), 75000 * 0.125 * 1.04);
  near(s30.gainsTax({ eqSt: 10000 }), 2080);
});

test('tax rules: diff and sanity checks', () => {
  const f = T.flatRules();
  assert.equal(T.diffRules(f, JSON.parse(JSON.stringify(f))).length, 0);
  const g = JSON.parse(JSON.stringify(f));
  g.newRegime.rebateUpTo = 1300000;
  assert.deepEqual(T.diffRules(f, g).map((d) => d.field), ['newRegime.rebateUpTo']);
  assert.ok(T.saneRules(f));
  g.capitalGains.equityLtcgRatePct = 95;
  assert.ok(!T.saneRules(g));
});

const base = { A: 1000000, T: 5, E: 0.1, sigma: 0, sigmaE: 0, paths: 50, seed: 7 };

test('simulate: zero volatility reproduces exact compounding', () => {
  const lump = runPaths({ ...base, mode: 'lump' });
  near(lump.fin[0], 1000000 * 1.1 ** 5, 1);
  const yr = runPaths({ ...base, mode: 'yearly', A: 100000 });
  const exp = [0, 1, 2, 3, 4].reduce((a, k) => a + 100000 * 1.1 ** (5 - k), 0);
  near(yr.fin[0], exp, 1);
  // STP with the parking rate equal to the basket rate changes nothing
  const stp = runPaths({ ...base, mode: 'lump', stpMonths: 12, park: { E: 0.1, sigma: 0 } });
  near(stp.fin[0], lump.fin[0], 1);
});

test('simulate: same seed, same answer; different seed, different paths', () => {
  const a = runPaths({ ...base, mode: 'lump', sigma: 0.15, sigmaE: 0.02, paths: 200 });
  const b = runPaths({ ...base, mode: 'lump', sigma: 0.15, sigmaE: 0.02, paths: 200 });
  const c = runPaths({ ...base, mode: 'lump', sigma: 0.15, sigmaE: 0.02, paths: 200, seed: 8 });
  assert.deepEqual([...a.fin], [...b.fin]);
  assert.notDeepEqual([...a.fin], [...c.fin]);
});

test('simulate: withdrawals deplete in the expected year; flexible spending keeps 75%', () => {
  // 10L, 0% return, 2.5L a year flat -> money runs out during year 4
  const r = runPaths({ ...base, mode: 'swp', E: 0, T: 6, W: 250000 / 12, wInfl: 0 });
  assert.equal(r.dead[0], 4);
  // A lasting plan never reports depletion
  const ok = runPaths({ ...base, mode: 'swp', E: 0.1, T: 10, W: 30000 / 12, wInfl: 0.05 });
  assert.equal(ok.dead[0], 0);
  // Guardrails: cuts never take real income below 75% of the start
  const f = runPaths({ ...base, mode: 'swp', E: 0.02, sigma: 0.2, sigmaE: 0.02, T: 30, W: 6000, wInfl: 0.06, flex: true, paths: 300 });
  for (let p = 0; p < f.N; p++) if (!f.dead[p]) assert.ok(f.low[p] >= 0.75 * 6000 * 12 - 1);
});

test('simulate: yearly tax-free booking raises the cost basis by at most the room each year', () => {
  const r = runPaths({ ...base, mode: 'lump', harvestRoom: 125000, eqShare: 1 });
  // gains each year at 10% on a growing base; booking capped at 1.25L for years 1..4
  let v = 1000000;
  let basis = 1000000;
  for (let y = 1; y < 5; y++) {
    v *= 1.1;
    basis += Math.min(v - basis, 125000);
  }
  near(r.hb[0], basis, 1);
});
