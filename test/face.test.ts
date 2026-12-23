import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Module, { type Manifold as Solid, type ManifoldToplevel } from 'manifold-3d';
import type { OcctModule } from '../src/core/cad/brep.ts';
import { faceDims, faceSizes, faceTitle, measureFace, moveFace, type FaceMesh, type FaceShape, type FlatFace } from '../src/core/cad/face.ts';
import { loadModel, type LoadedModel } from '../src/core/cad/info.ts';
import { cross, dot, len, measureData, sub, unpackCircles, vtx, type V3 } from '../src/core/cad/measure.ts';
import { triNormal } from '../src/core/cad/mesh.ts';
import { compose, faceDown, IDENTITY, isIdentity, rotate, rotatePositions, type M3 } from '../src/core/cad/orient.ts';
import { sampleFlange, SAMPLE_NAME } from '../src/core/cad/sample.ts';
import { toBinarySTL } from '../src/core/mesh/stl.ts';

let wasm: ManifoldToplevel, occt: OcctModule;
beforeAll(async () => {
  [wasm, occt] = await Promise.all([
    Module().then((w) => { w.setup(); return w; }),
    (createRequire(import.meta.url)('occt-import-js') as (o: object) => Promise<OcctModule>)({ print() {}, printErr() {} }),
  ]);
});

const forViewer = (m: LoadedModel): FaceMesh => {
  const md = measureData(m.positions, m.indices, m.faces);
  return { positions: m.positions, indices: m.indices, neighbours: md.neighbours, faces: m.faces, circles: unpackCircles(md.circles) };
};
/** through STL, as a file would come: float32, no shared corners */
const fromSolid = (s: Solid): FaceMesh => {
  const g = s.getMesh(), positions = new Float32Array(g.vertProperties.length / g.numProp * 3);
  for (let i = 0; i < positions.length / 3; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = g.vertProperties[i * g.numProp + k];
  return forViewer(loadModel('part.stl', toBinarySTL({ positions, indices: new Uint32Array(g.triVerts) }, 'test')));
};
const turned = (m: FaceMesh, r: M3): FaceMesh => ({ ...m, positions: rotatePositions(m.positions, r), circles: m.circles.map((c) => ({ ...c, center: rotate(r, c.center), normal: rotate(r, c.normal) })) });

/** What a click along a ray gives: the first triangle it meets. */
function click(m: FaceMesh, eye: V3, to: V3) {
  const dir = sub(to, eye);
  let best = -1, at = Infinity;
  for (let t = 0; t < m.indices.length / 3; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => vtx(m.positions, m.indices[t * 3 + k]));
    const e1 = sub(b, a), e2 = sub(c, a), p = cross(dir, e2), det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(eye, a), u = dot(s, p) / det, q = cross(s, e1), v = dot(dir, q) / det, d = dot(e2, q) / det;
    if (u < 0 || v < 0 || u + v > 1 || d < 1e-9 || d >= at) continue;
    best = t; at = d;
  }
  expect(best).toBeGreaterThanOrEqual(0);
  return measureFace(m, best, eye);
}
const sizes = (s: FaceShape) => faceSizes(s).map((x) => `${x.count && x.count > 1 ? `${x.count} × ` : ''}${x.label} ${x.mm.toFixed(1)}`);
const boxAt = (x: number, y: number, z: number) => wasm.Manifold.cube([x, y, z]);

describe.each(['mesh', 'STEP'])('faces of the flange, from a %s file', (from) => {
  let m: FaceMesh;
  beforeAll(() => {
    m = forViewer(from === 'mesh' ? loadModel(SAMPLE_NAME, sampleFlange(wasm)) : loadModel('flange.step', new Uint8Array(readFileSync('test/fixtures/flange.step')), 'mm', occt));
  });
  it('top of the plate: length, width and its holes', () => {
    const { shape } = click(m, [30, 5, 200], [30, 5, 0]);
    expect(faceTitle(shape)).toEqual({ title: 'Flat face', note: 'rectangle' });
    expect(sizes(shape)).toEqual(['Length 120.0', 'Width 80.0', 'Boss 40.0', '4 × Holes 8.0']);
    // 120 × 80 less the boss and four holes
    expect(shape.area).toBeCloseTo(8142.3, -1);
  });
  it('side of the plate: width and height', () => {
    expect(sizes(click(m, [10, -200, 5], [10, 0, 5]).shape)).toEqual(['Width 120.0', 'Height 10.0']);
  });
  it('top of the boss: round, with the bore', () => {
    const { shape } = click(m, [14, 0, 200], [14, 0, 0]);
    expect(faceTitle(shape).note).toBe('round');
    expect(sizes(shape)).toEqual(['Diameter 40.0', 'Hole 16.0']);
  });
  it('outside of the boss: diameter and length, all the way round', () => {
    const { shape } = click(m, [3, -200, 25], [3, 0, 25]);
    expect(faceTitle(shape)).toEqual({ title: 'Round face', note: 'outside' });
    expect(sizes(shape)).toEqual(['Diameter 40.0', 'Length 30.0']);
    expect(shape.area).toBeCloseTo(Math.PI * 40 * 30, -1);
  });
  it('inside of the bore and of a bolt hole: hole and depth', () => {
    const bore = click(m, [-6, 0.4, 60], [8, 0.5, 20]).shape;
    expect(faceTitle(bore)).toEqual({ title: 'Round hole', note: 'inside' });
    expect(sizes(bore)).toEqual(['Diameter 16.0', 'Depth 40.0']);
    expect(sizes(click(m, [-47, -25.2, 30], [-41, -25, 5]).shape)).toEqual(['Diameter 8.0', 'Depth 10.0']);
  });
});

