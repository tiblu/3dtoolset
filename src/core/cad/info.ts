/**
 * What the CAD Viewer says about a file, as one object: the command line prints it as JSON
 * and the web page shows the same numbers. Geometry is scaled to millimetres first; display
 * units only change how the numbers are written.
 */
import type { PartRange } from './parts.ts';
import { formatArea, formatLength, formatSize, formatVolume, MM_PER, toUnit, type LengthUnit, type Units } from '../units.ts';
import { edgeTable, joinParts, meshStats, scaleInPlace, type MeshStats } from './mesh.ts';
import { extOf, formatOf, readMeshFile, ReadError, type PartNode, type ReadResult } from './readers.ts';
import { readBrep, type OcctModule } from './brep.ts';
import { buildDrawing, extents, scaleDrawing, type Drawing2D } from './drawing.ts';
import { readDxf } from './dxf.ts';
import { readDwg, type LibreDwgLike } from './dwg.ts';
import { readSvg } from './svg.ts';
import { paperName, readPdf, type PdfjsLike } from './pdf.ts';

export interface LoadedModel {
  name: string;
  format: string;
  notes: string[];
  /** units the file states, null when it states none */
  fileUnit: ReadResult['fileUnit'];
  /** what the file's numbers were taken to be in (fileUnit, or what the person chose) */
  sourceUnit: LengthUnit;
  /** in mm, joined */
  positions: Float32Array;
  indices: Uint32Array;
  /** CAD files: B-rep face per triangle */
  faces: Int32Array | null;
  /** CAD files: the assembly tree */
  tree: PartNode | null;
  parts: PartRange[];
  stats: MeshStats;
  turnedZUp: boolean;
}

/**
 * Reads a mesh file and scales it to mm. `assumeUnit` is used when the file states no units
 * (STL, OBJ, PLY); a file that states its units always wins.
 */
export function loadModel(name: string, data: Uint8Array, assumeUnit: LengthUnit = 'mm', occt?: OcctModule): LoadedModel {
  const r = readCadFile(name, data, occt);
  const j = joinParts(r.parts);
  const scale = r.fileUnit ? r.fileUnit.scale : MM_PER[assumeUnit === 'ft' ? 'in' : assumeUnit];
  scaleInPlace(j.positions, scale);
  const stats = meshStats(j.positions, j.indices, edgeTable(j.indices));
  return {
    name, format: r.format, notes: r.notes, fileUnit: r.fileUnit,
    sourceUnit: r.fileUnit ? r.fileUnit.unit : assumeUnit,
    positions: j.positions, indices: j.indices, faces: j.faces, tree: r.tree ?? null, parts: j.ranges, stats, turnedZUp: !!r.turnedZUp,
  };
}

/** Whether a file needs the CAD kernel (STEP, IGES, BREP). */
export const needsKernel = (name: string) => { try { return formatOf(name).kind === 'solid'; } catch { return false; } };

/** Any 3D file the viewer reads. STEP, IGES and BREP need the OpenCascade module. */
export function readCadFile(name: string, data: Uint8Array, occt?: OcctModule): ReadResult & { format: string } {
  const f = formatOf(name);
  if (f.kind !== 'solid') return readMeshFile(name, data);
  if (!occt) throw new ReadError(`${f.label} files need the CAD kernel, which isn't loaded.`);
  return { ...readBrep(occt, f.ext, data), format: f.label };
}

