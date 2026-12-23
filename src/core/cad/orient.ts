/**
 * Putting a face on the ground: the rotation that turns it to face down (-Z), and applying
 * rotations to points and meshes. Quarter turns are exact, so a part that was square to the
 * axes stays square to them.
 */
import type { V3 } from './measure.ts';

/** Row-major 3×3 rotation. */
export type M3 = readonly [number, number, number, number, number, number, number, number, number];
export const IDENTITY: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export const rotate = (m: M3, p: V3): V3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
  m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
  m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
];

/** a after b. A result a hair off a quarter turn is made exactly that. */
export function compose(a: M3, b: M3): M3 {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  }
  const square = out.every((v) => Math.abs(v - Math.round(v)) < 1e-6);
  return (square ? out.map((v) => Math.round(v) + 0) : out) as unknown as M3;
}

export const isIdentity = (m: M3) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-6);

/**
 * The rotation that points `n` (a face's outward normal) straight down. A face square to the
 * axes takes the shortest turn. A slanted one is also turned about Z so that `along`, a
 * direction in the face, ends up along X or Y: otherwise the part would stand at an odd angle
 * and its X and Y sizes would be too big.
 */
export function faceDown(n: V3, along?: V3): M3 {
  const l = Math.hypot(n[0], n[1], n[2]);
  if (!l) return IDENTITY;
  let [x, y, z] = [n[0] / l, n[1] / l, n[2] / l];
  const main = [x, y, z].findIndex((v) => Math.abs(v) > 1 - 1e-9);
  if (main >= 0) [x, y, z] = [0, 1, 2].map((k) => (k === main ? Math.sign([x, y, z][k]) : 0));
  if (z > 1 - 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1]; // upside down: over the X axis
  // Rodrigues for the turn from n to -Z, about n × -Z = (-y, x, 0)
  const k = 1 / (1 - z);
  const down = compose([1 - x * x * k, -x * y * k, x, -x * y * k, 1 - y * y * k, y, -x, -y, -z], IDENTITY);
  if (main >= 0 || !along) return down;
  const a = rotate(down, along);
  const phi = Math.atan2(a[1], a[0]);
  const off = phi - Math.round(phi / (Math.PI / 2)) * (Math.PI / 2);
  const c = Math.cos(off), s = Math.sin(off);
  return compose([c, s, 0, -s, c, 0, 0, 0, 1], down);
}

/** A rotated copy of xyz positions. */
export function rotatePositions(P: Float32Array, m: M3): Float32Array {
  const out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z;
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z;
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z;
  }
  return out;
}
