/**
 * The cap's parts, for changing sizes on the 3D model: which part a triangle of the mesh
 * belongs to (finger, bump, rigid corner, slot, weld-seam gap, head, bed-edge chamfer), the
 * sizes each part offers (DIM_EDITS ids, so the drawing and the model change the same values)
 * and where its main size is drawn on the model.
 * The cap is made from a handful of sizes, so a point is classified from the sizes alone:
 * no labels need to travel with the mesh. Pure: used by the web app and testable in Node.
 */
import { DIM_EDITS } from './drawing.ts';
import type { CapSize, FingerLayout } from './sizing.ts';

export type PartKind = 'finger' | 'bump' | 'corner' | 'slot' | 'gap' | 'head' | 'chamfer';
type V3 = [number, number, number];

/** One part the pointer can be on. `key` tells instances apart (one finger of eight). */
export interface PartRef {
  kind: PartKind;
  key: string;
  /** The wall it is on, as the angle geometry.ts rotates the +Y wall by: 0 = +Y, 90 = -X, 180 = -Y, 270 = +X. */
  wall?: number;
  /** Along the wall, -1 or +1: which half of it. */
  side?: number;
  /** Corner quadrant signs. */
  corner?: [number, number];
}

export interface PartField {
  /** DIM_EDITS id */
  id: string;
  label: string;
  value: number;
}

export interface PartInfo {
  title: string;
  note: string;
  fields: PartField[];
  /** fields[main] is the one drawn on the model */
  main: number;
  /** The main size's dimension: from a to b, with extension lines from the part (ea → a, eb → b). */
  dim: { a: V3; b: V3; ea: V3; eb: V3; label: string };
}

const EPS = 0.02;

/** A point in the frame of its wall: u along the wall, w out from the cap centre. */
function wallFrame(p: CapSize, x: number, y: number) {
  // which wall is nearer, measured from the plug's flat faces
  const facesY = Math.abs(y) - p.plug_y / 2 >= Math.abs(x) - p.plug_x / 2;
  if (facesY) return { wall: y >= 0 ? 0 : 180, u: y >= 0 ? x : -x, w: Math.abs(y), P2: p.plug_y / 2, f: p.fingers_x };
  return { wall: x >= 0 ? 270 : 90, u: x >= 0 ? -y : y, w: Math.abs(x), P2: p.plug_x / 2, f: p.fingers_y };
}

/** Back from the wall frame to cap coordinates. */
function fromWall(wall: number, u: number, w: number, z: number): V3 {
  switch (wall) {
    case 0: return [u, w, z];
    case 180: return [-u, -w, z];
    case 90: return [-w, u, z];
    default: return [w, -u, z];
  }
}

function heights(p: CapSize) {
  const zTop = p.head_t + p.plug_len;
  const zLandTop = zTop - p.bump_lead;
  const zLandBot = zLandTop - p.bump_land;
  return { zTop, zLandTop, zLandBot, zBot: zLandBot - p.bump_prot };
}

/**
 * The part a surface point is on. `n` is the face normal. With `pointer`, the floor of a slot
 * or of the gap counts as that slot or gap: a pointer over a narrow slot mostly lands on its
 * floor. (Triangles of the floor are the head's: they run on under the plug.)
 */
