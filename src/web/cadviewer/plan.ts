/**
 * 2D drawing view for the CAD Viewer: a canvas with the drawing (grouped into paths by layer,
 * colour and linetype, redrawn only when the view changes) and a second canvas on top for
 * hover marks and measurements. Pan by dragging, zoom with the wheel or a pinch.
 * World units are mm, y up. Paths are built relative to the drawing's centre so far-away
 * coordinates don't lose precision in the canvas.
 */
import type { Drawing2D, P2, Shape } from '../../core/cad/drawing.ts';
import { extents, segmentCircle, segmentOfPoint } from '../../core/cad/drawing.ts';

export type SnapKind = 'end' | 'mid' | 'centre' | 'int' | 'on' | 'free';
export interface Snap2 {
  kind: SnapKind;
  p: P2;
  /** the shape under the cursor (not for free points) */
  shape: number;
  /** exact segment of that shape (between corners), or -1 */
  seg: number;
  circle?: { cx: number; cy: number; r: number };
}
export interface Mark2 {
  id: string;
  selected: boolean;
  /** line pairs */
  lines: P2[];
  dots: P2[];
  ring?: { cx: number; cy: number; r: number };
  /** shapes to draw over in the accent colour */
  shapes?: number[];
  label: string;
  at: P2;
}

const DASH: Record<number, number[]> = { 1: [6, 4], 2: [14, 3, 3, 3], 3: [1.5, 3], 4: [14, 3, 3, 3, 3, 3] };
const ACCENT = '#96DB02', ACCENT_TEXT = '#C9F27A';

export class PlanView {
  base: HTMLCanvasElement;
  top: HTMLCanvasElement;
  d: Drawing2D | null = null;
  visible: boolean[] = [];
  paper = false;
  /** view: centre (world) and zoom (css px per mm) */
  cx = 0; cy = 0; z = 1;
  w = 1; h = 1; dpr = 1;
  private ox = 0; private oy = 0;
  private groups: { color: number; dash: number; layer: number; path: Path2D; fill: Path2D | null; points: P2[] }[] = [];
  private grid: { x0: number; y0: number; cell: number; nx: number; ny: number; cells: Map<number, number[]>; big: number[] } | null = null;
  private segs: Int32Array = new Int32Array(0); // shape, point index pairs
  hover: Snap2 | null = null;
  hoverShape: number[] = [];
  pendingPts: P2[] = [];
  rubber: P2 | null = null;
  tip = '';
  marks: Mark2[] = [];
  labelBoxes: { id: string; x: number; y: number; w: number; h: number }[] = [];
  onView?: () => void;
  /** px covered by toolbars at the top and the hint at the bottom, for fitting */
  margins: () => { top: number; bottom: number } = () => ({ top: 84, bottom: 110 });
  private ro: ResizeObserver;
  private raf = 0;

