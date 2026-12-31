import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Module, { type Manifold as Solid, type ManifoldToplevel } from 'manifold-3d';
import type { OcctModule } from '../src/core/cad/brep.ts';
import { faceDims, faceSizes, faceTitle, measureFace, moveFace, ownEdges, type FaceMesh, type FaceShape, type FlatFace } from '../src/core/cad/face.ts';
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

describe('edges of a flat face', () => {
  const top = (pts: [number, number][], r: V3 = [0, 0, 0]) => {
    const m = fromSolid(new wasm.CrossSection([pts]).extrude(10).rotate(r));
    // the face with the most area is the outline's
    let best: FaceShape | null = null;
    for (let t = 0; t < m.indices.length / 3; t++) { const s = measureFace(m, t, [300, 400, 5000]).shape; if (s.kind === 'flat' && (!best || s.area > best.area + 1e-3)) best = s; }
    return best as FlatFace;
  };
  const own = (s: FaceShape, digits = 2) => ownEdges(s, (v) => v.toFixed(digits)).map((e) => `${e.arc ? `R${e.arc.radius.toFixed(2)} ` : ''}${e.mm.toFixed(digits)}`).sort();
  const PANEL: [number, number][] = [[0, 0], [689.6, 0], [399.76, 754.71], [134.5, 754.71]];

  it('a tapered panel: the sloped sides and the short one, not the side that is the width', () => {
    for (const r of [[0, 0, 0], [90, 0, 0], [25, 40, 30]] as V3[]) {
      const s = top(PANEL, r);
      expect(sizes(s)[0]).toMatch(/754\.7|689\.6/);
      expect(s.edges).toHaveLength(4);
      expect(own(s)).toEqual(['265.26', '766.60', '808.45']);
    }
  });
  it('a rectangle has none', () => {
    const s = top([[0, 0], [60, 0], [60, 40], [0, 40]]);
    expect(s.edges).toHaveLength(4);
    expect(own(s)).toEqual([]);
  });
  it('a slope too slight to read is the same as the overall size', () => {
    const s = top([[0, 0], [60, 0], [60, 100], [0.5, 100]]);
    expect(own(s, 0)).toEqual([]);
    expect(own(s, 3)).toEqual(['100.001', '59.500']);
  });
  it('a right triangle: only the long side', () => {
    expect(own(top([[0, 0], [30, 0], [0, 40]]))).toEqual(['50.00']);
  });
  it('points along a straight side do not cut it up', () => {
    // a rib on the side leaves corners along the edge of the top face
    const { Manifold } = wasm;
    const m = fromSolid(new wasm.CrossSection([PANEL]).extrude(10).add(Manifold.cube([40, 20, 4]).translate([200, -15, 6])).add(Manifold.cube([40, 20, 4]).translate([400, -15, 2])));
    const s = click(m, [300, 300, -900], [300, 300, 0]).shape as FlatFace;
    expect(s.edges).toHaveLength(4);
    expect(own(s)).toEqual(['265.26', '766.60', '808.45']);
  });
  it('rounded corners are arcs with a radius, coarse or fine', () => {
    for (const n of [12, 48, 360]) {
      const s = click(fromSolid(wasm.CrossSection.square([50, 30], true).offset(5, 'Round', 2, n).extrude(20)), [0, 0, 100], [1, 1, 0]).shape as FlatFace;
      expect(own(s)).toEqual(['30.00', '30.00', '50.00', '50.00', ...Array(4).fill('R5.00 7.85')]);
    }
  });
  it('a slot has two straight sides and two half circles', () => {
    const s = click(fromSolid(wasm.CrossSection.square([40, 0.001], true).offset(5, 'Round', 2, 64).extrude(6)), [0, 0, 100], [1, 1, 0]).shape as FlatFace;
    expect(s.edges.filter((e) => !e.arc && e.mm > 1).map((e) => e.mm.toFixed(1))).toEqual(['40.0', '40.0']);
    expect(s.edges.filter((e) => e.arc).reduce((a, e) => a + e.mm, 0)).toBeCloseTo(10 * Math.PI, 1);
  });
  it('an ellipse is one curve', () => {
    const s = click(fromSolid(wasm.CrossSection.circle(10, 96).scale([3, 1]).extrude(5)), [0, 0, 100], [1, 1, 0]).shape as FlatFace;
    expect(s.edges).toHaveLength(1);
    expect(s.edges[0].arc).toBeUndefined();
    expect(s.edges[0].mm).toBeCloseTo(133.65, 0);
  });
  it('corners cut at 45 degrees stay straight edges', () => {
    const s = top([[5, 0], [55, 0], [60, 5], [60, 35], [55, 40], [5, 40], [0, 35], [0, 5]]);
    expect(own(s)).toEqual(['30.00', '30.00', '50.00', '50.00', ...Array(4).fill('7.07')]);
  });
  it('the notched face of the design', () => {
    const s = top([[0, 0], [120, 0], [120, 30], [100, 50], [100, 80], [70, 80], [70, 62], [50, 62], [50, 80], [15, 80], [0, 65]]);
    expect(s.edges).toHaveLength(11);
    expect(own(s)).toHaveLength(10); // the bottom is the length
    expect(own(s)).toContain('28.28');
  });
  it('edges in a STEP file, and after a turn and a change of units', () => {
    const m = forViewer(loadModel('flange.step', new Uint8Array(readFileSync('test/fixtures/flange.step')), 'mm', occt));
    expect(own(click(m, [30, 5, 200], [30, 5, 0]).shape)).toEqual([]);
    const s = moveFace(top(PANEL), faceDown([1, 0, 0], [0, 1, 0]), 25.4);
    const got = ownEdges(s, (v) => v.toFixed(2)).map((e) => e.mm / 25.4).sort((a, b) => a - b);
    [265.26, 766.6, 808.45].forEach((v, i) => expect(got[i]).toBeCloseTo(v, 2));
    expect(got).toHaveLength(3);
    for (const e of s.edges) expect(len(sub(e.path[1], e.path[0]))).toBeCloseTo(e.mm, 3);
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
