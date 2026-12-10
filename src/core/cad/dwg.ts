/**
 * DWG through LibreDWG (libredwg-web, GPL-3.0): the file is read into LibreDWG's database,
 * and that is turned into the same RawDoc a DXF gives, so both draw and measure alike.
 * The module is passed in (web worker or Node load it their own way).
 */
import type { P2, RawDoc, RawEnt, RawLayer } from './drawing.ts';
import { plainText } from './dxf.ts';
import { ReadError } from './readers.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

/** The part of libredwg-web's LibreDwg class we use. */
export interface LibreDwgLike {
  dwg_read_data(content: string | ArrayBuffer, fileType: number): number | undefined;
  convert(ptr: number): Any;
  dwg_free(ptr: number): void;
  dwg_get_version_type(ptr: number): { description?: string; type?: string };
  /** the raw Emscripten module, to see LibreDWG's error code (the wrapper only logs it) */
  wasmInstance?: {
    FS: { writeFile(name: string, data: Uint8Array): void; unlink(name: string): void };
    dwg_read_file(name: string): { error: number; data: number };
  };
}

/** LibreDWG's error bits from 128 up are critical; below are warnings about details. */
const DWG_ERR_CRITICAL = 128, DWG_ERR_FATAL = 1024 | 2048 | 4096 | 8192;
/** Dwg_File_Type in libredwg-web */
export const DWG_FILE = 0, DXF_FILE = 1;

const p2 = (p: Any): P2 => [Number(p?.x) || 0, Number(p?.y) || 0];
const n3 = (p: Any): [number, number, number] | undefined => p && (p.x || p.y || p.z !== 1) && Number.isFinite(p.z) ? [p.x, p.y, p.z] : undefined;

function base(e: Any, paper: boolean): Omit<RawEnt, 't'> {
  const b: Record<string, unknown> = { layer: e.layer || '0' };
  if (typeof e.color === 'number') b.rgb = e.color & 0xffffff;
  else if (typeof e.colorIndex === 'number') b.color = e.colorIndex;
  if (e.lineType) b.linetype = e.lineType;
  const n = n3(e.extrusionDirection);
  if (n) b.normal = n;
  if (paper) b.paper = true;
  return b as Omit<RawEnt, 't'>;
}

function text(t: Any, b: Omit<RawEnt, 't'>): RawEnt | null {
  if (!t?.text) return null;
  const h = Number(t.halign) || 0, v = Number(t.valign) || 0;
  const p = (h || v) && t.endPoint && (t.endPoint.x || t.endPoint.y) ? p2(t.endPoint) : p2(t.startPoint);
  return { ...b, t: 'text', p, h: t.textHeight || 1, rot: t.rotation || 0, text: plainText(String(t.text), false), halign: h === 4 ? 1 : h > 2 ? 0 : h, valign: h === 4 ? 2 : v };
}

function convert(e: Any, paper: boolean): RawEnt | null {
  if (e.isVisible === false) return null;
  const b = base(e, paper);
  switch (e.type) {
    case 'LINE': return { ...b, t: 'line', a: p2(e.startPoint), b: p2(e.endPoint) };
    case 'CIRCLE': return { ...b, t: 'circle', c: p2(e.center), r: e.radius };
    case 'ARC': return { ...b, t: 'arc', c: p2(e.center), r: e.radius, a0: e.startAngle, a1: e.endAngle };
    case 'LWPOLYLINE': {
      const vs: Any[] = e.vertices ?? [];
      // DWG flag: 512 closed (LibreDWG keeps the DWG bits, also for DXF input)
      return { ...b, t: 'poly', v: vs.map(p2), bulge: vs.map((v) => v.bulge || 0), closed: (e.flag & 512) !== 0 };
    }
    case 'POLYLINE2D': case 'POLYLINE3D': {
      if (e.flag & (16 | 64)) return { ...b, t: 'other', type: 'POLYGON MESH' };
      const vs: Any[] = (e.vertices ?? []).filter((v: Any) => !(v.flag & 16));
      return { ...b, t: 'poly', v: vs.map(p2), bulge: vs.map((v) => (e.type === 'POLYLINE2D' ? v.bulge || 0 : 0)), closed: (e.flag & 1) !== 0 };
    }
    case 'ELLIPSE': return { ...b, t: 'ellipse', c: p2(e.center), major: p2(e.majorAxisEndPoint), ratio: e.axisRatio || 1, p0: e.startAngle || 0, p1: e.endAngle ?? Math.PI * 2 };
    case 'SPLINE': {
      const w: number[] | undefined = e.weights?.length === e.controlPoints?.length ? e.weights : undefined;
      return { ...b, t: 'spline', degree: e.degree || 3, knots: e.knots ?? [], ctrl: (e.controlPoints ?? []).map(p2), weights: w, fit: (e.fitPoints ?? []).map(p2), closed: (e.flag & 1) !== 0 };
    }
    case 'POINT': return { ...b, t: 'point', p: p2(e.position) };
    case 'SOLID': case 'TRACE': {
      const v = [p2(e.corner1), p2(e.corner2), p2(e.corner4 ?? e.corner3), p2(e.corner3)];
      if (v[2][0] === v[3][0] && v[2][1] === v[3][1]) v.pop();
      return { ...b, t: 'solid', v };
    }
    case 'TEXT': return text(e, b);
    case 'ATTRIB': return e.flags & 1 ? null : text(e.text, b);
    case 'MTEXT': {
      const ap = e.attachmentPoint || 1;
      const rot = e.direction && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : e.rotation || 0;
      return { ...b, t: 'text', p: p2(e.insertionPoint), h: e.textHeight || 1, rot, text: plainText(String(e.text ?? ''), true), halign: (ap - 1) % 3, valign: 3 - Math.floor((ap - 1) / 3) };
    }
    case 'INSERT': {
      if (!e.name) return { ...b, t: 'other', type: 'INSERT without a block' };
      const attribs = (e.attribs ?? []).map((a: Any) => convert(a, paper)).filter((x: RawEnt | null): x is RawEnt => !!x);
      return { ...b, t: 'insert', name: e.name, p: p2(e.insertionPoint), sx: e.xScale ?? 1, sy: e.yScale ?? 1, rot: e.rotation || 0, cols: e.columnCount || 1, rows: e.rowCount || 1, dx: e.columnSpacing || 0, dy: e.rowSpacing || 0, attribs };
    }
    case 'DIMENSION':
      return e.name ? { ...b, t: 'insert', name: e.name, p: [0, 0], sx: 1, sy: 1, rot: 0, cols: 1, rows: 1, dx: 0, dy: 0, attribs: [] } : { ...b, t: 'other', type: 'DIMENSION' };
    case 'LEADER': { const v = (e.vertices ?? []).map(p2); return { ...b, t: 'poly', v, bulge: v.map(() => 0), closed: false }; }
    case 'VIEWPORT': case 'SEQEND': case 'VERTEX': case 'ATTDEF': return null;
    default: return { ...b, t: 'other', type: String(e.type ?? 'unknown') };
  }
}

