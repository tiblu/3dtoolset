/**
 * Paths from SVG and PDF (move, line, cubic, quadratic, arc, close) → drawing entities.
 * Straight lines and circular arcs stay exact (a polyline with bulges, or a circle); a cubic
 * that is really a circular arc, as CAD programs write circles into PDF and SVG, becomes one.
 * Anything else is kept as points along the curve.
 */
import type { P2, RawEnt } from './drawing.ts';

/** affine x' = a x + c y + e, y' = b x + d y + f */
export type Mat = [number, number, number, number, number, number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
export const matMul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const matApply = (m: Mat, x: number, y: number): P2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const det = (m: Mat) => m[0] * m[3] - m[1] * m[2];
/** rotation + uniform scale (maybe mirrored): circles stay circles. Returns the scale or 0. */
function similarScale(m: Mat): number {
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  const ortho = Math.abs(m[0] * m[2] + m[1] * m[3]) <= 1e-9 * sx * sy;
  return ortho && Math.abs(sx - sy) <= 1e-9 * sx ? sx : 0;
}

type Seg = { k: 'L'; p: P2 } | { k: 'A'; p: P2; bulge: number } | { k: 'P'; pts: P2[]; p: P2 };

interface Sub { start: P2; segs: Seg[]; closed: boolean }

/**
 * Collects one path in its own coordinates; `m` maps them to the drawing's (y up, mm or
 * paper units). `tol` is the size below which curves may differ from an arc, in drawing units.
 */
export class PathBuilder {
  private subs: Sub[] = [];
  private cur: Sub | null = null;
  private at: P2 = [0, 0];
  private m: Mat;
  private tol: number;
  constructor(m: Mat, tol: number) { this.m = m; this.tol = tol; }

  private T(x: number, y: number): P2 { return matApply(this.m, x, y); }

  moveTo(x: number, y: number) {
    this.at = [x, y];
    this.cur = { start: this.T(x, y), segs: [], closed: false };
    this.subs.push(this.cur);
  }
  private ensure() { if (!this.cur) this.moveTo(this.at[0], this.at[1]); return this.cur!; }
  lineTo(x: number, y: number) {
    const s = this.ensure();
    this.at = [x, y];
    s.segs.push({ k: 'L', p: this.T(x, y) });
  }
  /** cubic Bézier from the current point */
  curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    const s = this.ensure();
    const P0 = this.T(this.at[0], this.at[1]), P1 = this.T(x1, y1), P2_ = this.T(x2, y2), P3 = this.T(x, y);
    this.at = [x, y];
    const arc = cubicAsArc(P0, P1, P2_, P3, this.tol);
    if (arc !== null) { s.segs.push(Math.abs(arc) < 1e-12 ? { k: 'L', p: P3 } : { k: 'A', p: P3, bulge: arc }); return; }
    const n = Math.max(8, Math.min(64, Math.ceil(polyLen([P0, P1, P2_, P3]) / (this.tol * 40))));
    const pts: P2[] = [];
    for (let i = 1; i < n; i++) {
      const t = i / n, u = 1 - t;
      pts.push([u * u * u * P0[0] + 3 * u * u * t * P1[0] + 3 * u * t * t * P2_[0] + t * t * t * P3[0], u * u * u * P0[1] + 3 * u * u * t * P1[1] + 3 * u * t * t * P2_[1] + t * t * t * P3[1]]);
    }
    s.segs.push({ k: 'P', pts, p: P3 });
  }
  quadTo(x1: number, y1: number, x: number, y: number) {
    const [x0, y0] = this.at;
    this.curveTo(x0 + (2 / 3) * (x1 - x0), y0 + (2 / 3) * (y1 - y0), x + (2 / 3) * (x1 - x), y + (2 / 3) * (y1 - y), x, y);
  }
  /** SVG elliptical arc, in path coordinates */
  arcTo(rx: number, ry: number, rotDeg: number, large: boolean, sweep: boolean, x: number, y: number) {
    const s = this.ensure();
    const [x0, y0] = this.at;
    this.at = [x, y];
    if ((x0 === x && y0 === y)) return;
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) { s.segs.push({ k: 'L', p: this.T(x, y) }); return; }
    // centre parameterisation (SVG implementation notes F.6.5)
    const phi = (rotDeg * Math.PI) / 180, cph = Math.cos(phi), sph = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1p = cph * dx + sph * dy, y1p = -sph * dx + cph * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
    const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
    const cx = cph * cxp - sph * cyp + (x0 + x) / 2, cy = sph * cxp + cph * cyp + (y0 + y) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dth > 0) dth -= 2 * Math.PI;
    if (sweep && dth < 0) dth += 2 * Math.PI;
    const sc = similarScale(this.m);
    if (Math.abs(rx - ry) <= 1e-9 * rx && sc) {
      // circular: exact. A bulge can't pass 360°, so very large arcs are split in two
      const parts = Math.abs(dth) > Math.PI * 1.9 ? 2 : 1;
      const sign = Math.sign(det(this.m));
      for (let i = 1; i <= parts; i++) {
        const t = th1 + (dth * i) / parts;
        const px = cx + rx * Math.cos(t), py = cy + rx * Math.sin(t);
        s.segs.push({ k: 'A', p: this.T(i === parts ? x : px, i === parts ? y : py), bulge: sign * Math.tan(dth / parts / 4) });
      }
      return;
    }
    const n = Math.max(8, Math.ceil(Math.abs(dth) / (Math.PI / 36)));
    const pts: P2[] = [];
    for (let i = 1; i < n; i++) {
      const t = th1 + (dth * i) / n;
      const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
      pts.push(this.T(cph * ex - sph * ey + cx, sph * ex + cph * ey + cy));
    }
    s.segs.push({ k: 'P', pts, p: this.T(x, y) });
  }
  close() {
    const s = this.cur;
    if (!s) return;
    s.closed = true;
    // the pen goes back to the start
    const inv = invert(this.m);
    if (inv) this.at = matApply(inv, s.start[0], s.start[1]);
    this.cur = null;
  }

  /** The entities, with `base` (layer, colour, linetype) on each. */
  entities(base: Omit<RawEnt, 't'>): RawEnt[] {
    const out: RawEnt[] = [];
    for (const s of this.subs) {
      if (!s.segs.length) continue;
      // a closing line back to the start is the close itself
      const last = s.segs[s.segs.length - 1];
      if (s.closed && last.k === 'L' && near(last.p, s.start, this.tol * 1e-3)) s.segs.pop();
      else if (!s.closed && s.segs.length > 1 && last.k !== 'P' && near(last.p, s.start, this.tol * 1e-3)) {
        // back where it started without a close: closed all the same
        s.closed = true;
        if (last.k === 'L') s.segs.pop();
      }
      const circ = asCircle(s);
      if (circ) { out.push({ ...base, t: 'circle', c: [circ.cx, circ.cy], r: circ.r } as RawEnt); continue; }
      const v: P2[] = [s.start], bulge: number[] = [];
      let curve = false;
      for (const g of s.segs) {
        if (g.k === 'P') { curve = true; for (const p of g.pts) { bulge.push(0); v.push(p); } }
        bulge.push(g.k === 'A' ? g.bulge : 0);
        v.push(g.p);
      }
      // the last point was pushed as the end of the last segment; for closed paths it comes back round
      if (s.closed) {
        if (near(v[v.length - 1], v[0], this.tol * 1e-3)) v.pop(); else bulge.push(0);
      } else bulge.push(0);
      if (curve) out.push({ ...base, t: 'curve', v, closed: s.closed } as RawEnt);
      else out.push({ ...base, t: 'poly', v, bulge: bulge.slice(0, v.length), closed: s.closed } as RawEnt);
    }
    return out;
  }
}

