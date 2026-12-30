/**
 * CAD Viewer for 2D drawings (DXF, DWG): layers, extents and measuring on a flat canvas.
 * Follows the "Viewer2D" board on the design canvas. Lengths, radii and enclosed areas come
 * from the exact geometry (arcs as arcs), not from the points drawn.
 */
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { segmentCircle, shapeArea, shapeLength, type P2 } from '../../core/cad/drawing.ts';
import { extents } from '../../core/cad/drawing.ts';
import type { LoadedDrawing } from '../../core/cad/info.ts';
import { formatArea, formatLength, formatNumber, parseLength, UNIT_NAMES, type LengthUnit, type Units } from '../../core/units.ts';
import { Fold, SizeLine, useFold } from './Fold.tsx';
import { undoKey, useMeasureHistory } from './history.ts';
import { alertToast } from '../app.tsx';
import { FullViewButton } from '../fullview.tsx';
import { PlanView, type Mark2, type Snap2 } from './plan.ts';

type Tool = 'select' | 'distance' | 'radius' | 'angle' | 'path' | 'calibrate';
const TOOLS: [Tool, string, string, string][] = [
  ['select', 'Select', 'S', 'Drag to move, wheel to zoom. Click a measurement\'s label to pick it; Del removes it.'],
  ['distance', 'Distance', 'M', 'Click two points. Snaps to ends, middles, centres and crossings.'],
  ['radius', 'Radius', 'R', 'Click an arc or a circle. Shows R, Ø and the centre.'],
  ['angle', 'Angle', 'A', 'Click two straight lines, or three points with the corner in the middle.'],
  ['path', 'Path', 'P', 'Click a line, arc or polyline: its length, and the area inside if closed. Shift-click adds more.'],
];
const SNAP_NAMES: Record<Snap2['kind'], string> = { end: 'End point', mid: 'Middle', centre: 'Centre', int: 'Crossing', on: 'On the line', free: 'Free point' };
const SHORT: Record<Snap2['kind'], string> = { end: 'end', mid: 'middle', centre: 'centre', int: 'crossing', on: 'line', free: 'free' };
const FROM_NAMES: Record<string, string> = { POLY: 'polyline', LINE: 'line', ARC: 'arc', CIRCLE: 'circle', CURVE: 'curve', SOLID: 'solid', POINT: 'point', ELLIPSE: 'ellipse', SPLINE: 'spline' };

type M2 =
  | { id: string; kind: 'distance'; a: P2; b: P2; how: string }
  | { id: string; kind: 'radius'; c: { cx: number; cy: number; r: number }; how: string }
  | { id: string; kind: 'angle'; v: P2; a: P2; b: P2; how: string }
  | { id: string; kind: 'path'; shapes: number[]; length: number; area: number | null; what: string; at: P2 };

const deg = (v: number) => `${v.toFixed(1)}°`;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function scaleM(m: M2, f: number): M2 {
  const s = (p: P2): P2 => [p[0] * f, p[1] * f];
  switch (m.kind) {
    case 'distance': return { ...m, a: s(m.a), b: s(m.b) };
    case 'radius': return { ...m, c: { cx: m.c.cx * f, cy: m.c.cy * f, r: m.c.r * f } };
    case 'angle': return { ...m, v: s(m.v), a: s(m.a), b: s(m.b) };
    case 'path': return { ...m, length: m.length * f, area: m.area === null ? null : m.area * f * f, at: s(m.at) };
  }
}

/** Angle at v between the rays to a and b, 0–180°. */
const angleAt = (v: P2, a: P2, b: P2) => {
  const u = [a[0] - v[0], a[1] - v[1]], w = [b[0] - v[0], b[1] - v[1]];
  return (Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]) || 1)))) * 180) / Math.PI;
};

/** "1:2", "2:1", "1:2.5" for a drawing scale (real ÷ paper) */
export const ratioText = (s: number) => (s >= 1 ? `1:${+s.toFixed(3)}` : `${+(1 / s).toFixed(3)}:1`);

