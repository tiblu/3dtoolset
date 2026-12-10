/**
 * The CAD Viewer's sample part: the flange bracket from the design. A 120 × 80 × 10 mm plate
 * with four Ø8 holes 50 mm apart in Y, a Ø40 boss 30 mm tall, and a Ø16 bore through both.
 * Volume 123 646 mm³. Built with manifold-3d, written as a 3MF so it opens like any file.
 */
import type { ManifoldToplevel } from 'manifold-3d';
import { to3MF } from '../mesh/threemf.ts';

export const SAMPLE_NAME = 'flange_bracket.3mf';

export function sampleFlange(wasm: ManifoldToplevel): Uint8Array {
  const { Manifold } = wasm;
  const garbage: { delete(): void }[] = [];
  const k = <T extends { delete(): void }>(o: T): T => { garbage.push(o); return o; };
  try {
    const seg = 96;
    const plate = k(Manifold.cube([120, 80, 10], true)).translate([0, 0, 5]);
    k(plate);
    const boss = k(k(Manifold.cylinder(30.01, 20, 20, seg)).translate([0, 0, 9.99]));
    const bore = k(k(Manifold.cylinder(42, 8, 8, seg)).translate([0, 0, -1]));
    const holes = [[-45, -25], [-45, 25], [45, -25], [45, 25]].map(([x, y]) => k(k(Manifold.cylinder(12, 4, 4, 48)).translate([x, y, -1])));
    const body = k(Manifold.difference([k(Manifold.union([plate, boss])), bore, ...holes]));
    const m = body.getMesh();
    const n = m.numProp, nv = m.vertProperties.length / n;
    const positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) for (let c = 0; c < 3; c++) positions[i * 3 + c] = m.vertProperties[i * n + c];
    return to3MF({ positions, indices: new Uint32Array(m.triVerts) }, { title: 'Flange bracket', description: 'CAD Viewer sample part' });
  } finally {
    for (const g of garbage) { try { g.delete(); } catch { /* freed */ } }
  }
}
