/**
 * Measuring on triangle meshes: the facts the viewer snaps to (sharp edges, round edges
 * found as circles, flat faces found as regions of coplanar triangles) and the maths of each
 * measurement. All in mm.
 */
import { edgeTable, featureEdges, triNormal, type EdgeTable } from './mesh.ts';

export type V3 = [number, number, number];

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const vtx = (P: Float32Array, i: number): V3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];

export interface Circle { center: V3; normal: V3; radius: number; /** a vertex on the ring, when found on a mesh */ v?: number }

/** Circle through three points; null when they are (nearly) in a line. */
export function circleFrom3(a: V3, b: V3, c: V3): Circle | null {
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac);
  const n2 = dot(n, n);
  if (n2 < 1e-12 * Math.max(dot(ab, ab), dot(ac, ac)) ** 2 || n2 === 0) return null;
  // centre = a + ((|ac|² (n × ab)) + (|ab|² (ac × n))) / (2 |n|²)
  const t1 = cross(n, ab), t2 = cross(ac, n);
  const s1 = dot(ac, ac), s2 = dot(ab, ab);
  const off: V3 = [(t1[0] * s1 + t2[0] * s2) / (2 * n2), (t1[1] * s1 + t2[1] * s2) / (2 * n2), (t1[2] * s1 + t2[2] * s2) / (2 * n2)];
  return { center: [a[0] + off[0], a[1] + off[1], a[2] + off[2]], normal: norm(n), radius: len(off) };
}

/** The circle a closed loop of 8 or more vertices lies on, if they all do. */
export function loopCircle(P: Float32Array, loop: number[]): Circle | null {
  const n = loop.length;
  if (n < 8) return null;
  const c = circleFrom3(vtx(P, loop[0]), vtx(P, loop[Math.floor(n / 3)]), vtx(P, loop[Math.floor((2 * n) / 3)]));
  if (!c) return null;
  const tol = Math.max(c.radius * 0.005, 1e-4);
  for (const i of loop) {
    const d = sub(vtx(P, i), c.center);
    if (Math.abs(len(d) - c.radius) > tol || Math.abs(dot(d, c.normal)) > tol) return null;
  }
  return { ...c, v: loop[0] };
}

/**
 * Closed loops of sharp edges that are circles (hole and boss edges). Walks chains through
 * vertices with exactly two sharp edges; a loop of 8+ points that all sit on one circle counts.
 */
export function findCircles(P: Float32Array, edges: Uint32Array): Circle[] {
  const nE = edges.length / 2;
  const deg = new Map<number, number[]>();
  for (let e = 0; e < nE; e++) for (const k of [0, 1]) {
    const v = edges[e * 2 + k];
    const l = deg.get(v); if (l) l.push(e); else deg.set(v, [e]);
  }
  const used = new Uint8Array(nE);
  const out: Circle[] = [];
  for (let e0 = 0; e0 < nE; e0++) {
    if (used[e0]) continue;
    const start = edges[e0 * 2];
    if (deg.get(start)!.length !== 2 || deg.get(edges[e0 * 2 + 1])!.length !== 2) continue;
    const loop: number[] = [start];
    let e = e0, v = edges[e0 * 2 + 1], ok = false;
    used[e] = 1;
    for (let guard = 0; guard < 4096; guard++) {
      if (v === start) { ok = true; break; }
      const l = deg.get(v)!;
      if (l.length !== 2) break;
      loop.push(v);
      e = l[0] === e ? l[1] : l[0];
      if (used[e]) break;
      used[e] = 1;
      v = edges[e * 2] === v ? edges[e * 2 + 1] : edges[e * 2];
    }
    if (!ok) continue;
    const c = loopCircle(P, loop);
    if (c) out.push(c);
  }
  return out;
}

/** For each triangle edge (t*3 + k, edge k from corner k to k+1), the triangle across it, or -1. */
export function triNeighbours(I: Uint32Array, et: EdgeTable): Int32Array {
  const nb = new Int32Array(I.length).fill(-1);
  const key = new Map<number, number>();
  for (let e = 0; e < et.count; e++) if (et.t2[e] >= 0) key.set(et.a[e] * 4294967296 + et.b[e], e);
  for (let t = 0; t < I.length / 3; t++) for (let k = 0; k < 3; k++) {
    let u = I[t * 3 + k], v = I[t * 3 + ((k + 1) % 3)];
    if (u > v) { const s = u; u = v; v = s; }
    const e = key.get(u * 4294967296 + v);
    if (e !== undefined) nb[t * 3 + k] = et.t1[e] === t ? et.t2[e] : et.t1[e];
  }
  return nb;
}

/** Everything the viewer needs for snapping, worked out once per file (in the worker). */
export interface MeasureData { edges: Uint32Array; circles: Float64Array; neighbours: Int32Array }

export function measureData(P: Float32Array, I: Uint32Array, faces?: Int32Array | null): MeasureData {
  const et = edgeTable(I);
  const edges = featureEdges(P, I, et, 20, faces);
  const circles = findCircles(P, edges);
  const flat = new Float64Array(circles.length * 8);
  circles.forEach((c, i) => flat.set([...c.center, ...c.normal, c.radius, c.v ?? -1], i * 8));
  return { edges, circles: flat, neighbours: triNeighbours(I, et) };
}

