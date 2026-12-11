/**
 * 2D drawings (DXF, DWG) for the CAD Viewer. Readers produce a RawDoc (entities as the file
 * has them, blocks unexpanded); buildDrawing() flattens it into shapes in world coordinates:
 * blocks inserted, colours and linetypes resolved through layers and blocks, arcs kept exact
 * (as bulges) so lengths, radii and enclosed areas are exact, plus points for drawing.
 */
import type { LengthUnit } from '../units.ts';

export type P2 = [number, number];
type N3 = [number, number, number];

interface RawBase {
  layer: string;
  /** ACI colour: 256 = by layer, 0 = by block, 1–255 */
  color?: number;
  /** true colour 0xRRGGBB, wins over ACI */
  rgb?: number;
  linetype?: string;
  /** OCS normal (extrusion); +Z when absent */
  normal?: N3;
  /** in paper space (a layout), not the model */
  paper?: boolean;
}
export type RawEnt = RawBase & (
  | { t: 'line'; a: P2; b: P2 }
  | { t: 'circle'; c: P2; r: number }
  /** angles in radians, counter-clockwise in the OCS */
  | { t: 'arc'; c: P2; r: number; a0: number; a1: number }
  | { t: 'poly'; v: P2[]; bulge: number[]; closed: boolean }
  | { t: 'ellipse'; c: P2; major: P2; ratio: number; p0: number; p1: number }
  | { t: 'spline'; degree: number; knots: number[]; ctrl: P2[]; weights?: number[]; fit: P2[]; closed: boolean }
  | { t: 'point'; p: P2 }
  /** points along a curve (SVG and PDF curves that aren't arcs) */
  | { t: 'curve'; v: P2[]; closed: boolean }
  /** halign 0 left, 1 centre, 2 right; valign 0 baseline, 1 bottom, 2 middle, 3 top */
  | { t: 'text'; p: P2; h: number; rot: number; text: string; halign: number; valign: number }
  | { t: 'insert'; name: string; p: P2; sx: number; sy: number; rot: number; cols: number; rows: number; dx: number; dy: number; attribs: RawEnt[] }
  | { t: 'solid'; v: P2[] }
  | { t: 'other'; type: string }
);
export interface RawLayer { name: string; color: number; rgb?: number; off: boolean; frozen: boolean; plot: boolean; linetype: string }
export interface RawDoc {
  format: DrawingFormat;
  version: string;
  /** $INSUNITS; null when the file has none */
  insunits: number | null;
  /** $MEASUREMENT: 0 imperial, 1 metric */
  measurement: number | null;
  layers: RawLayer[];
  /** by upper-case name */
  blocks: Map<string, { base: P2; ents: RawEnt[] }>;
  ents: RawEnt[];
  /** read, but not completely */
  warning?: string;
  /** how the units are known, when not from $INSUNITS (SVG, PDF) */
  unitSource?: string;
  /** the units are a convention (SVG pixels), not the author's choice */
  unitConvention?: boolean;
}

export type DrawingFormat = 'DXF' | 'DWG' | 'SVG' | 'PDF';
export type ShapeKind = 'line' | 'arc' | 'circle' | 'poly' | 'curve' | 'point' | 'solid';
export interface Shape {
  layer: number;
  /** 0xRRGGBB, or -1 for "ink" (ACI 7: white on dark, black on white) */
  color: number;
  /** 0 solid, 1 dashed, 2 centre, 3 dotted, 4 phantom */
  dash: number;
  kind: ShapeKind;
  /** exact corner points x,y; with `b`, the bulge of each segment (tan of a quarter of its arc) */
  v: Float64Array;
  b: Float64Array | null;
  closed: boolean;
  /** circles and arcs */
  circle?: { cx: number; cy: number; r: number };
  /** points along it, for drawing and picking */
  pts: Float64Array;
  /** the entity it came from, e.g. LWPOLYLINE */
  from: string;
}
export interface Text2D { layer: number; color: number; x: number; y: number; h: number; rot: number; text: string; halign: number; valign: number }
export interface Layer2D { name: string; color: number; on: boolean; plot: boolean; shapes: number; linetype: string }
export interface Drawing2D {
  format: DrawingFormat;
  version: string;
  layers: Layer2D[];
  shapes: Shape[];
  texts: Text2D[];
  fileUnit: { unit: LengthUnit; scale: number; source: string } | null;
  insunits: number | null;
  measurement: number | null;
  /** entity types not drawn, with counts */
  skipped: Record<string, number>;
  paperEntities: number;
  warning?: string;
  unitConvention?: boolean;
}