describe('other faces of meshes', () => {
  it('a rounded edge gives its radius, and the flat face beside it stays flat', () => {
    // 60 × 40 × 20 with its four upright edges rounded to R 5
    const m = fromSolid(wasm.CrossSection.square([50, 30], true).offset(5, 'Round', 2, 48).extrude(20));
    const edge = click(m, [100, 100, 10], [28, 18, 10]).shape;
    expect(faceTitle(edge)).toEqual({ title: 'Rounded edge', note: '90° arc' });
    expect(sizes(edge)).toEqual(['Radius 5.0', 'Length 20.0']);
    expect(sizes(click(m, [0, -100, 10], [0, 0, 10]).shape)).toEqual(['Width 50.0', 'Height 20.0']);
    const top = click(m, [0, 0, 100], [1, 1, 0]).shape;
    expect(sizes(top)).toEqual(['Length 60.0', 'Width 40.0']);
    expect(faceTitle(top).note).toBe('overall size');
  });
  it('a flat side between two rounded edges is flat, whichever way it faces', () => {
    const solid = wasm.CrossSection.square([50, 30], true).offset(5, 'Round', 2, 48).extrude(20);
    for (const r of [[0, 0, 0], [0, 0, 90], [0, 0, 180], [90, 0, 0], [0, 90, 0], [180, 0, 90], [25, 40, 30]] as V3[]) {
      const m = fromSolid(solid.rotate(r));
      const kinds: Record<string, number> = {};
      for (let t = 0; t < m.indices.length / 3; t++) { const { shape } = measureFace(m, t, [300, 400, 500]); const k = shape.kind === 'cylinder' ? `R ${shape.radius.toFixed(1)}` : shape.kind; kinds[k] = (kinds[k] ?? 0) + 1; }
      expect(Object.keys(kinds).sort()).toEqual(['R 5.0', 'flat']);
      expect(kinds['R 5.0']).toBe(4 * 12 * 2);
    }
  });
  it('a hole crossed by another hole is still one hole', () => {
    const { Manifold } = wasm;
    const hole = Manifold.cylinder(60, 10, 10, 64, true), side = Manifold.cylinder(60, 4, 4, 48, true).rotate([90, 0, 0]);
    const m = fromSolid(boxAt(40, 40, 40).translate([-20, -20, -20]).subtract(hole).subtract(side));
    for (const y of [-7, -3.1, 0.3, 4]) expect(sizes(click(m, [-5, 0, 60], [10, y, 8]).shape)).toEqual(['Diameter 20.0', 'Depth 40.0']);
    expect(sizes(click(m, [0, -60, 0.5], [3.9, -15, 1]).shape)[0]).toBe('Diameter 8.0');
  });
  it('a ball is a curved face, not a facet or a hoop', () => {
    const m = fromSolid(wasm.Manifold.sphere(10, 64));
    for (const to of [[0, 0, 0], [2, 3, 1], [0, 0, 6]] as V3[]) {
      const { shape, tris } = click(m, [50, 3, 2], to);
      expect(shape.kind).toBe('curved');
      expect(tris.length).toBe(m.indices.length / 3);
      expect(sizes(shape)).toEqual(['Size X 20.0', 'Size Y 20.0', 'Size Z 20.0']);
    }
  });
  it('a finely meshed ball too, wherever it is clicked', () => {
    const m = fromSolid(wasm.Manifold.sphere(30, 256)), n = m.indices.length / 3;
    for (let i = 0; i < 30; i++) expect(measureFace(m, Math.floor((i + 0.5) * n / 30), [0, 0, 200]).shape.kind).toBe('curved');
  });
  it('a pin with rounded ends is round between them', () => {
    const { Manifold } = wasm;
    const pin = Manifold.hull([Manifold.sphere(5, 64), Manifold.sphere(5, 64).translate([0, 0, 25])]);
    expect(sizes(click(fromSolid(pin), [60, 7, 12], [0, 0, 12]).shape)).toEqual(['Diameter 10.0', 'Length 25.0']);
  });
  it('a square opening is counted, not measured as a hole', () => {
    const { shape } = click(fromSolid(boxAt(30, 20, 3).subtract(boxAt(6, 4, 10).translate([5, 5, -3]))), [20, 15, 50], [20, 15, 0]);
    expect((shape as FlatFace).openings).toBe(1);
    expect(sizes(shape)).toEqual(['Length 30.0', 'Width 20.0']);
  });
  it('an octagonal bar has flat sides', () => {
    const { shape } = click(fromSolid(wasm.Manifold.cylinder(30, 10, 10, 8)), [100, 40, 15], [0, 0, 15]);
    expect(shape.kind).toBe('flat');
  });
  it('sizes follow a part that is turned in the file', () => {
    const m = fromSolid(boxAt(50, 20, 5).rotate([20, 35, 50]));
    const all = new Set<string>();
    for (let t = 0; t < 12; t++) { const s = measureFace(m, t, [500, 500, 500]).shape as FlatFace; expect(s.outline).toBe('rectangle'); all.add([s.lu, s.lv].map((x) => Math.round(x)).sort((a, b) => a - b).join('×')); }
    expect([...all].sort()).toEqual(['20×50', '5×20', '5×50']);
  });
  it('a right triangle is measured along its legs', () => {
    const m = fromSolid(wasm.CrossSection.ofPolygons([[[0, 0], [40, 0], [0, 30]]]).rotate(17).extrude(5));
    expect(sizes(click(m, [10, 10, 50], [10, 11, 0]).shape)).toEqual(['Length 40.0', 'Width 30.0']);
  });
});

