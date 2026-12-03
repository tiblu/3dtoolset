/**
 * End cap solid, built with manifold-3d (WASM) in the same feature order as build() in the
 * original Python reference (reference_cadquery.py, in git history at 06c5e11). Print orientation: the visible face of the
 * head is on the bed (Z = 0), the plug points up (+Z).
 */
import type { CrossSection, Manifold, ManifoldToplevel, Vec2, Vec3 } from 'manifold-3d';
import type { CapSize } from './sizing.ts';

export interface TriMesh {
  /** xyz per vertex */
  positions: Float32Array;
  /** 3 vertex indices per triangle */
  indices: Uint32Array;
  /** mm³ */
  volume: number;
  bbox: { min: [number, number, number]; max: [number, number, number] };
}

const SEGMENTS_PER_QUARTER = 16;

/** Centred rounded rectangle, counter-clockwise. */
export function roundedRect(w: number, h: number, r: number, segs = SEGMENTS_PER_QUARTER): Vec2[] {
  const hw = w / 2, hh = h / 2;
  r = Math.max(0, Math.min(r, hw, hh));
  if (r < 1e-6) return [[hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]];
  const pts: Vec2[] = [];
  const corners: [number, number, number][] = [[hw - r, hh - r, 0], [-hw + r, hh - r, 90], [-hw + r, -hh + r, 180], [hw - r, -hh + r, 270]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= segs; i++) {
      const a = ((a0 + (90 * i) / segs) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

/** Builds the cap. `wasm` is an initialised manifold module (setup() called). */
export function buildCap(wasm: ManifoldToplevel, p: CapSize): TriMesh {
  const { Manifold, CrossSection: CS } = wasm;
  const garbage: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(o: T): T => { garbage.push(o); return o; };
  try {
    const headT = p.head_t, plugLen = p.plug_len, wall = p.plug_wall;
    const px = p.plug_x, py = p.plug_y, cr = p.plug_corner_r, prot = p.bump_prot, slotW = p.slot_w;
    const zTop = headT + plugLen;
    const zLandTop = zTop - p.bump_lead;
    const zLandBot = zLandTop - p.bump_land;
    const zBot = zLandBot - prot;

    // Head: rounded rectangle with a chamfer on the bed edge = hull of the chamfered outline
    const c = p.head_chamfer;
    const bottom = roundedRect(p.head_x - 2 * c, p.head_y - 2 * c, Math.max(p.head_corner_r - c, 0.05));
    const full = roundedRect(p.head_x, p.head_y, p.head_corner_r);
    const hullPts: Vec3[] = [
      ...bottom.map(([x, y]): Vec3 => [x, y, 0]),
      ...full.map(([x, y]): Vec3 => [x, y, c]),
      ...full.map(([x, y]): Vec3 => [x, y, headT]),
    ];
    let body: Manifold = keep(Manifold.hull(hullPts));

    // Plug shell (overlaps the head by 0.01 so the union is solid, not just touching)
    const ring: CrossSection = keep(CS.difference(
      keep(new CS([roundedRect(px, py, cr)], 'NonZero')),
      keep(new CS([roundedRect(px - 2 * wall, py - 2 * wall, cr - wall)], 'NonZero')),
    ));
    const shell = keep(keep(ring.extrude(plugLen + 0.01)).translate([0, 0, headT - 0.01]));
    body = keep(body.add(shell));

    // Each wall is modelled as the +Y wall and rotated into place.
    // 0/180: walls facing +/-Y (distance py/2, run along X); 90/270: walls facing +/-X.
    const walls: [number, number, CapSize['fingers_x']][] = [
      [0, py / 2, p.fingers_x], [180, py / 2, p.fingers_x], [90, px / 2, p.fingers_y], [270, px / 2, p.fingers_y],
    ];
    const bumps: Manifold[] = [];
    const slots: Manifold[] = [];
    for (const [ang, P2, f] of walls) {
      // Bump: profile in the wall-normal / Z plane, extruded along the wall (±edge)
      const prof: Vec2[] = [[P2 - 0.01, zBot - 0.01], [P2 + prot, zLandBot], [P2 + prot, zLandTop], [P2 - 0.01, zTop]];
      const e = f.edge;
      const bump = keep(keep(keep(keep(new CS([prof], 'NonZero')).extrude(2 * e))
        .rotate([90, 0, 90])).translate([-e, 0, 0]));
      bumps.push(keep(bump.rotate([0, 0, ang])));

      // Slots: through wall + bump, full plug height, down to the head
      const yIn = P2 - wall - 1, yOut = P2 + prot + 1;
      const xs: [number, number][] = [[e, e + slotW], [-(e + slotW), -e]];
      if (f.n === 2) xs.push([-f.gap / 2, f.gap / 2]);
      for (const [x1, x2] of xs) {
        if (x2 - x1 <= 1e-6) continue;
        const box = keep(keep(Manifold.cube([x2 - x1, yOut - yIn, plugLen + 1])).translate([x1, yIn, headT]));
        slots.push(keep(box.rotate([0, 0, ang])));
      }
    }
    body = keep(Manifold.union([body, ...bumps]));
    body = keep(Manifold.difference([body, ...slots]));

    const mesh = body.getMesh();
    const n = mesh.numProp;
    const nv = mesh.vertProperties.length / n;
    const positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      positions[i * 3] = mesh.vertProperties[i * n];
      positions[i * 3 + 1] = mesh.vertProperties[i * n + 1];
      positions[i * 3 + 2] = mesh.vertProperties[i * n + 2];
    }
    const bb = body.boundingBox();
    return {
      positions,
      indices: new Uint32Array(mesh.triVerts),
      volume: body.volume(),
      bbox: { min: [bb.min[0], bb.min[1], bb.min[2]], max: [bb.max[0], bb.max[1], bb.max[2]] },
    };
  } finally {
    for (const g of garbage) { try { g.delete(); } catch { /* already freed */ } }
  }
}

/** Volume of a triangle mesh (mm³), e.g. a reference STL. */
export function meshVolume(positions: Float32Array, indices?: Uint32Array): number {
  let v = 0;
  const n = indices ? indices.length : positions.length / 3;
  for (let t = 0; t < n; t += 3) {
    const a = (indices ? indices[t] : t) * 3, b = (indices ? indices[t + 1] : t + 1) * 3, c = (indices ? indices[t + 2] : t + 2) * 3;
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [positions[a], positions[a + 1], positions[a + 2], positions[b], positions[b + 1], positions[b + 2], positions[c], positions[c + 1], positions[c + 2]];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}
