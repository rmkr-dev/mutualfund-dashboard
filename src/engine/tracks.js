// Math | AI | Blend tracks for a fund, each horizon as [P10, P50, P90, beat-floor %], plus
// divergence tags. The AI track is Claude's blind forecast; Blend = w*Math + (1-w)*AI.
import { phi } from './projection.js';

export const H = [1, 2, 5];
const r1 = (x) => Math.round(x * 10) / 10;

/** P(CAGR >= floor) from a P10/P50/P90 band, normal approximation. */
export function probAbove(floor, p10, p50, p90) {
  const sigma = Math.max(0.5, (p90 - p10) / 2 / 1.2816);
  return Math.round((1 - phi((floor - p50) / sigma)) * 100);
}

export function aiTrack(ai, floor) {
  if (!ai || !ai[1] || !ai[5]) return null;
  const t = { conf: ai.conf, stance: ai.stance, at: ai.at, run: ai.run, blind: !!ai.blind };
  for (const h of H) {
    const p = ai[h] || ai[1];
    t[h] = [p[0], p[1], p[2], probAbove(floor, p[0], p[1], p[2])];
  }
  return t;
}

export function blendTrack(m, a, w) {
  if (!m || !a) return null;
  const t = { w, conf: m.conf === a.conf ? m.conf : 'medium' };
  for (const h of H) {
    if (!m[h] || !a[h] || m[h][0] == null) continue;
    t[h] = [r1(w * m[h][0] + (1 - w) * a[h][0]), r1(w * m[h][1] + (1 - w) * a[h][1]), r1(w * m[h][2] + (1 - w) * a[h][2]), Math.round(w * m[h][3] + (1 - w) * a[h][3])];
  }
  return t;
}

/** Per-horizon gap AI - Math with a tag: diverges / aligned / none. */
export function divergence(m, a, s) {
  const out = {};
  if (!m || !a) return out;
  for (const h of H) {
    if (!m[h] || !a[h]) continue;
    const d = r1(a[h][1] - m[h][1]);
    const thr = Number(s.engines.divergePts[h] ?? 2.5);
    out[h] = { d, tag: Math.abs(d) >= thr ? 'diverges' : Math.abs(d) < s.engines.alignedPts ? 'aligned' : null };
  }
  return out;
}

export function tracksFor(row, ai, s, w) {
  const m = row.q || null;
  const a = aiTrack(ai, s.floorPct);
  return { m, a, b: blendTrack(m, a, w), w, div: divergence(m, a, s) };
}

/** The projection to rank by for an engine, with sensible fallbacks; src says what was used. */
export function pickTrack(tr, engine) {
  if (!tr) return null;
  if (engine === 'math') return tr.m ? { ...tr.m, src: 'math' } : null;
  if (engine === 'ai') return tr.a ? { ...tr.a, src: 'ai' } : null;
  if (tr.b) return { ...tr.b, src: 'blend' };
  if (tr.m) return { ...tr.m, src: 'math' };
  return tr.a ? { ...tr.a, src: 'ai' } : null;
}