export function unpackCircles(f: Float64Array): Circle[] {
  const out: Circle[] = [];
  for (let i = 0; i < f.length; i += 8) out.push({ center: [f[i], f[i + 1], f[i + 2]], normal: [f[i + 3], f[i + 4], f[i + 5]], radius: f[i + 6], ...(f[i + 7] >= 0 ? { v: f[i + 7] } : {}) });
  return out;
}

export interface FaceRegion { tris: number[]; area: number; normal: V3; point: V3; planar: boolean }

/**
 * The face a triangle belongs to. Meshes: connected triangles in the same plane. CAD files
 * (`faces` given): the whole B-rep face, flat or curved; `planar` says which.
 */
export function flatRegion(P: Float32Array, I: Uint32Array, nb: Int32Array, t0: number, angleDeg = 1, faces?: Int32Array | null): FaceRegion {
  const n0 = triNormal(P, I, t0) as V3;
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const p0 = vtx(P, I[t0 * 3]);
  const seen = new Set<number>([t0]);
  const stack = [t0];
  const tris: number[] = [];
  let area = 0;
  const n = [0, 0, 0];
  const planeTol = 1e-4 + 1e-6 * len(p0);
  let planar = true;
  const f0 = faces ? faces[t0] : -1;
  while (stack.length) {
    const t = stack.pop()!;
    tris.push(t);
    const a = vtx(P, I[t * 3]), b = vtx(P, I[t * 3 + 1]), c = vtx(P, I[t * 3 + 2]);
    area += len(cross(sub(b, a), sub(c, a))) / 2;
    for (let k = 0; k < 3; k++) {
      const u = nb[t * 3 + k];
      if (u < 0 || seen.has(u)) continue;
      seen.add(u);
      triNormal(P, I, u, n);
      if (faces) {
        if (faces[u] !== f0) continue;
        if (n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2] < cos) planar = false;
        stack.push(u);
        continue;
      }
      if (n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2] < cos) continue;
      if (Math.abs(dot(sub(vtx(P, I[u * 3]), p0), n0)) > Math.max(planeTol, 1e-3)) continue;
      stack.push(u);
    }
  }
  return { tris, area, normal: n0, point: p0, planar };
}

/** A round edge whose cylinder a curved face lies on (a hole wall or a boss), if any. */
export function cylinderOf(P: Float32Array, I: Uint32Array, tris: number[], circles: Circle[], near?: V3): Circle | null {
  const pts: V3[] = [];
  const step = Math.max(1, Math.floor(tris.length / 12));
  for (let i = 0; i < tris.length && pts.length < 12; i += step) pts.push(vtx(P, I[tris[i] * 3]));
  let best: Circle | null = null;
  for (const c of circles) {
    const tol = Math.max(c.radius * 0.01, 1e-3);
    const ok = pts.every((p) => {
      const d = sub(p, c.center);
      const ax = dot(d, c.normal);
      const radial = Math.sqrt(Math.max(0, dot(d, d) - ax * ax));
      return Math.abs(radial - c.radius) < tol;
    });
    // of the round edges at the ends of the face, the one nearest the click
    if (ok && (!best || (near ? Math.abs(dot(sub(near, c.center), c.normal)) < Math.abs(dot(sub(near, best.center), best.normal)) : c.radius < best.radius))) best = c;
  }
  return best;
}

// ---------- the measurements ----------

export function distance(a: V3, b: V3) {
  const d = sub(b, a);
  return { length: len(d), dx: Math.abs(d[0]), dy: Math.abs(d[1]), dz: Math.abs(d[2]) };
}

/** Gap between two parallel faces (wall thickness); null if they aren't parallel. */
export function faceGap(p1: V3, n1: V3, p2: V3, n2: V3, maxDeg = 1): number | null {
  if (Math.abs(dot(norm(n1), norm(n2))) < Math.cos((maxDeg * Math.PI) / 180)) return null;
  return Math.abs(dot(sub(p2, p1), norm(n1)));
}

/** Angle between two flat faces' normals, 0..180°, and between the faces themselves. */
export function faceAngle(n1: V3, n2: V3): { normals: number; faces: number } {
  const c = Math.max(-1, Math.min(1, dot(norm(n1), norm(n2))));
  const a = (Math.acos(c) * 180) / Math.PI;
  return { normals: a, faces: 180 - a };
}

/** Angle at b in the corner a–b–c, degrees. */
export function cornerAngle(a: V3, b: V3, c: V3): number {
  const u = norm(sub(a, b)), v = norm(sub(c, b));
  return (Math.acos(Math.max(-1, Math.min(1, dot(u, v)))) * 180) / Math.PI;
}

/** Nearest point to p on segment a–b, and where along it (0..1). */
export function closestOnSegment(p: V3, a: V3, b: V3): { point: V3; t: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return { point: [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t], t };
}
