// Unit tests for the pure parts: dates, fund classification, file parsing, FIFO tax lots, XIRR.
// Run: npm test   (uses a throwaway data folder, never your real data/)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.MF_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-test-'));
const FIX = path.join(import.meta.dirname, 'fixtures');

const { dayFromYMD, fyOf, isoFromDay, parseAnyDate } = await import('../src/util/dates.js');
const { classify, displayName } = await import('../src/data/universe.js');
const { parseUpload } = await import('../src/portfolio/importer.js');
const { fifo, xirr } = await import('../src/portfolio/portfolio.js');
const { getSettings } = await import('../src/config.js');

test('dates: parsing and Indian financial year', () => {
  for (const v of ['2026-12-22', '22-12-2026', '22-Dec-2026', 'Dec 22 2026']) assert.equal(isoFromDay(parseAnyDate(v)), '2026-12-22', v);
  const fy = fyOf(dayFromYMD(2027, 2, 31)); // 31 Mar 2027
  assert.equal(fy.label, 'FY 2026-27');
  assert.equal(fyOf(dayFromYMD(2027, 3, 1)).label, 'FY 2027-28'); // 1 Apr 2027
});

test('universe: classification and names', () => {
  assert.equal(classify('Equity Scheme - Small Cap Fund', 'X Small Cap Fund - Direct Plan - Growth').bucket, 'small');
  assert.equal(classify('Equity Scheme - ELSS', 'X ELSS Tax Saver Fund').flags.elss, true);
  assert.equal(classify('Debt Scheme - Liquid Fund', 'X Liquid Fund'), null);
  assert.equal(classify('Other Scheme - Index Funds', 'UTI Nifty Midcap 150 Exchange Traded Fund'), null, 'ETFs are excluded');
  assert.equal(classify('Other Scheme - FoF Domestic', 'Mirae Asset Gold ETF Fund of Fund').bucket, 'gold_silver');
  assert.equal(displayName('SBI LARGE & MIDCAP FUND - DIRECT PLAN - GROWTH'), 'SBI Large & Midcap Fund');
  assert.equal(displayName('Parag Parikh Flexi Cap Fund - Direct Plan - Growth'), 'Parag Parikh Flexi Cap Fund');
});

test('importer: Zerodha Console holdings workbook (picks the Mutual Funds sheet)', () => {
  const f = 'holdings_2026-12-22.xlsx';
  const p = parseUpload(fs.readFileSync(path.join(FIX, f)), f);
  assert.equal(p.kind, 'holdings');
  assert.equal(p.sheet, 'Mutual Funds');
  assert.equal(isoFromDay(p.asOf), '2026-12-22');
  assert.equal(p.rows.length, 3);
  const ppfas = p.rows.find((r) => r.isin === 'INF879O01027');
  assert.ok(Math.abs(ppfas.units - 1595.223) < 0.01);
  assert.ok(ppfas.ltUnits > 1300 && ppfas.ltUnits < ppfas.units);
  assert.ok(Math.abs(ppfas.invested - 100000) < 5);
});

test('importer: Zerodha tradebook CSV', () => {
  const f = 'tradebook_MF_2023-2026.csv';
  const p = parseUpload(fs.readFileSync(path.join(FIX, f)), f);
  assert.equal(p.kind, 'tradebook');
  assert.equal(p.rows.length, 10);
  assert.equal(p.rows.filter((r) => r.side === 'sell').length, 2);
  assert.equal(isoFromDay(p.asOf), '2026-12-01', 'a tradebook is as of its last trade');
});

test('FIFO: oldest units are sold first and long-term is > 12 months', () => {
  const s = getSettings();
  const d = (y, m, dd) => dayFromYMD(y, m - 1, dd);
  const trades = [
    { d: d(2024, 1, 10), side: 'buy', units: 100, price: 10 },
    { d: d(2025, 6, 10), side: 'buy', units: 100, price: 20 },
    { d: d(2025, 9, 1), side: 'sell', units: 150, price: 30 },
  ];
  const { lots, realized } = fifo(trades, 'equity', s);
  assert.equal(lots.length, 1);
  assert.equal(lots[0].units, 50);
  assert.equal(lots[0].price, 20);
  const lt = realized.filter((r) => r.lt).reduce((a, r) => a + r.gain, 0);
  const st = realized.filter((r) => !r.lt).reduce((a, r) => a + r.gain, 0);
  assert.equal(lt, 2000); // 100 units x (30-10), held 20 months
  assert.equal(st, 500); //  50 units x (30-20), held under 3 months
});

test('XIRR: one year at 12%', () => {
  const r = xirr([
    { d: 0, amt: -100000 },
    { d: 365, amt: 112000 },
  ]);
  assert.ok(Math.abs(r - 12) < 0.01, String(r));
  assert.equal(xirr([{ d: 0, amt: -1 }]), null);
});
