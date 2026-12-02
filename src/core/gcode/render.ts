/**
 * 2D renders of a parsed G-code file, as SVG strings (no WebGL): one layer seen from above,
 * coloured by feature, with the layer below faint. Used by the CLI (--svg) and for previews.
 */
import { FEATURES, TRAVEL } from './features.ts';
import type { GcodeModel } from './parser.ts';

export interface LayerSvgOptions { size?: number; travel?: boolean; below?: boolean; background?: string }

export function layerSvg(m: GcodeModel, layerIndex: number, o: LayerSvgOptions = {}): string {
  const L = m.layers[layerIndex];
  if (!L) throw new RangeError(`Layer ${layerIndex + 1} doesn't exist; the file has ${m.layers.length} layers`);
  const size = o.size ?? 800, pad = 20;
  const bb = m.stats.bbox ?? { min: [0, 0, 0], max: [1, 1, 1] };
  const w = Math.max(bb.max[0] - bb.min[0], 1), h = Math.max(bb.max[1] - bb.min[1], 1);
  const S = (size - 2 * pad) / Math.max(w, h);
  const W = Math.ceil(w * S + 2 * pad), Hh = Math.ceil(h * S + 2 * pad + 34);
  const X = (x: number) => (pad + (x - bb.min[0]) * S).toFixed(2);
  const Y = (y: number) => (pad + (bb.max[1] - y) * S).toFixed(2);
  const P = m.positions;
  const paths = new Map<string, string[]>();
  const add = (key: string, i: number) => {
    let a = paths.get(key); if (!a) paths.set(key, (a = []));
    a.push(`M${X(P[i * 6])} ${Y(P[i * 6 + 1])}L${X(P[i * 6 + 3])} ${Y(P[i * 6 + 4])}`);
  };
  if (o.below !== false && layerIndex > 0) {
    const B = m.layers[layerIndex - 1];
    for (let i = B.start; i < B.end; i++) if (m.feature[i] !== TRAVEL) add('below', i);
  }
  for (let i = L.start; i < L.end; i++) {
    const f = m.feature[i];
    if (f === TRAVEL && !o.travel) continue;
    add(String(f), i);
  }
  const lineW = Math.max(0.6, 0.45 * S * 0.8).toFixed(2);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}">`);
  out.push(`<rect width="100%" height="100%" fill="${o.background ?? '#0E1013'}"/>`);
  const below = paths.get('below');
  if (below) out.push(`<path d="${below.join('')}" stroke="#3A414B" stroke-width="${lineW}" fill="none" stroke-linecap="round"/>`);
  for (const ft of FEATURES) {
    const d = paths.get(String(ft.id));
    if (!d) continue;
    const travel = ft.id === TRAVEL;
    out.push(`<path data-feature="${ft.key}" d="${d.join('')}" stroke="${ft.color}" stroke-width="${travel ? 0.6 : lineW}" fill="none" stroke-linecap="round"${travel ? ' stroke-dasharray="2 3"' : ''}/>`);
  }
  out.push(`<text x="${pad}" y="${Hh - 12}" fill="#A3ACB7" font-family="JetBrains Mono, monospace" font-size="13">layer ${layerIndex + 1} / ${m.layers.length} · Z ${L.z.toFixed(2)} mm</text>`);
  out.push('</svg>');
  return out.join('\n');
}
