/**
 * What a clicked face is and how big: a flat face with its length, width and holes; a hole,
 * boss or rounded edge with its diameter or radius and length; or some other curved surface.
 * CAD files say which triangles make up a face. In a mesh a round wall is a ring of narrow
 * flat strips, so the cylinder is found again from the strips around the click.
 * Also where its dimensions are drawn. All in mm.
 */
import { triNormal } from './mesh.ts';
import {
  circleFrom3, cross, cylinderOf, dot, flatRegion, len, loopCircle, norm, sub, vtx,
  type Circle, type FaceRegion, type V3,
} from './measure.ts';
import { rotate, type M3 } from './orient.ts';

/** One side of a flat face's outline. */
export interface FaceEdge {
  /** its length; along the curve for a curved one */
  mm: number;
  path: V3[];
  /** the circle a curved edge follows, if it follows one */
  arc?: Circle;
  /** the face's size on that side, for a straight edge that runs along its length or width */
  along?: number;
}
export interface FlatFace {
  kind: 'flat';
  area: number;
  /** outward, the side it is seen from */
  normal: V3;
  centre: V3;
  /** the smallest rectangle around the outline: directions in the face and size along them */
  u: V3; v: V3; lu: number; lv: number;
  /** what the outline is; `round` has lu = lv = the diameter */
  outline: 'rectangle' | 'round' | 'other';
  holes: Circle[];
  /** round outlines where something stands up from the face */
  bosses: Circle[];
  /** openings that aren't round */
  openings: number;
  /** the sides of the outline, in order; none for a round one */
  edges: FaceEdge[];
}
export interface RoundFace {
  kind: 'cylinder';
  area: number;
  radius: number;
  /** the axis, from end to end of the face */
  from: V3; to: V3;
  /** degrees covered; 360 for a whole hole or boss */
  arc: number;
  /** from the axis to the middle of the arc */
  mid: V3;
  /** seen from the axis side: a hole or an inside corner */
  concave: boolean;
}
export interface CurvedFace { kind: 'curved'; area: number; min: V3; max: V3 }
export type FaceShape = FlatFace | RoundFace | CurvedFace;

/** The arrays the viewer keeps for a model. */
export interface FaceMesh { positions: Float32Array; indices: Uint32Array; neighbours: Int32Array; faces: Int32Array | null; circles: Circle[] }

const plus = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const neg = (a: V3): V3 => [-a[0], -a[1], -a[2]];
/** how far a facet of a round wall may tilt along the axis, as a sine */
const TILT = 0.005;
const COS_SMOOTH = Math.cos((20 * Math.PI) / 180); // the angle featureEdges draws a line at

/** The face under triangle `t0`, seen from `eye`, and the triangles that belong to it. */
export function measureFace(m: FaceMesh, t0: number, eye: V3): { shape: FaceShape; tris: number[] } {
  const { positions: P, indices: I, neighbours: nb, faces } = m;
  const r = flatRegion(P, I, nb, t0, 1, faces);
  if (faces) {
    if (r.planar) return { shape: flatShape(P, I, nb, r, eye), tris: r.tris };
    const cyl = fitCylinder(m, r.tris);
    if (cyl) { const tris = joinFaces(m, r.tris, cyl); return { shape: roundShape(P, I, tris, t0, cyl, eye), tris }; }
    return { shape: curvedShape(P, I, r.tris), tris: r.tris };
  }
  const round = findCylinder(m, r);
  if (round) return { shape: roundShape(P, I, round.tris, t0, round.cyl, eye), tris: round.tris };
  if (isFacet(m, r)) { const tris = smoothRegion(m, t0); return { shape: curvedShape(P, I, tris), tris }; }
  return { shape: flatShape(P, I, nb, r, eye), tris: r.tris };
}

// ---------- flat faces ----------

