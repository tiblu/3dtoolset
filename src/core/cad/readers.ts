/**
 * Mesh file readers for the CAD Viewer: STL, OBJ, PLY, 3MF, glTF / GLB. DOM-free, so the
 * browser worker and the command line read files the same way. Each returns parts in the
 * file's own units, with the units the file states (or null when it states none).
 */
import { unzipSync, strFromU8 } from 'fflate';
import { readSTL } from '../mesh/stl.ts';
import { unitFromName, type LengthUnit } from '../units.ts';
import { transformInPlace, weld, type MeshPart } from './mesh.ts';

export interface ReadResult {
  parts: MeshPart[];
  /** what the file says its units are; null = it doesn't say */
  fileUnit: { unit: LengthUnit; scale: number; source: string } | null;
  /** short facts for the file line, e.g. "binary", "3 objects" */
  notes: string[];
  /** the file's axes were turned so Z is up (glTF is Y-up) */
  turnedZUp?: boolean;
  /** CAD files: the assembly as the file names it */
  tree?: PartNode;
}

/** A node of an assembly; `parts` are indices into ReadResult.parts. */
export interface PartNode { name: string; parts: number[]; children: PartNode[] }

export class ReadError extends Error {}

const dec = new TextDecoder();

// ---------- STL ----------
export function readStlFile(data: Uint8Array): ReadResult {
  const raw = readSTL(data);
  if (!raw.length) throw new ReadError('No triangles found. Is this an STL file?');
  const binary = data.byteLength >= 84 && 84 + new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(80, true) * 50 === data.byteLength;
  const { positions, indices } = weld(raw);
  return { parts: [{ name: 'STL', positions, indices }], fileUnit: null, notes: [binary ? 'binary' : 'ASCII'] };
}

// ---------- OBJ ----------
export function readObj(data: Uint8Array): ReadResult {
  const text = dec.decode(data);
  const v: number[] = [];
  const idx: number[] = [];
  let objects = 0;
  let pos = 0;
  while (pos < text.length) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = text.length;
    const line = text.slice(pos, end).trim();
    pos = end + 1;
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      v.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith('f ')) {
      const p = line.split(/\s+/).slice(1);
      const nv = v.length / 3;
      const ids = p.map((s) => { const i = parseInt(s, 10); return i < 0 ? nv + i : i - 1; });
      for (let k = 1; k + 1 < ids.length; k++) idx.push(ids[0], ids[k], ids[k + 1]);
    } else if (line.startsWith('o ') || line.startsWith('g ')) objects++;
  }
  if (!v.length) throw new ReadError('No vertices found. Is this an OBJ file?');
  const nv = v.length / 3;
  if (idx.some((i) => !(i >= 0 && i < nv))) throw new ReadError('A face points to a vertex that isn\'t in the file.');
  const w = weld(new Float32Array(v), new Uint32Array(idx));
  const notes = [idx.length ? `${idx.length / 3} triangles` : 'points only'];
  if (objects > 1) notes.push(`${objects} groups`);
  return { parts: [{ name: 'OBJ', ...w }], fileUnit: null, notes };
}

// ---------- PLY ----------
type PlyType = 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'f32' | 'f64';
const PLY_TYPES: Record<string, PlyType> = {
  char: 'i8', int8: 'i8', uchar: 'u8', uint8: 'u8', short: 'i16', int16: 'i16', ushort: 'u16', uint16: 'u16',
  int: 'i32', int32: 'i32', uint: 'u32', uint32: 'u32', float: 'f32', float32: 'f32', double: 'f64', float64: 'f64',
};
const PLY_SIZE: Record<PlyType, number> = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, f64: 8 };
interface PlyProp { name: string; type: PlyType; list?: PlyType }
interface PlyElement { name: string; count: number; props: PlyProp[] }