export function partAt(p: CapSize, [x, y, z]: V3, n: V3, pointer = false): PartRef {
  const { zTop, zBot } = heights(p);
  const head = (): PartRef => ({ kind: 'head', key: 'head' });
  if (pointer && Math.abs(z - p.head_t) < EPS && n[2] > 0.9) {
    const { wall, u, w, P2, f } = wallFrame(p, x, y);
    const au = Math.abs(u);
    if (w > P2 - p.plug_wall && w < P2 + p.bump_prot) {
      if (f.n === 2 && au < f.gap / 2) return { kind: 'gap', key: `gap${wall}`, wall };
      if (au > f.edge && au < f.edge + p.slot_w) return { kind: 'slot', key: `slot${wall}${u >= 0 ? 1 : -1}`, wall, side: u >= 0 ? 1 : -1 };
    }
  }
  if (z < p.head_chamfer + EPS && n[2] < -0.05 && n[2] > -0.99) return { kind: 'chamfer', key: 'chamfer' };
  // The head's top is one flat face with the slot floors in it, triangulated as a whole:
  // all of it is the head.
  if (z < p.head_t + EPS && (z < p.head_t - EPS || n[2] > 0.9)) return head();
  const corner = (): PartRef => {
    const c: [number, number] = [x >= 0 ? 1 : -1, y >= 0 ? 1 : -1];
    return { kind: 'corner', key: `corner${c.join('')}`, corner: c };
  };
  // round part of a corner: by the distance from the arc's centre
  const r = p.plug_corner_r, ox = Math.abs(x) - (p.plug_x / 2 - r), oy = Math.abs(y) - (p.plug_y / 2 - r);
  if (ox > 0 && oy > 0) {
    const d = Math.hypot(ox, oy);
    return d >= r - p.plug_wall - EPS && d <= r + EPS ? corner() : head();
  }
  const { wall, u, w, P2, f } = wallFrame(p, x, y);
  if (w < P2 - p.plug_wall - EPS || w > P2 + p.bump_prot + EPS) return head();
  const au = Math.abs(u), side = u >= 0 ? 1 : -1;
  // the sides of slots and of the gap face along the wall
  const along = Math.abs(wall % 180 ? n[1] : n[0]) > 0.9;
  const at = (a: number) => along && Math.abs(au - a) < EPS;
  if (f.n === 2 && at(f.gap / 2)) return { kind: 'gap', key: `gap${wall}`, wall };
  if (at(f.edge) || at(f.edge + p.slot_w)) return { kind: 'slot', key: `slot${wall}${side}`, wall, side };
  if (au > f.edge + p.slot_w - EPS) return corner();
  const fside = f.n === 2 ? side : 0;
  if (w > P2 + EPS && z > zBot - EPS && z < zTop - EPS) return { kind: 'bump', key: `bump${wall}${fside}`, wall, side: fside };
  return { kind: 'finger', key: `finger${wall}${fside}`, wall, side: fside };
}

/** Part of every triangle: `ids[t]` indexes `parts`. Indexed or not, like TriMesh. */
export function classifyTriangles(p: CapSize, positions: Float32Array, indices?: Uint32Array): { ids: Uint16Array; parts: PartRef[] } {
  const nt = (indices ? indices.length : positions.length / 3) / 3;
  const ids = new Uint16Array(nt);
  const parts: PartRef[] = [];
  const byKey = new Map<string, number>();
  const v = (i: number): V3 => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let t = 0; t < nt; t++) {
    const a = v(indices ? indices[t * 3] : t * 3), b = v(indices ? indices[t * 3 + 1] : t * 3 + 1), c = v(indices ? indices[t * 3 + 2] : t * 3 + 2);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    const part = partAt(p, [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3], [nx / len, ny / len, nz / len]);
    let id = byKey.get(part.key);
    if (id === undefined) { id = parts.length; parts.push(part); byKey.set(part.key, id); }
    ids[t] = id;
  }
  return { ids, parts };
}

const OFF = 4; // mm: dimension lines stand this far off the part

