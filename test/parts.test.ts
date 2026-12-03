import { beforeAll, describe, expect, it } from 'vitest';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { DEFAULT_SETTINGS, resolve } from '../src/core/endcap/settings.ts';
import { buildCap } from '../src/core/endcap/geometry.ts';
import { DIM_EDITS, fmt } from '../src/core/endcap/drawing.ts';
import { classifyTriangles, partAt, partInfo, type PartKind } from '../src/core/endcap/parts.ts';

let wasm: ManifoldToplevel;
beforeAll(async () => { wasm = await Module(); wasm.setup(); });

const cap = (size: string) => { const r = resolve({ ...DEFAULT_SETTINGS, size }); if (!r.ok) throw new Error(size); return r.p; };

describe('parts of the cap on the 3D model', () => {
  for (const size of ['70x70x4', '30x40x2', '20x20x2']) {
    it(`${size}: every part is found, as many times as the cap has it`, () => {
      const p = cap(size);
      const m = buildCap(wasm, p);
      const { ids, parts } = classifyTriangles(p, m.positions, m.indices);
      const count = (k: PartKind) => parts.filter((x) => x.kind === k).length;
      const fingers = 2 * p.fingers_x.n + 2 * p.fingers_y.n;
      expect(count('finger')).toBe(fingers);
      expect(count('bump')).toBe(fingers);
      expect(count('slot')).toBe(8);
      expect(count('gap')).toBe((p.fingers_x.n === 2 ? 2 : 0) + (p.fingers_y.n === 2 ? 2 : 0));
      expect(count('corner')).toBe(4);
      expect(count('head')).toBe(1);
      expect(count('chamfer')).toBe(1);
      // every finger instance has a fair share of the triangles, not a stray one
      const per = new Map<number, number>();
      for (const id of ids) per.set(id, (per.get(id) ?? 0) + 1);
      for (const [id, n] of per) if (parts[id].kind === 'finger' || parts[id].kind === 'bump') expect(n, parts[id].key).toBeGreaterThan(3);
    });
  }

  it('points on known faces', () => {
    const p = cap('70x70x4'); // plug 60, wall 2.25, head 3 + plug 28, fingers 15 wide from 2 to 17
    const zTop = p.head_t + p.plug_len;
    expect(partAt(p, [9, p.plug_y / 2 - p.plug_wall, 10], [0, -1, 0]).kind).toBe('finger');      // inside of a finger
    expect(partAt(p, [9, p.plug_y / 2 + 1, zTop - 6], [0, 0.9, 0.4]).kind).toBe('bump');
    expect(partAt(p, [p.fingers_x.edge, p.plug_y / 2 - 1, 10], [1, 0, 0]).kind).toBe('slot');
    expect(partAt(p, [p.fingers_x.gap / 2, p.plug_y / 2 - 1, 10], [-1, 0, 0]).kind).toBe('gap');
    expect(partAt(p, [27.5, 27.5, zTop], [0, 0, 1]).kind).toBe('corner');
    expect(partAt(p, [0, 0, p.head_t], [0, 0, 1]).kind).toBe('head');
    expect(partAt(p, [0, p.plug_y / 2 - 1, p.head_t], [0, 0, 1]).kind).toBe('head');                // gap floor: the head's top
    expect(partAt(p, [0, p.plug_y / 2 - 1, p.head_t], [0, 0, 1], true).kind).toBe('gap');           // ...but under a pointer, the gap
    expect(partAt(p, [p.fingers_x.edge + 0.5, p.plug_y / 2 - 1, p.head_t], [0, 0, 1], true).kind).toBe('slot');
    expect(partAt(p, [0, 0, p.head_t], [0, 0, 1], true).kind).toBe('head');
    expect(partAt(p, [0, -p.head_y / 2 + 0.5, 0.5], [0, -0.7, -0.7]).kind).toBe('chamfer');
    // the four walls give four different fingers
    const keys = new Set([[9, 29, 10], [-9, -29, 10], [29, -9, 10], [-29, 9, 10]].map((pt) => partAt(p, pt as [number, number, number], [0, 0, 1]).key));
    expect(keys.size).toBe(4);
  });

  it('cards offer known sizes, and the drawn size is the main one', () => {
    for (const size of ['70x70x4', '30x40x2']) {
      const p = cap(size);
      const m = buildCap(wasm, p);
      const { parts } = classifyTriangles(p, m.positions, m.indices);
      for (const part of parts) {
        const info = partInfo(p, part, [0, -p.head_y / 2, 1]);
        expect(info.fields.length).toBeGreaterThan(0);
        expect(info.main).toBeLessThan(info.fields.length);
        for (const f of info.fields) {
          expect(DIM_EDITS[f.id], `${part.key} ${f.id}`).toBeDefined();
          // every size is drawn, labelled with its value, and as long as it says (radii: from the centre)
          expect(f.dim.label.replace('R ', '')).toBe(fmt(f.value));
          const { a, b } = f.dim;
          expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), `${part.key} ${f.id}`).toBeCloseTo(f.value, 6);
          for (const pt of [f.dim.a, f.dim.b, f.dim.ea, f.dim.eb]) for (const c of pt) expect(Number.isFinite(c)).toBe(true);
        }
      }
    }
  });
});