/** Rescales a loaded model whose file has no units when the person says what they are. */
export function reassumeUnit(m: LoadedModel, unit: LengthUnit): LoadedModel {
  if (m.fileUnit) return m;
  const f = (u: LengthUnit) => MM_PER[u === 'ft' ? 'in' : u];
  const positions = m.positions.slice();
  scaleInPlace(positions, f(unit) / f(m.sourceUnit));
  return { ...m, sourceUnit: unit, positions, stats: meshStats(positions, m.indices) };
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The JSON the command line prints. Numbers in `units.unit` (ft → inches), and in mm. */
export function modelInfo(m: LoadedModel, units: Units) {
  const s = m.stats;
  const u: LengthUnit = units.unit === 'ft' ? 'in' : units.unit;
  const size = s.bbox ? [0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]) : null;
  const vec = (v: number[]) => ({ x: r6(toUnit(v[0], u)), y: r6(toUnit(v[1], u)), z: r6(toUnit(v[2], u)) });
  return {
    file: m.name,
    format: m.format,
    notes: m.notes,
    units: {
      shown: u,
      file: m.fileUnit ? { unit: m.fileUnit.unit, source: m.fileUnit.source } : null,
      assumed: m.fileUnit ? null : m.sourceUnit,
    },
    parts: m.parts.map((p) => ({ name: p.name, triangles: p.triCount })),
    vertices: s.vertices,
    triangles: s.triangles,
    size: size ? vec(size) : null,
    bbox: s.bbox ? { min: vec(s.bbox.min), max: vec(s.bbox.max) } : null,
    area: r6(s.area / MM_PER[u] ** 2),
    volume: s.volume === null ? null : r6(s.volume / MM_PER[u] ** 3),
    closed: s.closed,
    insideOut: s.flipped,
    mm: {
      size: size ? { x: r6(size[0]), y: r6(size[1]), z: r6(size[2]) } : null,
      area: r6(s.area),
      volume: s.volume === null ? null : r6(s.volume),
    },
    text: {
      size: size ? formatSize(size, units) : null,
      area: formatArea(s.area, units),
      volume: s.volume === null ? null : formatVolume(s.volume, units),
      diagonal: size ? formatLength(Math.hypot(size[0], size[1], size[2]), units) : null,
    },
  };
}

// ---------- 2D drawings ----------
export interface LoadedDrawing {
  name: string;
  drawing: Drawing2D;
  /** what the file's numbers were taken to be in */
  sourceUnit: LengthUnit;
  /** mm per drawing unit used; for PDF, the drawing scale (real ÷ paper) */
  scale: number;
  /** PDF: the page and its drawing scale (null: not set, sizes are on paper) */
  pdf?: { pages: number; page: number; size: [number, number]; paper: string | null; titleScale: number | null; titleScaleText: string | null; images: number; scale: number | null };
}

export const isDrawing = (name: string) => { try { return formatOf(name).kind === 'drawing'; } catch { return false; } };
export const needsDwgKernel = (name: string) => extOf(name) === 'dwg';

/**
 * Reads a DXF or DWG and scales it to mm. A drawing that states no units ($INSUNITS 0 or
 * missing) is read in `assumeUnit`, or inches when its $MEASUREMENT says imperial.
 */
export function loadDrawing(name: string, data: Uint8Array, assumeUnit?: LengthUnit, dwg?: LibreDwgLike): LoadedDrawing {
  const f = formatOf(name);
  if (f.kind !== 'drawing') throw new ReadError(`${f.label} isn't a 2D drawing.`);
  let raw;
  if (f.ext === 'dxf') raw = readDxf(data);
  else if (f.ext === 'svg') raw = readSvg(data);
  else if (f.ext === 'pdf') throw new ReadError('PDF files are read with loadDrawingFile.');
  else if (f.ext === 'dwg') {
    if (!dwg) throw new ReadError('DWG files need LibreDWG, which isn\'t loaded.');
    raw = readDwg(dwg, data);
  } else throw new ReadError(`${f.label} files aren't readable in this version yet.`);
  const drawing = buildDrawing(raw);
  const sourceUnit = drawing.fileUnit?.unit ?? assumeUnit ?? (drawing.measurement === 0 ? 'in' : 'mm');
  const scale = drawing.fileUnit ? drawing.fileUnit.scale : MM_PER[sourceUnit];
  scaleDrawing(drawing, scale);
  return { name, drawing, sourceUnit, scale };
}

