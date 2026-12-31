/**
 * CAD Viewer: open a 3D file, turn it around and measure it. Layout and behaviour follow the
 * "Tool 4 · CAD Viewer" boards on the design canvas (Viewer3D, ViewerEmpty, ViewerStates).
 * Reads STEP, IGES and BREP (through OpenCascade) and meshes (STL, 3MF, OBJ, PLY, glTF);
 * 2D drawings (DXF, DWG through LibreDWG, SVG, PDF through pdf.js) open in DrawingView.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { LoadedDrawing, LoadedModel } from '../../core/cad/info.ts';
import { reassumeDrawing, reassumeUnit, setPdfScale } from '../../core/cad/info.ts';
import { circleFrom3, cornerAngle, distance, faceAngle, faceGap, unpackCircles, type Circle, type V3 } from '../../core/cad/measure.ts';
import { curvedShape, faceCentre, faceSizes, faceTitle, moveCircle, moveFace, type FaceEdge, type FaceShape } from '../../core/cad/face.ts';
import { compose, faceDown, IDENTITY, isIdentity, rotate, rotatePositions, type M3 } from '../../core/cad/orient.ts';
import { partOfTri, partsByName } from '../../core/cad/parts.ts';
import { extOf } from '../../core/cad/readers.ts';
import { toBinarySTL } from '../../core/mesh/stl.ts';
import { downloadName, toolBySlug } from '../../core/tools.ts';
import {
  formatArea, formatLength, formatNumber, formatSize, formatVolume, MM_PER, normalizeUnits, UNIT_NAMES, unitsFor,
  type LengthUnit, type Precision, type Units,
} from '../../core/units.ts';
import { alertToast } from '../app.tsx';
import { FullViewButton } from '../fullview.tsx';
import { IconDownload } from '../icons.tsx';
import { ToolRecent } from '../recent.tsx';
import { replaceQuery, takeHandOver } from '../router.ts';
import { addRecent, groundOf, pref, rememberGround, setPref, updateRecent } from '../store.ts';
import { lastUnits, setLastUnits } from '../units.ts';
import type { ViewName } from '../viewport.ts';
import { CadScene, type Drawing, type MeshData, type Snap } from './scene.ts';
import { FaceOverlay, sizeText, type FacePick } from './FaceOverlay.tsx';
import { undoKey, useMeasureHistory } from './history.ts';
import { Fold, SizeLine, useFold } from './Fold.tsx';
import { sameUnits, UnitsPanel } from './UnitsPanel.tsx';
import { DrawingView } from './DrawingView.tsx';

const SLUG = 'cad-viewer';
/** What a link (Recent) asks for the next file. */
interface LinkOptions { units?: Units; assume?: LengthUnit; page?: number; scale?: number }
function linkOptions(query: string): LinkOptions {
  const q = new URLSearchParams(query), o: LinkOptions = {};
  if (q.get('units')) o.units = normalizeUnits({ unit: q.get('units') as LengthUnit, precision: (q.get('prec') ?? undefined) as Precision | undefined });
  if (q.get('assume') && (q.get('assume')! in MM_PER)) o.assume = q.get('assume') as LengthUnit;
  if (Number(q.get('page')) >= 1) o.page = Math.floor(Number(q.get('page')));
  if (Number(q.get('scale')) > 0) o.scale = Number(q.get('scale'));
  return o;
}
type Tool = 'face' | 'distance' | 'diameter' | 'angle' | 'area' | 'ground';
const TOOLS: [Tool, string, string, string][] = [
  ['face', 'Face', 'I', 'Point at a face to see its size: length and width, hole or boss diameter, edge radius. Click to hold it.'],
  ['distance', 'Distance', 'M', 'Click two points, edges or faces. Two parallel faces give their gap: wall thickness.'],
  ['diameter', 'Diameter', 'D', 'Click a round edge, or three points on a curve. Shows Ø, R and the centre.'],
  ['angle', 'Angle', 'A', 'Click two flat faces, or three points with the corner in the middle.'],
  ['area', 'Area', 'R', 'Click a flat face. Shift-click adds more faces to the total.'],
];
/** Not a measurement: it sits with the camera buttons, and goes back to the tool before it. */
const GROUND: (typeof TOOLS)[number] = ['ground', 'Ground', 'G', 'Click the flat face the part should stand on. Esc cancels.'];
const SNAP_NAMES: Record<Snap['kind'], string> = { vertex: 'Corner', centre: 'Circle centre', midpoint: 'Middle of edge', edge: 'Edge', face: 'Face', point: 'Point', free: 'Free point' };

type Meas =
  | { id: string; kind: 'distance'; a: V3; b: V3; how: string }
  | { id: string; kind: 'gap'; a: V3; b: V3; n: V3 }
  | { id: string; kind: 'diameter'; c: Circle; how: string }
  | { id: string; kind: 'angle'; n1: V3; n2: V3; a: V3; b: V3 }
  | { id: string; kind: 'corner'; a: V3; b: V3; c: V3 }
  | { id: string; kind: 'area'; tris: number[]; area: number; at: V3; faces: number }
  | { id: string; kind: 'face'; shape: FaceShape; tris: number[] };

interface Loaded {
  model: LoadedModel; mesh: MeshData; file: File | null; sampleBytes: Uint8Array | null;
  /** how the model is turned from the way it is in the file, and the geometry as the file has it */
  turn: M3; asFiled: { positions: Float32Array; circles: Circle[] };
}

const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const mid = (a: V3, b: V3): V3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const scaleV = (a: V3, f: number): V3 => [a[0] * f, a[1] * f, a[2] * f];
const deg = (v: number) => `${v.toFixed(1)}°`;
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The measurement on the model turned by `r` and scaled by `f`; `mesh` is the model after that. */
function moveMeas(m: Meas, r: M3, f: number, mesh: MeshData): Meas {
  const p = (a: V3) => scaleV(rotate(r, a), f);
  switch (m.kind) {
    case 'distance': return { ...m, a: p(m.a), b: p(m.b) };
    case 'gap': return { ...m, a: p(m.a), b: p(m.b), n: rotate(r, m.n) };
    case 'diameter': return { ...m, c: moveCircle(m.c, r, f) };
    case 'angle': return { ...m, a: p(m.a), b: p(m.b), n1: rotate(r, m.n1), n2: rotate(r, m.n2) };
    case 'corner': return { ...m, a: p(m.a), b: p(m.b), c: p(m.c) };
    case 'area': return { ...m, area: m.area * f * f, at: p(m.at) };
    case 'face': return { ...m, shape: m.shape.kind === 'curved' ? curvedShape(mesh.positions, mesh.indices, m.tris) : moveFace(m.shape, r, f) };
  }
}

