// mfapi.in: free public API with full NAV history per scheme (mirrors AMFI data).
import { parseAnyDate } from '../util/dates.js';

const UA = 'Mozilla/5.0 (compatible; MFCompass/1.0; personal research tool)';

export async function fetchHistory(code) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`https://api.mfapi.in/mf/${code}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(45000) });
      if (res.status === 429) throw new Error('rate limited');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const rows = [];
      for (const r of j.data || []) {
        const day = parseAnyDate(r.date);
        const nav = Number(r.nav);
        if (day != null && Number.isFinite(nav) && nav > 0) rows.push({ day, nav });
      }
      rows.sort((a, b) => a.day - b.day);
      return { meta: j.meta || {}, rows };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw lastErr;
}

/** Run async fn over items with limited concurrency; onProgress(done,total). */
export async function pool(items, limit, fn, onProgress, shouldStop) {
  let i = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      if (shouldStop?.()) return;
      const item = items[i++];
      try {
        await fn(item);
      } catch {
        /* fn handles its own errors */
      }
      done++;
      onProgress?.(done, items.length);
    }
  });
  await Promise.all(workers);
}
