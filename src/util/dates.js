// Dates are stored as integer "day numbers": days since 1970-01-01 (UTC calendar date).
// Indian market dates have no time component, so this keeps storage and math simple.

export const DAY_MS = 86400000;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MON_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function dayFromYMD(y, m0, d) {
  return Math.floor(Date.UTC(y, m0, d) / DAY_MS);
}

export function ymdFromDay(day) {
  const dt = new Date(day * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth(), d: dt.getUTCDate() };
}

export function isoFromDay(day) {
  if (day == null) return null;
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** '22-Dec-2026' (AMFI) for URLs */
export function amfiDate(day) {
  const { y, m, d } = ymdFromDay(day);
  return `${String(d).padStart(2, '0')}-${MON_NAMES[m]}-${y}`;
}

/** Parse most date shapes found in AMFI, mfapi and broker exports. Returns day number or null. */
export function parseAnyDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Math.floor(v.getTime() / DAY_MS);
  if (typeof v === 'number') {
    // Excel serial date (1900 system): 25569 = 1970-01-01
    if (v > 20000 && v < 80000) return Math.floor(v) - 25569;
    return null;
  }
  let s = String(v).trim();
  if (!s) return null;
  s = s.replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm)?\s*(z|[+-]\d{2}:?\d{2})?$/i, '').trim();
  let m;
  // yyyy-mm-dd or yyyy/mm/dd
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return dayFromYMD(+m[1], +m[2] - 1, +m[3]);
  // dd-mm-yyyy or dd/mm/yyyy (Indian convention: day first)
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) return dayFromYMD(+m[3], +m[2] - 1, +m[1]);
  // dd-Mon-yyyy / dd Mon yyyy / dd-Mon-yy
  if ((m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]*(\d{2,4})$/))) {
    const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo == null) return null;
    let y = +m[3];
    if (y < 100) y += 2000;
    return dayFromYMD(y, mo, +m[1]);
  }
  // Mon dd, yyyy
  if ((m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/))) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo == null) return null;
    return dayFromYMD(+m[3], mo, +m[2]);
  }
  return null;
}

/** Current date and hour in India (IST, UTC+5:30). */
export function nowIST() {
  const ms = Date.now() + 5.5 * 3600 * 1000;
  const dt = new Date(ms);
  return { day: Math.floor(ms / DAY_MS), hour: dt.getUTCHours(), minute: dt.getUTCMinutes() };
}

export function todayIST() {
  return nowIST().day;
}

export function yearsToDays(y) {
  return Math.round(365.25 * y);
}

/** Indian financial year (1 Apr - 31 Mar) containing the given day. */
export function fyOf(day) {
  const { y, m } = ymdFromDay(day);
  const startYear = m >= 3 ? y : y - 1;
  return {
    label: `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    key: startYear,
    start: dayFromYMD(startYear, 3, 1),
    end: dayFromYMD(startYear + 1, 2, 31),
  };
}

/** Day number of the same calendar date N months later (clamped to month end). */
export function addMonths(day, months) {
  const { y, m, d } = ymdFromDay(day);
  const target = new Date(Date.UTC(y, m + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return dayFromYMD(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay));
}