/** The file's model turned by `turn`: positions, round edges and bounding box. */
function turned(l: Loaded, turn: M3): Loaded {
  const same = isIdentity(turn);
  const positions = same ? l.asFiled.positions : rotatePositions(l.asFiled.positions, turn);
  const circles = same ? l.asFiled.circles : l.asFiled.circles.map((c) => moveCircle(c, turn));
  return {
    ...l, turn: same ? IDENTITY : turn,
    model: { ...l.model, positions, stats: { ...l.model.stats, bbox: boundsOf(positions) } },
    mesh: { ...l.mesh, positions, circles },
  };
}

/** Value, kind name, detail line and 3D drawing of a measurement, in the units shown. */
function describe(m: Meas, u: Units, selected: boolean): { kind: string; value: string; detail: string; drawing: Drawing } {
  const L = (mm: number) => formatLength(mm, u);
  const base = { id: m.id, selected, dots: [] as V3[], lines: [] as V3[] };
  switch (m.kind) {
    case 'distance': {
      const d = distance(m.a, m.b);
      return { kind: 'Distance', value: L(d.length), detail: `${m.how} · Δ ${formatNumber(d.dx, u)} · ${formatNumber(d.dy, u)} · ${formatNumber(d.dz, u)}`,
        drawing: { ...base, lines: [m.a, m.b], dots: [m.a, m.b], label: `${m.id} ${L(d.length)}`, at: mid(m.a, m.b) } };
    }
    case 'gap': {
      const g = faceGap(m.a, m.n, m.b, m.n) ?? 0;
      const s = (m.b[0] - m.a[0]) * m.n[0] + (m.b[1] - m.a[1]) * m.n[1] + (m.b[2] - m.a[2]) * m.n[2];
      const foot = add(m.a, m.n, s);
      return { kind: 'Face to face', value: L(g), detail: 'parallel faces · gap',
        drawing: { ...base, lines: [m.a, foot], dots: [m.a, foot], label: `${m.id} ${L(g)}`, at: mid(m.a, foot) } };
    }
    case 'diameter':
      return { kind: 'Diameter', value: `Ø ${L(m.c.radius * 2)}`, detail: `${m.how} · R ${L(m.c.radius)}`,
        drawing: { ...base, ring: m.c, dots: [m.c.center], label: `${m.id} Ø ${L(m.c.radius * 2)}`, at: m.c.center } };
    case 'angle': {
      const a = faceAngle(m.n1, m.n2);
      return { kind: 'Angle', value: deg(a.normals), detail: `between two faces · ${deg(a.faces)} inside`,
        drawing: { ...base, lines: [m.a, m.b], dots: [m.a, m.b], label: `${m.id} ${deg(a.normals)}`, at: mid(m.a, m.b) } };
    }
    case 'corner': {
      const a = cornerAngle(m.a, m.b, m.c);
      return { kind: 'Angle', value: deg(a), detail: 'three points, corner in the middle',
        drawing: { ...base, lines: [m.a, m.b, m.b, m.c], dots: [m.a, m.b, m.c], label: `${m.id} ${deg(a)}`, at: m.b } };
    }
    case 'face': {
      const [first, ...rest] = faceSizes(m.shape);
      const second = rest[0] && rest[0].id !== 'hole' && rest[0].id !== 'boss' ? rest[0] : null;
      const value = m.shape.kind === 'curved' ? formatArea(m.shape.area, u)
        : !second ? sizeText(first, u)
        : first.id === 'diameter' || first.id === 'radius' ? `${first.id === 'radius' ? 'R' : 'Ø'} ${formatSize([first.mm, second.mm], u)}` : formatSize([first.mm, second.mm], u);
      const detail = [...faceSizes(m.shape).map((s) => `${s.label.toLowerCase()} ${sizeText(s, u)}`), ...(m.shape.kind === 'curved' ? [] : [`area ${formatArea(m.shape.area, u)}`])].join(' · ');
      return { kind: faceTitle(m.shape).title, value, detail, drawing: { ...base, tris: m.tris, label: `${m.id} ${value}`, at: faceCentre(m.shape) } };
    }
    case 'area':
      return { kind: 'Area', value: formatArea(m.area, u), detail: m.faces === 1 ? 'one face' : `${m.faces} faces`,
        drawing: { ...base, tris: m.tris, label: `${m.id} ${formatArea(m.area, u)}`, at: m.at } };
  }
}

function boundsOf(P: Float32Array): LoadedModel['stats']['bbox'] {
  if (!P.length) return null;
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) { const k = i % 3; if (P[i] < min[k]) min[k] = P[i]; if (P[i] > max[k]) max[k] = P[i]; }
  return { min, max };
}

/** Scrolls `box`, and nothing around it, just enough to show `row`. */
function reveal(box: Element, row: Element) {
  const b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (r.top < b.top) box.scrollTop -= b.top - r.top + 8;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 8;
}

/** A file without units: guess from its size. Read as mm, under 12 units across is small enough that inches are likelier. */
function suggestUnit(rawMax: number): LengthUnit { return rawMax > 0 && rawMax < 12 ? 'in' : 'mm'; }

