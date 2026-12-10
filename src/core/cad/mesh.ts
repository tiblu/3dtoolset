/**
 * Triangle meshes as the CAD Viewer uses them: indexed, welded (shared corners are one
 * vertex), with size, area, volume and the "feature edges" (sharp or open edges) that
 * measuring snaps to and the viewer draws as lines.
 */

export interface MeshPart {
  name: string;
  /** xyz per vertex, in file units until scaled */
  positions: Float32Array;
  /** 3 per triangle; empty for a point cloud */
  indices: Uint32Array;
  /** CAD files: the B-rep face each triangle belongs to (numbered within the part) */
  faces?: Int32Array;
}

export interface MeshStats {
  vertices: number;
  triangles: number;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  /** surface area, in file units² */
  area: number;
  /** enclosed volume, in file units³; null when the mesh has holes (not closed) */
  volume: number | null;
  /** every edge is shared by exactly two triangles */
  closed: boolean;
  /** consistent orientation flipped inside out: volume came out negative */
  flipped: boolean;
}

/**
 * Merges vertices with the same coordinates (bit-identical floats, as CAD exporters write
 * them). Takes 9 floats per triangle (STL) or an indexed mesh, returns an indexed mesh.
 */
export function weld(positions: Float32Array, indices?: Uint32Array, triData?: Int32Array): { positions: Float32Array; indices: Uint32Array; triData?: Int32Array } {
  const nIn = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let cap = 1;
  while (cap < nIn * 2) cap <<= 1;
  const table = new Int32Array(cap).fill(-1);
  const remap = new Uint32Array(nIn);
  const out = new Float32Array(positions.length);
  const ob = new Uint32Array(out.buffer);
  const z0 = (v: number) => (v === 0x80000000 ? 0 : v);
  let n = 0;
  for (let i = 0; i < nIn; i++) {
    const x = bits[i * 3], y = bits[i * 3 + 1], z = bits[i * 3 + 2];
    // -0 and +0 are the same point
    const xx = z0(x), yy = z0(y), zz = z0(z);
    let h = (Math.imul(xx, 73856093) ^ Math.imul(yy, 19349663) ^ Math.imul(zz, 83492791)) & (cap - 1);
    for (;;) {
      const j = table[h];
      if (j < 0) {
        table[h] = n;
        out[n * 3] = positions[i * 3]; out[n * 3 + 1] = positions[i * 3 + 1]; out[n * 3 + 2] = positions[i * 3 + 2];
        remap[i] = n++;
        break;
      }
      if (z0(ob[j * 3]) === xx && z0(ob[j * 3 + 1]) === yy && z0(ob[j * 3 + 2]) === zz) { remap[i] = j; break; }
      h = (h + 1) & (cap - 1);
    }
  }
  const src = indices ?? null;
  const nIdx = src ? src.length : nIn;
  const idx = new Uint32Array(nIdx);
  const td = triData ? new Int32Array(nIdx / 3) : undefined;
  let k = 0;
  for (let t = 0; t < nIdx; t += 3) {
    const a = remap[src ? src[t] : t], b = remap[src ? src[t + 1] : t + 1], c = remap[src ? src[t + 2] : t + 2];
    if (a === b || b === c || a === c) continue; // degenerate after welding
    if (td) td[k / 3] = triData![t / 3];
    idx[k++] = a; idx[k++] = b; idx[k++] = c;
  }
  return { positions: out.slice(0, n * 3), indices: idx.slice(0, k), ...(td ? { triData: td.slice(0, k / 3) } : {}) };
}

/** Joins parts into one mesh (offsets the indices). */
export function joinParts(parts: MeshPart[]): { positions: Float32Array; indices: Uint32Array; faces: Int32Array | null; ranges: { name: string; firstTri: number; triCount: number }[] } {
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.positions.length; ni += p.indices.length; }
  const positions = new Float32Array(nv), indices = new Uint32Array(ni);
  // B-rep face ids, numbered across all parts (-1 where a part has none)
  const faces = parts.some((p) => p.faces) ? new Int32Array(ni / 3).fill(-1) : null;
  let faceBase = 0;
  const ranges: { name: string; firstTri: number; triCount: number }[] = [];
  let vo = 0, io = 0;
  for (const p of parts) {
    positions.set(p.positions, vo);
    const base = vo / 3;
    for (let i = 0; i < p.indices.length; i++) indices[io + i] = p.indices[i] + base;
    if (faces && p.faces) {
      let mx = -1;
      for (let i = 0; i < p.faces.length; i++) { faces[io / 3 + i] = p.faces[i] + faceBase; if (p.faces[i] > mx) mx = p.faces[i]; }
      faceBase += mx + 1;
    }
    ranges.push({ name: p.name, firstTri: io / 3, triCount: p.indices.length / 3 });
    vo += p.positions.length; io += p.indices.length;
  }
  return { positions, indices, faces, ranges };
}