/** Any drawing, PDF included (pdf.js is asynchronous). `page` counts from 1. */
export async function loadDrawingFile(name: string, data: Uint8Array, o: { assume?: LengthUnit; dwg?: LibreDwgLike; pdfjs?: PdfjsLike; page?: number } = {}): Promise<LoadedDrawing> {
  if (extOf(name) !== 'pdf') return loadDrawing(name, data, o.assume, o.dwg);
  if (!o.pdfjs) throw new ReadError('PDF files need pdf.js, which isn\'t loaded.');
  const p = await readPdf(o.pdfjs, data, o.page ?? 1);
  const drawing = buildDrawing(p.raw);
  if (p.images && !drawing.shapes.length) drawing.warning = 'This page is a scanned image, with no lines to measure. Only vector PDFs (exported from CAD) can be measured.';
  else if (p.images) drawing.warning = `${p.images} image${p.images > 1 ? 's' : ''} on this page not shown.`;
  return { name, drawing, sourceUnit: 'mm', scale: 1, pdf: { pages: p.pages, page: p.page, size: p.size, paper: paperName(...p.size), titleScale: p.titleScale, titleScaleText: p.titleScaleText, images: p.images, scale: null } };
}

/** A PDF page at a drawing scale (real ÷ paper; null: back to sizes on paper): a rescaled copy. */
export function setPdfScale(l: LoadedDrawing, s: number | null): LoadedDrawing {
  if (!l.pdf) return l;
  const f = (s ?? 1) / l.scale;
  return { ...rescaled(l, f), scale: s ?? 1, pdf: { ...l.pdf, scale: s } };
}

function rescaled(l: LoadedDrawing, f: number): LoadedDrawing {
  if (f === 1) return l;
  const d = l.drawing;
  const drawing: Drawing2D = {
    ...d,
    shapes: d.shapes.map((s) => { const v = s.v.slice(); return { ...s, v, b: s.b, pts: s.pts === s.v ? v : s.pts.slice(), circle: s.circle && { ...s.circle } }; }),
    texts: d.texts.map((x) => ({ ...x })),
  };
  scaleDrawing(drawing, f);
  return { ...l, drawing };
}

/** The JSON the command line prints for a drawing. */
export function drawingInfo(l: LoadedDrawing, units: Units) {
  const d = l.drawing;
  const u: LengthUnit = units.unit === 'ft' ? 'in' : units.unit;
  const ext = extents(d);
  const size = ext ? [ext.max[0] - ext.min[0], ext.max[1] - ext.min[1]] : null;
  const kinds: Record<string, number> = {};
  for (const s of d.shapes) kinds[s.from] = (kinds[s.from] ?? 0) + 1;
  return {
    file: l.name,
    format: d.format,
    version: d.version,
    units: {
      shown: u,
      file: d.fileUnit ? { unit: d.fileUnit.unit, source: d.fileUnit.source } : null,
      assumed: d.fileUnit ? null : l.sourceUnit,
    },
    layers: d.layers.map((x, i) => ({ name: x.name, shapes: x.shapes, texts: d.texts.filter((tx) => tx.layer === i).length, on: x.on, plotted: x.plot })).filter((x) => x.shapes || x.texts),
    shapes: kinds,
    texts: d.texts.length,
    skipped: d.skipped,
    paperSpaceEntities: d.paperEntities,
    pdf: l.pdf ? { page: l.pdf.page, pages: l.pdf.pages, paper: l.pdf.paper, paperSize: { x: r6(toUnit(l.pdf.size[0], u)), y: r6(toUnit(l.pdf.size[1], u)) }, titleBlockScale: l.pdf.titleScaleText, scale: l.pdf.scale, sizesAre: l.pdf.scale ? 'real (paper × scale)' : 'on paper' } : null,
    warning: d.warning ?? null,
    extents: ext ? { min: { x: r6(toUnit(ext.min[0], u)), y: r6(toUnit(ext.min[1], u)) }, max: { x: r6(toUnit(ext.max[0], u)), y: r6(toUnit(ext.max[1], u)) } } : null,
    size: size ? { x: r6(toUnit(size[0], u)), y: r6(toUnit(size[1], u)) } : null,
    mm: { size: size ? { x: r6(size[0]), y: r6(size[1]) } : null },
    text: { size: size ? `${formatLength(size[0], units)} × ${formatLength(size[1], units)}` : null },
  };
}

/** A drawing without units read in another unit: a rescaled copy. */
export function reassumeDrawing(l: LoadedDrawing, unit: LengthUnit): LoadedDrawing {
  if (l.drawing.fileUnit || unit === l.sourceUnit) return l;
  return { ...rescaled(l, MM_PER[unit] / l.scale), sourceUnit: unit, scale: MM_PER[unit] };
}