/** `paper`: for PDF pages, the drawing scale (null while it isn't set: sizes are on paper) */
function describe(m: M2, u: Units, selected: boolean, paper: { scale: number | null } | null): { kind: string; value: string; detail: string; mark: Mark2 } {
  const onPaper = !!paper && paper.scale === null;
  const sfx = onPaper ? ' on paper' : '';
  const L = (mm: number) => formatLength(mm, u) + sfx;
  const N = (mm: number) => formatNumber(mm, u);
  /** for a length: what it is on paper, once a scale is set */
  const P = (mm: number) => (paper?.scale ? ` · paper ${formatLength(mm / paper.scale, u)} × ${+paper.scale.toFixed(3)}` : '');
  const base = { id: m.id, selected, lines: [] as P2[], dots: [] as P2[] };
  switch (m.kind) {
    case 'distance': {
      const d = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]);
      return { kind: 'Distance', value: L(d), detail: `${m.how} · Δ ${N(Math.abs(m.b[0] - m.a[0]))} · ${N(Math.abs(m.b[1] - m.a[1]))}${P(d)}`,
        mark: { ...base, lines: [m.a, m.b], dots: [m.a, m.b], label: `${m.id} ${N(d)}${sfx}`, at: [(m.a[0] + m.b[0]) / 2, (m.a[1] + m.b[1]) / 2] } };
    }
    case 'radius':
      return { kind: 'Radius', value: `R ${L(m.c.r)}`, detail: `${m.how} · Ø ${N(m.c.r * 2)} · centre ${N(m.c.cx)}, ${N(m.c.cy)}${P(m.c.r)}`,
        mark: { ...base, ring: m.c, dots: [[m.c.cx, m.c.cy]], lines: [[m.c.cx, m.c.cy], [m.c.cx + m.c.r * Math.SQRT1_2, m.c.cy + m.c.r * Math.SQRT1_2]], label: `${m.id} R${N(m.c.r)}${sfx}`, at: [m.c.cx, m.c.cy - m.c.r * 0.5] } };
    case 'angle': {
      const a = angleAt(m.v, m.a, m.b);
      return { kind: 'Angle', value: deg(a), detail: `${m.how} · ${deg(180 - a)} beside it`,
        mark: { ...base, lines: [m.v, m.a, m.v, m.b], dots: [m.v], label: `${m.id} ${deg(a)}`, at: m.v } };
    }
    case 'path': {
      const closedTxt = m.area !== null ? ` · encloses ${formatArea(m.area, u)}${sfx}` : '';
      return { kind: 'Path length', value: L(m.length), detail: `${m.what}${closedTxt}${P(m.length)}`,
        mark: { ...base, shapes: m.shapes, label: `${m.id} ${N(m.length)}${sfx}`, at: m.at } };
    }
  }
}