export function readPly(data: Uint8Array): ReadResult {
  const headEnd = findBytes(data, 'end_header');
  if (headEnd < 0 || dec.decode(data.subarray(0, 3)) !== 'ply') throw new ReadError('No PLY header found. Is this a PLY file?');
  let bodyStart = headEnd + 'end_header'.length;
  if (data[bodyStart] === 13) bodyStart++;
  if (data[bodyStart] === 10) bodyStart++;
  const header = dec.decode(data.subarray(0, headEnd)).split(/\r?\n/);
  let format = 'ascii';
  const elements: PlyElement[] = [];
  for (const line of header) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'format') format = p[1];
    else if (p[0] === 'element') elements.push({ name: p[1], count: Number(p[2]), props: [] });
    else if (p[0] === 'property' && elements.length) {
      const el = elements[elements.length - 1];
      if (p[1] === 'list') el.props.push({ name: p[4], type: PLY_TYPES[p[3]], list: PLY_TYPES[p[2]] });
      else el.props.push({ name: p[2], type: PLY_TYPES[p[1]] });
    }
  }
  const verts: number[] = [];
  const idx: number[] = [];
  const takeFace = (ids: number[]) => { for (let k = 1; k + 1 < ids.length; k++) idx.push(ids[0], ids[k], ids[k + 1]); };
  if (format === 'ascii') {
    const tokens = dec.decode(data.subarray(bodyStart)).split(/\s+/).filter(Boolean);
    let ti = 0;
    for (const el of elements) {
      for (let r = 0; r < el.count; r++) {
        const row: Record<string, number | number[]> = {};
        for (const pr of el.props) {
          if (pr.list) { const n = Number(tokens[ti++]); const l: number[] = []; for (let k = 0; k < n; k++) l.push(Number(tokens[ti++])); row[pr.name] = l; }
          else row[pr.name] = Number(tokens[ti++]);
        }
        if (el.name === 'vertex') verts.push(row.x as number, row.y as number, row.z as number);
        else if (el.name === 'face') takeFace((row.vertex_indices ?? row.vertex_index) as number[] ?? []);
      }
    }
  } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
    const le = format === 'binary_little_endian';
    const dv = new DataView(data.buffer, data.byteOffset + bodyStart, data.byteLength - bodyStart);
    let o = 0;
    const read = (t: PlyType): number => {
      let v: number;
      switch (t) {
        case 'i8': v = dv.getInt8(o); break; case 'u8': v = dv.getUint8(o); break;
        case 'i16': v = dv.getInt16(o, le); break; case 'u16': v = dv.getUint16(o, le); break;
        case 'i32': v = dv.getInt32(o, le); break; case 'u32': v = dv.getUint32(o, le); break;
        case 'f32': v = dv.getFloat32(o, le); break; default: v = dv.getFloat64(o, le);
      }
      o += PLY_SIZE[t];
      return v;
    };
    try {
      for (const el of elements) {
        const isV = el.name === 'vertex', isF = el.name === 'face';
        for (let r = 0; r < el.count; r++) {
          let x = 0, y = 0, z = 0;
          for (const pr of el.props) {
            if (pr.list) {
              const n = read(pr.list);
              const ids: number[] = [];
              for (let k = 0; k < n; k++) ids.push(read(pr.type));
              if (isF && (pr.name === 'vertex_indices' || pr.name === 'vertex_index')) takeFace(ids);
            } else {
              const v = read(pr.type);
              if (isV) { if (pr.name === 'x') x = v; else if (pr.name === 'y') y = v; else if (pr.name === 'z') z = v; }
            }
          }
          if (isV) verts.push(x, y, z);
        }
      }
    } catch { throw new ReadError('The file ends before all the vertices and faces the header lists.'); }
  } else throw new ReadError(`PLY format '${format}' isn't supported.`);
  if (!verts.length) throw new ReadError('No vertices found in this PLY file.');
  const nv = verts.length / 3;
  if (idx.some((i) => !(i >= 0 && i < nv))) throw new ReadError('A face points to a vertex that isn\'t in the file.');
  const positions = new Float32Array(verts);
  const part = idx.length ? { name: 'PLY', ...weld(positions, new Uint32Array(idx)) } : { name: 'PLY', positions, indices: new Uint32Array(0) };
  return { parts: [part], fileUnit: null, notes: [format === 'ascii' ? 'ASCII' : 'binary', idx.length ? `${idx.length / 3} triangles` : `point cloud, ${nv} points`] };
}