describe('dimension lines', () => {
  it('stand clear of the face and are as long as the size', () => {
    const m = forViewer(loadModel(SAMPLE_NAME, sampleFlange(wasm)));
    const eye: V3 = [150, -200, 150];
    for (const to of [[40, 0, 10], [10, -40, 5], [14, -4, 40], [0, -20, 25]] as V3[]) {
      const dims = faceDims(click(m, eye, to).shape, eye, 6, (p) => -p[2] - p[1]);
      expect(dims.length).toBeGreaterThan(1);
      for (const d of dims) expect(len(sub(d.b, d.a))).toBeCloseTo(d.size.mm, 3);
    }
    const [l, w] = faceDims(click(m, eye, [40, 0, 10]).shape, eye, 6, (p) => p[0] - p[1]);
    expect(l.a[1]).toBeCloseTo(-46, 3);
    expect(w.a[0]).toBeCloseTo(66, 3);
  });
});

describe('putting a face on the ground', () => {
  it('turns any direction straight down, without mirroring', () => {
    for (const n of [[0, 0, -1], [0, 0, 1], [1, 0, 0], [0, -1, 0], [1, 2, 3], [-4, 1, 0.1], [1e-3, 0, 1], [0.3, 0, -1]] as V3[]) {
      const r = faceDown(n, cross(n, [0.2, 0.5, 0.7])), d = rotate(r, n), l = len(n);
      [0, 0, -1].forEach((v, k) => expect(d[k] / l).toBeCloseTo(v, 6));
      expect(dot(cross([r[0], r[1], r[2]], [r[3], r[4], r[5]]), [r[6], r[7], r[8]])).toBeCloseTo(1, 6);
    }
    expect(isIdentity(faceDown([0, 0, -1]))).toBe(true);
  });
  it('quarter turns are exact, and come back to where they started', () => {
    let r = IDENTITY;
    for (const n of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0]] as V3[]) { r = compose(faceDown(n), r); expect(r.every((v) => v === 0 || Math.abs(v) === 1)).toBe(true); }
  });
  it('a part tilted in the file stands square on the face chosen', () => {
    const m = fromSolid(boxAt(50, 20, 5).rotate([20, 35, 50]));
    const n = m.indices.length / 3;
    for (let t = 0; t < n; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => vtx(m.positions, m.indices[t * 3 + k]));
      const out = triNormal(m.positions, m.indices, t) as V3;
      const s = measureFace(m, t, [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3 + out[k] * 10) as V3).shape as FlatFace;
      const r = faceDown(s.normal, s.u), after = turned(m, r);
      const P = after.positions, size = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let i = k; i < P.length; i += 3) { lo = Math.min(lo, P[i]); hi = Math.max(hi, P[i]); } return hi - lo; });
      expect([...size].sort((x, y) => x - y).map((v) => +v.toFixed(3))).toEqual([5, 20, 50]);
      // the face is at the bottom, and measures the same there
      const low = moveFace(s, r);
      expect(low.normal[2]).toBeCloseTo(-1, 5);
      let min = Infinity; for (let i = 2; i < P.length; i += 3) min = Math.min(min, P[i]);
      expect(low.centre[2]).toBeCloseTo(min, 3);
    }
  });
});