function flatShape(P: Float32Array, I: Uint32Array, nb: Int32Array, r: FaceRegion, eye: V3): FlatFace {
  const wound = r.normal;
  const normal = dot(sub(eye, r.point), wound) < 0 ? neg(wound) : wound;
  // any two directions in the face, to work in 2D
  const e1 = norm(cross(wound, Math.abs(wound[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), e2 = cross(wound, e1);
  const flat = (i: number): [number, number] => { const d = sub(vtx(P, i), r.point); return [dot(d, e1), dot(d, e2)]; };
  const at = (x: number, y: number): V3 => plus(plus(r.point, e1, x), e2, y);
  const loops = outlineLoops(I, nb, r.tris).map(({ ids, beyond, closed }) => {
    const pts = ids.map(flat);
    let a = 0;
    pts.forEach(([x, y], i) => { const [p, q] = pts[(i + 1) % pts.length]; a += (x * q - p * y) / 2; });
    // what is across the edge stands up from the face, or goes down into it
    const up = beyond >= 0 && corners(P, I, beyond).reduce((h, p) => h + dot(sub(p, r.point), normal), 0) > 1e-3;
    return { ids, pts, area: a, up, closed };
  }).sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const outer = loops[0];
  const holes: Circle[] = [], bosses: Circle[] = [];
  let openings = 0;
  for (const l of loops.slice(1)) {
    if (Math.abs(l.area) < 1e-9) continue;
    const c = loopCircle(P, l.ids);
    if (c) (l.up ? bosses : holes).push(c); else if (!l.up) openings++;
  }
  const base = { kind: 'flat' as const, area: r.area, normal, holes, bosses, openings };
  const ring = outer && loopCircle(P, outer.ids);
  if (ring) return { ...base, centre: ring.center, u: e1, v: e2, lu: ring.radius * 2, lv: ring.radius * 2, outline: 'round', edges: [] };
  const box = smallestRectangle(outer?.pts ?? r.tris.flatMap((t) => [0, 1, 2].map((k) => flat(I[t * 3 + k]))));
  const [c, s] = [Math.cos(box.angle), Math.sin(box.angle)];
  const full = Math.abs(outer?.area ?? 0) > box.lu * box.lv * 0.999;
  const u = plus([e1[0] * c, e1[1] * c, e1[2] * c], e2, s), v = plus([-e1[0] * s, -e1[1] * s, -e1[2] * s], e2, c);
  const edges = outer?.closed ? outlineEdges(outer.ids.map((i) => vtx(P, i)), outer.pts) : [];
  for (const e of edges) {
    if (e.path.length > 2) continue;
    const d = sub(e.path[1], e.path[0]), du = Math.abs(dot(d, u)), dv = Math.abs(dot(d, v));
    if (Math.max(du, dv) > e.mm * 0.99) e.along = du > dv ? box.lu : box.lv;
  }
  return { ...base, centre: at(box.x, box.y), lu: box.lu, lv: box.lv, outline: full ? 'rectangle' : 'other', u, v, edges };
}

/** Sharper than this, two lines meet at a corner; a curve cut into lines turns less at each. */
const BEND = (31 * Math.PI) / 180;

/**
 * The sides of a closed outline, given in 3D and in the plane. Lines that go straight on count
 * as one, and the short lines a curve was cut into are put together again.
 */
function outlineEdges(path: V3[], flat: [number, number][]): FaceEdge[] {
  type P2 = [number, number];
  const gap = (a: P2, b: P2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const turn = (a: P2, b: P2, c: P2) => {
    const x = b[0] - a[0], y = b[1] - a[1], p = c[0] - b[0], q = c[1] - b[1];
    return Math.atan2(x * q - y * p, x * p + y * q);
  };
  // start at the point furthest from the middle: it is never halfway along a straight side
  const mx = flat.reduce((s, p) => s + p[0], 0) / flat.length, my = flat.reduce((s, p) => s + p[1], 0) / flat.length;
  let first = 0;
  flat.forEach((p, i) => { if (gap(p, [mx, my]) > gap(flat[first], [mx, my]) + 1e-6) first = i; });
  const order = flat.map((_, i) => (first + i) % flat.length).filter((i, k, l) => gap(flat[i], flat[l[(k + 1) % l.length]]) > 1e-5);
  const n0 = order.length;
  if (n0 < 3) return [];
  const at = (k: number) => flat[order[k % n0]];

  // the ends of the straight lines
  let ids: number[] = [order[0]];
  for (let k = 1, from = 0; k < n0; k++) {
    const a = at(from), p = at(k), b = at(k + 1), l = gap(a, b);
    let straight = l > 0 && (Math.abs(turn(at(k - 1), p, b)) < 0.0035 || Math.min(gap(at(k - 1), p), gap(p, b)) < 0.02);
    for (let i = from + 1, step = Math.max(1, (k - from) >> 5); straight && i <= k; i += step) {
      const q = at(i);
      straight = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / l < 1e-3;
    }
    if (!straight) { ids.push(order[k]); from = k; }
  }
  const n = ids.length;
  if (n < 3) return [];
  // start where one side surely ends: at the sharpest corner, or else where a curve meets a long line
  const pick = (list: number[]) => {
    let best = 0, most = -1;
    list.forEach((_, i) => {
      const [a, b, c] = [list[(i + n - 1) % n], list[i], list[(i + 1) % n]].map((x) => flat[x]);
      const t = Math.abs(turn(a, b, c)), l = gap(a, b), m = gap(b, c), v = t > BEND ? 1e9 + t : Math.max(l, m) / Math.min(l, m);
      if (v > most) { most = v; best = i; }
    });
    return best;
  };
  const s0 = pick(ids);
  ids = [...ids.slice(s0), ...ids.slice(0, s0)];
  const pt = (k: number) => flat[ids[k % n]], line = (k: number) => gap(pt(k), pt(k + 1));
  /** line k + 1 could go on along the same curve as line k */
  const smooth = (k: number) => k + 1 < n && Math.abs(turn(pt(k), pt(k + 1), pt(k + 2))) < BEND && Math.max(line(k), line(k + 1)) < 3 * Math.min(line(k), line(k + 1));

  const out: FaceEdge[] = [];
  const points = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => path[ids[(from + i) % n]]);
  const sum = (from: number, to: number) => { let l = 0; for (let k = from; k < to; k++) l += line(k); return l; };
  for (let k = 0; k < n;) {
    let end = k + 1;
    while (smooth(end - 1)) end++;
    // lines k to end - 1 bend gently: arcs, one after another, or some other curve
    const arcs: { from: number; to: number; arc: Circle | null }[] = [];
    for (let i = k; i < end;) {
      let to = i + 1, arc: Circle | null = null;
      if (i + 3 <= end) {
        const p = points(i, end), side = Math.sign(turn(pt(i), pt(i + 1), pt(i + 2)));
        const fits = (m: number) => {
          const c = circleFrom3(p[0], p[m >> 1], p[m]);
          return c && p.slice(0, m + 1).every((q) => Math.abs(len(sub(q, c.center)) - c.radius) < 1e-3 + c.radius * 5e-4) ? c : null;
        };
        const bends = (m: number) => Math.sign(turn(pt(i + m - 2), pt(i + m - 1), pt(i + m))) === side;
        for (let m = 3; m <= end - i && bends(m); m++) { const c = fits(m); if (!c) break; arc = c; to = i + m; }
      }
      arcs.push({ from: i, to, arc });
      i = to;
    }
    if (arcs.filter((a) => !a.arc).length > 2) out.push({ mm: sum(k, end), path: points(k, end) });
    else for (const { from, to, arc } of arcs) {
      if (!arc) { out.push({ mm: line(from), path: points(from, to) }); continue; }
      let sweep = 0;
      for (let i = from; i < to; i++) sweep += 2 * Math.asin(Math.min(1, line(i) / 2 / arc.radius));
      out.push({ mm: sweep * arc.radius, path: points(from, to), arc });
    }
    k = end;
  }
  return out;
}

/**
 * The edges to give a length of their own: not those that say the same as the face's length or
 * width on that side. `shown` is the text a length gets, so that the same means the same to read.
 */
export function ownEdges(s: FaceShape, shown: (mm: number) => string): FaceEdge[] {
  return s.kind === 'flat' ? s.edges.filter((e) => e.along === undefined || shown(e.mm) !== shown(e.along)) : [];
}

/** The edges around a set of triangles, joined into closed loops of vertices, each with a triangle across it (-1: none). */
function outlineLoops(I: Uint32Array, nb: Int32Array, tris: number[]): { ids: number[]; beyond: number; closed: boolean }[] {
  const inside = new Set(tris);
  const next = new Map<number, [to: number, beyond: number][]>();
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const w = nb[t * 3 + k];
    if (inside.has(w)) continue;
    const u = I[t * 3 + k], v = I[t * 3 + ((k + 1) % 3)];
    const l = next.get(u); if (l) l.push([v, w]); else next.set(u, [[v, w]]);
  }
  const out: { ids: number[]; beyond: number; closed: boolean }[] = [];
  for (const [start, l] of next) while (l.length) {
    const loop = [start];
    let [v, beyond] = l.pop()!;
    while (v !== start) {
      loop.push(v);
      const n = next.get(v);
      if (!n?.length) break;
      [v] = n.pop()!;
    }
    if (loop.length > 2) out.push({ ids: loop, beyond, closed: v === start });
  }
  return out;
}

/**
 * The smallest rectangle around a 2D outline. One of its sides always lies along the convex
 * hull. Several can be equally small (a right triangle has two): then the one that follows
 * most of the outline.
 */
function smallestRectangle(pts: [number, number][]): { x: number; y: number; lu: number; lv: number; angle: number } {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const q of list) {
      while (h.length > 1) {
        const [a, b] = [h[h.length - 2], h[h.length - 1]];
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
        h.pop();
      }
      h.push(q);
    }
    h.pop();
    return h;
  };
  const hull = [...half(p), ...half([...p].reverse())];
  const quarter = (a: number) => { const q = Math.PI / 2; return a - Math.floor(a / q + 1e-9) * q; };
  const boxes = [0, ...hull.map((a, i) => { const b = hull[(i + 1) % hull.length]; return quarter(Math.atan2(b[1] - a[1], b[0] - a[0])); })].map((angle) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of hull) { const u = x * c + y * s, v = y * c - x * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    return { x: cu * c - cv * s, y: cu * s + cv * c, lu: u1 - u0, lv: v1 - v0, angle };
  });
  const least = Math.min(...boxes.map((b) => b.lu * b.lv));
  const follows = (angle: number) => {
    let sum = 0;
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
      if (l && Math.abs(Math.sin(2 * (Math.atan2(dy, dx) - angle))) < 0.004) sum += l;
    });
    return sum;
  };
  const tied = boxes.filter((b) => b.lu * b.lv <= least * 1.002).slice(0, 64);
  let best = tied[0], most = follows(best.angle);
  for (const b of tied.slice(1)) { const f = follows(b.angle); if (f > most * 1.001) { best = b; most = f; } }
  return best;
}