function findBytes(data: Uint8Array, s: string, from = 0, limit = 1 << 16): number {
  const b = new TextEncoder().encode(s);
  const end = Math.min(data.length - b.length, from + limit);
  outer: for (let i = from; i <= end; i++) {
    for (let k = 0; k < b.length; k++) if (data[i + k] !== b[k]) continue outer;
    return i;
  }
  return -1;
}

// ---------- 3MF ----------
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};
/** 3MF transform "m00 m01 m02 m10 ... m32" (row vectors) → our 3×4 row-major (column vectors). */
function tmf(t: string | null): number[] | null {
  if (!t) return null;
  const m = t.trim().split(/\s+/).map(Number);
  if (m.length !== 12 || m.some((x) => !Number.isFinite(x))) return null;
  return [m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11]];
}
const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
function mul(a: number[], b: number[]): number[] { // a ∘ b
  const r = new Array(12).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j];
    r[i * 4 + 3] = a[i * 4] * b[3] + a[i * 4 + 1] * b[7] + a[i * 4 + 2] * b[11] + a[i * 4 + 3];
  }
  return r;
}

interface TmfObject { name: string; mesh?: { v: Float32Array; t: Uint32Array }; components: { path: string; id: string; m: number[] }[] }

function parseModel(xml: string, path: string, into: Map<string, TmfObject>): { unit: string | null; build: { path: string; id: string; m: number[] }[] } {
  const modelTag = /<model\b[^>]*>/.exec(xml)?.[0] ?? '';
  const unit = attr(modelTag, 'unit');
  let pos = 0;
  for (;;) {
    const s = xml.indexOf('<object', pos);
    if (s < 0) break;
    const tagEnd = xml.indexOf('>', s);
    const tag = xml.slice(s, tagEnd + 1);
    const selfClosing = tag.endsWith('/>');
    const e = selfClosing ? tagEnd + 1 : xml.indexOf('</object>', tagEnd);
    const body = selfClosing ? '' : xml.slice(tagEnd + 1, e);
    pos = e + 1;
    const id = attr(tag, 'id');
    if (id === null) continue;
    const obj: TmfObject = { name: attr(tag, 'name') ?? `object ${id}`, components: [] };
    const vs = body.indexOf('<vertices');
    if (vs >= 0) {
      const v: number[] = [];
      const ve = body.indexOf('</vertices>', vs);
      for (const m of body.slice(vs, ve).matchAll(/<vertex\b([^>]*)>/g)) v.push(Number(attr(m[1], 'x')), Number(attr(m[1], 'y')), Number(attr(m[1], 'z')));
      const t: number[] = [];
      const ts = body.indexOf('<triangles'), te = body.indexOf('</triangles>', ts);
      if (ts >= 0) for (const m of body.slice(ts, te).matchAll(/<triangle\b([^>]*)>/g)) t.push(Number(attr(m[1], 'v1')), Number(attr(m[1], 'v2')), Number(attr(m[1], 'v3')));
      obj.mesh = { v: new Float32Array(v), t: new Uint32Array(t) };
    }
    for (const m of body.matchAll(/<component\b([^>]*)>/g)) {
      obj.components.push({ path: attr(m[1], 'p:path') ?? path, id: attr(m[1], 'objectid') ?? '', m: tmf(attr(m[1], 'transform')) ?? IDENT });
    }
    into.set(`${path}#${id}`, obj);
  }
  const build: { path: string; id: string; m: number[] }[] = [];
  const bs = xml.indexOf('<build');
  if (bs >= 0) for (const m of xml.slice(bs).matchAll(/<item\b([^>]*)>/g)) build.push({ path: attr(m[1], 'p:path') ?? path, id: attr(m[1], 'objectid') ?? '', m: tmf(attr(m[1], 'transform')) ?? IDENT });
  return { unit, build };
}

