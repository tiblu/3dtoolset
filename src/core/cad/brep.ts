/**
 * STEP, IGES and BREP files through occt-import-js (OpenCascade in WebAssembly, LGPL-2.1).
 * OpenCascade turns the exact solids into triangles whose corners lie on the true surfaces
 * and edges; we keep which B-rep face each triangle came from, so edges, faces and round
 * edges are the CAD file's own. The caller loads the module (browser worker or Node).
 */
import type { LengthUnit } from '../units.ts';
import { weld, type MeshPart } from './mesh.ts';
import { ReadError, type PartNode, type ReadResult } from './readers.ts';

/** The part of occt-import-js we use. */
export interface OcctModule {
  ReadStepFile(data: Uint8Array, params: OcctParams | null): OcctResult;
  ReadIgesFile(data: Uint8Array, params: OcctParams | null): OcctResult;
  ReadBrepFile(data: Uint8Array, params: OcctParams | null): OcctResult;
}
interface OcctParams { linearUnit?: string; linearDeflectionType?: string; linearDeflection?: number; angularDeflection?: number }
interface OcctNode { name: string; meshes: number[]; children: OcctNode[] }
interface OcctMesh {
  name?: string;
  color?: number[];
  brep_faces: { first: number; last: number; color: number[] | null }[];
  attributes: { position: { array: ArrayLike<number> } };
  index: { array: ArrayLike<number> };
}
interface OcctResult { success: boolean; root: OcctNode; meshes: OcctMesh[] }


const dec = new TextDecoder();

/** Length unit of a STEP file, from its unit entities: an INCH conversion, or SI (.MILLI.,.METRE.). */
export function stepUnit(text: string): { unit: LengthUnit; scale: number; source: string } | null {
  const ents = text.match(/\([^;]*LENGTH_UNIT\s*\(\s*\)[^;]*;/g) ?? [];
  for (const e of ents) {
    const m = /CONVERSION_BASED_UNIT\s*\(\s*'([^']*)'/i.exec(e);
    if (!m) continue;
    const n = m[1].toLowerCase();
    if (/^(inch|in|inches)$/.test(n)) return { unit: 'in', scale: 25.4, source: "INCH in the file's units" };
    if (/^(foot|feet|ft)$/.test(n)) return { unit: 'ft', scale: 304.8, source: "FOOT in the file's units" };
  }
  const si = /SI_UNIT\s*\(\s*(\$|\.[A-Z]+\.)\s*,\s*\.METRE\.\s*\)/i;
  for (const e of ents) {
    const m = si.exec(e);
    if (!m) continue;
    const p = m[1].toUpperCase();
    if (p === '.MILLI.') return { unit: 'mm', scale: 1, source: "millimetres in the file's units" };
    if (p === '.CENTI.') return { unit: 'cm', scale: 10, source: "centimetres in the file's units" };
    if (p === '$') return { unit: 'm', scale: 1000, source: "metres in the file's units" };
    if (p === '.MICRO.') return { unit: 'mm', scale: 0.001, source: "micrometres in the file's units" };
    if (p === '.DECI.') return { unit: 'cm', scale: 100, source: "decimetres in the file's units" };
  }
  return null;
}

/** IGES global section: parameter 14 is the unit flag (1 in, 2 mm, 4 ft, 6 m, 10 cm...). */
export function igesUnit(text: string): { unit: LengthUnit; scale: number; source: string } | null {
  const g = text.split(/\r?\n/).filter((l) => l.length >= 73 && l[72] === 'G').map((l) => l.slice(0, 72)).join('');
  if (!g) return null;
  // the first two parameters can redefine the delimiters (1H, and 1H;)
  let delim = ',', i = 0;
  const params: string[] = [];
  const readOne = (): string => {
    let s = '';
    const h = /^\s*(\d+)H/.exec(g.slice(i));
    if (h) { const n = Number(h[1]); i += h[0].length; s = g.slice(i, i + n); i += n; }
    while (i < g.length && g[i] !== delim && g[i] !== ';') { if (!h) s += g[i]; i++; }
    i++;
    return s.trim();
  };
  const p1 = readOne(); if (p1) delim = p1; params.push(p1);
  while (i < g.length && params.length < 15) params.push(readOne());
  const flag = Number(params[13]);
  const name = (params[14] ?? '').toUpperCase();
  const map: Record<number, [LengthUnit, number, string]> = {
    1: ['in', 25.4, 'inches'], 2: ['mm', 1, 'millimetres'], 4: ['ft', 304.8, 'feet'], 6: ['m', 1000, 'metres'],
    8: ['in', 0.0254, 'mils'], 9: ['mm', 0.001, 'microns'], 10: ['cm', 10, 'centimetres'],
  };
  const byName: Record<string, number> = { IN: 1, INCH: 1, MM: 2, FT: 4, M: 6, CM: 10, MIL: 8, UM: 9 };
  const f = map[flag] ? flag : flag === 3 ? byName[name] : undefined;
  if (!f || !map[f]) return null;
  const [unit, scale, word] = map[f];
  return { unit, scale, source: `${word}, the IGES unit flag` };
}