// ---------- cylinders ----------

interface Cylinder { point: V3; axis: V3; radius: number }

/** Two directions square to an axis. */
function across(axis: V3): [V3, V3] {
  const a = norm(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  return [a, cross(axis, a)];
}
const fromAxis = (c: Cylinder, p: V3): V3 => { const d = sub(p, c.point); return plus(d, c.axis, -dot(d, c.axis)); };
const corners = (P: Float32Array, I: Uint32Array, t: number): [V3, V3, V3] => [vtx(P, I[t * 3]), vtx(P, I[t * 3 + 1]), vtx(P, I[t * 3 + 2])];

/** Least-squares cylinder through points, for a known axis direction. */
function fitAround(pts: V3[], axis: V3): Cylinder | null {
  const [a, b] = across(axis), o = pts[0];
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0;
  const q = pts.map((p): [number, number] => { const d = sub(p, o); return [dot(d, a), dot(d, b)]; });
  for (const [x, y] of q) { n++; sx += x; sy += y; }
  const mx = sx / n, my = sy / n;
  for (const [x0, y0] of q) { const x = x0 - mx, y = y0 - my, z = x * x + y * y; sxx += x * x; syy += y * y; sxy += x * y; sz += z; sxz += x * z; syz += y * z; }
  const det = sxx * syy - sxy * sxy;
  if (!(det > 1e-12 * (sxx + syy) ** 2)) return null;
  const cx = (sxz * syy - syz * sxy) / (2 * det), cy = (syz * sxx - sxz * sxy) / (2 * det);
  return { axis, radius: Math.sqrt(cx * cx + cy * cy + sz / n), point: plus(plus(o, a, cx + mx), b, cy + my) };
}

const offBy = (c: Cylinder, pts: V3[]) => { let e = 0; for (const p of pts) e = Math.max(e, Math.abs(len(fromAxis(c, p)) - c.radius)); return e; };
const onIt = (c: Cylinder) => Math.max(c.radius * 0.005, 1e-3);

/** CAD files: the cylinder a whole face lies on, if it is one. */
function fitCylinder(m: FaceMesh, tris: number[]): Cylinder | null {
  const { positions: P, indices: I } = m;
  const pts = [...new Set(tris.flatMap((t) => [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]]))].map((i) => vtx(P, i));
  const ring = cylinderOf(P, I, tris, m.circles);
  let best: Cylinder | null = null, err = Infinity;
  for (const axis of [...(ring ? [ring.normal] : []), flattest(P, I, tris)]) {
    const c = fitAround(pts, axis);
    if (!c) continue;
    const e = offBy(c, pts);
    if (e < onIt(c) && e < err) { best = c; err = e; }
  }
  return best;
}