export function read3mf(data: Uint8Array): ReadResult {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(data); } catch { throw new ReadError('This isn\'t a readable 3MF file (it should be a zip archive).'); }
  const norm = (p: string) => '/' + p.replace(/^\/+/, '');
  const byPath = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  let root = '/3D/3dmodel.model';
  const rels = byPath.get('/_rels/.rels');
  if (rels) {
    const m = /Target="([^"]+\.model)"/i.exec(strFromU8(rels));
    if (m) root = norm(m[1]);
  }
  if (!byPath.has(root)) {
    const any = [...byPath.keys()].find((k) => k.toLowerCase().endsWith('.model'));
    if (!any) {
      if ([...byPath.keys()].some((k) => /\.gcode$/i.test(k))) throw new ReadError('This 3MF holds sliced G-code, not a model. Open it in the G-code viewer.');
      throw new ReadError('No 3D model found inside this 3MF file.');
    }
    root = any;
  }
  const objects = new Map<string, TmfObject>();
  const rootInfo = parseModel(strFromU8(byPath.get(root)!), root, objects);
  for (const [p, bytes] of byPath) if (p !== root && p.toLowerCase().endsWith('.model')) parseModel(strFromU8(bytes), p, objects);

  const parts: MeshPart[] = [];
  const emit = (key: string, m: number[], name: string, depth: number) => {
    const o = objects.get(key);
    if (!o || depth > 16) return;
    if (o.mesh && o.mesh.t.length) {
      const v = o.mesh.v.slice();
      transformInPlace(v, m);
      parts.push({ name: o.name || name, positions: v, indices: o.mesh.t.slice() });
    }
    for (const c of o.components) emit(`${c.path}#${c.id}`, mul(m, c.m), o.name || name, depth + 1);
  };
  const items = rootInfo.build.length ? rootInfo.build : [...objects.keys()].filter((k) => k.startsWith(root + '#')).map((k) => ({ path: root, id: k.split('#')[1], m: IDENT }));
  for (const it of items) emit(`${it.path}#${it.id}`, it.m, `object ${it.id}`, 0);
  if (!parts.length) throw new ReadError('This 3MF file has no triangles to show.');
  for (const p of parts) {
    const nv = p.positions.length / 3;
    for (let i = 0; i < p.indices.length; i++) if (p.indices[i] >= nv) throw new ReadError(`Object "${p.name}" has a triangle that points past its vertices.`);
  }
  const u = unitFromName(rootInfo.unit ?? 'millimeter');
  return {
    parts,
    fileUnit: u ? { ...u, source: rootInfo.unit ? `unit="${rootInfo.unit}"` : 'millimetres, the 3MF default' } : null,
    notes: [parts.length === 1 ? '1 object' : `${parts.length} objects`],
  };
}

// ---------- glTF / GLB ----------
interface Gltf {
  scene?: number; scenes?: { nodes?: number[] }[];
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; name?: string }[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers?: { uri?: string; byteLength: number }[];
  extensionsRequired?: string[];
}

function base64(s: string): Uint8Array {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0, buf = 0, bits = 0;
  for (const ch of clean) {
    buf = (buf << 6) | A.indexOf(ch); bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (buf >> bits) & 255; }
  }
  return out.subarray(0, o);
}

/** Node transform as 3×4 row-major (glTF matrices are column-major 4×4). */
function nodeMatrix(n: NonNullable<Gltf['nodes']>[number]): number[] {
  if (n.matrix) { const m = n.matrix; return [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]]; }
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y - z * w)) * sy, (2 * (x * z + y * w)) * sz, tx,
    (2 * (x * y + z * w)) * sx, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z - x * w)) * sz, ty,
    (2 * (x * z - y * w)) * sx, (2 * (y * z + x * w)) * sy, (1 - 2 * (x * x + y * y)) * sz, tz,
  ];
}

