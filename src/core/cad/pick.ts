/**
 * Picking in a point cloud, on screen: which point is the one the cursor is on. DOM-free;
 * the camera comes in as its view-projection matrix (column-major, as in three.js).
 */

/**
 * Index of the visible point under the cursor, or -1 when none is within `radius` px.
 * `mx`, `my` are the cursor in px from the top left of a `w` × `h` view; `half` is half the
 * side of the square each point is drawn as.
 *
 * The point drawn under the cursor wins; when the cursor is between points, the nearest on
 * screen. Where points overlap, the front one counts, as that is the one that is seen.
 */
export function pickPoint(P: Float32Array, m: ArrayLike<number>, w: number, h: number, mx: number, my: number, radius = 12, half = 1): number {
  const [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15] = Array.from(m);
  const reach = radius + half; // a point just outside the radius can still cover one inside
  const idx: number[] = [], sx: number[] = [], sy: number[] = [], sz: number[] = [];
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    const cw = m3 * x + m7 * y + m11 * z + m15;
    if (!(cw > 0)) continue; // behind the camera
    const dx = ((m0 * x + m4 * y + m8 * z + m12) / cw + 1) / 2 * w - mx;
    if (!(Math.abs(dx) <= reach)) continue;
    const dy = (1 - (m1 * x + m5 * y + m9 * z + m13) / cw) / 2 * h - my;
    if (!(Math.abs(dy) <= reach)) continue;
    const depth = (m2 * x + m6 * y + m10 * z + m14) / cw;
    if (depth < -1 || depth > 1) continue; // clipped, so not drawn
    idx.push(i / 3); sx.push(dx); sy.push(dy); sz.push(depth);
  }
  /** the front point drawn over a spot */
  const frontAt = (x: number, y: number) => {
    let b = -1;
    for (let k = 0; k < idx.length; k++) if (Math.abs(sx[k] - x) <= half && Math.abs(sy[k] - y) <= half && (b < 0 || sz[k] < sz[b])) b = k;
    return b;
  };
  let best = frontAt(0, 0);
  if (best < 0) {
    let bestD = radius;
    for (let k = 0; k < idx.length; k++) {
      const d = Math.hypot(sx[k], sy[k]);
      if (d <= bestD) { bestD = d; best = k; }
    }
    if (best >= 0) best = frontAt(sx[best], sy[best]);
  }
  return best < 0 ? -1 : idx[best];
}