/** What the card shows for a part, and the dimension drawn on the model. */
export function partInfo(p: CapSize, part: PartRef, hit?: V3): PartInfo {
  const square = Math.abs(p.tube_x - p.tube_y) < 1e-9;
  const val = (id: string) => DIM_EDITS[id].value(p);
  const F = (id: string, label: string, value = val(id)): PartField => ({ id, label, value });
  const { zTop, zLandTop, zLandBot } = heights(p);
  const wall = part.wall ?? 0;
  const facesY = wall % 180 === 0;
  const f: FingerLayout = facesY ? p.fingers_x : p.fingers_y;
  const P2 = facesY ? p.plug_y / 2 : p.plug_x / 2;
  const count = 2 * p.fingers_x.n + 2 * p.fingers_y.n;
  const fmtv = (v: number) => String(Number(v.toFixed(2)));
  // centre of this finger along its wall
  const fu = f.n === 2 ? (part.side ?? 1) * (f.gap / 2 + f.fw / 2) : 0;
  const W = (u: number, w: number, z: number) => fromWall(wall, u, w, z);

  switch (part.kind) {
    case 'finger': {
      const w = P2 + p.bump_prot + OFF;
      return {
        title: 'Finger', note: `all ${count} change together`, main: 0,
        fields: [F('plug_len', 'Length'), F('finger_w', 'Width', f.fw), F('plug_wall', 'Thickness')],
        dim: { a: W(fu, w, p.head_t), b: W(fu, w, zTop), ea: W(fu, P2, p.head_t), eb: W(fu, P2, zTop), label: fmtv(p.plug_len) },
      };
    }
    case 'bump': {
      const z = zLandTop + OFF, u = fu;
      const span = facesY ? 'bump_span_y' : 'bump_span_x';
      return {
        title: 'Bump', note: `all ${count} change together`, main: 0,
        fields: [F('bump_prot', 'Height'), F(span, 'Across bumps'), F('bump_lead', 'Lead-in'), F('bump_land', 'Land')],
        dim: { a: W(u, P2, z), b: W(u, P2 + p.bump_prot, z), ea: W(u, P2, zLandTop), eb: W(u, P2 + p.bump_prot, (zLandTop + zLandBot) / 2), label: fmtv(p.bump_prot) },
      };
    }
    case 'slot': {
      const s = part.side ?? 1, z = zTop + OFF;
      return {
        title: 'Slot', note: `all ${4 * f.n} slots`, main: 0,
        fields: [F('slot_w', 'Width')],
        dim: { a: W(s * f.edge, P2, z), b: W(s * (f.edge + p.slot_w), P2, z), ea: W(s * f.edge, P2, zTop), eb: W(s * (f.edge + p.slot_w), P2, zTop), label: fmtv(p.slot_w) },
      };
    }
    case 'gap': {
      const z = zTop + OFF, g = f.gap / 2;
      return {
        title: 'Weld-seam gap', note: 'room for the weld seam', main: 0,
        fields: [F('center_gap', 'Width', f.gap)],
        dim: { a: W(-g, P2, z), b: W(g, P2, z), ea: W(-g, P2, zTop), eb: W(g, P2, zTop), label: fmtv(f.gap) },
      };
    }
    case 'corner': {
      const [sx, sy] = part.corner ?? [1, 1];
      const r = p.plug_corner_r, c: V3 = [sx * (p.plug_x / 2 - r), sy * (p.plug_y / 2 - r), zTop];
      const e: V3 = [c[0] + sx * r * Math.SQRT1_2, c[1] + sy * r * Math.SQRT1_2, zTop];
      return {
        title: 'Rigid corner', note: 'all 4 corners', main: 0,
        fields: square
          ? [F('plug_corner_r', 'Corner radius'), F('plug_x', 'Plug size')]
          : [F('plug_corner_r', 'Corner radius'), F('plug_x', 'Plug along X'), F('plug_y', 'Plug along Y')],
        dim: { a: c, b: e, ea: c, eb: e, label: `R ${fmtv(r)}` },
      };
    }
    case 'chamfer': {
      // at the edge nearest the pointer
      const [hx, hy] = hit ?? [0, -1, 0];
      const onY = Math.abs(hy) - p.head_y / 2 >= Math.abs(hx) - p.head_x / 2;
      const at = (d: number): V3 => (onY ? [hx, Math.sign(hy || -1) * (p.head_y / 2 + d), 0] : [Math.sign(hx || 1) * (p.head_x / 2 + d), hy, 0]);
      const a = at(OFF), b: V3 = [...at(OFF).slice(0, 2), p.head_chamfer] as V3;
      return {
        title: 'Chamfer', note: 'on the bed edge of the head, against elephant foot', main: 0,
        fields: [F('head_chamfer', 'Chamfer')],
        dim: { a, b, ea: [...at(0).slice(0, 2), 0] as V3, eb: [...at(0).slice(0, 2), p.head_chamfer] as V3, label: fmtv(p.head_chamfer) },
      };
    }
    default: {
      // head: its size along the edge nearest the pointer
      const [hx, hy] = hit ?? [0, -1, 0];
      const alongX = Math.abs(hy) - p.head_y / 2 >= Math.abs(hx) - p.head_x / 2;
      const fields = [F('head_x', square ? 'Size' : 'Size along X')];
      if (!square) fields.push(F('head_y', 'Size along Y'));
      fields.push(F('head_t', 'Thickness'), F('head_corner_r', 'Corner radius'));
      const hw = p.head_x / 2, hh = p.head_y / 2;
      const dim = alongX
        ? (() => { const s = Math.sign(hy || -1), y = s * (hh + OFF); return { a: [-hw, y, 0], b: [hw, y, 0], ea: [-hw, s * (hh - p.head_corner_r), 0], eb: [hw, s * (hh - p.head_corner_r), 0], label: fmtv(p.head_x) }; })()
        : (() => { const s = Math.sign(hx || 1), x = s * (hw + OFF); return { a: [x, -hh, 0], b: [x, hh, 0], ea: [s * (hw - p.head_corner_r), -hh, 0], eb: [s * (hw - p.head_corner_r), hh, 0], label: fmtv(p.head_y) }; })();
      return { title: 'Head', note: 'covers the tube end', main: alongX || square ? 0 : 1, fields, dim: dim as PartInfo['dim'] };
    }
  }
}