/** The direction the normals of these triangles have least of: a cylinder's axis. */
function flattest(P: Float32Array, I: Uint32Array, tris: number[]): V3 {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const t of tris) {
    const [a, b, c] = corners(P, I, t), n = cross(sub(b, a), sub(c, a)), l = len(n);
    if (l) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += (n[i] * n[j]) / l;
  }
  // Jacobi rotations
  for (let sweep = 0; sweep < 12; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(A[p][q]) < 1e-15 * (A[p][p] + A[q][q])) continue;
    const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
    const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.hypot(th, 1)), c = 1 / Math.hypot(t, 1), s = t * c;
    for (let k = 0; k < 3; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - s * y; A[k][q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - s * y; A[q][k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - s * y; V[k][q] = s * x + c * y; }
  }
  const k = [0, 1, 2].reduce((a, b) => (A[b][b] < A[a][a] ? b : a));
  return norm([V[0][k], V[1][k], V[2][k]]);
}

/** CAD files often split a hole in two halves: adds the neighbouring faces on the same cylinder. */
function joinFaces(m: FaceMesh, tris: number[], cyl: Cylinder): number[] {
  const { positions: P, indices: I, neighbours: nb, faces } = m;
  const out = [...tris], tried = new Set([faces![tris[0]]]);
  const side = Math.sign(dot(triNormal(P, I, tris[0]) as V3, fromAxis(cyl, vtx(P, I[tris[0] * 3]))));
  const ok = (t: number) => {
    const n = triNormal(P, I, t) as V3, c = corners(P, I, t);
    return Math.abs(dot(n, cyl.axis)) < 0.2 && Math.sign(dot(n, fromAxis(cyl, c[0]))) === side && offBy(cyl, c) < onIt(cyl);
  };
  for (let i = 0; i < out.length; i++) for (let k = 0; k < 3; k++) {
    const u = nb[out[i] * 3 + k];
    if (u < 0 || tried.has(faces![u])) continue;
    tried.add(faces![u]);
    const more = flatRegion(P, I, nb, u, 1, faces).tris;
    if (more.every(ok)) out.push(...more);
  }
  return out;
}

/** Flat regions next to `r` across a smooth edge (no line is drawn there), a dozen at most. */
function smoothNeighbours(m: FaceMesh, r: FaceRegion): FaceRegion[] {
  const { positions: P, indices: I, neighbours: nb } = m;
  const seen = new Set(r.tris), out: FaceRegion[] = [];
  for (const t of r.tris) for (let k = 0; k < 3 && out.length < 12; k++) {
    const u = nb[t * 3 + k];
    if (u < 0 || seen.has(u)) continue;
    if (dot(triNormal(P, I, u) as V3, r.normal) < COS_SMOOTH) continue;
    const q = flatRegion(P, I, nb, u);
    q.tris.forEach((x) => seen.add(x));
    out.push(q);
  }
  return out;
}