// ---------- colours ----------
/** AutoCAD Color Index → 0xRRGGBB (7 gives -1: ink). */
export function aci(i: number): number {
  i = Math.abs(i);
  const base = [0, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, -1, 0x808080, 0xc0c0c0];
  if (i < 10) return i === 0 ? -1 : base[i];
  if (i >= 250) return [0x333333, 0x505050, 0x696969, 0x828282, 0xbebebe, 0xffffff][Math.min(5, i - 250)];
  const g = Math.floor((i - 10) / 10), k = (i - 10) % 10;
  const h = g * 15, s = k % 2 ? 0.5 : 1, v = [1, 0.65, 0.5, 0.3, 0.15][Math.floor(k / 2)];
  const f = (n: number) => { const kk = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1)); };
  const to = (x: number) => Math.round(x * 255);
  return (to(f(5)) << 16) | (to(f(3)) << 8) | to(f(1));
}

// ---------- units ----------
/** $INSUNITS → length unit and mm per drawing unit. 0 (unitless) → null. */
export function insunitsUnit(code: number | null): { unit: LengthUnit; scale: number; name: string } | null {
  const map: Record<number, [LengthUnit, number, string]> = {
    1: ['in', 25.4, 'inches'], 2: ['ft', 304.8, 'feet'], 4: ['mm', 1, 'millimetres'], 5: ['cm', 10, 'centimetres'], 6: ['m', 1000, 'metres'],
    7: ['m', 1e6, 'kilometres'], 9: ['in', 0.0254, 'mils'], 10: ['ft', 914.4, 'yards'], 13: ['mm', 0.001, 'micrometres'], 14: ['cm', 100, 'decimetres'],
  };
  const m = code === null ? undefined : map[code];
  return m ? { unit: m[0], scale: m[1], name: m[2] } : null;
}

const dashOf = (lt: string) => {
  const n = lt.toUpperCase();
  if (!n || n === 'CONTINUOUS') return 0;
  if (/CENT/.test(n)) return 2;
  if (/PHANTOM|DIVIDE|BORDER/.test(n)) return 4;
  if (/DOT/.test(n)) return 3;
  if (/DASH|HIDDEN/.test(n)) return 1;
  return 0;
};

// ---------- geometry ----------
type M = [number, number, number, number, number, number]; // x' = a x + c y + e, y' = b x + d y + f
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m: M, p: P2): P2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
const det = (m: M) => m[0] * m[3] - m[1] * m[2];
/** a rotation and one scale (possibly mirrored): circles stay circles */
const similar = (m: M) => Math.abs(m[0] * m[0] + m[1] * m[1] - m[2] * m[2] - m[3] * m[3]) < 1e-9 * (m[0] * m[0] + m[1] * m[1]) + 1e-12 && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * (m[0] * m[0] + m[1] * m[1]) + 1e-12;

/** OCS → world for the arbitrary axis algorithm, keeping x and y. */
function ocs(n: N3 | undefined): M {
  if (!n || (Math.abs(n[0]) < 1e-12 && Math.abs(n[1]) < 1e-12 && n[2] > 0)) return ID;
  const l = Math.hypot(n[0], n[1], n[2]);
  const N: N3 = [n[0] / l, n[1] / l, n[2] / l];
  const cr = (a: N3, b: N3): N3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  let ax = Math.abs(N[0]) < 1 / 64 && Math.abs(N[1]) < 1 / 64 ? cr([0, 1, 0], N) : cr([0, 0, 1], N);
  const la = Math.hypot(...ax); ax = [ax[0] / la, ax[1] / la, ax[2] / la];
  const ay = cr(N, ax);
  return [ax[0], ax[1], ay[0], ay[1], 0, 0];
}

/** Points along a polyline with bulges: arcs every ≤ 5°. */
function tessellate(v: Float64Array, b: Float64Array | null, closed: boolean): Float64Array {
  const n = v.length / 2;
  const out: number[] = [v[0], v[1]];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const x0 = v[i * 2], y0 = v[i * 2 + 1], j = (i + 1) % n, x1 = v[j * 2], y1 = v[j * 2 + 1];
    const bu = b ? b[i] : 0;
    if (Math.abs(bu) > 1e-12) {
      const sweep = 4 * Math.atan(bu);
      const k = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
      const a = bulgeArc(x0, y0, x1, y1, bu);
      for (let s = 1; s < k; s++) {
        const t = a.a0 + (sweep * s) / k;
        out.push(a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t));
      }
    }
    out.push(x1, y1);
  }
  return new Float64Array(out);
}