const near = (a: P2, b: P2, e: number) => Math.abs(a[0] - b[0]) <= e && Math.abs(a[1] - b[1]) <= e;
const polyLen = (p: P2[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
function invert(m: Mat): Mat | null {
  const d = det(m);
  if (!d) return null;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}

/**
 * If a cubic Bézier is a circular arc (to within tol, or 1e-4 of its radius when that's
 * tighter), its bulge; null otherwise. A straight cubic gives 0.
 */
export function cubicAsArc(P0: P2, P1: P2, P2_: P2, P3: P2, tol: number): number | null {
  const at = (t: number): P2 => { const u = 1 - t; return [u * u * u * P0[0] + 3 * u * u * t * P1[0] + 3 * u * t * t * P2_[0] + t * t * t * P3[0], u * u * u * P0[1] + 3 * u * u * t * P1[1] + 3 * u * t * t * P2_[1] + t * t * t * P3[1]]; };
  const M = at(0.5);
  const chord = Math.hypot(P3[0] - P0[0], P3[1] - P0[1]);
  // straight?
  const lineDist = (p: P2) => chord ? Math.abs((P3[0] - P0[0]) * (P0[1] - p[1]) - (P0[0] - p[0]) * (P3[1] - P0[1])) / chord : Math.hypot(p[0] - P0[0], p[1] - P0[1]);
  if (chord && lineDist(P1) <= tol * 0.05 && lineDist(P2_) <= tol * 0.05) return 0;
  // circle through the ends and the middle
  const ax = P0[0], ay = P0[1], bx = M[0], by = M[1], cx = P3[0], cy = P3[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-18) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const e = Math.min(tol, r * 1e-3);
  for (const t of [0.1, 0.25, 0.4, 0.6, 0.75, 0.9]) { const p = at(t); if (Math.abs(Math.hypot(p[0] - ux, p[1] - uy) - r) > e) return null; }
  // tangents at the ends must follow the circle (no S-bends)
  const a0 = Math.atan2(ay - uy, ax - ux), am = Math.atan2(by - uy, bx - ux), a1 = Math.atan2(cy - uy, cx - ux);
  let s1 = am - a0, s2 = a1 - am;
  while (s1 > Math.PI) s1 -= 2 * Math.PI; while (s1 < -Math.PI) s1 += 2 * Math.PI;
  while (s2 > Math.PI) s2 -= 2 * Math.PI; while (s2 < -Math.PI) s2 += 2 * Math.PI;
  if (Math.sign(s1) !== Math.sign(s2)) return null;
  const sweep = s1 + s2;
  if (Math.abs(sweep) > Math.PI * 1.95) return null;
  return Math.tan(sweep / 4);
}

/** A closed sub-path of arcs on one circle, going all the way round, is a circle. */
function asCircle(s: Sub): { cx: number; cy: number; r: number } | null {
  if (!s.closed || s.segs.some((g) => g.k !== 'A')) return null;
  let p = s.start, total = 0;
  let c: { cx: number; cy: number; r: number } | null = null;
  for (const g of s.segs as { k: 'A'; p: P2; bulge: number }[]) {
    const sw = 4 * Math.atan(g.bulge);
    const ch = Math.hypot(g.p[0] - p[0], g.p[1] - p[1]);
    const r = ch / (2 * Math.sin(Math.abs(sw) / 2));
    const h = (ch / 2) / Math.tan(sw / 2);
    const cx = (p[0] + g.p[0]) / 2 - ((g.p[1] - p[1]) / ch) * h, cy = (p[1] + g.p[1]) / 2 + ((g.p[0] - p[0]) / ch) * h;
    if (!c) c = { cx, cy, r };
    else if (Math.abs(c.cx - cx) > c.r * 1e-4 || Math.abs(c.cy - cy) > c.r * 1e-4 || Math.abs(c.r - r) > c.r * 1e-4) return null;
    total += sw;
    p = g.p;
  }
  if (!c || Math.abs(Math.abs(total) - 2 * Math.PI) > 1e-3) return null;
  return c;
}
