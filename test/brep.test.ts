import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { igesUnit, stepUnit, type OcctModule } from '../src/core/cad/brep.ts';
import { loadModel } from '../src/core/cad/info.ts';
import { cylinderOf, flatRegion, measureData, unpackCircles } from '../src/core/cad/measure.ts';
import { igesPatch } from './fixtures/iges.ts';
import { stepToInch } from './fixtures/step.ts';

// STEP fixtures are made by tmp-only scripts with replicad: flange.step is the CAD Viewer's
// sample part (120 × 80 × 40, 4 × Ø8, boss Ø40, bore Ø16); assembly.step has 3 named bodies.
const fixture = (f: string) => new Uint8Array(readFileSync(join(process.cwd(), 'test/fixtures', f)));
const enc = (s: string) => new TextEncoder().encode(s);
let occt: OcctModule;
beforeAll(async () => {
  occt = await (createRequire(import.meta.url)('occt-import-js') as (o: object) => Promise<OcctModule>)({ print() {}, printErr() {} });
});

describe('units in CAD files', () => {
  it('STEP: SI prefixes and conversion-based units', () => {
    const text = new TextDecoder().decode(fixture('flange.step'));
    expect(stepUnit(text)?.unit).toBe('mm');
    expect(stepUnit(stepToInch(text))).toMatchObject({ unit: 'in', scale: 25.4 });
    expect(stepUnit('#1 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );')?.unit).toBe('m');
    expect(stepUnit('#1 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.CENTI.,.METRE.) );')?.unit).toBe('cm');
    expect(stepUnit('no units here')).toBeNull();
  });
  it('IGES: the unit flag in the global section', () => {
    expect(igesUnit(igesPatch(1, 1, 'in'))).toMatchObject({ unit: 'in', scale: 25.4 });
    expect(igesUnit(igesPatch(1, 1, 'mm'))).toMatchObject({ unit: 'mm', scale: 1 });
    expect(igesUnit('not iges')).toBeNull();
  });
});

describe('STEP and IGES through OpenCascade', () => {
  it('reads the flange: size, closed, B-rep faces, exact round edges', () => {
    const m = loadModel('flange.step', fixture('flange.step'), 'mm', occt);
    expect(m.format).toBe('STEP');
    expect(m.notes).toEqual(['1 body', '13 faces']);
    const b = m.stats.bbox!;
    expect([0, 1, 2].map((k) => +(b.max[k] - b.min[k]).toFixed(4))).toEqual([120, 80, 40]);
    expect(m.stats.closed).toBe(true);
    // exact volume 123 646.0 mm³; triangles cut the curves a little short
    expect(Math.abs(m.stats.volume! - 123646) / 123646).toBeLessThan(0.001);
    const md = measureData(m.positions, m.indices, m.faces);
    const ds = unpackCircles(md.circles).map((c) => +(c.radius * 2).toFixed(4)).sort((a, b) => a - b);
    expect(ds).toEqual([8, 8, 8, 8, 8, 8, 8, 8, 16, 16, 40, 40]);
    // the plate's top is one B-rep face; the bore wall is a Ø16 cylinder
    const P = m.positions, I = m.indices;
    const find = (ok: (pts: number[][]) => boolean) => {
      for (let t = 0; t < I.length / 3; t++) if (ok([0, 1, 2].map((k) => [P[I[t * 3 + k] * 3], P[I[t * 3 + k] * 3 + 1], P[I[t * 3 + k] * 3 + 2]]))) return t;
      return -1;
    };
    const top = flatRegion(P, I, md.neighbours, find((v) => v.every((p) => Math.abs(p[2] - 10) < 1e-3 && Math.hypot(p[0], p[1]) > 25)), 1, m.faces);
    expect(top.planar).toBe(true);
    expect(top.area).toBeCloseTo(8142.3, -1);
    const bore = flatRegion(P, I, md.neighbours, find((v) => v.every((p) => Math.abs(Math.hypot(p[0], p[1]) - 8) < 1e-3)), 1, m.faces);
    expect(bore.planar).toBe(false);
    expect(cylinderOf(P, I, bore.tris, unpackCircles(md.circles))!.radius * 2).toBeCloseTo(16, 4);
  });
  it('an inch STEP keeps its units and the same part', () => {
    const m = loadModel('flange.stp', enc(stepToInch(new TextDecoder().decode(fixture('flange.step')))), 'mm', occt);
    expect(m.fileUnit?.unit).toBe('in');
    expect(m.stats.bbox!.max[0] - m.stats.bbox!.min[0]).toBeCloseTo(120, 3);
  });
  it('assemblies: one part per body, with the names in the file', () => {
    const m = loadModel('assembly.step', fixture('assembly.step'), 'mm', occt);
    expect(m.parts.map((p) => p.name)).toEqual(['Base plate', 'Post', 'Bearing block']);
    expect(m.notes[0]).toBe('3 bodies');
  });
  it('IGES surfaces, in the file\'s units', () => {
    const m = loadModel('patch.igs', enc(igesPatch(50, 30, 'in')), 'mm', occt);
    expect(m.format).toBe('IGES');
    expect(m.fileUnit?.unit).toBe('in');
    expect(m.stats.bbox!.max[0]).toBeCloseTo(1270, 3);
    expect(m.stats.area).toBeCloseTo(50 * 30 * 645.16, 0);
    expect(m.stats.volume).toBeNull();
  });
  it('says what is wrong with a broken file', () => {
    expect(() => loadModel('x.step', enc('hello'), 'mm', occt)).toThrow(/isn't a STEP file/);
    expect(() => loadModel('x.step', enc('ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;'), 'mm', occt)).toThrow(/couldn't read|no solids/);
    expect(() => loadModel('x.step', fixture('flange.step'))).toThrow(/CAD kernel/);
  });
});

describe('cad-viewer command line with STEP', () => {
  it('prints the STEP part in inches', () => {
    const dir = mkdtempSync(join(tmpdir(), '3dt-step-'));
    writeFileSync(join(dir, 'flange.step'), fixture('flange.step'));
    const r = spawnSync(process.execPath, [join(process.cwd(), 'src/cli/main.ts'), 'cad-viewer', 'info', join(dir, 'flange.step'), '--units', 'in', '--json'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.format).toBe('STEP');
    expect(j.units.file.unit).toBe('mm');
    expect(j.size.x).toBeCloseTo(4.724409, 5);
  });
});