export function DrawingView({ loaded, file, units, unitsPanel, openPicker, input, dropHandlers, onReassume, onPage, onScale }: {
  loaded: LoadedDrawing;
  file: File | null;
  units: Units;
  unitsPanel: JSX.Element;
  openPicker: () => void;
  input: JSX.Element;
  dropHandlers: Record<string, (e: DragEvent) => void>;
  onReassume: (unit: LengthUnit) => void;
  /** PDF: open another page */
  onPage: (n: number) => void;
  /** PDF: set the drawing scale (null: back to sizes on paper) */
  onScale: (s: number | null) => void;
}) {
  const d = loaded.drawing;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<PlanView | null>(null);
  const sizeFold = useFold('size');
  const [visible, setVisible] = useState<boolean[]>(() => d.layers.map((l) => l.on && l.plot));
  const [paper, setPaper] = useState(false);
  const [tool, setTool] = useState<Tool>('distance');
  const hist = useMeasureHistory<M2>();
  const meas = hist.list;
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState<P2 | null>(null);
  const [pendingN, setPendingN] = useState(0);
  const pending = useRef<Snap2[]>([]);
  const scaleRef = useRef(loaded.scale);
  const touch = useMemo(() => matchMedia('(pointer: coarse)').matches, []);

  // a new file: fresh view state
  useEffect(() => {
    setVisible(d.layers.map((l) => l.on && l.plot)); hist.reset(); setSelected(null); pending.current = []; setPendingN(0);
  }, [loaded.name, file, loaded.pdf?.page]);
  // same file read in other units: measurements follow
  useEffect(() => {
    const f = loaded.scale / scaleRef.current;
    scaleRef.current = loaded.scale;
    if (f !== 1) { hist.mapAll((m) => scaleM(m, f)); pending.current = []; setPendingN(0); }
  }, [loaded.scale]);

  useEffect(() => {
    if (!host.current) return;
    const v = new PlanView(host.current);
    v.margins = () => {
      const stage = host.current!.getBoundingClientRect();
      const bar = host.current!.parentElement!.querySelector('.cv-toolbar')?.getBoundingClientRect();
      const hint = host.current!.parentElement!.querySelector('.cv-hint')?.getBoundingClientRect();
      return { top: (bar ? bar.bottom - stage.top : 0) + 12, bottom: (hint ? stage.bottom - hint.top : 0) + 12 };
    };
    view.current = v;
    return () => { v.dispose(); view.current = null; };
  }, []);
  useEffect(() => { const v = view.current; if (!v) return; v.setDrawing(d); v.setVisible(visible); v.fit(); }, [d]);
  useEffect(() => { view.current?.setVisible(visible); }, [visible]);
  useEffect(() => { view.current?.setPaper(paper); }, [paper]);

  const pdf = loaded.pdf ?? null;
  const described = useMemo(() => meas.map((m) => ({ m, ...describe(m, units, m.id === selected, pdf ? { scale: pdf.scale } : null) })), [meas, units, selected, pdf?.scale]);
  // setting the scale from a known dimension: the two ends picked, and the length typed
  const [cal, setCal] = useState<{ a: P2; b: P2 } | null>(null);
  const [calText, setCalText] = useState('');
  useEffect(() => { const v = view.current; if (v) { v.marks = described.map((x) => x.mark); v.redrawTop(); } }, [described]);

  // ---------- picking ----------
  const toolRef = useRef(tool); toolRef.current = tool;
  const unitsRef = useRef(units); unitsRef.current = units;
  const measRef = hist.current;
  const nextId = hist.nextId;
  const push = (m: M2) => { hist.change((l) => [...l, m]); setSelected(null); };
  const isStraight = (s: Snap2) => s.shape >= 0 && s.seg >= 0 && !segmentCircle(d.shapes[s.shape], s.seg) && d.shapes[s.shape].kind !== 'curve' && d.shapes[s.shape].kind !== 'point';
  const segEnds = (s: Snap2): [P2, P2] => {
    const sh = d.shapes[s.shape], n = sh.v.length / 2, j = (s.seg + 1) % n;
    return [[sh.v[s.seg * 2], sh.v[s.seg * 2 + 1]], [sh.v[j * 2], sh.v[j * 2 + 1]]];
  };

  const describeShape = (si: number) => {
    const s = d.shapes[si];
    const name = FROM_NAMES[s.from] ?? s.from.toLowerCase();
    return `${d.layers[s.layer].name} ${name}${s.closed && s.kind !== 'circle' ? ' · closed' : ''}`;
  };

  const tipFor = (s: Snap2 | null, t: Tool): string => {
    if (!s || t === 'select') return '';
    const u = unitsRef.current, p = pending.current;
    if (t === 'radius') return s.circle ? `${s.kind === 'centre' ? 'Centre' : d.shapes[s.shape].kind === 'circle' ? 'Circle' : 'Arc'} · R ${formatLength(s.circle.r, u)}` : s.shape >= 0 ? 'Not an arc' : '';
    if (t === 'path') { if (s.shape < 0) return ''; const sh = d.shapes[s.shape]; return `${describeShape(s.shape)} · ${formatLength(shapeLength(sh), u)}`; }
    if ((t === 'distance' || t === 'calibrate') && p.length === 1) return `${SNAP_NAMES[s.kind]} · ${formatLength(Math.hypot(s.p[0] - p[0].p[0], s.p[1] - p[0].p[1]), u)}`;
    if (t === 'angle' && !p.length && isStraight(s)) return 'Line · click a second line';
    if (t === 'angle' && p.length === 1 && isStraight(p[0]) && p[0].kind === 'on') return isStraight(s) ? 'Second line' : 'Click a straight line';
    return SNAP_NAMES[s.kind] + (s.kind === 'centre' && s.circle ? ` · R ${formatLength(s.circle.r, u)}` : '');
  };

  const snapFor = (e: PointerEvent): Snap2 | null => {
    const v = view.current!;
    const r = v.top.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const t = toolRef.current;
    if (t === 'path' || t === 'radius' || (t === 'angle' && (pending.current.length ? pending.current[0].kind === 'on' && isStraight(pending.current[0]) : false))) {
      const s = v.shapeAt(x, y, t === 'radius' ? (si, seg) => !!segmentCircle(d.shapes[si], seg) : undefined);
      if (!s) return null;
      const snap = v.snap(x, y);
      return { kind: 'on', p: s.p, shape: s.shape, seg: s.seg, circle: (t === 'radius' && snap?.kind === 'centre' ? snap.circle : undefined) ?? segmentCircle(d.shapes[s.shape], s.seg) ?? undefined };
    }
    return v.snap(x, y, e.altKey);
  };

  const onHover = (s: Snap2 | null, e: PointerEvent) => {
    const v = view.current!;
    const t = toolRef.current;
    const r = v.top.getBoundingClientRect();
    setCursor(v.toWorld(e.clientX - r.left, e.clientY - r.top));
    v.hover = t === 'select' ? null : s;
    v.tip = tipFor(s, t);
    v.hoverShape = (t === 'path' || (t === 'radius' && s?.circle) || (t === 'angle' && s && isStraight(s) && (!pending.current.length || pending.current[0].kind === 'on'))) && s && s.shape >= 0 ? [s.shape] : [];
    v.pendingPts = pending.current.map((p) => p.p);
    v.rubber = pending.current.length && (t === 'distance' || t === 'calibrate' || (t === 'angle' && pending.current[0].kind !== 'on')) && s ? s.p : null;
    v.redrawTop();
  };

  const onClick = (s: Snap2 | null, shift: boolean) => {
    const t = toolRef.current;
    if (t === 'select') { setSelected(null); return; }
    if (!s) return;
    const p = pending.current;
    const done = () => { pending.current = []; setPendingN(0); };
    const keep = (x: Snap2) => { pending.current = [...p, x]; setPendingN(pending.current.length); };
    if (t === 'calibrate') {
      if (!p.length) return keep(s);
      setCal({ a: p[0].p, b: s.p }); setCalText('');
      return done();
    }
    if (t === 'distance') {
      if (!p.length) return keep(s);
      push({ id: nextId(), kind: 'distance', a: p[0].p, b: s.p, how: `${SHORT[p[0].kind]} → ${SHORT[s.kind]}` });
      return done();
    }
    if (t === 'radius') {
      if (!s.circle) { alertToast('That isn\'t an arc or a circle. Click a curved line.'); return; }
      const sh = d.shapes[s.shape];
      push({ id: nextId(), kind: 'radius', c: s.circle, how: sh.kind === 'circle' ? 'circle' : sh.kind === 'arc' ? 'arc' : 'arc in a polyline' });
      return;
    }
    if (t === 'angle') {
      // two straight lines, or three points
      if (!p.length) { if (isStraight(s)) return keep({ ...s, kind: 'on' }); return keep(s); }
      if (p[0].kind === 'on' && isStraight(p[0]) && p.length === 1) {
        if (!isStraight(s)) { alertToast('Click a second straight line, or Esc and start with three points.'); return; }
        const [a1, a2] = segEnds(p[0]), [b1, b2] = segEnds(s);
        const r = [a2[0] - a1[0], a2[1] - a1[1]], q = [b2[0] - b1[0], b2[1] - b1[1]];
        const den = r[0] * q[1] - r[1] * q[0];
        if (Math.abs(den) < 1e-9 * Math.hypot(...r) * Math.hypot(...q)) { alertToast('Those lines are parallel: 0°.'); return done(); }
        const tt = ((b1[0] - a1[0]) * q[1] - (b1[1] - a1[1]) * q[0]) / den;
        const v: P2 = [a1[0] + r[0] * tt, a1[1] + r[1] * tt];
        // rays from the corner towards where each line was clicked
        const away = (pt: P2, e1: P2, e2: P2): P2 => (Math.hypot(pt[0] - v[0], pt[1] - v[1]) > 1e-9 ? pt : Math.hypot(e1[0] - v[0], e1[1] - v[1]) > Math.hypot(e2[0] - v[0], e2[1] - v[1]) ? e1 : e2);
        push({ id: nextId(), kind: 'angle', v, a: away(p[0].p, a1, a2), b: away(s.p, b1, b2), how: 'between two lines' });
        return done();
      }
      if (p.length < 2) return keep(s);
      push({ id: nextId(), kind: 'angle', v: p[1].p, a: p[0].p, b: s.p, how: 'three points' });
      return done();
    }
    if (t === 'path') {
      if (s.shape < 0) return;
      const sh = d.shapes[s.shape];
      const last = measRef.current[measRef.current.length - 1];
      if (shift && last?.kind === 'path') {
        if (last.shapes.includes(s.shape)) return;
        hist.change((l) => l.map((m) => (m.id === last.id && m.kind === 'path' ? { ...m, shapes: [...m.shapes, s.shape], length: m.length + shapeLength(sh), area: null, what: `${m.shapes.length + 1} shapes · total` } : m)));
        return;
      }
      push({ id: nextId(), kind: 'path', shapes: [s.shape], length: shapeLength(sh), area: shapeArea(sh), what: describeShape(s.shape), at: s.p });
    }
  };

  // pointer: drag pans (any tool), wheel and pinch zoom, a click measures
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const el = v.top;
    const ptrs = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; moved: boolean } | null = null, pinch = 0, raf = 0, last: PointerEvent | null = null;
    const pd = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) down = { x: e.clientX, y: e.clientY, moved: false };
      else { down = null; const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    };
    const pm = (e: PointerEvent) => {
      const prev = ptrs.get(e.pointerId);
      if (prev) {
        if (ptrs.size === 2) {
          ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const [a, b] = [...ptrs.values()];
          const dd = Math.hypot(a.x - b.x, a.y - b.y), r = el.getBoundingClientRect();
          if (pinch) v.zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, dd / pinch);
          pinch = dd;
          return;
        }
        if (down && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) down.moved = true;
        if (down?.moved) { v.panBy(e.clientX - prev.x, e.clientY - prev.y); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); el.style.cursor = 'grabbing'; return; }
      }
      last = e;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (last && view.current) onHover(snapFor(last), last); });
    };
    const pu = (e: PointerEvent) => {
      ptrs.delete(e.pointerId);
      el.style.cursor = '';
      if (ptrs.size) return;
      const wasClick = down && !down.moved && e.button === 0;
      down = null; pinch = 0;
      if (!wasClick) return;
      const r = el.getBoundingClientRect();
      const id = v.labelAt(e.clientX - r.left, e.clientY - r.top);
      if (id) { setSelected((s) => (s === id ? null : id)); return; }
      onClick(snapFor(e), e.shiftKey);
      onHover(snapFor(e), e);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      v.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
    };
    const leave = () => { v.hover = null; v.hoverShape = []; v.rubber = null; v.redrawTop(); setCursor(null); };
    v.onView = () => { if (last) { const r = el.getBoundingClientRect(); setCursor(v.toWorld(last.clientX - r.left, last.clientY - r.top)); } };
    el.addEventListener('pointerdown', pd); el.addEventListener('pointermove', pm); el.addEventListener('pointerup', pu); el.addEventListener('pointercancel', pu);
    el.addEventListener('wheel', wheel, { passive: false }); el.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('pointerdown', pd); el.removeEventListener('pointermove', pm); el.removeEventListener('pointerup', pu); el.removeEventListener('pointercancel', pu);
      el.removeEventListener('wheel', wheel); el.removeEventListener('pointerleave', leave);
    };
  }, [d]);

  const cancelPending = () => { pending.current = []; setPendingN(0); const v = view.current; if (v) { v.pendingPts = []; v.rubber = null; v.hoverShape = []; v.redrawTop(); } };
  useEffect(() => { cancelPending(); }, [tool]);

  // keys: tools, F fits, Esc, Delete, undo/redo
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const u = undoKey(e);
      if (u) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || t.closest('dialog')) return; // the field's own undo
        e.preventDefault();
        // a measurement half done: undo drops its points first
        if (u === 'undo' && pending.current.length) { cancelPending(); return; }
        if (u === 'undo' ? hist.undo() : hist.redo()) setSelected(null);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('dialog')) return;
      const k = e.key.toLowerCase();
      const hit = TOOLS.find(([, , key]) => key.toLowerCase() === k);
      if (hit) { setTool(hit[0]); e.preventDefault(); return; }
      if (k === 'f') { view.current?.fit(); e.preventDefault(); return; }
      if (e.key === 'Escape') { if (pending.current.length) cancelPending(); else if (toolRef.current === 'calibrate') { setCal(null); setTool('distance'); } else setSelected(null); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { hist.change((l) => l.filter((m) => m.id !== selected)); setSelected(null); e.preventDefault(); }
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [selected]);

  const ext = useMemo(() => extents(d, (l) => visible[l]), [d, visible]);
  const size = ext ? [ext.max[0] - ext.min[0], ext.max[1] - ext.min[1]] : null;
  const hiddenByDefault = d.layers.filter((l) => !l.plot && l.shapes).map((l) => l.name);
  const textLayers = useMemo(() => new Set(d.texts.map((x) => x.layer)), [d]);
  const usedLayers = d.layers.map((l, i) => ({ l, i })).filter(({ l, i }) => l.shapes > 0 || textLayers.has(i));
  const entities = d.shapes.length + d.texts.length;
  const skipped = Object.entries(d.skipped);

  const copyText = () => {
    const lines = [
      loaded.name,
      size ? `Extents ${formatLength(size[0], units)} × ${formatLength(size[1], units)} (visible layers)` : 'Nothing visible',
      ...described.map((x) => `${x.m.id} ${x.kind} ${x.value} (${x.detail})`),
    ];
    navigator.clipboard?.writeText(lines.join('\n')).then(() => alertToast('Copied as text'), () => alertToast('Copying was blocked by the browser'));
  };

  const curTool = TOOLS.find((t) => t[0] === tool) ?? ['calibrate', 'Set scale', '', 'Click both ends of a dimension whose value you know, then type that value.'];
  const pendingHint = (tool === 'distance' || tool === 'calibrate') && pendingN === 1 ? (tool === 'calibrate' ? 'Now click the other end of the dimension.' : 'Now click the second point.')
    : tool === 'angle' && pendingN ? (pending.current[0]?.kind === 'on' && isStraight(pending.current[0]) ? 'Now click the second line.' : `Point ${pendingN + 1} of 3: the corner is the second.`) : null;
  const fileLine = pdf
    ? [d.format, d.shapes.length ? 'vector' : pdf.images ? 'scanned' : 'empty page', `${pdf.pages} page${pdf.pages > 1 ? 's' : ''}`, `${pdf.paper ? pdf.paper + ' ' : ''}(${pdf.size.map((v) => Math.round(v)).join(' × ')} mm)`].join(' · ')
    : [d.format + (d.version ? ` ${d.version}` : ''), file ? kb(file.size) : 'made here', `${entities.toLocaleString('en-GB')} entities`].join(' · ');
  // the scale card: paper length of the picked dimension, and the scale the typed length gives
  const calPaper = cal ? Math.hypot(cal.b[0] - cal.a[0], cal.b[1] - cal.a[1]) / loaded.scale : 0;
  const calReal = calText.trim() ? parseLength(calText, units.unit === 'ft' ? 'in' : units.unit) : NaN;
  const calScale = cal && calReal > 0 && calPaper > 0 ? calReal / calPaper : null;
  const startCal = () => { setCal(null); setTool('calibrate'); };
  const applyCal = () => { if (calScale) { onScale(calScale); setCal(null); setTool('distance'); } };
  // colour 7 is white on dark and black on white; the panel is always dark, so white here
  const swatch = (c: number, on: boolean) => `background: ${c === -1 ? '#E8EAED' : hex(c)}${on ? '' : '; opacity: 0.35'}`;

  return (
    <div class="cv">
      <aside class="cv-side" aria-label="File, units, layers and measurements">
        <section>
          <div class="row" style="flex-wrap: nowrap">
            <div class="mono cv-name">{loaded.name}</div>
            <span class="cv-badge">2D drawing</span>
          </div>
          <div class="hint">{fileLine}</div>
          {d.fileUnit ? (
            pdf ? null : <div class="row small" style="justify-content: space-between; gap: 12px"><span class="muted">File units</span><span class="mono" style="text-align: right">{d.unitConvention ? <>px <span class="muted">(96 per inch, the SVG standard)</span></> : <>{d.fileUnit.unit} <span class="muted">({d.fileUnit.source.startsWith('$') ? `$INSUNITS ${d.insunits}` : d.fileUnit.source})</span></>}</span></div>
          ) : (
            <div class="cv-chips"><span title="$INSUNITS is 0 or missing">No units in the file, read as</span><div class="chips">
              {(['mm', 'cm', 'm', 'in', 'ft'] as LengthUnit[]).map((u) => <button key={u} type="button" class="chip-btn" aria-pressed={loaded.sourceUnit === u} onClick={() => onReassume(u)}>{u}</button>)}
            </div></div>
          )}
          {d.warning && <div class="hint" style="color: var(--amber)">{d.warning}</div>}
          <div class="row"><button type="button" class="btn small" onClick={openPicker}>Open another</button></div>
        </section>

        {pdf && (
          <section>
            <div class="cv-head"><h2>Drawing scale</h2><span class={`cv-src ${pdf.scale ? 'file' : 'warn'}`}>{pdf.scale ? `Scale ${ratioText(pdf.scale)}` : 'Not set'}</span></div>
            {pdf.titleScale && pdf.scale === null && (
              <div class="row cv-note" style="flex-wrap: nowrap; justify-content: space-between">
                <span>The title block says <b class="mono">SCALE {pdf.titleScaleText}</b></span>
                <button type="button" class="btn small primary" onClick={() => onScale(pdf.titleScale)}>Use {ratioText(pdf.titleScale)}</button>
              </div>
            )}
            <div class="chips" role="radiogroup" aria-label="Drawing scale">
              {[1, 2, 5, 10, 0.5, ...(pdf.titleScale && ![1, 2, 5, 10, 0.5].includes(pdf.titleScale) ? [pdf.titleScale] : [])].map((s) => (
                <button key={s} type="button" role="radio" class="chip-btn" aria-checked={pdf.scale === s} aria-pressed={pdf.scale === s} onClick={() => onScale(pdf.scale === s ? null : s)}>{ratioText(s)}</button>
              ))}
              {pdf.scale !== null && ![1, 2, 5, 10, 0.5, pdf.titleScale].includes(pdf.scale) && <button type="button" class="chip-btn" aria-pressed="true" onClick={() => onScale(null)}>{ratioText(pdf.scale)}</button>}
            </div>
            <button type="button" class="btn small" aria-pressed={tool === 'calibrate'} onClick={startCal} disabled={!d.shapes.length}>Set from a known dimension</button>
            <div class="hint">{pdf.scale ? 'Measurements show real part sizes. Paper sizes are in each measurement\'s details.' : 'Until a scale is set, measurements show sizes on paper and are marked as such.'}</div>
          </section>
        )}

        {unitsPanel}

        <Fold title="Extents" open={sizeFold.open} onToggle={sizeFold.toggle}
          line={size && <SizeLine title="Extents" size={size} units={units} />} aside={!size && !sizeFold.open && <span class="v muted">nothing visible</span>}>
          <div class="cv-extents mono">{size ? <>{formatNumber(size[0], units)} × {formatNumber(size[1], units)} <span class="muted">{units.unit === 'ft' ? '' : units.unit}</span></> : <span class="muted">nothing visible</span>}</div>
          <div class="cv-copy"><div class="hint">{UNIT_NAMES[units.unit]} · visible layers only{hiddenByDefault.length ? ` · ${hiddenByDefault.join(', ')} left out (not plotted)` : ''}</div>
            <button type="button" class="btn small" onClick={copyText}>Copy</button></div>
        </Fold>

        <section>
          <div class="cv-head"><h2>Layers · {usedLayers.length}</h2>
            {visible.some((v, i) => !v && d.layers[i].shapes) && <button type="button" class="btn small ghost" onClick={() => setVisible(d.layers.map(() => true))}>Show all</button>}</div>
          <ul class="cv-parts cv-layers">
            {usedLayers.map(({ l, i }) => (
              <li key={i}>
                <label>
                  <input type="checkbox" checked={visible[i]} onChange={() => setVisible((v) => v.map((x, k) => (k === i ? !x : x)))} />
                  <span class="sw" style={swatch(l.color, visible[i])} />
                  <span class="name">{l.name}</span>
                  <span class="mono small muted">{!l.plot ? 'not plotted' : !l.on ? 'off in file' : l.linetype && !/^continuous$/i.test(l.linetype) ? l.linetype.toLowerCase() : l.shapes || `${d.texts.filter((x) => x.layer === i).length} texts`}</span>
                </label>
              </li>
            ))}
          </ul>
          {(skipped.length > 0 || d.paperEntities > 0) && (
            <div class="hint">{[
              skipped.length ? `Not drawn: ${skipped.map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ')}.` : '',
              d.paperEntities ? `${d.paperEntities} entities on layouts (sheets) aren't shown; this is the model.` : '',
            ].filter(Boolean).join(' ')}</div>
          )}
        </section>

        <section class="cv-meas">
          <div class="cv-head"><h2>Measurements</h2>{meas.length > 0 && <button type="button" class="btn small ghost" onClick={() => { hist.change(() => []); setSelected(null); }}>Clear all</button>}</div>
          {meas.length ? (
            <ul>
              {described.map((x) => (
                <li key={x.m.id} class={x.m.id === selected ? 'sel' : ''}>
                  <button type="button" class="cv-id mono" aria-pressed={x.m.id === selected} onClick={() => setSelected(x.m.id === selected ? null : x.m.id)}>{x.m.id}</button>
                  <span class="cv-mtext">
                    <span class="row" style="justify-content: space-between; flex-wrap: nowrap"><span class="muted">{x.kind}</span><b class="mono">{x.value}</b></span>
                    <span class="mono hint">{x.detail}</span>
                  </span>
                  <button type="button" class="cv-del" aria-label={`Delete ${x.m.id}`} onClick={() => { hist.change((l) => l.filter((y) => y.id !== x.m.id)); if (selected === x.m.id) setSelected(null); }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p class="note" style="margin: 0">No measurements yet. Pick Distance (M) and click two points on the drawing.</p>}
          <div class="drawer-note">Lengths, radii and areas come from the exact arcs and lines in the file. Changing units re-labels them; nothing is re-measured.</div>
        </section>
        {input}
      </aside>

      <main class={`preview cv-stage cv-plan${paper ? ' paper' : ''}`} aria-label="2D drawing" {...dropHandlers}>
        <div class="stage3d" ref={host} />
        <div class="toolbar cv-toolbar">
          <div class="cv-tools">
            {d.paperEntities > 0 && (
              <div class="mode floating" role="tablist" aria-label="Layouts">
                <button type="button" role="tab" aria-selected="true" class="on" title="Layouts (sheets) aren't shown yet">Model</button>
              </div>
            )}
            <div class="mode floating" role="toolbar" aria-label="Measure">
              {TOOLS.map(([id, label, key, tip]) => (
                <button key={id} type="button" aria-pressed={tool === id} class={tool === id ? 'tool on' : 'tool'} title={tip} onClick={() => setTool(id)}>
                  <span>{label}</span><kbd>{key}</kbd>
                </button>
              ))}
            </div>
          </div>
          <div class="spacer" />
          {pdf && pdf.pages > 1 && (
            <div class="mode floating" role="toolbar" aria-label="Pages">
              <button type="button" aria-label="Previous page" disabled={pdf.page <= 1} onClick={() => onPage(pdf.page - 1)}>‹</button>
              <span class="cv-page mono">Page {pdf.page} / {pdf.pages}</span>
              <button type="button" aria-label="Next page" disabled={pdf.page >= pdf.pages} onClick={() => onPage(pdf.page + 1)}>›</button>
            </div>
          )}
          <div class="mode floating" role="toolbar" aria-label="Display">
            <button type="button" aria-pressed={paper} class={paper ? 'on' : ''} onClick={() => setPaper(!paper)}>{paper ? 'Dark background' : 'White background'}</button>
            <button type="button" aria-label="Fit to view" title="Fit (F)" onClick={() => view.current?.fit()}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            </button>
          </div>
          <FullViewButton />
        </div>
        <div class="cv-bottom">
          <div class="cv-hint floating" role="status">
            <div><b>{curTool[1]}</b> <span class="muted">{pendingHint ?? curTool[3]}</span></div>
            {(tool === 'distance' || tool === 'angle' || tool === 'calibrate') && <div class="small muted">{touch ? 'Drag to move · pinch to zoom' : 'Drag to move · wheel to zoom · Alt places a free point · Esc cancels'}</div>}
          </div>
          <div class="spacer" />
          {cal && (
            <form class="cv-cal floating" aria-label="Set the scale from a known dimension" onSubmit={(e) => { e.preventDefault(); applyCal(); }}>
              <div class="t">Set the scale from a known dimension</div>
              <div class="small muted">On paper the two ends are <b class="mono">{formatLength(calPaper, units)}</b> apart.</div>
              <label class="row" style="gap: 8px; flex-wrap: nowrap">Real length
                <input class="mono" autoFocus inputMode="decimal" value={calText} onInput={(e) => setCalText(e.currentTarget.value)} placeholder={formatNumber(calPaper * (pdf?.titleScale ?? 1), units)} style="width: 110px" />
                <span class="muted">{units.unit === 'ft' ? 'in' : units.unit}</span></label>
              <div class="small mono">{calScale ? `Scale ${ratioText(calScale)}${pdf?.titleScale && Math.abs(calScale / pdf.titleScale - 1) < 0.01 ? ' · matches the title block' : ''}` : '\u00a0'}</div>
              <div class="row" style="justify-content: flex-end">
                <button type="button" class="btn small" onClick={() => { setCal(null); setTool('distance'); }}>Cancel</button>
                <button type="submit" class="btn small primary" disabled={!calScale}>Set scale</button>
              </div>
            </form>
          )}
          {cursor && <div class="cv-coords mono floating" aria-live="off">X {formatNumber(cursor[0], units)} · Y {formatNumber(cursor[1], units)} {units.unit === 'ft' ? '' : units.unit}</div>}
        </div>
      </main>
    </div>
  );
}