export function readGltf(data: Uint8Array, isGlb: boolean): ReadResult {
  let json: Gltf;
  const buffers: Uint8Array[] = [];
  if (isGlb) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new ReadError('This isn\'t a GLB file (no glTF header).');
    let o = 12;
    let bin: Uint8Array | null = null;
    let text = '';
    while (o + 8 <= data.byteLength) {
      const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
      const chunk = data.subarray(o + 8, o + 8 + len);
      if (type === 0x4e4f534a) text = dec.decode(chunk); else if (type === 0x004e4942) bin = chunk;
      o += 8 + len;
    }
    json = JSON.parse(text);
    (json.buffers ?? []).forEach((b, i) => {
      if (i === 0 && !b.uri && bin) buffers.push(bin);
      else if (b.uri?.startsWith('data:')) buffers.push(base64(b.uri.slice(b.uri.indexOf(',') + 1)));
      else throw new ReadError('This GLB refers to a separate .bin file. Export it as one self-contained .glb.');
    });
  } else {
    try { json = JSON.parse(dec.decode(data)); } catch { throw new ReadError('This .gltf file isn\'t valid JSON.'); }
    for (const b of json.buffers ?? []) {
      if (b.uri?.startsWith('data:')) buffers.push(base64(b.uri.slice(b.uri.indexOf(',') + 1)));
      else throw new ReadError(`This .gltf keeps its data in ${b.uri ?? 'a separate file'}. Open the .glb version, or export with embedded data.`);
    }
  }
  if (json.extensionsRequired?.some((e) => /draco|meshopt/i.test(e))) throw new ReadError('This file uses compressed geometry (Draco or meshopt), which isn\'t supported yet. Export it without compression.');

  const accessor = (i: number): { arr: Float64Array; size: number } => {
    const a = json.accessors![i];
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as 'SCALAR'] ?? 1;
    const arr = new Float64Array(a.count * size);
    if (a.bufferView === undefined) return { arr, size };
    const bv = json.bufferViews![a.bufferView];
    const buf = buffers[bv.buffer];
    const dv = new DataView(buf.buffer, buf.byteOffset + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0));
    const cs = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType as 5126] ?? 4;
    const stride = bv.byteStride ?? cs * size;
    for (let k = 0; k < a.count; k++) for (let c = 0; c < size; c++) {
      const o = k * stride + c * cs;
      let v: number;
      switch (a.componentType) {
        case 5120: v = dv.getInt8(o); break; case 5121: v = dv.getUint8(o); break;
        case 5122: v = dv.getInt16(o, true); break; case 5123: v = dv.getUint16(o, true); break;
        case 5125: v = dv.getUint32(o, true); break; default: v = dv.getFloat32(o, true);
      }
      arr[k * size + c] = v;
    }
    return { arr, size };
  };

  const parts: MeshPart[] = [];
  // glTF is Y-up; turn it so Z is up like the rest of the app: (x, y, z) → (x, -z, y)
  const zUp = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
  const visit = (ni: number, parent: number[], depth: number) => {
    const n = json.nodes?.[ni];
    if (!n || depth > 64) return;
    const m = mul(parent, nodeMatrix(n));
    if (n.mesh !== undefined) {
      const mesh = json.meshes![n.mesh];
      for (const prim of mesh.primitives) {
        const mode = prim.mode ?? 4;
        if (prim.attributes.POSITION === undefined || ![0, 4, 5, 6].includes(mode)) continue;
        const pos = accessor(prim.attributes.POSITION).arr;
        const v = new Float32Array(pos);
        transformInPlace(v, m);
        const nv = v.length / 3;
        let ids = prim.indices !== undefined ? Array.from(accessor(prim.indices).arr) : Array.from({ length: nv }, (_, i) => i);
        if (mode === 5) { const t: number[] = []; for (let i = 0; i + 2 < ids.length; i++) t.push(...(i % 2 ? [ids[i + 1], ids[i], ids[i + 2]] : [ids[i], ids[i + 1], ids[i + 2]])); ids = t; }
        if (mode === 6) { const t: number[] = []; for (let i = 1; i + 1 < ids.length; i++) t.push(ids[0], ids[i], ids[i + 1]); ids = t; }
        if (mode === 0) { parts.push({ name: mesh.name ?? n.name ?? `mesh ${n.mesh}`, positions: v, indices: new Uint32Array(0) }); continue; }
        parts.push({ name: mesh.name ?? n.name ?? `mesh ${n.mesh}`, ...weld(v, new Uint32Array(ids)) });
      }
    }
    for (const c of n.children ?? []) visit(c, m, depth + 1);
  };
  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes ?? (json.nodes ?? []).map((_, i) => i);
  for (const r of roots) visit(r, zUp, 0);
  if (!parts.length) throw new ReadError('No meshes found in this glTF file.');
  return { parts, fileUnit: { unit: 'm', scale: 1000, source: 'metres, by the glTF standard' }, notes: [isGlb ? 'GLB' : 'glTF', parts.length === 1 ? '1 mesh' : `${parts.length} meshes`], turnedZUp: true };
}