/** Meshes: the cylinder that a flat strip and the strips beside it make up, if they do. */
function findCylinder(m: FaceMesh, r: FaceRegion): { cyl: Cylinder; tris: number[] } | null {
  const near = smoothNeighbours(m, r);
  const pairs = near.map((q): [FaceRegion, FaceRegion] => [r, q]);
  // the strip may be cut short by another hole: its neighbours then show the circle better
  for (const q of near.slice(0, 4)) for (const w of smoothNeighbours(m, q)) if (w.tris[0] !== r.tris[0]) pairs.push([q, w]);
  let best: { cyl: Cylinder; tris: number[]; strips: number } | null = null;
  for (const [a, b] of pairs) {
    const got = cylinderFrom(m, r.tris[0], a, b);
    if (got && (!best || got.strips > best.strips)) best = got;
    if (best && best.strips > 5) break; // sure enough
  }
  return best;
}

function cylinderFrom(m: FaceMesh, t0: number, a: FaceRegion, b: FaceRegion): { cyl: Cylinder; tris: number[]; strips: number } | null {
  const { positions: P, indices: I } = m;
  const n = cross(a.normal, b.normal);
  if (len(n) < 0.004) return null;
  const axis = norm(n);
  // each strip's two long sides, seen along the axis
  const sides = (r: FaceRegion): [V3, V3] => {
    const dir = cross(axis, r.normal);
    let lo = r.point, hi = r.point, l = 0, h = 0;
    for (const t of r.tris) for (const p of corners(P, I, t)) { const d = dot(sub(p, r.point), dir); if (d < l) { l = d; lo = p; } if (d > h) { h = d; hi = p; } }
    return [lo, hi].map((p) => plus(p, axis, -dot(sub(p, a.point), axis))) as [V3, V3];
  };
  const [p, q] = sides(a), [s, t] = sides(b);
  const gap = (x: V3) => Math.min(len(sub(x, p)), len(sub(x, q)));
  const c = circleFrom3(p, q, gap(s) > gap(t) ? s : t);
  if (!c) return null;
  let cyl: Cylinder = { point: c.center, axis, radius: c.radius };
  let tris: number[] = [];
  // loosely round a guess first, then tighter as the axis and radius get better
  for (const [tol, tilt] of [[0.015, 0.02], [0.008, 0.01], [0.005, TILT]]) {
    tris = growOn(m, t0, cyl, tol, tilt);
    if (!tris.length) return null;
    // the axis again, from the two strips most square to each other; then the best circle
    const n0 = triNormal(P, I, t0) as V3;
    let ax: V3 = axis, most = 0;
    for (const x of tris) { const k = cross(n0, triNormal(P, I, x) as V3), l = len(k); if (l > most) { most = l; ax = norm(k); } }
    // corners inside a strip (where another hole cuts it) lie a little inside the circle
    const pts = tris.flatMap((x) => corners(P, I, x)).filter((x) => len(fromAxis(cyl, x)) > cyl.radius * (1 - tol / 3) - 1e-3);
    cyl = (pts.length > 2 && fitAround(pts, ax)) || cyl;
  }
  const strips = stripWidths(P, I, tris, cyl);
  // two strips and a wide face between them always lie on some circle: not a round wall
  if (strips.length < 3 || strips[0] > strips[1] * 3) return null;
  return isBand(m, tris, cyl) ? null : { cyl, tris, strips: strips.length };
}

/** Connected triangles on a cylinder, all facing towards the axis or all away from it. */
function growOn(m: FaceMesh, t0: number, c: Cylinder, tol: number, tilt: number): number[] {
  const { positions: P, indices: I, neighbours: nb } = m;
  const hi = c.radius * (1 + tol) + 1e-3, lo = c.radius * (0.982 - tol) - 1e-3;
  let side = 0;
  const ok = (t: number) => {
    const n = triNormal(P, I, t) as V3;
    if (Math.abs(dot(n, c.axis)) > tilt) return false;
    let mid: V3 = [0, 0, 0];
    for (const p of corners(P, I, t)) { const d = fromAxis(c, p), l = len(d); if (l > hi || l < lo) return false; mid = plus(mid, d); }
    const f = dot(n, norm(mid));
    if (Math.abs(f) < 0.978) return false;
    side ||= Math.sign(f);
    return Math.sign(f) === side;
  };
  if (!ok(t0)) return [];
  const seen = new Set([t0]), out = [t0];
  for (let i = 0; i < out.length; i++) for (let k = 0; k < 3; k++) {
    const u = nb[out[i] * 3 + k];
    if (u < 0 || seen.has(u)) continue;
    seen.add(u);
    if (ok(u)) out.push(u);
  }
  return out;
}