/** The arc of a bulged segment: centre, radius, start angle, sweep (signed, ccw +). */
export function bulgeArc(x0: number, y0: number, x1: number, y1: number, bu: number) {
  const sweep = 4 * Math.atan(bu);
  const dx = x1 - x0, dy = y1 - y0, c = Math.hypot(dx, dy);
  const r = c / (2 * Math.sin(Math.abs(sweep) / 2));
  // centre: from the chord midpoint, along the left normal by r·cos(sweep/2) (sign with the bulge)
  const h = (c / 2) / Math.tan(sweep / 2);
  const cx = (x0 + x1) / 2 - (dy / c) * h, cy = (y0 + y1) / 2 + (dx / c) * h;
  return { cx, cy, r, a0: Math.atan2(y0 - cy, x0 - cx), sweep };
}

function nurbs(degree: number, knots: number[], ctrl: P2[], weights: number[] | undefined, samples: number): P2[] {
  const n = ctrl.length;
  const p = Math.min(degree, n - 1);
  if (n < 2 || knots.length < n + p + 1) return ctrl;
  const w = weights && weights.length === n ? weights : ctrl.map(() => 1);
  const lo = knots[p], hi = knots[n];
  const out: P2[] = [];
  for (let s = 0; s <= samples; s++) {
    const u = s === samples ? hi - 1e-12 * (hi - lo || 1) : lo + ((hi - lo) * s) / samples;
    let k = p;
    while (k < n - 1 && u >= knots[k + 1]) k++;
    const d = Array.from({ length: p + 1 }, (_, j) => { const c = ctrl[k - p + j], ww = w[k - p + j]; return [c[0] * ww, c[1] * ww, ww]; });
    for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
      const i = k - p + j;
      const den = knots[i + p - r + 1] - knots[i];
      const a = den ? (u - knots[i]) / den : 0;
      d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1], (1 - a) * d[j - 1][2] + a * d[j][2]];
    }
    out.push([d[p][0] / d[p][2], d[p][1] / d[p][2]]);
  }
  return out;
}