// ---------- by file name ----------
export type CadKind = 'mesh' | 'solid' | 'drawing' | 'gcode' | 'sldprt' | 'dwf';

/** Formats by extension. Only 'mesh' formats are read so far; the rest say what they are. */
export const CAD_FORMATS: Record<string, { kind: CadKind; label: string }> = {
  stl: { kind: 'mesh', label: 'STL' }, '3mf': { kind: 'mesh', label: '3MF' }, obj: { kind: 'mesh', label: 'OBJ' },
  ply: { kind: 'mesh', label: 'PLY' }, glb: { kind: 'mesh', label: 'glTF binary' }, gltf: { kind: 'mesh', label: 'glTF' },
  step: { kind: 'solid', label: 'STEP' }, stp: { kind: 'solid', label: 'STEP' }, igs: { kind: 'solid', label: 'IGES' }, iges: { kind: 'solid', label: 'IGES' },
  brep: { kind: 'solid', label: 'OpenCascade BREP' },
  dxf: { kind: 'drawing', label: 'DXF' }, dwg: { kind: 'drawing', label: 'DWG' }, svg: { kind: 'drawing', label: 'SVG' }, pdf: { kind: 'drawing', label: 'PDF' },
  gcode: { kind: 'gcode', label: 'G-code' }, gco: { kind: 'gcode', label: 'G-code' }, g: { kind: 'gcode', label: 'G-code' },
  sldprt: { kind: 'sldprt', label: 'SolidWorks part' }, dwf: { kind: 'dwf', label: 'DWF' }, dwfx: { kind: 'dwf', label: 'DWFx' },
};

export function extOf(name: string): string {
  const n = name.toLowerCase();
  if (n.endsWith('.gcode.3mf')) return 'gcode.3mf';
  const i = n.lastIndexOf('.');
  return i < 0 ? '' : n.slice(i + 1);
}

/** The format of a file name, or a ReadError saying why it can't be opened. */
export function formatOf(name: string): { ext: string; kind: CadKind; label: string } {
  const ext = extOf(name);
  const fmt = CAD_FORMATS[ext];
  if (ext === 'gcode.3mf') throw new ReadError('This 3MF holds sliced G-code, not a model. Open it in the G-code viewer.');
  if (!fmt) throw new ReadError(`.${ext || '?'} files can't be opened here. The CAD Viewer reads ${Object.keys(CAD_FORMATS).filter((k) => CAD_FORMATS[k].kind !== 'dwf').map((k) => '.' + k).join(' ')}.`);
  if (fmt.kind === 'dwf') throw new ReadError('DWF and DWFx files aren\'t supported yet. Save the drawing as DWG, DXF or PDF instead.');
  return { ext, ...fmt };
}

/** Reads a mesh file by its name. Throws ReadError for formats that aren't meshes (yet). */
export function readMeshFile(name: string, data: Uint8Array): ReadResult & { format: string } {
  const { ext, ...fmt } = formatOf(name);
  const r = ext === 'stl' ? readStlFile(data) : ext === 'obj' ? readObj(data) : ext === 'ply' ? readPly(data)
    : ext === '3mf' ? read3mf(data) : ext === 'glb' ? readGltf(data, true) : ext === 'gltf' ? readGltf(data, false) : null;
  if (!r) throw new ReadError(`${fmt.label} files aren't readable in this version yet.`);
  return { ...r, format: fmt.label };
}