/** Width of each flat strip of a faceted cylinder, widest first. */
function stripWidths(P: Float32Array, I: Uint32Array, tris: number[], c: Cylinder): number[] {
  // angles from the first strip, so that it isn't itself cut in two at ±180°
  const a = triNormal(P, I, tris[0]) as V3, b = cross(c.axis, a);
  const list = tris.map((t) => { const n = triNormal(P, I, t) as V3; return { t, n, at: Math.atan2(dot(n, b), dot(n, a)) }; }).sort((x, y) => x.at - y.at);
  const out: number[] = [];
  let i = 0;
  while (i < list.length) {
    const { n, at } = list[i], dir = cross(c.axis, n);
    let lo = Infinity, hi = -Infinity;
    for (; i < list.length && list[i].at - at < 0.005; i++) for (const p of corners(P, I, list[i].t)) { const d = dot(p, dir); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    out.push(hi - lo);
  }
  return out.sort((x, y) => y - x);
}

/** One band of a ball or other double-curved surface: smooth on beyond its ends, and no longer than the bands there or barely tilted from them. */
function isBand(m: FaceMesh, tris: number[], c: Cylinder): boolean {
  const { positions: P, indices: I, neighbours: nb } = m;
  const inside = new Set(tris), beyond: number[] = [], tilts: number[] = [];
  let all = 0, smooth = 0, lo = Infinity, hi = -Infinity;
  const along = (t: number) => corners(P, I, t).map((p) => dot(p, c.axis));
  for (const t of tris) {
    for (const z of along(t)) { lo = Math.min(lo, z); hi = Math.max(hi, z); }
    const n = triNormal(P, I, t) as V3;
    for (let k = 0; k < 3; k++) {
      const u = nb[t * 3 + k];
      if (inside.has(u)) continue;
      const l = len(sub(vtx(P, I[t * 3 + k]), vtx(P, I[t * 3 + ((k + 1) % 3)])));
      all += l;
      if (u < 0) continue;
      const w = triNormal(P, I, u) as V3;
      if (dot(n, w) < COS_SMOOTH || Math.abs(dot(w, c.axis)) < TILT) continue;
      smooth += l;
      const z = along(u);
      beyond.push(Math.max(...z) - Math.min(...z));
      tilts.push(Math.abs(dot(w, c.axis)));
    }
  }
  return smooth > all * 0.4 && (hi - lo <= 3 * median(beyond) || median(tilts) < 3 * TILT);
}

const median = (l: number[]) => [...l].sort((a, b) => a - b)[l.length >> 1] ?? 0;

function roundShape(P: Float32Array, I: Uint32Array, tris: number[], t0: number, c: Cylinder, eye: V3): RoundFace {
  const [a, b] = across(c.axis);
  let area = 0, lo = Infinity, hi = -Infinity;
  const turns: number[] = [];
  for (const t of tris) {
    const [p, q, r] = corners(P, I, t);
    area += len(cross(sub(q, p), sub(r, p))) / 2;
    for (const x of [p, q, r]) {
      const d = sub(x, c.point), z = dot(d, c.axis);
      lo = Math.min(lo, z); hi = Math.max(hi, z);
      turns.push(Math.atan2(dot(d, b), dot(d, a)));
    }
  }
  // the widest gap between corners is what the face leaves open
  turns.sort((x, y) => x - y);
  let open = turns[0] + 2 * Math.PI - turns[turns.length - 1], from = turns[0];
  for (let i = 1; i < turns.length; i++) if (turns[i] - turns[i - 1] > open) { open = turns[i] - turns[i - 1]; from = turns[i]; }
  const whole = open < (25 * Math.PI) / 180;
  const arc = whole ? 2 * Math.PI : 2 * Math.PI - open;
  const m = from + (whole ? 0 : arc / 2);
  // which side is seen decides hole or boss: files can have their faces inside out
  const [p] = corners(P, I, t0), n = triNormal(P, I, t0) as V3;
  const seen = dot(sub(eye, p), n) < 0 ? neg(n) : n;
  return {
    kind: 'cylinder', area, radius: c.radius, arc: (arc * 180) / Math.PI,
    from: plus(c.point, c.axis, lo), to: plus(c.point, c.axis, hi),
    mid: plus([a[0] * Math.cos(m), a[1] * Math.cos(m), a[2] * Math.cos(m)], b, Math.sin(m)),
    concave: dot(seen, fromAxis(c, p)) < 0,
  };
}

// ---------- other curved surfaces ----------

/** A mesh facet of a curved surface rather than a face: smooth on most sides, and about as big as the facets there. */
function isFacet(m: FaceMesh, r: FaceRegion): boolean {
  const { positions: P, indices: I, neighbours: nb } = m;
  const inside = new Set(r.tris);
  let all = 0, smooth = 0;
  for (const t of r.tris) for (let k = 0; k < 3; k++) {
    const u = nb[t * 3 + k];
    if (inside.has(u)) continue;
    const l = len(sub(vtx(P, I[t * 3 + k]), vtx(P, I[t * 3 + ((k + 1) % 3)])));
    all += l;
    if (u >= 0 && dot(triNormal(P, I, u) as V3, r.normal) > COS_SMOOTH) smooth += l;
  }
  return smooth > all / 2 && r.area <= 4 * median(smoothNeighbours(m, r).map((q) => q.area));
}

/** Everything up to the nearest sharp edges, the ones drawn as lines. */
function smoothRegion(m: FaceMesh, t0: number): number[] {
  const { positions: P, indices: I, neighbours: nb } = m;
  const seen = new Uint8Array(I.length / 3), out = [t0], n = [0, 0, 0], w = [0, 0, 0];
  seen[t0] = 1;
  for (let i = 0; i < out.length; i++) {
    triNormal(P, I, out[i], n);
    for (let k = 0; k < 3; k++) {
      const u = nb[out[i] * 3 + k];
      if (u < 0 || seen[u]) continue;
      triNormal(P, I, u, w);
      if (n[0] * w[0] + n[1] * w[1] + n[2] * w[2] < COS_SMOOTH) continue;
      seen[u] = 1; out.push(u);
    }
  }
  return out;
}

export function curvedShape(P: Float32Array, I: Uint32Array, tris: number[]): CurvedFace {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  let area = 0;
  for (const t of tris) {
    const [a, b, c] = corners(P, I, t);
    area += len(cross(sub(b, a), sub(c, a))) / 2;
    for (const p of [a, b, c]) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  }
  return { kind: 'curved', area, min, max };
}

// ---------- moving, naming and drawing ----------

/** The same face after the model was turned by `m` and scaled by `f`. A curved face's box follows the axes, so that one is measured again. */
export function moveFace<S extends FlatFace | RoundFace>(s: S, m: M3, f = 1): S {
  const p = (a: V3): V3 => { const r = rotate(m, a); return [r[0] * f, r[1] * f, r[2] * f]; };
  const area = s.area * f * f;
  if (s.kind === 'flat') return { ...s, area, normal: rotate(m, s.normal), centre: p(s.centre), u: rotate(m, s.u), v: rotate(m, s.v), lu: s.lu * f, lv: s.lv * f, holes: s.holes.map((c) => moveCircle(c, m, f)), bosses: s.bosses.map((c) => moveCircle(c, m, f)), edges: s.edges.map((e) => ({ mm: e.mm * f, path: e.path.map(p), ...(e.arc && { arc: moveCircle(e.arc, m, f) }), ...(e.along !== undefined && { along: e.along * f }) })) };
  return { ...s, area, radius: s.radius * f, from: p(s.from), to: p(s.to), mid: rotate(m, s.mid) };
}

export function moveCircle(c: Circle, m: M3, f = 1): Circle {
  const o = rotate(m, c.center);
  return { ...c, center: [o[0] * f, o[1] * f, o[2] * f], normal: rotate(m, c.normal), radius: c.radius * f };
}

export type SizeId = 'length' | 'width' | 'height' | 'diameter' | 'radius' | 'hole' | 'boss' | 'x' | 'y' | 'z';
export interface FaceSize { id: SizeId; label: string; mm: number; /** how many holes or bosses of this diameter */ count?: number }

/** An upright face has a height; one lying flat, or leaning, a length and a width. */
function flatNames(s: FlatFace): [SizeId, SizeId] {
  if (Math.abs(s.u[2]) > 0.999) return ['height', 'width'];
  if (Math.abs(s.v[2]) > 0.999) return ['width', 'height'];
  return s.lu >= s.lv ? ['length', 'width'] : ['width', 'length'];
}

/** Holes (or bosses) of one diameter together, biggest first. */
function byDiameter(holes: Circle[]): Circle[][] {
  const out: Circle[][] = [];
  for (const h of [...holes].sort((a, b) => b.radius - a.radius)) {
    const g = out[out.length - 1];
    if (g && g[0].radius - h.radius < Math.max(0.005, h.radius * 0.002)) g.push(h); else out.push([h]);
  }
  return out;
}

const ringGroups = (s: FlatFace) => [...byDiameter(s.bosses).map((ring) => ({ id: 'boss' as const, ring })), ...byDiameter(s.holes).map((ring) => ({ id: 'hole' as const, ring }))];

const LABELS: Record<SizeId, string> = { length: 'Length', width: 'Width', height: 'Height', diameter: 'Diameter', radius: 'Radius', hole: 'Hole', boss: 'Boss', x: 'Size X', y: 'Size Y', z: 'Size Z' };

/** The sizes to list for a face, the main ones first. */
export function faceSizes(s: FaceShape): FaceSize[] {
  const row = (id: SizeId, mm: number): FaceSize => ({ id, label: LABELS[id], mm });
  if (s.kind === 'curved') return (['x', 'y', 'z'] as const).map((id, k) => row(id, s.max[k] - s.min[k]));
  if (s.kind === 'cylinder') {
    const l = row('length', len(sub(s.to, s.from)));
    // a rounded edge is known by its radius, a hole or boss by its diameter
    return s.arc < 179 ? [row('radius', s.radius), l] : [row('diameter', s.radius * 2), { ...l, label: s.concave ? 'Depth' : 'Length' }];
  }
  const [nu, nv] = flatNames(s);
  const order: SizeId[] = ['length', 'width', 'height'];
  const main = s.outline === 'round' ? [row('diameter', s.lu)] : [row(nu, s.lu), row(nv, s.lv)].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return [...main, ...ringGroups(s).map(({ id, ring }) => ({ ...row(id, ring[0].radius * 2), label: ring.length < 2 ? LABELS[id] : id === 'hole' ? 'Holes' : 'Bosses', count: ring.length }))];
}

export function faceTitle(s: FaceShape): { title: string; note: string } {
  if (s.kind === 'curved') return { title: 'Curved face', note: 'box around it' };
  if (s.kind === 'cylinder') {
    if (s.arc < 179) return { title: s.concave ? 'Inside corner' : 'Rounded edge', note: `${Math.round(s.arc)}° arc` };
    return { title: s.concave ? 'Round hole' : 'Round face', note: s.arc < 359 ? `${Math.round(s.arc)}° of a circle` : s.concave ? 'inside' : 'outside' };
  }
  return { title: 'Flat face', note: { rectangle: 'rectangle', round: 'round', other: 'overall size' }[s.outline] };
}

/** A dimension on the model: the line a–b, and the points on the face its extension lines start from. */
export interface FaceDim { size: FaceSize; a: V3; b: V3; ea: V3; eb: V3 }

export const faceCentre = (s: FaceShape): V3 =>
  s.kind === 'flat' ? s.centre : s.kind === 'cylinder' ? plus(s.from, sub(s.to, s.from), 0.5) : plus(s.min, sub(s.max, s.min), 0.5);

/** Points that enclose the face, to keep other things clear of it. */
export function faceCorners(s: FaceShape): V3[] {
  if (s.kind === 'flat') return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => plus(plus(s.centre, s.u, (a * s.lu) / 2), s.v, (b * s.lv) / 2));
  if (s.kind === 'curved') return [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? s.max[0] : s.min[0], k & 2 ? s.max[1] : s.min[1], k & 4 ? s.max[2] : s.min[2]]);
  const w = cross(norm(sub(s.to, s.from)), s.mid);
  const out: [V3, number][] = s.arc < 179 ? [[s.mid, 1]] : [[s.mid, 1], [s.mid, -1], [w, 1], [w, -1]];
  return [s.from, s.to].flatMap((e) => out.map(([d, k]) => plus(e, d, k * s.radius)));
}