/** Edge table: for each undirected edge, its two triangles (-1 if open, -2 if more than two). */
export interface EdgeTable { a: Uint32Array; b: Uint32Array; t1: Int32Array; t2: Int32Array; count: number }

export function edgeTable(indices: Uint32Array): EdgeTable {
  const nE = indices.length;
  let cap = 1;
  while (cap < nE * 2) cap <<= 1;
  const slot = new Int32Array(cap).fill(-1);
  const a = new Uint32Array(nE), b = new Uint32Array(nE), t1 = new Int32Array(nE), t2 = new Int32Array(nE).fill(-1);
  let count = 0;
  for (let t = 0; t < indices.length / 3; t++) {
    for (let e = 0; e < 3; e++) {
      let u = indices[t * 3 + e], v = indices[t * 3 + ((e + 1) % 3)];
      if (u > v) { const s = u; u = v; v = s; }
      let h = (Math.imul(u, 2654435761) ^ Math.imul(v, 40503)) & (cap - 1);
      for (;;) {
        const j = slot[h];
        if (j < 0) { slot[h] = count; a[count] = u; b[count] = v; t1[count] = t; count++; break; }
        if (a[j] === u && b[j] === v) { t2[j] = t2[j] === -1 ? t : -2; break; }
        h = (h + 1) & (cap - 1);
      }
    }
  }
  return { a: a.slice(0, count), b: b.slice(0, count), t1: t1.slice(0, count), t2: t2.slice(0, count), count };
}

export function triNormal(P: Float32Array, I: Uint32Array, t: number, out: number[] = [0, 0, 0]): number[] {
  const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
  return out;
}

/**
 * Edges to draw and snap to, as vertex pairs: open edges, and where faces meet at more than
 * `angleDeg`. CAD files give their B-rep faces: then exactly the edges between two faces.
 */
export function featureEdges(P: Float32Array, I: Uint32Array, et: EdgeTable, angleDeg = 20, faces?: Int32Array | null): Uint32Array {
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const out: number[] = [];
  const n1 = [0, 0, 0], n2 = [0, 0, 0];
  for (let e = 0; e < et.count; e++) {
    if (et.t2[e] < 0) { out.push(et.a[e], et.b[e]); continue; }
    if (faces) { if (faces[et.t1[e]] !== faces[et.t2[e]]) out.push(et.a[e], et.b[e]); continue; }
    triNormal(P, I, et.t1[e], n1); triNormal(P, I, et.t2[e], n2);
    if (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < cos) out.push(et.a[e], et.b[e]);
  }
  return new Uint32Array(out);
}

export function meshStats(P: Float32Array, I: Uint32Array, et?: EdgeTable): MeshStats {
  const nv = P.length / 3;
  let bbox: MeshStats['bbox'] = null;
  if (nv) {
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { const v = P[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    bbox = { min, max };
  }
  let area = 0, vol = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  vol /= 6;
  const table = et ?? edgeTable(I);
  let closed = I.length > 0;
  for (let e = 0; e < table.count && closed; e++) if (table.t2[e] < 0) closed = false;
  return { vertices: nv, triangles: I.length / 3, bbox, area, volume: closed ? Math.abs(vol) : null, closed, flipped: closed && vol < 0 };
}

/** Scales positions in place (file units → mm). */
export function scaleInPlace(P: Float32Array, s: number) {
  if (s !== 1) for (let i = 0; i < P.length; i++) P[i] *= s;
}

/** Applies a 3×4 affine transform (row-major 3×3 then translation) in place. */
export function transformInPlace(P: Float32Array, m: number[]) {
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    P[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    P[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    P[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
  }
}
