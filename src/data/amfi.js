// AMFI (Association of Mutual Funds in India) public NAV files. No login needed.
import { amfiDate, parseAnyDate } from '../util/dates.js';

const UA = 'Mozilla/5.0 (compatible; MFCompass/1.0; personal research tool)';
export const NAV_ALL_URL = 'https://portal.amfiindia.com/spages/NAVAll.txt';
const HISTORY_URL = 'https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx';

async function fetchText(url, timeoutMs = 90000) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

/**
 * Parses both NAVAll.txt and the NAV-history report. Column order differs between them,
 * so columns are located from the header line.
 * Returns rows: { code, isin, isin2, name, plan, option, nav, day, category, status, amc }
 */
export function parseAmfi(text) {
  const lines = text.split(/\r?\n/);
  let idx = null;
  let category = null;
  let status = null;
  let amc = null;
  const rows = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!idx && line.includes(';') && /scheme code/i.test(line)) {
      const cols = line.split(';').map((c) => c.trim().toLowerCase());
      const find = (re) => cols.findIndex((c) => re.test(c));
      idx = {
        code: find(/scheme code/),
        name: find(/scheme name/),
        plan: find(/^plan$/),
        option: find(/^option$/),
        isin: find(/isin.*(payout|growth)/),
        isin2: find(/isin.*reinvest/),
        nav: find(/net asset value/),
        date: find(/^date$/),
      };
      continue;
    }
    const m = line.match(/^(Open Ended|Close Ended|Interval Fund)[^(]*\((.*)\)\s*$/i);
    if (m) {
      status = m[1].toLowerCase().startsWith('open') ? 'open' : 'closed';
      category = m[2].replace(/\s+/g, ' ').trim();
      amc = null;
      continue;
    }
    if (!line.includes(';')) {
      amc = line;
      continue;
    }
    if (!idx) continue;
    const f = line.split(';');
    const code = Number(f[idx.code]);
    const nav = Number(f[idx.nav]);
    const day = parseAnyDate(f[idx.date]);
    if (!Number.isFinite(code) || !code || !Number.isFinite(nav) || nav <= 0 || day == null) continue;
    const clean = (s) => {
      const t = (s || '').trim();
      return t && t !== '-' ? t : null;
    };
    rows.push({
      code,
      isin: clean(f[idx.isin]),
      isin2: idx.isin2 >= 0 ? clean(f[idx.isin2]) : null,
      name: (f[idx.name] || '').trim(),
      plan: idx.plan >= 0 ? (f[idx.plan] || '').trim() : '',
      option: idx.option >= 0 ? (f[idx.option] || '').trim() : '',
      nav,
      day,
      category,
      status,
      amc,
    });
  }
  return rows;
}

export async function fetchNavAll() {
  return parseAmfi(await fetchText(NAV_ALL_URL));
}

/** All schemes' NAVs between two days (inclusive). AMFI caps the range, so callers chunk it. */
export async function fetchNavRange(fromDay, toDay) {
  const url = `${HISTORY_URL}?frmdt=${amfiDate(fromDay)}&todt=${amfiDate(toDay)}`;
  return parseAmfi(await fetchText(url, 180000));
}

/** Detects "Direct plan / Growth option" from AMFI's plan/option columns, falling back to the name. */
export function isDirectGrowth(row) {
  const plan = `${row.plan} ${row.name}`.toLowerCase();
  const opt = `${row.option} ${row.name}`.toLowerCase();
  if (!/direct/.test(plan)) return false;
  if (/idcw|dividend|bonus|payout|reinvest/.test(row.option.toLowerCase())) return false;
  if (row.option) return /growth/.test(row.option.toLowerCase());
  return /growth/.test(opt) && !/idcw|dividend/.test(opt);
}