/**
 * Where a face's dimensions go for a camera at `eye`. Lines stand `gap` mm clear of the face;
 * of the sides one could go on, the one where `score` is highest.
 */
export function faceDims(s: FaceShape, eye: V3, gap: number, score: (p: V3) => number): FaceDim[] {
  const sizes = faceSizes(s);
  const best = (list: [V3, V3, V3][], size: FaceSize): FaceDim => {
    const at = list.map(([ea, eb, out]): FaceDim => ({ size, ea, eb, a: plus(ea, out, gap), b: plus(eb, out, gap) }));
    return at.reduce((x, y) => (score(plus(y.a, sub(y.b, y.a), 0.5)) > score(plus(x.a, sub(x.b, x.a), 0.5)) ? y : x));
  };
  /** a diameter drawn as wide as it looks from here */
  const throughCentre = (c: V3, n: V3, r: number, size: FaceSize): FaceDim => {
    const d = cross(n, sub(eye, c)), dir = len(d) > 1e-6 * len(sub(eye, c)) ? norm(d) : across(n)[0];
    const a = plus(c, dir, -r), b = plus(c, dir, r);
    return { size, a, b, ea: a, eb: b };
  };
  if (s.kind === 'curved') return [];
  if (s.kind === 'cylinder') {
    const [main, l] = sizes, axis = norm(sub(s.to, s.from));
    const end = len(sub(eye, s.from)) < len(sub(eye, s.to)) ? s.from : s.to;
    if (main.id === 'radius') {
      const rim = plus(end, s.mid, s.radius), out = s.concave ? neg(s.mid) : s.mid;
      const [ea, eb] = [plus(s.from, s.mid, s.radius), plus(s.to, s.mid, s.radius)];
      return [{ size: main, a: end, b: rim, ea: end, eb: rim }, { size: l, ea, eb, a: plus(ea, out, gap), b: plus(eb, out, gap) }];
    }
    const across0 = throughCentre(end, axis, s.radius, main);
    const dir = norm(sub(across0.b, across0.a));
    return [across0, best([dir, neg(dir)].map((d) => [plus(s.from, d, s.radius), plus(s.to, d, s.radius), d]), l)];
  }
  const out: FaceDim[] = [];
  if (s.outline === 'round') out.push(throughCentre(s.centre, s.normal, s.lu / 2, sizes[0]));
  else {
    const [nu, nv] = flatNames(s);
    const side = (along: V3, l: number, off: V3, w: number): [V3, V3, V3][] => [off, neg(off)].map((o) => {
      const m = plus(s.centre, o, w / 2);
      return [plus(m, along, -l / 2), plus(m, along, l / 2), o];
    });
    out.push(best(side(s.u, s.lu, s.v, s.lv), sizes.find((x) => x.id === nu)!), best(side(s.v, s.lv, s.u, s.lu), sizes.find((x) => x.id === nv)!));
    out.sort((a, b) => sizes.indexOf(a.size) - sizes.indexOf(b.size));
  }
  const rings = sizes.filter((x) => x.id === 'hole' || x.id === 'boss');
  ringGroups(s).slice(0, 3).forEach(({ ring }, i) => {
    const near = ring.reduce((x, y) => (len(sub(eye, y.center)) < len(sub(eye, x.center)) ? y : x));
    out.push(throughCentre(near.center, near.normal, near.radius, rings[i]));
  });
  return out;
}