// ---------- build ----------
export function buildDrawing(raw: RawDoc): Drawing2D {
  const layers: Layer2D[] = [];
  const layerIx = new Map<string, number>();
  const layerLt = new Map<string, string>();
  const addLayer = (name: string, l?: RawLayer) => {
    layerIx.set(name.toUpperCase(), layers.length);
    layers.push({
      name, color: l ? (l.rgb !== undefined ? l.rgb : aci(l.color)) : -1,
      on: l ? !l.off && !l.frozen : true,
      // Defpoints never plots; it's off by default here too
      plot: l ? l.plot && name.toUpperCase() !== 'DEFPOINTS' : name.toUpperCase() !== 'DEFPOINTS',
      shapes: 0, linetype: l?.linetype ?? 'CONTINUOUS',
    });
    layerLt.set(name.toUpperCase(), l?.linetype ?? 'CONTINUOUS');
  };
  for (const l of raw.layers) if (!layerIx.has(l.name.toUpperCase())) addLayer(l.name, l);
  const layerOf = (name: string) => { const k = (name || '0').toUpperCase(); if (!layerIx.has(k)) addLayer(name || '0'); return layerIx.get(k)!; };

  const shapes: Shape[] = [];
  const texts: Text2D[] = [];
  const skipped: Record<string, number> = {};
  let paperEntities = 0;

  interface Ctx { m: M; layer: string; color: number; rgb?: number; linetype: string; depth: number }
  const emit = (e: RawEnt, ctx: Ctx) => {
    // block entities on layer 0 take the insert's layer; by-block colour/linetype take the insert's
    const layerName = ctx.depth > 0 && (e.layer === '0' || !e.layer) ? ctx.layer : e.layer || '0';
    const li = layerOf(layerName);
    const L = layers[li];
    let color: number;
    if (e.rgb !== undefined) color = e.rgb;
    else if (e.color === 0) color = ctx.rgb !== undefined ? ctx.rgb : ctx.color === 256 ? L.color : aci(ctx.color);
    else if (e.color === undefined || e.color === 256) color = L.color;
    else color = aci(e.color);
    const ltName = !e.linetype || /^BYLAYER$/i.test(e.linetype) ? layerLt.get(layerName.toUpperCase()) ?? '' : /^BYBLOCK$/i.test(e.linetype) ? ctx.linetype : e.linetype;
    const m = mul(ctx.m, ocs(e.normal));
    const push = (kind: ShapeKind, v: P2[], b: number[] | null, closed: boolean, circle?: Shape['circle']) => {
      const vv = new Float64Array(v.length * 2);
      v.forEach((p, i) => { const q = ap(m, p); vv[i * 2] = q[0]; vv[i * 2 + 1] = q[1]; });
      let bb = b && b.some((x) => Math.abs(x) > 1e-12) ? new Float64Array(b) : null;
      let circ = circle;
      if (bb || circ) {
        if (similar(m)) {
          if (det(m) < 0 && bb) bb = bb.map((x) => -x);
          if (circ) { const c = ap(m, [circ.cx, circ.cy]); circ = { cx: c[0], cy: c[1], r: circ.r * Math.hypot(m[0], m[1]) }; }
        } else {
          // stretched block: arcs become ellipses, kept as points only
          const pts = tessellate(new Float64Array(v.flat()), b ? new Float64Array(b) : null, closed);
          const out = new Float64Array(pts.length);
          for (let i = 0; i < pts.length; i += 2) { const q = ap(m, [pts[i], pts[i + 1]]); out[i] = q[0]; out[i + 1] = q[1]; }
          shapes.push({ layer: li, color, dash: dashOf(ltName), kind: 'curve', v: out, b: null, closed, pts: out, from: (e as { t: string }).t.toUpperCase() });
          L.shapes++;
          return;
        }
      }
      const pts = kind === 'circle' && circ
        ? (() => { const n = 96, o = new Float64Array((n + 1) * 2); for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI * 2; o[i * 2] = circ!.cx + circ!.r * Math.cos(a); o[i * 2 + 1] = circ!.cy + circ!.r * Math.sin(a); } return o; })()
        : bb ? tessellate(vv, bb, closed) : closed ? new Float64Array([...vv, vv[0], vv[1]]) : vv;
      shapes.push({ layer: li, color, dash: dashOf(ltName), kind, v: vv, b: bb, closed, circle: circ, pts, from: '' });
      L.shapes++;
    };
    switch (e.t) {
      case 'line': push('line', [e.a, e.b], null, false); break;
      case 'circle': push('circle', [[e.c[0] + e.r, e.c[1]]], null, true, { cx: e.c[0], cy: e.c[1], r: e.r }); break;
      case 'arc': {
        let sw = e.a1 - e.a0;
        while (sw <= 0) sw += Math.PI * 2;
        if (sw > Math.PI * 2) sw -= Math.PI * 2;
        const p0: P2 = [e.c[0] + e.r * Math.cos(e.a0), e.c[1] + e.r * Math.sin(e.a0)];
        const p1: P2 = [e.c[0] + e.r * Math.cos(e.a0 + sw), e.c[1] + e.r * Math.sin(e.a0 + sw)];
        push('arc', [p0, p1], [Math.tan(sw / 4)], false, { cx: e.c[0], cy: e.c[1], r: e.r });
        break;
      }
      case 'poly': if (e.v.length >= 2) push('poly', e.v, e.bulge, e.closed); else if (e.v.length === 1) push('point', e.v, null, false); break;
      case 'ellipse': {
        let p1 = e.p1;
        while (p1 <= e.p0) p1 += Math.PI * 2;
        const minor: P2 = [-e.major[1] * e.ratio, e.major[0] * e.ratio];
        const n = Math.max(16, Math.ceil(((p1 - e.p0) / (Math.PI * 2)) * 96));
        const v: P2[] = [];
        for (let i = 0; i <= n; i++) { const t = e.p0 + ((p1 - e.p0) * i) / n; v.push([e.c[0] + e.major[0] * Math.cos(t) + minor[0] * Math.sin(t), e.c[1] + e.major[1] * Math.cos(t) + minor[1] * Math.sin(t)]); }
        push('curve', v, null, false);
        break;
      }
      case 'spline': {
        const v = e.ctrl.length >= 2 && e.knots.length ? nurbs(e.degree, e.knots, e.ctrl, e.weights, Math.min(2000, Math.max(24, e.ctrl.length * 12))) : e.fit;
        if (v.length >= 2) push('curve', v, null, false);
        break;
      }
      case 'point': push('point', [e.p], null, false); break;
      case 'curve': if (e.v.length >= 2) push('curve', e.v, null, e.closed); break;
      case 'solid': if (e.v.length >= 3) push('solid', e.v, null, true); break;
      case 'text': {
        if (!e.text.trim()) break;
        const q = ap(m, e.p);
        const sc = Math.hypot(m[0], m[1]);
        texts.push({ layer: li, color, x: q[0], y: q[1], h: e.h * sc, rot: e.rot + Math.atan2(m[1], m[0]), text: e.text, halign: e.halign, valign: e.valign });
        break;
      }
      case 'insert': {
        const blk = raw.blocks.get(e.name.toUpperCase());
        for (const a of e.attribs) emit(a, { ...ctx, depth: ctx.depth });
        if (!blk || ctx.depth > 16) { if (!blk) skipped['missing block'] = (skipped['missing block'] ?? 0) + 1; break; }
        const cos = Math.cos(e.rot), sin = Math.sin(e.rot);
        for (let r = 0; r < Math.max(1, e.rows); r++) for (let c = 0; c < Math.max(1, e.cols); c++) {
          // place: base point to origin, scale, rotate, then to the insertion point (plus the array offset)
          const ox = c * e.dx, oy = r * e.dy;
          const local: M = [e.sx * cos, e.sx * sin, -e.sy * sin, e.sy * cos,
            e.p[0] + cos * ox - sin * oy - (e.sx * cos * blk.base[0] - e.sy * sin * blk.base[1]),
            e.p[1] + sin * ox + cos * oy - (e.sx * sin * blk.base[0] + e.sy * cos * blk.base[1])];
          const inner: Ctx = { m: mul(m, local), layer: layerName, color: e.color ?? 256, rgb: e.rgb, linetype: ltName, depth: ctx.depth + 1 };
          if (e.color === 0) { inner.color = ctx.color; inner.rgb = ctx.rgb; }
          if (e.color === 256 || e.color === undefined) inner.rgb = L.color === -1 ? undefined : L.color, inner.color = L.color === -1 ? 7 : 256;
          for (const be of blk.ents) emit(be, inner);
        }
        break;
      }
      case 'other': skipped[e.type] = (skipped[e.type] ?? 0) + 1; break;
    }
  };
  const top: Ctx = { m: ID, layer: '0', color: 7, linetype: 'CONTINUOUS', depth: 0 };
  for (const e of raw.ents) {
    if (e.paper) { paperEntities++; continue; }
    emit(e, top);
  }
  for (const s of shapes) if (!s.from) s.from = s.kind.toUpperCase();
  const u = insunitsUnit(raw.insunits);
  return {
    format: raw.format, version: raw.version, layers, shapes, texts,
    fileUnit: u ? { unit: u.unit, scale: u.scale, source: raw.unitSource ?? `$INSUNITS ${raw.insunits}: ${u.name}` } : null,
    insunits: raw.insunits, measurement: raw.measurement, skipped, paperEntities, warning: raw.warning, unitConvention: raw.unitConvention,
  };
}

