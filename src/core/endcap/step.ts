/**
 * Exact (B-rep) end cap for STEP export, built with replicad on OpenCascade (WASM), feature by
 * feature like build() in the CadQuery reference. The caller loads OpenCascade and calls setOC()
 * (browser: lazily in a worker; CLI: from node_modules).
 */
import { draw, drawRoundedRectangle, type EdgeFinder, makeBox, measureVolume, type Shape3D } from 'replicad';
import type { CapSize } from './sizing.ts';

export function buildCapSolid(p: CapSize): Shape3D {
  const headT = p.head_t, plugLen = p.plug_len, wall = p.plug_wall;
  const px = p.plug_x, py = p.plug_y, cr = p.plug_corner_r, prot = p.bump_prot, slotW = p.slot_w;
  const zTop = headT + plugLen;
  const zLandTop = zTop - p.bump_lead;
  const zLandBot = zLandTop - p.bump_land;
  const zBot = zLandBot - prot;

  // Head with the chamfer on the bed edge
  const head = (drawRoundedRectangle(p.head_x, p.head_y, p.head_corner_r)
    .sketchOnPlane('XY').extrude(headT) as Shape3D)
    .chamfer(p.head_chamfer, (e: EdgeFinder) => e.inPlane('XY', 0));

  // Plug shell
  const outer = drawRoundedRectangle(px, py, cr).sketchOnPlane('XY', headT).extrude(plugLen) as Shape3D;
  const inner = drawRoundedRectangle(px - 2 * wall, py - 2 * wall, cr - wall).sketchOnPlane('XY', headT).extrude(plugLen) as Shape3D;
  let body: Shape3D = head.fuse(outer.cut(inner));

  const walls: [number, number, CapSize['fingers_x']][] = [
    [0, py / 2, p.fingers_x], [180, py / 2, p.fingers_x], [90, px / 2, p.fingers_y], [270, px / 2, p.fingers_y],
  ];
  for (const [ang, P2, f] of walls) {
    const e = f.edge;
    // YZ plane: sketch (u, v) -> (Y, Z), extruded along +X
    const bump = (draw([P2, zBot]).lineTo([P2 + prot, zLandBot]).lineTo([P2 + prot, zLandTop]).lineTo([P2, zTop]).close()
      .sketchOnPlane('YZ', -e).extrude(2 * e) as Shape3D).rotate(ang, [0, 0, 0], [0, 0, 1]);
    body = body.fuse(bump);

    const yIn = P2 - wall - 1, yOut = P2 + prot + 1;
    const xs: [number, number][] = [[e, e + slotW], [-(e + slotW), -e]];
    if (f.n === 2) xs.push([-f.gap / 2, f.gap / 2]);
    for (const [x1, x2] of xs) {
      if (x2 - x1 <= 1e-6) continue;
      body = body.cut(makeBox([x1, yIn, headT], [x2, yOut, headT + plugLen + 1]).rotate(ang, [0, 0, 0], [0, 0, 1]));
    }
  }
  return body;
}

export interface StepResult { step: Uint8Array; volume: number }

export async function capToStep(p: CapSize): Promise<StepResult> {
  const solid = buildCapSolid(p);
  try {
    const blob = solid.blobSTEP();
    let text = new TextDecoder().decode(await blob.arrayBuffer());
    // OpenCascade stamps the current time; a fixed one keeps the same input byte-identical
    text = text.replace(/(FILE_NAME\('[^']*',')[^']*(')/, '$11970-01-01T00:00:00$2');
    return { step: new TextEncoder().encode(text), volume: measureVolume(solid) };
  } finally {
    solid.delete();
  }
}