export function CadViewerPage({ query }: { query: string }) {
  const [phase, setPhase] = useState<'empty' | 'loading' | 'error' | 'loaded'>('empty');
  const [step, setStep] = useState('');
  const [pct, setPct] = useState<{ got: number; total: number } | null>(null);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [error, setError] = useState<{ name: string; message: string } | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [drawing, setDrawing] = useState<{ l: LoadedDrawing; file: File | null } | null>(null);
  const [units, setUnits] = useState<Units>(lastUnits);
  const [source, setSource] = useState<'file' | 'choice' | 'last'>('last');
  const [banner, setBanner] = useState<{ remember: boolean } | null>(null);
  const [tool, setTool] = useState<Tool>('face');
  /** the tool to go back to after Ground */
  const before = useRef<Tool>('face');
  const [faceHover, setFaceHover] = useState<FacePick | null>(null);
  const [facePin, setFacePin] = useState<FacePick | null>(null);
  const hist = useMeasureHistory<Meas>();
  const meas = hist.list;
  const [selected, setSelected] = useState<string | null>(null);
  const [sizeBox, setSizeBox] = useState(true);
  const sizeFold = useFold('size');
  const [edges, setEdges] = useState(true);
  const [view, setView] = useState<ViewName | null>('iso');
  const [pendingN, setPendingN] = useState(0);
  const [over, setOver] = useState(false);

  const stage = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const axes = useRef<SVGSVGElement>(null);
  const scene = useRef<CadScene | null>(null);
  const worker = useRef<Worker | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const partList = useRef<HTMLUListElement>(null);
  const pending = useRef<Snap[]>([]);
  const recentId = useRef<string | null>(null);
  const opts = useRef<LinkOptions>({});
  /** PDF: the drawing scale set for each page of the open file */
  const pdfScales = useRef(new Map<number, number>());
  const lastHover = useRef<{ tri: number; region: Set<number> | null; tris: number[] | null }>({ tri: -1, region: null, tris: null });

  // ---------- loading ----------
  const load = (src: { file?: File; sample?: boolean; page?: number }) => {
    if (!src.page) pdfScales.current = new Map(opts.current.page && opts.current.scale ? [[opts.current.page, opts.current.scale]] : []);
    worker.current?.terminate();
    const name = src.file?.name ?? 'sample';
    const ext = src.file ? extOf(src.file.name) : '3mf';
    const remembered = opts.current.assume ?? pref<LengthUnit | null>(`cad.assume.${ext}`, null);
    const assume = remembered ?? 'mm';
    setPhase('loading'); setStep('Reading the file'); setError(null);
    hist.reset(); setSelected(null); pending.current = []; setPendingN(0); setHidden(new Set()); setPct(null); setFaceHover(null); setFacePin(null);
    const w = new Worker(new URL('./load.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    w.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'progress') { setStep(m.step); setPct(m.total ? { got: m.got, total: m.total } : null); }
      else if (m.type === 'done2d') {
        w.terminate(); worker.current = null;
        let l = m.drawing as LoadedDrawing;
        const ps = l.pdf ? pdfScales.current.get(l.pdf.page) : undefined;
        if (ps) l = setPdfScale(l, ps);
        const fu = l.drawing.unitConvention ? null : l.drawing.fileUnit;
        let u: Units, s: typeof source;
        if (opts.current.units) { u = opts.current.units; s = 'choice'; }
        else if (fu) { u = unitsFor(fu.unit); s = 'file'; }
        else { u = lastUnits(); s = 'last'; }
        setUnits(u); setSource(s); setBanner(null);
        setLoaded(null); setDrawing({ l, file: src.file ?? null });
        setPhase('loaded');
        opts.current = {};
        if (src.file) {
          recentId.current = `cad:${src.file.name}`;
          addRecent({ id: recentId.current, tool: SLUG, title: src.file.name, href: recentHref(s === 'choice' ? u : null, fu ? null : l.sourceUnit, l.pdf ? { page: l.pdf.page, scale: l.pdf.scale } : undefined) }, src.file);
        } else recentId.current = null;
      }
      else if (m.type === 'error') {
        w.terminate(); worker.current = null;
        setError({ name, message: m.known ? m.error : `Something went wrong reading it: ${m.error}` });
        setPhase('error');
        opts.current = {}; // they were for this file, not the next one
      } else if (m.type === 'done') {
        w.terminate(); worker.current = null;
        let model = m.model as LoadedModel;
        const mesh: MeshData = { positions: model.positions, indices: model.indices, edges: m.md.edges, circles: unpackCircles(m.md.circles), neighbours: m.md.neighbours, faces: model.faces };
        // units shown: a link from Recent, else the file's own (not glTF: metres there are a convention), else the last choice
        const fu = model.fileUnit;
        let u: Units, s: typeof source;
        if (opts.current.units) { u = opts.current.units; s = 'choice'; }
        else if (fu && !model.format.startsWith('glTF')) { u = unitsFor(fu.unit); s = 'file'; }
        else { u = lastUnits(); s = 'last'; }
        // files without units: the suggestion, unless remembered or set in the link
        const remembered = opts.current.assume ?? pref<LengthUnit | null>(`cad.assume.${ext}`, null);
        if (!fu) {
          const b = model.stats.bbox;
          const rawMax = b ? Math.max(...[0, 1, 2].map((k) => b.max[k] - b.min[k])) / MM_PER[model.sourceUnit] : 0;
          const want = remembered ?? suggestUnit(rawMax);
          if (want !== model.sourceUnit) {
            model = reassumeUnit(model, want);
            mesh.positions = model.positions;
            const f = MM_PER[want] / MM_PER[assume];
            mesh.circles = mesh.circles.map((c) => ({ ...c, center: scaleV(c.center, f), radius: c.radius * f }));
          }
          setBanner(remembered ? null : { remember: true });
        } else setBanner(null);
        setUnits(u); setSource(s);
        setDrawing(null);
        const filed: Loaded = { model, mesh, file: src.file ?? null, sampleBytes: m.bytes, turn: IDENTITY, asFiled: { positions: mesh.positions, circles: mesh.circles } };
        const ground = src.file && groundOf(src.file);
        setLoaded(ground ? turned(filed, ground as unknown as M3) : filed);
        // a point cloud has no faces to click
        if (!model.stats.triangles) setTool((t) => (t === 'face' || t === 'ground' ? 'distance' : t));
        setPhase('loaded');
        opts.current = {};
        if (src.file) {
          recentId.current = `cad:${src.file.name}`;
          addRecent({ id: recentId.current, tool: SLUG, title: src.file.name, href: recentHref(s === 'choice' ? u : null, fu ? null : model.sourceUnit) }, src.file);
        } else recentId.current = null;
      }
    };
    w.postMessage({ ...src, assume, assume2d: remembered ?? undefined, page: src.page ?? opts.current.page });
  };

  const cancelLoad = () => { worker.current?.terminate(); worker.current = null; opts.current = {}; setPhase(loaded || drawing ? 'loaded' : 'empty'); };

  const recentHref = (u: Units | null, assume: LengthUnit | null, pdf?: { page: number; scale: number | null }) => {
    const q = new URLSearchParams();
    if (u) { q.set('units', u.unit); q.set('prec', u.precision); }
    if (assume) q.set('assume', assume);
    if (pdf && pdf.page > 1) q.set('page', String(pdf.page));
    if (pdf?.scale) q.set('scale', String(+pdf.scale.toFixed(6)));
    const s = q.toString();
    return `#/${SLUG}${s ? `?${s}` : ''}`;
  };

  // link options (from Recent) and the sample
  useEffect(() => {
    Object.assign(opts.current, linkOptions(query));
    if (new URLSearchParams(query).get('sample') === '1') { replaceQuery(SLUG, ''); load({ sample: true }); }
  }, [query]);

  // files handed over by the global drop target, Home or Recent
  useEffect(() => {
    const take = () => { const f = takeHandOver(); if (f) load({ file: f }); };
    take();
    addEventListener('3dt:file', take);
    return () => { removeEventListener('3dt:file', take); worker.current?.terminate(); };
  }, []);

  const openPicker = () => fileInput.current?.click();

  // ---------- scene ----------
  useEffect(() => {
    if (phase !== 'loaded' || !loaded || !stage.current || !overlay.current) return;
    if (!scene.current) {
      scene.current = new CadScene(stage.current, overlay.current);
      scene.current.vp.onView = (v) => setView(v);
      scene.current.vp.controls.addEventListener('start', () => setView(null));
      scene.current.onLabelClick = (id) => { setSelected((s) => (s === id ? null : id)); };
    }
    scene.current.setAxes(axes.current);
    scene.current.setModel(loaded.mesh);
    setView('iso');
  }, [phase, loaded?.mesh.positions]);
  useEffect(() => () => { scene.current?.dispose(); scene.current = null; }, []);
  useEffect(() => { if (phase !== 'loaded') { scene.current?.dispose(); scene.current = null; } }, [phase]);

  const size = useMemo(() => {
    const b = loaded?.model.stats.bbox;
    return b ? [0, 1, 2].map((k) => b.max[k] - b.min[k]) : null;
  }, [loaded]);

  useEffect(() => {
    if (!scene.current || !size) return;
    scene.current.setSizeBox(sizeBox, [formatLength(size[0], units), formatLength(size[1], units), formatLength(size[2], units)]);
  }, [sizeBox, units, size, phase]);
  useEffect(() => { scene.current?.setEdges(edges); }, [edges, phase, loaded]);
  useEffect(() => {
    if (!scene.current || !loaded) return;
    if (!hidden.size) { scene.current.setVisibleTris(null); return; }
    const mask = new Uint8Array(loaded.model.indices.length / 3).fill(1);
    for (const i of hidden) { const r = loaded.model.parts[i]; mask.fill(0, r.firstTri, r.firstTri + r.triCount); }
    scene.current.setVisibleTris(mask);
  }, [hidden, loaded, phase]);

  const described = useMemo(() => meas.map((m) => ({ m, ...describe(m, units, m.id === selected) })), [meas, units, selected]);
  useEffect(() => { scene.current?.setDrawings(described.map((d) => d.drawing)); }, [described, phase]);

  // the face held by a click, else the one under the cursor
  const face = facePin ?? faceHover;
  useEffect(() => { scene.current?.tintFace(face?.tris ?? null, tool === 'ground'); }, [face, tool, phase]);
  // a hidden part takes its face along; a turned or rescaled model has new ones
  useEffect(() => { hovered.current = null; setFaceHover(null); setFacePin(null); }, [hidden, loaded?.mesh.positions]);

  // the part the held face is on: marked in the parts list, and scrolled to
  const partOrder = useMemo(() => partsByName(loaded?.model.parts ?? []), [loaded?.model.parts]);
  const facePart = facePin && loaded && loaded.model.parts.length > 1 ? partOfTri(loaded.model.parts, facePin.tris[0]) : -1;
  useEffect(() => {
    const list = partList.current, row = list?.children[partOrder.indexOf(facePart)];
    if (!list || !row) return;
    // the list, then the side panel; never the page, which on a phone would scroll the model away
    reveal(list, row);
    const side = list.closest('.cv-side');
    if (side) reveal(side, row);
  }, [facePart, facePin, partOrder]);
  const hidePart = (i: number) => setHidden((h) => new Set(h).add(i));

  // ---------- picking ----------
  const toolRef = useRef(tool); toolRef.current = tool;
  const unitsRef = useRef(units); unitsRef.current = units;
  const measRef = hist.current;
  const loadedRef = useRef(loaded); loadedRef.current = loaded;
  const nextId = hist.nextId;
  const push = (m: Meas) => { hist.change((l) => [...l, m]); setSelected(null); };

  const hoverTip = (s: Snap | null): string => {
    if (!s) return '';
    const u = unitsRef.current, p = pending.current, t = toolRef.current;
    if (t === 'distance' && p.length === 1) {
      const a = p[0];
      if (a.kind === 'face' && s.kind === 'face' && a.normal && s.normal) {
        const g = faceGap(a.point, a.normal, s.point, s.normal);
        if (g !== null) return `Face to face · ${formatLength(g, u)}`;
      }
      return `${SNAP_NAMES[s.kind]} · ${formatLength(distance(a.point, s.point).length, u)}`;
    }
    if (t === 'diameter' && s.circle) return `Round edge · Ø ${formatLength(s.circle.radius * 2, u)}`;
    if (t === 'diameter' && s.kind === 'centre' && s.circle) return `Circle centre · Ø ${formatLength(s.circle.radius * 2, u)}`;
    if (t === 'area' && s.tri >= 0) return loadedRef.current?.mesh.faces ? 'Face · click to measure its area' : 'Flat face · click to measure';
    return SNAP_NAMES[s.kind];
  };

  /** The last face measured under the cursor, kept: measuring a big curved one takes a moment. */
  const hovered = useRef<{ pick: FacePick; on: Set<number> } | null>(null);
  const hoverFace = (s: Snap | null): FacePick | null => {
    let pick: FacePick | null = null;
    if (s && s.tri >= 0) {
      if (!hovered.current?.on.has(s.tri)) { const f = scene.current!.measureFace(s.tri); hovered.current = { pick: f, on: new Set(f.tris) }; }
      pick = hovered.current!.pick;
    }
    setFaceHover(pick);
    return pick;
  };

  const onHover = (s: Snap | null) => {
    const sc = scene.current!;
    const t = toolRef.current;
    if (t === 'face') { hoverFace(s); return; }
    if (t === 'ground') {
      const f = hoverFace(s);
      sc.setHover(f ? s : null, [], null, !f ? '' : f.shape.kind === 'flat' ? 'Stand it on this face' : 'Curved: pick a flat face');
      return;
    }
    const cyl = t === 'diameter' && s && !s.circle && !pending.current.length ? cylinderAt(s) : null;
    sc.setHover(s, pending.current.map((p) => p.point), t === 'diameter' ? (s?.circle ?? cyl) : null,
      cyl ? `Cylindrical face · Ø ${formatLength(cyl.radius * 2, unitsRef.current)}` : hoverTip(s));
    // flat face under the cursor, for Area and for Angle's faces
    const wantFace = (t === 'area' || (t === 'angle' && (!pending.current.length || pending.current[0].kind === 'face'))) && s && s.kind === 'face';
    const lh = lastHover.current;
    if (!wantFace) { if (lh.tris) { sc.highlightFace(null); lastHover.current = { tri: -1, region: null, tris: null }; } return; }
    if (lh.region?.has(s!.tri)) return;
    const r = sc.flatFace(s!.tri);
    lastHover.current = { tri: s!.tri, region: new Set(r.tris), tris: r.tris };
    sc.highlightFace(r.tris);
  };

  /** CAD files know which faces are flat; mesh faces picked here always are. */
  const isFlat = (s: Snap) => s.tri < 0 || !loadedRef.current?.mesh.faces || scene.current!.flatFace(s.tri).planar;
  const cylinderAt = (s: Snap) => (s.kind === 'face' && s.tri >= 0 && loadedRef.current?.mesh.faces ? scene.current!.cylinder(scene.current!.flatFace(s.tri), s.point) : null);

  /** Turns the model, and the measurements with it. The file opens this way up next time. */
  const turnTo = (l: Loaded, step: M3, turn: M3) => {
    const next = turned(l, turn);
    hist.mapAll((m) => moveMeas(m, step, 1, next.mesh));
    cancelPending();
    setLoaded(next);
    if (l.file) rememberGround(l.file, next.turn === IDENTITY ? null : next.turn);
  };
  const standOn = (s: FaceShape) => {
    const l = loadedRef.current;
    if (!l) return;
    if (s.kind !== 'flat') { alertToast('That face is curved. Pick a flat face for the part to stand on.'); return; }
    const step = faceDown(s.normal, s.lu >= s.lv ? s.u : s.v);
    if (isIdentity(step)) alertToast('The part already stands that way up.');
    else turnTo(l, step, compose(step, l.turn));
    if (toolRef.current === 'ground') setTool(before.current);
  };
  const turnBack = () => {
    const l = loadedRef.current;
    if (!l) return;
    const t = l.turn;
    turnTo(l, [t[0], t[3], t[6], t[1], t[4], t[7], t[2], t[5], t[8]], IDENTITY);
  };
  const chooseTool = (t: Tool) => {
    const now = toolRef.current;
    if (t === 'ground') { if (now === 'ground') { setTool(before.current); return; } before.current = now; }
    setTool(t);
  };
  /** An edge of the held face, from its label. Clicked again it isn't added twice. */
  const keepEdge = ({ path, arc }: FaceEdge) => {
    const a = path[0], b = path[path.length - 1];
    const near = (p: V3, q: V3) => distance(p, q).length < 1e-3;
    if (measRef.current.some((m) => (arc ? m.kind === 'diameter' && near(m.c.center, arc.center) && Math.abs(m.c.radius - arc.radius) < 1e-3 : m.kind === 'distance' && near(m.a, a) && near(m.b, b)))) return;
    if (arc) push({ id: nextId(), kind: 'diameter', c: arc, how: 'curved edge' });
    else if (path.length === 2) push({ id: nextId(), kind: 'distance', a, b, how: 'edge of a face' });
    else alertToast('This edge follows no single circle, so it can\'t be kept as a measurement.');
  };
  const keepFace = () => { if (facePin) push({ id: nextId(), kind: 'face', ...facePin }); setFacePin(null); };

  const onClick = (s: Snap | null, shift: boolean) => {
    const t = toolRef.current;
    if (t === 'face') { setFacePin(s && s.tri >= 0 ? scene.current!.measureFace(s.tri) : null); return; }
    if (!s) return;
    if (t === 'ground') { if (s.tri >= 0) standOn(scene.current!.measureFace(s.tri).shape); return; }
    const p = pending.current;
    const done = () => { pending.current = []; setPendingN(0); };
    const keep = (x: Snap) => { pending.current = [...p, x]; setPendingN(pending.current.length); };
    if (t === 'distance') {
      if (!p.length) return keep(s);
      const a = p[0];
      if (a.kind === 'face' && s.kind === 'face' && a.normal && s.normal && isFlat(a) && isFlat(s) && faceGap(a.point, a.normal, s.point, s.normal) !== null) {
        push({ id: nextId(), kind: 'gap', a: a.point, b: s.point, n: a.normal });
      } else {
        const nm = (k: Snap['kind']) => ({ vertex: 'corner', centre: 'centre', midpoint: 'edge middle', edge: 'edge', face: 'face', point: 'point', free: 'free' })[k];
        push({ id: nextId(), kind: 'distance', a: a.point, b: s.point, how: `${nm(a.kind)} → ${nm(s.kind)}` });
      }
      return done();
    }
    if (t === 'diameter') {
      if (!p.length && s.circle) { push({ id: nextId(), kind: 'diameter', c: s.circle, how: s.kind === 'centre' ? 'round edge, from its centre' : 'round edge' }); return done(); }
      const cyl = !p.length ? cylinderAt(s) : null;
      if (cyl) { push({ id: nextId(), kind: 'diameter', c: cyl, how: 'cylindrical face' }); return done(); }
      if (p.length < 2) return keep(s);
      const c = circleFrom3(p[0].point, p[1].point, s.point);
      if (!c) { alertToast('Those three points are in a line. Pick points spread around the curve.'); return done(); }
      push({ id: nextId(), kind: 'diameter', c, how: 'through three points' });
      return done();
    }
    if (t === 'angle') {
      if (!p.length && s.kind === 'face' && !isFlat(s)) { alertToast('That face is curved. Click a flat face, or three points with the corner in the middle.'); return; }
      if (!p.length) return keep(s);
      if (p[0].kind === 'face' && p.length === 1) {
        if (s.kind !== 'face' || !s.normal || !isFlat(s)) { alertToast('Click a second flat face, or Esc and start with three points.'); return; }
        push({ id: nextId(), kind: 'angle', n1: p[0].normal!, n2: s.normal, a: p[0].point, b: s.point });
        return done();
      }
      if (p.length < 2) return keep(s);
      push({ id: nextId(), kind: 'corner', a: p[0].point, b: p[1].point, c: s.point });
      return done();
    }
    if (t === 'area') {
      if (s.tri < 0) return;
      const r = scene.current!.flatFace(s.tri);
      const last = measRef.current[measRef.current.length - 1];
      if (shift && last?.kind === 'area') {
        const have = new Set(last.tris);
        if (r.tris.some((x) => have.has(x))) return; // that face is already in
        hist.change((l) => l.map((m) => (m.id === last.id && m.kind === 'area' ? { ...m, tris: [...m.tris, ...r.tris], area: m.area + r.area, faces: m.faces + 1 } : m)));
      } else push({ id: nextId(), kind: 'area', tris: r.tris, area: r.area, at: s.point, faces: 1 });
    }
  };

  /** Face, Ground and Area pick the face under the cursor, never a snapped corner or edge (whose triangle may
   *  belong to the next face). Angle does too once its first pick was a face. */
  const pickFor = (e: PointerEvent) => {
    const t = toolRef.current;
    const faceMode = t === 'face' || t === 'ground' || t === 'area' || (t === 'angle' && pending.current[0]?.kind === 'face');
    if (!faceMode) return scene.current!.pick(e.clientX, e.clientY, e.altKey);
    const f = scene.current!.pick(e.clientX, e.clientY, true);
    return f ? { ...f, kind: 'face' as const } : null;
  };

  // pointer: hover snaps every frame at most; a click is a press without a drag
  useEffect(() => {
    const el = stage.current;
    if (phase !== 'loaded' || !el) return;
    let raf = 0, last: PointerEvent | null = null, down: { x: number; y: number } | null = null;
    const move = (e: PointerEvent) => {
      last = e;
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; if (last && scene.current && !last.buttons) onHover(pickFor(last)); });
    };
    const pd = (e: PointerEvent) => { if (e.button === 0) down = { x: e.clientX, y: e.clientY }; };
    const pu = (e: PointerEvent) => {
      if (!down || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
      down = null;
      if (moved || !scene.current) return;
      onClick(pickFor(e), e.shiftKey);
      onHover(pickFor(e));
    };
    const leave = () => { setFaceHover(null); scene.current?.setHover(null, pending.current.map((p) => p.point), null, ''); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerdown', pd); el.addEventListener('pointerup', pu); el.addEventListener('pointerleave', leave);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('pointermove', move); el.removeEventListener('pointerdown', pd); el.removeEventListener('pointerup', pu); el.removeEventListener('pointerleave', leave); };
  }, [phase]);

  const cancelPending = () => { pending.current = []; setPendingN(0); scene.current?.setHover(null, [], null, ''); };
  useEffect(() => { cancelPending(); setFaceHover(null); setFacePin(null); scene.current?.highlightFace(null); lastHover.current = { tri: -1, region: null, tris: null }; }, [tool]);

  const usable = (t: Tool) => (t !== 'face' && t !== 'ground') || !!loadedRef.current?.model.stats.triangles;

  // keys: tools, Esc, Delete, undo/redo
  useEffect(() => {
    if (phase !== 'loaded') return;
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
      const hit = [...TOOLS, GROUND].find(([, , key]) => key.toLowerCase() === k);
      if (hit) { if (usable(hit[0])) chooseTool(hit[0]); e.preventDefault(); return; }
      if (e.key === 'Escape') { if (toolRef.current === 'ground') setTool(before.current); else if (facePin) setFacePin(null); else if (pending.current.length) cancelPending(); else setSelected(null); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { hist.change((l) => l.filter((m) => m.id !== selected)); setSelected(null); e.preventDefault(); }
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [phase, selected, facePin]);

  // ---------- units ----------
  const fileUnits = drawing ? (drawing.l.drawing.fileUnit && !drawing.l.drawing.unitConvention ? unitsFor(drawing.l.drawing.fileUnit.unit) : null)
    : loaded?.model.fileUnit && !loaded.model.format.startsWith('glTF') ? unitsFor(loaded.model.fileUnit.unit) : null;
  /** what a file without units was read as, for its Recent link */
  const assumedNow = () => (drawing ? (drawing.l.drawing.fileUnit ? null : drawing.l.sourceUnit) : loaded && !loaded.model.fileUnit ? loaded.model.sourceUnit : null);
  const chooseUnits = (u: Units) => {
    setUnits(u);
    setLastUnits(u);
    const fromFile = !!fileUnits && sameUnits(u, fileUnits);
    setSource(fromFile ? 'file' : 'choice');
    if (recentId.current && (loaded || drawing)) updateRecent(recentId.current, { href: recentHref(fromFile ? null : u, assumedNow(), drawing ? pdfHref(drawing.l) : undefined) });
  };
  const pdfHref = (l: LoadedDrawing) => (l.pdf ? { page: l.pdf.page, scale: l.pdf.scale } : undefined);
  const pdfPage = (n: number) => { if (drawing?.file) load({ file: drawing.file, page: n }); };
  const pdfScale = (s: number | null) => {
    if (!drawing?.l.pdf) return;
    const l = setPdfScale(drawing.l, s);
    if (s) pdfScales.current.set(l.pdf!.page, s); else pdfScales.current.delete(l.pdf!.page);
    setDrawing({ ...drawing, l });
    if (recentId.current) updateRecent(recentId.current, { href: recentHref(source === 'choice' ? units : null, null, pdfHref(l)) });
  };
  const reassume2d = (unit: LengthUnit) => {
    if (!drawing) return;
    setDrawing({ ...drawing, l: reassumeDrawing(drawing.l, unit) });
    setPref(`cad.assume.${extOf(drawing.l.name)}`, unit);
    if (recentId.current) updateRecent(recentId.current, { href: recentHref(source === 'choice' ? units : null, unit) });
  };
  const assumeUnit = (unit: LengthUnit) => {
    if (!loaded || loaded.model.fileUnit || unit === loaded.model.sourceUnit) return;
    const f = MM_PER[unit] / MM_PER[loaded.model.sourceUnit];
    const filed = reassumeUnit({ ...loaded.model, positions: loaded.asFiled.positions }, unit);
    const next = turned({ ...loaded, model: filed, asFiled: { positions: filed.positions, circles: loaded.asFiled.circles.map((c) => moveCircle(c, IDENTITY, f)) } }, loaded.turn);
    hist.mapAll((m) => moveMeas(m, IDENTITY, f, next.mesh));
    cancelPending();
    setLoaded(next);
    if (recentId.current) updateRecent(recentId.current, { href: recentHref(source === 'choice' ? units : null, unit) });
  };
  const confirmAssumed = () => {
    if (!loaded) return;
    const ext = extOf(loaded.model.name);
    if (banner?.remember) setPref(`cad.assume.${ext}`, loaded.model.sourceUnit);
    setBanner(null);
  };

  // ---------- actions ----------
  const copyText = () => {
    if (!loaded || !size) return;
    const m = loaded.model;
    const lines = [
      `${m.name}`,
      `Size ${formatSize(size, units)} (X × Y × Z)`,
      `Volume ${m.stats.volume === null ? 'not closed' : formatVolume(m.stats.volume, units)}`,
      `Surface area ${formatArea(m.stats.area, units)}`,
      ...described.map((d) => `${d.m.id} ${d.kind} ${d.value} (${d.detail})`),
    ];
    navigator.clipboard?.writeText(lines.join('\n')).then(() => alertToast('Copied as text'), () => alertToast('Copying was blocked by the browser'));
  };
  const downloadStl = () => {
    if (!loaded) return;
    const bytes = toBinarySTL({ positions: loaded.asFiled.positions, indices: loaded.model.indices }, `${loaded.model.name} in mm, from 3D Toolset`);
    const stem = loaded.model.name.replace(/\.[^.]+$/, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'model/stl' }));
    a.download = `${downloadName(SLUG, [['file', stem], ['units', 'mm']])}.stl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- render ----------
  const accepts = toolBySlug(SLUG)?.accepts ?? [];
  const input = (
    <input ref={fileInput} type="file" hidden accept={accepts.join(',')}
      onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) load({ file: f }); }} />
  );
  const dropHandlers = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: () => setOver(false),
  };

  if (phase === 'loaded' && drawing) {
    return (
      <DrawingView loaded={drawing.l} file={drawing.file} units={units} openPicker={openPicker} input={input} dropHandlers={dropHandlers} onReassume={reassume2d} onPage={pdfPage} onScale={pdfScale}
        unitsPanel={<UnitsPanel units={units} source={source} fileUnits={fileUnits} format={drawing.l.drawing.format} onChoose={chooseUnits}
          standardNote={drawing.l.drawing.unitConvention ? 'This SVG gives no real-world size, so it is read at 96 pixels per inch, the SVG standard.' : null}
          fileNote={drawing.l.pdf ? 'PDF pages are measured in millimetres, so it opened in mm.' : undefined} />} />
    );
  }

  if (phase !== 'loaded' || !loaded) {
    return (
      <div class="preview cv-empty" {...dropHandlers}>
        <div class="drop">
          {phase === 'loading' ? (
            <div class="progress" role="status">
              <div class="row" style="justify-content: space-between"><b>{step}</b>
                {pct && <span class="mono small muted">{(pct.got / 1e6).toFixed(1)} / {(pct.total / 1e6).toFixed(1)} MB</span>}</div>
              <div class="track"><div class={pct ? '' : 'indeterminate'} style={pct ? `width: ${Math.round((pct.got / pct.total) * 100)}%` : ''} /></div>
              <div class="hint">{pct
                ? (/LibreDWG/.test(step) ? 'Once only: LibreDWG, which reads DWG files. Next time it opens offline.' : 'Once only: the OpenCascade kernel that reads STEP and IGES. Next time it opens offline.')
                : 'Read in this browser; the file isn\'t uploaded.'}</div>
              <div class="row" style="justify-content: flex-end"><button type="button" class="btn small" onClick={cancelLoad}>Cancel</button></div>
            </div>
          ) : (
            <div class={`dropzone${over ? ' over' : ''}`}>
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 20 7.5v9L12 21 4 16.5v-9z" /><path d="M4 7.5 12 12l8-4.5M12 12v9" /></svg>
              <h1>Drop a model or drawing here</h1>
              <p class="muted" style="margin: 0">View it, turn it around and measure it. The file is read in this browser and never uploaded.</p>
              {error && (
                <div class="card-error" role="alert" style="text-align: left; width: 100%">
                  <div class="t">{error.name} can't be opened.</div>
                  <div style="color: #F2C4C4; font-size: 13px; line-height: 1.5">{error.message}</div>
                </div>
              )}
              <div class="row" style="justify-content: center">
                <button type="button" class="btn primary" onClick={openPicker}><IconDownload />Choose file</button>
                <button type="button" class="btn" onClick={() => load({ sample: true })}>Sample part</button>
              </div>
              <div class="cv-formats">
                <div><b>Opens now</b><span class="mono">{accepts.join('  ')}</span></div>
                <div><b>Coming next</b><span class="mono">.sldprt · .gcode</span></div>
              </div>
              <p class="hint" style="margin: 0">STEP and IGES load a 7.6 MB CAD kernel the first time, DWG a 7.9 MB reader, PDF a 1.6 MB reader. PDFs are measured on paper until you set the drawing scale. STL, OBJ and PLY don't store units: you confirm them once. DWF and DWFx aren't supported.</p>
            </div>
          )}
          {phase !== 'loading' && <ToolRecent tool={SLUG} open={(f, q) => { opts.current = linkOptions(q); load({ file: f }); }} />}
        </div>
        {input}
      </div>
    );
  }

  const m = loaded.model;
  const st = m.stats;
  const curTool = tool === 'ground' ? GROUND : TOOLS.find((t) => t[0] === tool)!;
  const pendingHint = tool === 'distance' && pendingN === 1 ? 'Now click the second point.'
    : tool === 'diameter' && pendingN ? `Point ${pendingN + 1} of 3 on the curve.`
    : tool === 'angle' && pendingN ? (pending.current[0]?.kind === 'face' ? 'Now click the second flat face.' : `Point ${pendingN + 1} of 3.`) : null;
  const fileLine = [
    m.format, loaded.file ? kb(loaded.file.size) : 'made here', ...m.notes,
    m.fileUnit ? `file units ${m.fileUnit.unit}` : `no units in the file, read as ${m.sourceUnit}`,
  ].join(' · ');
  const raw = size ? size.map((v) => v / MM_PER[m.sourceUnit]) : [0, 0, 0];
  const guess = suggestUnit(Math.max(...raw));

  return (
    <div class="cv">
      <aside class="cv-side" aria-label="File, units, size and measurements">
        <section>
          <div class="row" style="flex-wrap: nowrap">
            <div class="mono cv-name">{m.name}</div>
            <span class="cv-badge">{m.faces ? (st.closed ? 'CAD solid' : 'CAD surfaces') : st.triangles ? 'Mesh' : 'Point cloud'}</span>
          </div>
          <div class="hint">{fileLine}</div>
          <div class="row">
            <button type="button" class="btn small" onClick={openPicker}>Open another</button>
            {st.triangles > 0 && <button type="button" class="btn small" onClick={downloadStl} title="Binary STL in millimetres, the way up it is in the file">Download STL</button>}
          </div>
        </section>

        <UnitsPanel units={units} source={source} fileUnits={fileUnits} format={m.format} standardNote={m.fileUnit && !fileUnits ? `${m.format} is in metres by its standard.` : null} onChoose={chooseUnits} />

        {size && (
          <Fold title="Size" open={sizeFold.open} onToggle={sizeFold.toggle} line={<SizeLine title="Size" size={size} units={units} />}
            notice={st.flipped && <div class="hint notice">The faces point inwards (inside out). Sizes are right; some slicers will complain.</div>}>
            <div class="cv-size">
              {(['X', 'Y', 'Z'] as const).map((ax, i) => <div key={ax}><span class={`ax ${ax.toLowerCase()}`}>{ax}</span><b class="mono">{formatNumber(size[i], units)}</b></div>)}
            </div>
            <div class="cv-copy"><div class="hint">{UNIT_NAMES[units.unit]} · bounding box, {loaded.turn === IDENTITY ? 'aligned to the file\'s axes'
              : <>as the part stands now. <button type="button" class="linkish" onClick={turnBack}>Turn back to the file's way up</button></>}</div>
              <button type="button" class="btn small" onClick={copyText}>Copy</button></div>
            <dl class="stats">
              <dt>Volume</dt><dd>{st.volume === null ? <span class="muted" title="Some edges belong to only one triangle, so the inside isn't closed off.">not closed</span> : formatVolume(st.volume, units)}</dd>
              <dt>Surface area</dt><dd>{formatArea(st.area, units)}</dd>
              <dt>Triangles</dt><dd>{st.triangles.toLocaleString('en-GB')}</dd>
            </dl>
          </Fold>
        )}

        {m.parts.length > 1 && (
          <section>
            <div class="cv-head"><h2>Parts · {m.parts.length}</h2>
              {hidden.size > 0 && <button type="button" class="btn small ghost" onClick={() => setHidden(new Set())}>Show all</button>}</div>
            <ul class="cv-parts" ref={partList}>
              {partOrder.map((i) => [i, m.parts[i]] as const).map(([i, pt]) => (
                <li key={i} class={i === facePart ? 'sel' : ''} aria-current={i === facePart ? 'true' : undefined}>
                  <label>
                    <input type="checkbox" checked={!hidden.has(i)} onChange={() => setHidden((h) => { const n = new Set(h); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
                    <span class="name">{pt.name}</span>
                    <span class="mono small muted">{pt.triCount.toLocaleString('en-GB')}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div class="hint">Size, area and volume are for the whole file. Hidden parts can't be measured.</div>
          </section>
        )}

        <section class="cv-meas">
          <div class="cv-head"><h2>Measurements</h2>{meas.length > 0 && <button type="button" class="btn small ghost" onClick={() => { hist.change(() => []); setSelected(null); }}>Clear all</button>}</div>
          {meas.length ? (
            <ul>
              {described.map((d) => (
                <li key={d.m.id} class={d.m.id === selected ? 'sel' : ''}>
                  <button type="button" class="cv-id mono" aria-pressed={d.m.id === selected} onClick={() => setSelected(d.m.id === selected ? null : d.m.id)}>{d.m.id}</button>
                  <span class="cv-mtext">
                    <span class="row" style="justify-content: space-between; flex-wrap: nowrap"><span class="muted">{d.kind}</span><b class="mono">{d.value}</b></span>
                    <span class="mono hint">{d.detail}</span>
                  </span>
                  <button type="button" class="cv-del" aria-label={`Delete ${d.m.id}`} onClick={() => { hist.change((l) => l.filter((x) => x.id !== d.m.id)); if (selected === d.m.id) setSelected(null); }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p class="note" style="margin: 0">No measurements yet. Click a face and Keep it, or pick Distance (M) and click two points.</p>}
          <div class="drawer-note">Click a measurement's label to pick it; Del removes it. Measurements are kept while the file is open and copied with Copy. Changing units re-labels them; nothing is re-measured.</div>
        </section>
        {input}
      </aside>

      <main class="preview cv-stage" aria-label="3D view" {...dropHandlers}>
        <div class="stage3d" ref={stage} />
        <div class="cv-overlay" ref={overlay} />
        {face && tool === 'face' && scene.current && (
          <FaceOverlay scene={scene.current} pick={face} pinned={!!facePin} units={units}
            part={facePart >= 0 ? m.parts[facePart].name : null} onHide={() => hidePart(facePart)} onKeep={keepFace} onEdge={keepEdge} onGround={() => standOn(face.shape)} onClose={() => setFacePin(null)} />
        )}
        <div class="toolbar cv-toolbar">
          <div class="mode floating" role="toolbar" aria-label="Camera">
            {(['iso', 'top', 'front', 'right'] as ViewName[]).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} class={view === v ? 'on' : ''} onClick={() => scene.current?.vp.fit(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
            ))}
            <button type="button" aria-label="Fit to view" title="Fit (F)" onClick={() => scene.current?.vp.fit(view ?? 'iso')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            </button>
            {st.triangles > 0 && (
              <button type="button" aria-pressed={tool === 'ground'} class={tool === 'ground' ? 'tool on' : 'tool'} title={`${GROUND[3]} (G)`} onClick={() => chooseTool('ground')}>
                <span>Ground</span><kbd>G</kbd>
              </button>
            )}
          </div>
          <FullViewButton />
          <div class="cv-tools">
            <div class="mode floating" role="toolbar" aria-label="Measure">
              {TOOLS.filter(([id]) => usable(id)).map(([id, label, key, tip]) => (
                <button key={id} type="button" aria-pressed={tool === id} class={tool === id ? 'tool on' : 'tool'} title={`${tip} (${key})`} onClick={() => chooseTool(id)}>
                  <span>{label}</span><kbd>{key}</kbd>
                </button>
              ))}
            </div>
            <div class="spacer" />
            <div class="mode floating" role="toolbar" aria-label="Display">
              <button type="button" aria-pressed={sizeBox} class={sizeBox ? 'on' : ''} onClick={() => setSizeBox(!sizeBox)}>Size box</button>
              {st.triangles > 0 && <button type="button" aria-pressed={edges} class={edges ? 'on' : ''} onClick={() => setEdges(!edges)}>Edges</button>}
            </div>
          </div>
        </div>

        {banner && !m.fileUnit && size && (
          <div class="cv-banner card-warn" role="region" aria-label="Units of this file">
            <div class="t">This file doesn't say what its units are.</div>
            <div class="x">{guess === 'in'
              ? `Read as millimetres it would be only ${formatLength(Math.max(...raw), unitsFor('mm'))} across, so it was probably exported in inches.`
              : 'Most STL, OBJ and PLY files are in millimetres. Pick what the numbers in the file mean; sizes are then shown in the units on the left.'}</div>
            <div class="cv-guesses" role="radiogroup" aria-label="Units of this file">
              {(['mm', 'in', 'cm'] as LengthUnit[]).map((u) => (
                <button key={u} type="button" role="radio" aria-checked={m.sourceUnit === u} onClick={() => assumeUnit(u)}>
                  <span class="row" style="justify-content: space-between"><span>{UNIT_NAMES[u]}</span>{u === guess && <span class="tag">Suggested</span>}</span>
                  <span class="mono small muted">{formatSize(raw.map((v) => v * MM_PER[u]), units)}</span>
                </button>
              ))}
            </div>
            <div class="row" style="justify-content: space-between">
              <label class="row small" style="gap: 6px"><input type="checkbox" checked={banner.remember} onChange={(e) => setBanner({ remember: e.currentTarget.checked })} />
                Remember for {m.format} files without units on this device</label>
              <button type="button" class="btn small primary" onClick={confirmAssumed}>Use {UNIT_NAMES[m.sourceUnit].toLowerCase()}</button>
            </div>
          </div>
        )}

        <div class={`cv-bottom${face && tool === 'face' ? ' under-card' : ''}`}>
          <div class="cv-hint floating" role="status">
            <div><b>{curTool[1]}</b> <span class="muted">{pendingHint ?? curTool[3]}</span></div>
            {tool !== 'face' && tool !== 'ground' && st.triangles > 0 && (
              <div class="chips muted">Snaps to <span class="chip">Corner</span><span class="chip">Edge</span><span class="chip">Circle centre</span><span class="chip">Face</span>
                <span>· hold Alt to place freely · Esc cancels</span></div>
            )}
            {!m.fileUnit && !banner && (
              <div class="small muted">File units: {UNIT_NAMES[m.sourceUnit].toLowerCase()} (remembered). <button type="button" class="linkish" onClick={() => setBanner({ remember: true })}>Change</button></div>
            )}
          </div>
          <div class="spacer" />
          <svg ref={axes} class="cv-axes" width="64" height="64" viewBox="-32 -32 64 64" role="img" aria-label="Axes">
            <line x1="0" y1="0" x2="20" y2="10" stroke="#FF7A7A" stroke-width="2" />
            <line x1="0" y1="0" x2="-20" y2="10" stroke="#7FD88F" stroke-width="2" />
            <line x1="0" y1="0" x2="0" y2="-22" stroke="#7FB2FF" stroke-width="2" />
            <text fill="#FF7A7A" font-size="11">X</text><text fill="#7FD88F" font-size="11">Y</text><text fill="#7FB2FF" font-size="11">Z</text>
          </svg>
        </div>
      </main>
    </div>
  );
}