/** Scales a drawing in place (drawing units → mm). */
export function scaleDrawing(d: Drawing2D, s: number) {
  if (s === 1) return;
  for (const sh of d.shapes) {
    for (let i = 0; i < sh.v.length; i++) sh.v[i] *= s;
    if (sh.pts !== sh.v) for (let i = 0; i < sh.pts.length; i++) sh.pts[i] *= s;
    if (sh.circle) sh.circle = { cx: sh.circle.cx * s, cy: sh.circle.cy * s, r: sh.circle.r * s };
  }
  for (const t of d.texts) { t.x *= s; t.y *= s; t.h *= s; }
}

/** Bounding box of the shapes and texts on the layers shown (default: on and plotted). */
export function extents(d: Drawing2D, visible?: (layer: number) => boolean): { min: P2; max: P2 } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const vis = visible ?? ((l: number) => d.layers[l].on && d.layers[l].plot);
  for (const s of d.shapes) {
    if (!vis(s.layer)) continue;
    const p = s.pts;
    for (let i = 0; i < p.length; i += 2) { if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i]; if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1]; }
  }
  // texts: their box, estimated (0.6 × height per character)
  for (const t of d.texts) {
    if (!vis(t.layer)) continue;
    const lines = t.text.split('\n');
    const w = Math.max(...lines.map((l) => l.length)) * t.h * 0.6, h = t.h * (1 + (lines.length - 1) * 1.66);
    const lx = -w * t.halign / 2, by = t.valign === 3 ? -h : t.valign === 2 ? -h / 2 : t.valign === 0 ? -(lines.length - 1) * t.h * 1.66 : 0;
    const c = Math.cos(t.rot), s = Math.sin(t.rot);
    for (const [u, v] of [[lx, by], [lx + w, by], [lx, by + h], [lx + w, by + h]]) {
      const x = t.x + u * c - v * s, y = t.y + u * s + v * c;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return x0 <= x1 ? { min: [x0, y0], max: [x1, y1] } : null;
}

// ---------- measuring ----------
/** Exact length: straight segments plus arcs (r·sweep); curves along their points. */
export function shapeLength(s: Shape): number {
  if (s.kind === 'circle' && s.circle) return 2 * Math.PI * s.circle.r;
  if (s.kind === 'curve' || s.kind === 'point') return polyLen(s.pts);
  const v = s.v, n = v.length / 2;
  let L = 0;
  for (let i = 0; i < (s.closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const c = Math.hypot(v[j * 2] - v[i * 2], v[j * 2 + 1] - v[i * 2 + 1]);
    const bu = s.b ? s.b[i] : 0;
    if (Math.abs(bu) < 1e-12) L += c;
    else { const sw = 4 * Math.atan(Math.abs(bu)); L += (c / (2 * Math.sin(sw / 2))) * sw; }
  }
  return L;
}
const polyLen = (p: Float64Array) => { let L = 0; for (let i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]); return L; };

/** Area enclosed by a closed shape, exact for bulges (circular segments added). Null if open. */
export function shapeArea(s: Shape): number | null {
  if (s.kind === 'circle' && s.circle) return Math.PI * s.circle.r ** 2;
  if (!s.closed) return null;
  if (s.kind === 'curve' || s.kind === 'solid') { const p = s.pts; let a = 0; for (let i = 0; i + 3 < p.length; i += 2) a += p[i] * p[i + 3] - p[i + 2] * p[i + 1]; return Math.abs(a / 2); }
  const v = s.v, n = v.length / 2;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += v[i * 2] * v[j * 2 + 1] - v[j * 2] * v[i * 2 + 1];
    const bu = s.b ? s.b[i] : 0;
    if (Math.abs(bu) > 1e-12) {
      // circular segment between chord and arc, signed with the bulge
      const c = Math.hypot(v[j * 2] - v[i * 2], v[j * 2 + 1] - v[i * 2 + 1]);
      const sw = 4 * Math.atan(bu);
      const r = c / (2 * Math.sin(Math.abs(sw) / 2));
      a += 2 * Math.sign(sw) * (r * r * (Math.abs(sw) - Math.sin(Math.abs(sw))) / 2);
    }
  }
  return Math.abs(a / 2);
}