/** LibreDWG's database → RawDoc. */
export function rawFromDwgDatabase(db: Any, version: string, format: 'DWG' | 'DXF' = 'DWG'): RawDoc {
  const layers: RawLayer[] = (db.tables?.LAYER?.entries ?? []).map((l: Any) => {
    const ci = Number(l.colorIndex);
    const r: RawLayer = { name: String(l.name ?? '0'), color: ci >= 1 && ci <= 255 ? ci : 7, off: !!l.off, frozen: !!l.frozen, plot: l.plotFlag !== 0, linetype: String(l.lineType || 'CONTINUOUS') };
    if (!(ci >= 1 && ci <= 255) && typeof l.color === 'number') r.rgb = l.color & 0xffffff;
    return r;
  });
  const blocks = new Map<string, { base: P2; ents: RawEnt[] }>();
  const paperOwners = new Set<string>();
  for (const br of db.tables?.BLOCK_RECORD?.entries ?? []) {
    const name = String(br.name ?? '');
    if (/^\*paper_space/i.test(name)) paperOwners.add(String(br.handle));
    if (/^\*(model|paper)_space/i.test(name)) continue;
    blocks.set(name.toUpperCase(), { base: p2(br.basePoint), ents: (br.entities ?? []).map((e: Any) => convert(e, false)).filter((x: RawEnt | null): x is RawEnt => !!x) });
  }
  const ents: RawEnt[] = [];
  for (const e of db.entities ?? []) {
    if (e.type === 'ATTRIB') continue; // also listed under their INSERT
    const r = convert(e, !!e.isInPaperSpace || paperOwners.has(String(e.ownerBlockRecordSoftId)));
    if (r) ents.push(r);
  }
  const h = db.header ?? {};
  return { format, version, insunits: typeof h.INSUNITS === 'number' ? h.INSUNITS : null, measurement: typeof h.MEASUREMENT === 'number' ? h.MEASUREMENT : null, layers, blocks, ents };
}

/** Reads DWG bytes with LibreDWG. */
export function readDwg(lib: LibreDwgLike, data: Uint8Array): RawDoc {
  const magic = new TextDecoder('latin1').decode(data.subarray(0, 6));
  if (!/^AC10\d\d$/.test(magic)) throw new ReadError("This file isn't a DWG drawing.");
  const DWG_VERSIONS: Record<string, string> = { AC1012: 'R13', AC1014: 'R14', AC1015: '2000', AC1018: '2004', AC1021: '2007', AC1024: '2010', AC1027: '2013', AC1032: '2018' };
  if (magic < 'AC1012') throw new ReadError(`This DWG is from before AutoCAD R13 (${magic}), which LibreDWG can't read. Save it as DXF and open that.`);
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const fail = () => new ReadError("LibreDWG couldn't read this DWG. It may be damaged, or use features LibreDWG doesn't know yet; saving it as DXF usually works.");
  let ptr: number | undefined, error = 0;
  try {
    const w = lib.wasmInstance;
    if (w) {
      w.FS.writeFile('in.dwg', new Uint8Array(buf));
      try { const r = w.dwg_read_file('in.dwg'); ptr = r.data; error = r.error; } finally { w.FS.unlink('in.dwg'); }
    } else ptr = lib.dwg_read_data(buf, DWG_FILE);
  } catch { throw fail(); }
  if (!ptr || (error & DWG_ERR_FATAL)) { if (ptr) try { lib.dwg_free(ptr); } catch { /* already broken */ } throw fail(); }
  try {
    const raw = rawFromDwgDatabase(lib.convert(ptr), DWG_VERSIONS[magic] ?? magic, 'DWG');
    if (error >= DWG_ERR_CRITICAL) {
      if (!raw.ents.length) throw fail();
      raw.warning = 'LibreDWG could only read part of this DWG; some things may be missing.';
    }
    return raw;
  } finally {
    lib.dwg_free(ptr);
  }
}