  private host: HTMLElement;
  constructor(host: HTMLElement) {
    this.host = host;
    this.base = document.createElement('canvas');
    this.top = document.createElement('canvas');
    for (const c of [this.base, this.top]) { c.style.position = 'absolute'; c.style.inset = '0'; c.style.width = '100%'; c.style.height = '100%'; host.appendChild(c); }
    this.top.style.touchAction = 'none';
    if (import.meta.env.DEV) (globalThis as { __plan?: PlanView }).__plan = this;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  dispose() { this.ro.disconnect(); cancelAnimationFrame(this.raf); this.base.remove(); this.top.remove(); }

  private resize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    for (const c of [this.base, this.top]) { c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr); }
    this.redraw();
  }

  setDrawing(d: Drawing2D) {
    this.d = d;
    this.visible = d.layers.map((l) => l.on && l.plot);
    const e = extents(d, () => true);
    this.ox = e ? (e.min[0] + e.max[0]) / 2 : 0; this.oy = e ? (e.min[1] + e.max[1]) / 2 : 0;
    this.build();
    this.fit();
  }

  setVisible(v: boolean[]) { this.visible = v; this.redraw(); }
  setPaper(p: boolean) { this.paper = p; this.redraw(); }

  private build() {
    const d = this.d!;
    const key = new Map<string, number>();
    this.groups = [];
    const segs: number[] = [];
    d.shapes.forEach((s, si) => {
      const k = `${s.layer}|${s.color}|${s.dash}`;
      let g = key.get(k);
      if (g === undefined) { g = this.groups.length; key.set(k, g); this.groups.push({ color: s.color, dash: s.dash, layer: s.layer, path: new Path2D(), fill: null, points: [] }); }
      const G = this.groups[g];
      const p = s.pts;
      if (s.kind === 'point') { G.points.push([p[0], p[1]]); segs.push(si, 0); return; }
      const path = s.kind === 'solid' ? (G.fill ??= new Path2D()) : G.path;
      path.moveTo(p[0] - this.ox, p[1] - this.oy);
      for (let i = 2; i < p.length; i += 2) { path.lineTo(p[i] - this.ox, p[i + 1] - this.oy); segs.push(si, i / 2 - 1); }
      if (s.kind === 'solid') path.closePath();
    });
    this.segs = new Int32Array(segs);
    // grid index of segments for picking
    const e = extents(d, () => true);
    if (!e) { this.grid = null; return; }
    const W = Math.max(e.max[0] - e.min[0], 1e-6), H = Math.max(e.max[1] - e.min[1], 1e-6);
    const cell = Math.max(W, H) / 256;
    const nx = Math.ceil(W / cell) + 1, ny = Math.ceil(H / cell) + 1;
    const cells = new Map<number, number[]>(), big: number[] = [];
    for (let k = 0; k < this.segs.length; k += 2) {
      const [a, b] = this.segEnds(k);
      const i0 = Math.floor((Math.min(a[0], b[0]) - e.min[0]) / cell), i1 = Math.floor((Math.max(a[0], b[0]) - e.min[0]) / cell);
      const j0 = Math.floor((Math.min(a[1], b[1]) - e.min[1]) / cell), j1 = Math.floor((Math.max(a[1], b[1]) - e.min[1]) / cell);
      if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) { big.push(k); continue; }
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = j * nx + i; let l = cells.get(c); if (!l) cells.set(c, (l = [])); l.push(k); }
    }
    this.grid = { x0: e.min[0], y0: e.min[1], cell, nx, ny, cells, big };
  }

  private segEnds(k: number): [P2, P2] {
    const s = this.d!.shapes[this.segs[k]], i = this.segs[k + 1], p = s.pts;
    if (s.kind === 'point') return [[p[0], p[1]], [p[0], p[1]]];
    return [[p[i * 2], p[i * 2 + 1]], [p[i * 2 + 2], p[i * 2 + 3]]];
  }

  /** segment keys near a world point */
  private near(x: number, y: number, r: number): number[] {
    const g = this.grid;
    if (!g) return [];
    const out = new Set<number>();
    const i0 = Math.max(0, Math.floor((x - r - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.floor((x + r - g.x0) / g.cell));
    const j0 = Math.max(0, Math.floor((y - r - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.floor((y + r - g.y0) / g.cell));
    if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 4096) for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (const k of g.cells.get(j * g.nx + i) ?? []) out.add(k);
    else for (let k = 0; k < this.segs.length; k += 2) out.add(k);
    for (const k of g.big) out.add(k);
    return [...out].filter((k) => this.visible[this.d!.shapes[this.segs[k]].layer]);
  }

  // ---------- view ----------
  toWorld(sx: number, sy: number): P2 { return [this.cx + (sx - this.w / 2) / this.z, this.cy - (sy - this.h / 2) / this.z]; }
  toScreen(p: P2): P2 { return [(p[0] - this.cx) * this.z + this.w / 2, (this.cy - p[1]) * this.z + this.h / 2]; }

  fit() {
    const e = this.d ? extents(this.d, (l) => this.visible[l]) : null;
    if (!e) { this.cx = 0; this.cy = 0; this.z = 1; this.redraw(); return; }
    const W = Math.max(e.max[0] - e.min[0], 1e-3), H = Math.max(e.max[1] - e.min[1], 1e-3);
    // room for the toolbars above and the hint below
    const { top, bottom } = this.margins();
    this.z = Math.min((this.w - 48) / W, (this.h - top - bottom) / H);
    this.cx = (e.min[0] + e.max[0]) / 2; this.cy = (e.min[1] + e.max[1]) / 2 - ((bottom - top) / 2) / this.z;
    if (!(this.z > 0)) this.z = Math.min(this.w / W, this.h / H) * 0.9;
    this.redraw();
  }
  zoomAt(sx: number, sy: number, f: number) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.z = Math.min(1e7, Math.max(1e-7, this.z * f));
    this.cx = wx - (sx - this.w / 2) / this.z; this.cy = wy + (sy - this.h / 2) / this.z;
    this.redraw();
  }
  panBy(dx: number, dy: number) { this.cx -= dx / this.z; this.cy += dy / this.z; this.redraw(); }

  redraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.drawBase(); this.drawTop(); this.onView?.(); });
  }
  redrawTop() { this.drawTop(); }

  private ink() { return this.paper ? '#111418' : '#E8EAED'; }
  private css(c: number) { return c === -1 ? this.ink() : (this.paper && c === 0xffffff ? '#111418' : `#${c.toString(16).padStart(6, '0')}`); }

  private drawBase() {
    const c = this.base.getContext('2d')!;
    const { dpr, z } = this;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = this.paper ? '#F4F5F7' : '#0B0D10';
    c.fillRect(0, 0, this.base.width, this.base.height);
    this.drawGrid(c);
    if (!this.d) return;
    c.setTransform(z * dpr, 0, 0, -z * dpr, (this.w / 2 - (this.cx - this.ox) * z) * dpr, (this.h / 2 + (this.cy - this.oy) * z) * dpr);
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.lineWidth = 1.25 / z;
    for (const g of this.groups) {
      if (!this.visible[g.layer]) continue;
      const col = this.css(g.color);
      c.strokeStyle = col; c.fillStyle = col;
      c.setLineDash(g.dash ? DASH[g.dash].map((v) => v / z) : []);
      c.stroke(g.path);
      if (g.fill) c.fill(g.fill);
      for (const p of g.points) { c.beginPath(); c.arc(p[0] - this.ox, p[1] - this.oy, 1.6 / z, 0, Math.PI * 2); c.fill(); }
    }
    c.setLineDash([]);
    // texts in screen space: tiny canvas fonts scale badly
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const t of this.d.texts) {
      if (!this.visible[t.layer]) continue;
      const px = t.h * z;
      if (px < 3.5) continue;
      const [sx, sy] = this.toScreen([t.x, t.y]);
      if (sx < -2000 || sx > this.w + 2000 || sy < -2000 || sy > this.h + 2000) continue;
      c.save();
      c.translate(sx, sy); c.rotate(-t.rot);
      c.fillStyle = this.css(t.color);
      c.font = `${px * 1.38}px Inter, system-ui, sans-serif`;
      c.textAlign = (['left', 'center', 'right'] as const)[t.halign] ?? 'left';
      c.textBaseline = (['alphabetic', 'bottom', 'middle', 'top'] as const)[t.valign] ?? 'alphabetic';
      const lines = t.text.split('\n');
      const lh = px * 1.66;
      const off = t.valign === 2 ? -((lines.length - 1) * lh) / 2 : t.valign === 3 ? 0 : -(lines.length - 1) * lh;
      lines.forEach((l, i) => c.fillText(l, 0, off + i * lh));
      c.restore();
    }
  }

  private drawGrid(c: CanvasRenderingContext2D) {
    // 1, 2, 5 × 10^k mm so lines are ≥ 14 px apart; every 5th or 10th stronger
    let step = 10 ** Math.floor(Math.log10(14 / this.z));
    for (const m of [1, 2, 5, 10]) if (step * m * this.z >= 14) { step *= m; break; }
    const [x0, y1] = this.toWorld(0, 0), [x1, y0] = this.toWorld(this.w, this.h);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.lineWidth = 1;
    const major = step * (String(step).startsWith('2') ? 5 : 10);
    for (const pass of [0, 1]) {
      c.strokeStyle = this.paper ? (pass ? '#CFD4DA' : '#E4E7EB') : (pass ? '#1F252D' : '#151A20');
      c.beginPath();
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
        const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-6;
        if (isMajor !== !!pass) continue;
        const sx = Math.round(this.toScreen([x, 0])[0]) + 0.5; c.moveTo(sx, 0); c.lineTo(sx, this.h);
      }
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
        const isMajor = Math.abs(y / major - Math.round(y / major)) < 1e-6;
        if (isMajor !== !!pass) continue;
        const sy = Math.round(this.toScreen([0, y])[1]) + 0.5; c.moveTo(0, sy); c.lineTo(this.w, sy);
      }
      c.stroke();
    }
  }

  private drawTop() {
    const c = this.top.getContext('2d')!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.top.width, this.top.height);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.d) return;
    const S = (p: P2) => this.toScreen(p);
    const accentLine = (w: number) => { c.strokeStyle = ACCENT; c.lineWidth = w; c.setLineDash([]); };
    // shapes picked or hovered
    const drawShape = (si: number, w: number) => {
      const p = this.d!.shapes[si].pts;
      accentLine(w);
      c.beginPath();
      for (let i = 0; i < p.length; i += 2) { const [x, y] = S([p[i], p[i + 1]]); if (i) c.lineTo(x, y); else c.moveTo(x, y); }
      c.stroke();
    };
    this.labelBoxes = [];
    for (const m of this.marks) {
      for (const si of m.shapes ?? []) drawShape(si, m.selected ? 3 : 2);
      accentLine(m.selected ? 2.5 : 1.75);
      c.beginPath();
      for (let i = 0; i + 1 < m.lines.length; i += 2) { const a = S(m.lines[i]), b = S(m.lines[i + 1]); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); }
      c.stroke();
      if (m.ring) { const [x, y] = S([m.ring.cx, m.ring.cy]); c.beginPath(); c.arc(x, y, m.ring.r * this.z, 0, Math.PI * 2); c.stroke(); }
      c.fillStyle = ACCENT;
      for (const d of m.dots) { const [x, y] = S(d); c.beginPath(); c.arc(x, y, 3.5, 0, Math.PI * 2); c.fill(); }
      this.label(c, m.label, S(m.at), m.selected, m.id);
    }
    for (const si of this.hoverShape) drawShape(si, 2.5);
    if (this.pendingPts.length) {
      c.fillStyle = ACCENT;
      accentLine(1.5); c.setLineDash([5, 4]);
      const pts = this.rubber ? [...this.pendingPts, this.rubber] : this.pendingPts;
      c.beginPath(); pts.forEach((p, i) => { const [x, y] = S(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.stroke();
      c.setLineDash([]);
      for (const p of this.pendingPts) { const [x, y] = S(p); c.beginPath(); c.arc(x, y, 3.5, 0, Math.PI * 2); c.fill(); }
    }
    const h = this.hover;
    if (h) {
      const [x, y] = S(h.p);
      if (h.circle && h.kind === 'centre') { c.strokeStyle = ACCENT; c.lineWidth = 1; c.setLineDash([4, 4]); c.beginPath(); c.arc(...S([h.circle.cx, h.circle.cy]), h.circle.r * this.z, 0, Math.PI * 2); c.stroke(); c.setLineDash([]); }
      c.strokeStyle = ACCENT; c.lineWidth = 2;
      c.beginPath();
      if (h.kind === 'end') c.rect(x - 5, y - 5, 10, 10);
      else if (h.kind === 'mid') { c.moveTo(x, y - 6); c.lineTo(x + 6, y + 5); c.lineTo(x - 6, y + 5); c.closePath(); }
      else if (h.kind === 'centre') c.arc(x, y, 6, 0, Math.PI * 2);
      else if (h.kind === 'int') { c.moveTo(x - 5, y - 5); c.lineTo(x + 5, y + 5); c.moveTo(x + 5, y - 5); c.lineTo(x - 5, y + 5); }
      else if (h.kind === 'on') { c.moveTo(x - 5, y - 5); c.lineTo(x + 5, y - 5); c.lineTo(x - 5, y + 5); c.lineTo(x + 5, y + 5); c.closePath(); }
      else { c.moveTo(x - 6, y); c.lineTo(x + 6, y); c.moveTo(x, y - 6); c.lineTo(x, y + 6); }
      c.stroke();
      if (this.tip) this.label(c, this.tip, [x + 14, y - 16], false, null, true);
    }
  }

  private label(c: CanvasRenderingContext2D, text: string, at: P2, selected: boolean, id: string | null, tip = false) {
    c.font = `${tip ? 500 : 600} 12px ${tip ? 'Inter, system-ui, sans-serif' : 'JetBrains Mono, ui-monospace, monospace'}`;
    const w = c.measureText(text).width + 14, h = 22;
    const x = tip ? at[0] : at[0] - w / 2, y = at[1] - h / 2;
    c.fillStyle = tip ? 'rgba(20,24,29,0.94)' : selected ? ACCENT : this.paper ? 'rgba(255,255,255,0.94)' : 'rgba(14,16,19,0.9)';
    c.strokeStyle = tip ? '#3A424D' : ACCENT; c.lineWidth = 1;
    c.beginPath(); c.roundRect(x, y, w, h, 6); c.fill(); c.stroke();
    c.fillStyle = tip ? '#E8EAED' : selected ? '#0E1013' : this.paper ? '#3E6A00' : ACCENT_TEXT;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText(text, x + 7, y + h / 2 + 0.5);
    if (id) this.labelBoxes.push({ id, x, y, w, h });
  }

  labelAt(sx: number, sy: number): string | null {
    for (let i = this.labelBoxes.length - 1; i >= 0; i--) { const b = this.labelBoxes[i]; if (sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) return b.id; }
    return null;
  }

  // ---------- picking ----------
  /** What the cursor snaps to: corners, centres, middles, crossings, then the nearest line. */
  snap(sx: number, sy: number, free = false): Snap2 | null {
    if (!this.d) return null;
    const P = this.toWorld(sx, sy);
    if (free) return { kind: 'free', p: P, shape: -1, seg: -1 };
    const tol = 10 / this.z;
    const keys = this.near(P[0], P[1], tol);
    const shapes = this.d.shapes;
    const d2 = (a: P2) => (a[0] - P[0]) ** 2 + (a[1] - P[1]) ** 2;
    let best: Snap2 | null = null, bd = tol * tol;
    const consider = (kind: SnapKind, p: P2, shape: number, seg: number, circle?: Snap2['circle'], bias = 1) => {
      const dd = d2(p) * bias;
      if (dd <= bd) { bd = dd; best = { kind, p, shape, seg, circle }; }
    };
    const seen = new Set<number>();
    // nearest point on a segment, and which shapes are near
    let onBest: Snap2 | null = null, onD = tol * tol;
    for (const k of keys) {
      const si = this.segs[k];
      const [a, b] = this.segEnds(k);
      const q = closest(a, b, P), dd = d2(q);
      if (dd < onD) { onD = dd; onBest = { kind: 'on', p: q, shape: si, seg: segmentOfPoint(shapes[si], this.segs[k + 1]) }; }
      if (seen.has(si)) continue;
      seen.add(si);
      const s = shapes[si];
      if (s.kind === 'point') { consider('end', [s.pts[0], s.pts[1]], si, -1); continue; }
      // corners and the middles of exact segments
      if (s.kind !== 'circle') {
        const v = s.kind === 'curve' ? s.pts : s.v;
        const n = v.length / 2;
        if (s.kind === 'curve') { consider('end', [v[0], v[1]], si, -1); consider('end', [v[n * 2 - 2], v[n * 2 - 1]], si, -1); }
        else for (let i = 0; i < n; i++) consider('end', [v[i * 2], v[i * 2 + 1]], si, Math.min(i, Math.max(0, n - 2)));
        if (s.kind !== 'curve') for (let i = 0; i < (s.closed ? n : n - 1); i++) consider('mid', segMid(s, i), si, i, undefined, 1.2);
      }
    }
    // centres: of circles and arcs near the cursor, when the cursor is near the centre
    for (const si of seen) {
      const s = shapes[si];
      const n = s.kind === 'poly' ? s.v.length / 2 : 1;
      for (let i = 0; i < n; i++) { const c = segmentCircle(s, i); if (c) consider('centre', [c.cx, c.cy], si, i, c); }
    }
    for (let si = 0; si < shapes.length; si++) {
      const s = shapes[si];
      if (!s.circle || seen.has(si) || !this.visible[s.layer]) continue;
      if ((s.circle.cx - P[0]) ** 2 + (s.circle.cy - P[1]) ** 2 <= bd) consider('centre', [s.circle.cx, s.circle.cy], si, 0, s.circle);
    }
    // crossings of two segments near the cursor
    if (keys.length < 400) {
      for (let x = 0; x < keys.length; x++) for (let y = x + 1; y < keys.length; y++) {
        if (this.segs[keys[x]] === this.segs[keys[y]]) continue;
        const [a, b] = this.segEnds(keys[x]), [c2, d] = this.segEnds(keys[y]);
        const q = crossing(a, b, c2, d);
        if (q) consider('int', q, this.segs[keys[x]], -1, undefined, 1.1);
      }
    }
    if (best) {
      const b = best as Snap2;
      // a corner/middle/crossing also says which segment the cursor is on, for Radius and Path
      if (onBest && b.shape === (onBest as Snap2).shape && b.seg < 0) b.seg = (onBest as Snap2).seg;
      if (!b.circle && b.kind !== 'centre' && onBest) { const ob = onBest as Snap2; if (ob.shape === b.shape) b.circle = segmentCircle(shapes[ob.shape], ob.seg) ?? undefined; }
      return b;
    }
    if (onBest) { const ob = onBest as Snap2; ob.circle = segmentCircle(shapes[ob.shape], ob.seg) ?? undefined; return ob; }
    return { kind: 'free', p: P, shape: -1, seg: -1 };
  }

  /** The shape and exact segment under the cursor, ignoring snaps. With `prefer`, a matching
   *  segment anywhere within reach wins over a closer one that doesn't match. */
  shapeAt(sx: number, sy: number, prefer?: (shape: number, seg: number) => boolean): { shape: number; seg: number; p: P2 } | null {
    if (!this.d) return null;
    const P = this.toWorld(sx, sy), tol = 8 / this.z;
    let best: { shape: number; seg: number; p: P2 } | null = null, bd = tol * tol, bestPref = false;
    for (const k of this.near(P[0], P[1], tol)) {
      const [a, b] = this.segEnds(k);
      const q = closest(a, b, P), dd = (q[0] - P[0]) ** 2 + (q[1] - P[1]) ** 2;
      if (dd > tol * tol) continue;
      const shape = this.segs[k], seg = segmentOfPoint(this.d.shapes[shape], this.segs[k + 1]);
      const pr = !!prefer?.(shape, seg);
      if ((pr && !bestPref) || (pr === bestPref && dd < bd)) { bd = dd; bestPref = pr; best = { shape, seg, p: q }; }
    }
    return best;
  }
}

function closest(a: P2, b: P2, p: P2): P2 {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return [a[0] + dx * t, a[1] + dy * t];
}
function crossing(a: P2, b: P2, c: P2, d: P2): P2 | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12 * (Math.hypot(r[0], r[1]) * Math.hypot(s[0], s[1]) + 1e-300)) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den, u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  // shared corners are corners, not crossings
  if ((t < 1e-6 || t > 1 - 1e-6) && (u < 1e-6 || u > 1 - 1e-6)) return null;
  return [a[0] + r[0] * t, a[1] + r[1] * t];
}
/** Middle of exact segment i: on the arc for bulged segments. */
export function segMid(s: Shape, i: number): P2 {
  const n = s.v.length / 2, j = (i + 1) % n;
  const a: P2 = [s.v[i * 2], s.v[i * 2 + 1]], b: P2 = [s.v[j * 2], s.v[j * 2 + 1]];
  const c = segmentCircle(s, i);
  if (!c || s.kind === 'circle') return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const bu = s.b ? s.b[i] : Math.tan(0);
  const a0 = Math.atan2(a[1] - c.cy, a[0] - c.cx);
  const m = a0 + 2 * Math.atan(bu);
  return [c.cx + c.r * Math.cos(m), c.cy + c.r * Math.sin(m)];
}