/** The circle of a segment, if that segment is an arc (circle, arc, or a bulged polyline segment). */
export function segmentCircle(s: Shape, seg: number): { cx: number; cy: number; r: number } | null {
  if (s.circle) return s.circle;
  if (!s.b) return null;
  const n = s.v.length / 2;
  if (seg < 0 || seg >= n || Math.abs(s.b[seg]) < 1e-12) return null;
  const j = (seg + 1) % n;
  const a = bulgeArc(s.v[seg * 2], s.v[seg * 2 + 1], s.v[j * 2], s.v[j * 2 + 1], s.b[seg]);
  return { cx: a.cx, cy: a.cy, r: a.r };
}

/** Which exact segment (between corners `v`) a point index of `pts` lies on. */
export function segmentOfPoint(s: Shape, ptIndex: number): number {
  if (!s.b && s.kind !== 'circle') return Math.min(ptIndex, Math.max(0, s.v.length / 2 - 1));
  if (s.kind === 'circle' || s.kind === 'arc') return 0;
  // walk the tessellation the same way tessellate() made it
  const n = s.v.length / 2;
  let k = 0;
  for (let i = 0; i < (s.closed ? n : n - 1); i++) {
    const bu = s.b![i];
    const steps = Math.abs(bu) > 1e-12 ? Math.max(2, Math.ceil(Math.abs(4 * Math.atan(bu)) / (Math.PI / 36))) : 1;
    if (ptIndex < k + steps) return i;
    k += steps;
  }
  return Math.max(0, (s.closed ? n : n - 1) - 1);
}