const OCCT_UNIT: Partial<Record<LengthUnit, string>> = { mm: 'millimeter', cm: 'centimeter', m: 'meter', in: 'inch', ft: 'foot' };

/**
 * Reads STEP (.step .stp), IGES (.igs .iges) or BREP. Triangles come out in the file's own
 * unit when OpenCascade knows it, otherwise in mm. Fine enough that a Ø8 hole has 30+ sides.
 */
export function readBrep(occt: OcctModule, ext: string, data: Uint8Array): ReadResult {
  const isStep = ext === 'step' || ext === 'stp', isIges = ext === 'igs' || ext === 'iges';
  // units are in the text: STEP data section, IGES global section (the start of the file)
  const head = isIges ? dec.decode(data.subarray(0, 64 * 1024)) : isStep ? dec.decode(data) : '';
  if (isStep && !/^\s*ISO-10303-21/.test(head)) throw new ReadError('This isn\'t a STEP file: it doesn\'t start with ISO-10303-21.');
  const fu = isStep ? stepUnit(head) : isIges ? igesUnit(head) : null;
  // ask OpenCascade for the file's unit, so the numbers stay the file's own; µm and mils come out in mm
  const outUnit: LengthUnit = fu && OCCT_UNIT[fu.unit] && [1, 10, 1000, 25.4, 304.8].includes(fu.scale) ? fu.unit : 'mm';
  const params: OcctParams = { linearUnit: OCCT_UNIT[outUnit], linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.2 };
  let r: OcctResult;
  try {
    r = isStep ? occt.ReadStepFile(data, params) : isIges ? occt.ReadIgesFile(data, params) : occt.ReadBrepFile(data, params);
  } catch (e) {
    throw new ReadError(`OpenCascade couldn't read this file (${(e as Error)?.message ?? e}).`);
  }
  if (!r?.success) throw new ReadError(`OpenCascade couldn't read this ${isStep ? 'STEP' : isIges ? 'IGES' : 'BREP'} file. It may be damaged, or use a part of the standard that isn't supported.`);

  // names: a part takes its node's name when the mesh has none or a generic one
  const nodeName = new Map<number, string>();
  const walk = (n: OcctNode, path: string[]): PartNode => {
    for (const mi of n.meshes) if (n.name) nodeName.set(mi, n.name);
    return { name: n.name || path[path.length - 1] || 'Model', parts: [...n.meshes], children: n.children.map((c) => walk(c, [...path, n.name])) };
  };
  const tree = walk(r.root, []);
  const parts: MeshPart[] = [];
  const keep: number[] = []; // occt mesh index → part index
  r.meshes.forEach((m, mi) => {
    const pos = new Float32Array(m.attributes.position.array);
    const idx = new Uint32Array(m.index.array);
    if (!idx.length) return;
    const faces = new Int32Array(idx.length / 3);
    m.brep_faces.forEach((f, fi) => faces.fill(fi, f.first, f.last + 1));
    const w = weld(pos, idx, faces);
    const name = cleanName(m.name) ?? cleanName(nodeName.get(mi)) ?? `Body ${parts.length + 1}`;
    keep[mi] = parts.length;
    parts.push({ name, positions: w.positions, indices: w.indices, faces: w.triData });
  });
  if (!parts.length) throw new ReadError('The file was read, but it has no solids or surfaces to show (only points, curves or annotations).');
  const remap = (n: PartNode): PartNode => ({ ...n, parts: n.parts.filter((i) => keep[i] !== undefined).map((i) => keep[i]), children: n.children.map(remap) });
  let faces = 0;
  for (const p of parts) if (p.faces) { let m = -1; for (const f of p.faces) if (f > m) m = f; faces += m + 1; }
  return {
    parts,
    // no unit found: OpenCascade reads it as mm, and so do we
    fileUnit: !fu ? { unit: 'mm', scale: 1, source: 'no unit found in the file; read as millimetres' }
      : outUnit === fu.unit ? fu : { ...fu, unit: 'mm', scale: 1 },
    notes: [parts.length === 1 ? '1 body' : `${parts.length} bodies`, faces === 1 ? '1 face' : `${faces} faces`],
    tree: remap(tree),
  };
}

/** OpenCascade's placeholder names ("Open CASCADE STEP translator 7.8 1", "PATCH(0)") read badly. */
function cleanName(n: string | undefined): string | undefined {
  if (!n) return undefined;
  if (/^Open CASCADE STEP translator/i.test(n)) return undefined;
  return n.replace(/\(\d+\)$/, '').trim() || undefined;
}
