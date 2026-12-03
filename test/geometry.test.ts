import { describe, expect, it, beforeAll } from 'vitest';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { unzipSync, strFromU8 } from 'fflate';
import { DEFAULT_SETTINGS, resolve } from '../src/core/endcap/settings.ts';
import { buildCap, meshVolume } from '../src/core/endcap/geometry.ts';
import { readSTL, toBinarySTL } from '../src/core/mesh/stl.ts';
import reference from '../fixtures/endcap/geometry.json';
import { to3MF } from '../src/core/mesh/threemf.ts';
import { DIM_EDITS, planSvg, sectionSvg } from '../src/core/endcap/drawing.ts';

let wasm: ManifoldToplevel;
beforeAll(async () => { wasm = await Module(); wasm.setup(); });

// volume and bounding box of the original CadQuery STLs, frozen in fixtures/endcap/geometry.json
describe('cap mesh matches the CadQuery reference', () => {
  for (const c of reference.cases) {
    it(`${c.size} ${c.fit}`, () => {
      const r = resolve({ ...DEFAULT_SETTINGS, size: c.size, fit: c.fit as 'standard' | 'stiff' });
      if (!r.ok) throw new Error(r.message);
      const m = buildCap(wasm, r.p);
      expect(Math.abs(m.volume / c.volume - 1)).toBeLessThan(0.002); // 0.2 % (curve tessellation)
      for (let k = 0; k < 3; k++) {
        expect(m.bbox.min[k]).toBeCloseTo(c.bbox_min[k], 1);
        expect(m.bbox.max[k]).toBeCloseTo(c.bbox_max[k], 1);
      }
    });
  }
});

describe('file writers', () => {
  it('STL round-trips and is deterministic', () => {
    const r = resolve(DEFAULT_SETTINGS); if (!r.ok) throw 0;
    const m = buildCap(wasm, r.p);
    const a = toBinarySTL(m), b = toBinarySTL(buildCap(wasm, r.p));
    expect(a).toEqual(b);
    const back = readSTL(a);
    expect(back.length / 9).toBe(m.indices.length / 3);
    expect(meshVolume(back)).toBeCloseTo(m.volume, 0);
  });
  it('3MF is a valid package in millimetres', () => {
    const r = resolve(DEFAULT_SETTINGS); if (!r.ok) throw 0;
    const m = buildCap(wasm, r.p);
    const files = unzipSync(to3MF(m, { title: 'Cap & co' }));
    expect(Object.keys(files).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const model = strFromU8(files['3D/3dmodel.model']);
    expect(model).toContain('unit="millimeter"');
    expect(model).toContain('Cap &amp; co');
    expect((model.match(/<triangle /g) ?? []).length).toBe(m.indices.length / 3);
  });
});

describe('drawings', () => {
  it('have hoverable dimensions with SMIL-safe ids', () => {
    for (const size of ['70x70x4', '30x40x2', '20x20x2', '120x120x6']) {
      const r = resolve({ ...DEFAULT_SETTINGS, size }); if (!r.ok) throw new Error(size);
      for (const svg of [planSvg(r.p), sectionSvg(r.p)]) {
        const ids = [...svg.matchAll(/<g id="([^"]+)"/g)].map((x) => x[1]);
        expect(ids.length).toBeGreaterThan(5);
        for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_]+$/);
        expect(svg).not.toContain('NaN');
      }
    }
  });

  it('mark editable dimensions only when asked, each with a known edit', () => {
    const used = new Set<string>();
    for (const size of ['30x40x2', '70x70x4']) { // rectangular: plug and bumps along Y; 70: weld-seam gap
      const r = resolve({ ...DEFAULT_SETTINGS, size }); if (!r.ok) throw new Error(size);
      expect(planSvg(r.p) + sectionSvg(r.p)).not.toContain('data-edit');
      for (const x of (planSvg(r.p, 'pl', true) + sectionSvg(r.p, 'se', true)).matchAll(/data-edit="([^"]+)"/g)) used.add(x[1]);
    }
    // head_y is offered on the 3D model only: the drawing dimensions the head along X
    expect([...used].sort()).toEqual(Object.keys(DIM_EDITS).filter((k) => k !== 'head_y').sort());
  });

  it('edits give the cap the typed size', () => {
    for (const size of ['70x70x4', '30x40x2']) for (const fit of ['standard', 'stiff'] as const) {
      const base = { ...DEFAULT_SETTINGS, size, fit };
      const r = resolve(base); if (!r.ok) throw new Error(size);
      for (const [id, def] of Object.entries(DIM_EDITS)) {
        if (id === 'center_gap' && r.p.fingers_x.n !== 2) continue;
        const step = id === 'plug_len' || id === 'head_t' ? 1 : 0.2;
        const target = def.value(r.p) + step;
        const r2 = resolve({ ...base, overrides: { [def.param]: def.toParam(target, r.p) } });
        if (!r2.ok) throw new Error(`${size} ${fit} ${id}: ${r2.message} ${r2.reasons.join('; ')}`);
        expect(def.value(r2.p), `${size} ${fit} ${id}`).toBeCloseTo(target, 6);
      }
    }
  });
});
