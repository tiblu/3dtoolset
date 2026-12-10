import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aci, buildDrawing, bulgeArc, extents, shapeArea, shapeLength, type Drawing2D, type Shape } from '../src/core/cad/drawing.ts';
import { plainText, readDxf } from '../src/core/cad/dxf.ts';
import { DXF_FILE, rawFromDwgDatabase, readDwg, type LibreDwgLike } from '../src/core/cad/dwg.ts';
import { drawingInfo, loadDrawing, reassumeDrawing } from '../src/core/cad/info.ts';
import { unitsFor } from '../src/core/units.ts';
import { plateDxf } from './fixtures/dxf.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const plate = () => buildDrawing(readDxf(enc(plateDxf())));
const on = (d: Drawing2D, layer: string) => d.shapes.filter((s) => d.layers[s.layer].name === layer);
const OUTLINE_LEN = 480 + 10 * Math.PI, OUTLINE_AREA = 16000 - (4 - Math.PI) * 25;
const SLOT_LEN = 40 + 10 * Math.PI, SLOT_AREA = 200 + 25 * Math.PI;

describe('DXF drawings', () => {
  it('reads header units, layers, and exact lengths and areas from bulges', () => {
    const d = plate();
    expect(d.version).toBe('2018');
    expect(d.fileUnit).toMatchObject({ unit: 'mm', scale: 1 });
    const outline = on(d, 'OUTLINE').find((s) => s.kind === 'poly')!;
    expect(outline.closed).toBe(true);
    expect(shapeLength(outline)).toBeCloseTo(OUTLINE_LEN, 9);
    expect(shapeArea(outline)).toBeCloseTo(OUTLINE_AREA, 9);
    const slot = on(d, 'HOLES').find((s) => s.kind === 'poly')!;
    expect(shapeLength(slot)).toBeCloseTo(SLOT_LEN, 9);
    expect(shapeArea(slot)).toBeCloseTo(SLOT_AREA, 9);
    const arc = on(d, 'OUTLINE').find((s) => s.kind === 'arc')!;
    expect(shapeLength(arc)).toBeCloseTo(5 * Math.PI, 9);
    expect(arc.color).toBe(0x00ff00); // ACI 3 on the entity
    expect(d.skipped).toEqual({ HATCH: 1 });
    expect(d.texts.map((t) => t.text).sort()).toEqual(['160', 'MOUNT PLATE Ø30']);
  });

  it('inserts blocks: layer 0 and BYBLOCK take the insert\'s, rotation and mirror move the base point', () => {
    const d = plate();
    const holes = on(d, 'HOLES').filter((s) => s.kind === 'circle' && s.circle!.r === 3);
    expect(holes.map((s) => [s.circle!.cx, s.circle!.cy].map((v) => +v.toFixed(9))).sort()).toEqual([[10, 10], [10, 90], [150, 10], [150, 90]]);
    expect(new Set(holes.map((s) => s.color))).toEqual(new Set([0x00ffff]));
    // the block's own CENTER line stays on CENTER; rotated 90° at (150, 10) it stands upright
    const crosses = on(d, 'CENTER').filter((s) => shapeLength(s) === 6);
    const upright = crosses.find((s) => Math.abs(s.v[0] - 150) < 1e-9 && Math.abs(s.v[2] - 150) < 1e-9);
    expect(upright).toBeTruthy();
    expect(upright!.dash).toBe(2); // CENTER linetype through the layer
    // the dimension is drawn from its block, its BYBLOCK line in the DIMS layer's grey
    const dim = on(d, 'DIMS').find((s) => s.kind === 'line')!;
    expect(shapeLength(dim)).toBe(160);
    expect(dim.color).toBe(0x808080);
  });

  it('extents leave out layers that are off or not plotted (Defpoints)', () => {
    const d = plate();
    const e = extents(d)!;
    expect(e.min[0]).toBeCloseTo(0, 9);
    expect(e.max[0]).toBeCloseTo(160, 9);
    expect(e.min[1]).toBeCloseTo(-15, 9);
    expect(d.layers.find((l) => l.name === 'Defpoints')!.plot).toBe(false);
    expect(extents(d, () => true)!.max[0]).toBe(200); // with the point at 200, 200
  });

  it('scales to mm: $INSUNITS, $MEASUREMENT when there are none, and a person\'s choice', () => {
    const inch = loadDrawing('p.dxf', enc(plateDxf(1, 1 / 25.4)));
    expect(inch.sourceUnit).toBe('in');
    expect(shapeLength(inch.drawing.shapes.find((s) => s.kind === 'poly')!)).toBeCloseTo(OUTLINE_LEN, 6);
    const none = plateDxf(0, 1 / 25.4).replace('$MEASUREMENT\n70\n1', '$MEASUREMENT\n70\n0');
    const l = loadDrawing('p.dxf', enc(none));
    expect(l.drawing.fileUnit).toBeNull();
    expect(l.sourceUnit).toBe('in');
    expect(extents(l.drawing)!.max[0]).toBeCloseTo(160, 6);
    const mm = reassumeDrawing(l, 'mm');
    expect(extents(mm.drawing)!.max[0]).toBeCloseTo(160 / 25.4, 6);
    expect(extents(l.drawing)!.max[0]).toBeCloseTo(160, 6); // the original is untouched
    expect(loadDrawing('p.dxf', enc(none), 'cm').sourceUnit).toBe('cm');
  });

  it('arcs: the bulge\'s sign says which side the arc is on', () => {
    const a = bulgeArc(0, 0, 10, 0, 1); // half circle, counter-clockwise: below the chord
    expect(a.cx).toBeCloseTo(5, 12); expect(a.cy).toBeCloseTo(0, 12); expect(a.r).toBeCloseTo(5, 12);
    expect(a.sweep).toBeCloseTo(Math.PI, 12);
    const sq = (b: number): Shape => ({ layer: 0, color: -1, dash: 0, kind: 'poly', v: new Float64Array([0, 0, 10, 0, 10, 10, 0, 10]), b: new Float64Array([b, 0, 0, 0]), closed: true, pts: new Float64Array(0), from: 'POLY' });
    // a counter-clockwise square: a positive (ccw) bulge on its bottom edge goes outwards
    expect(shapeArea(sq(1))).toBeCloseTo(100 + 12.5 * Math.PI, 9);
    expect(shapeArea(sq(-1))).toBeCloseTo(100 - 12.5 * Math.PI, 9);
  });

  it('colours and text codes', () => {
    expect(aci(1)).toBe(0xff0000);
    expect(aci(7)).toBe(-1);
    expect(aci(250)).toBe(0x333333);
    expect(aci(10)).toBe(0xff0000);
    expect(plainText('{\\fArial|b1;Ø}\\PLINE 2 %%d \\U+00B1', true)).toBe('Ø\nLINE 2 ° ±');
  });

  it('says what is wrong with files it can\'t read', () => {
    expect(() => readDxf(enc('hello'))).toThrow(/isn't a DXF/);
    const bin = new Uint8Array(40); bin.set(enc('AutoCAD Binary DXF\r\n\x1a\0'));
    expect(() => readDxf(bin)).toThrow(/binary DXF/);
    expect(() => readDxf(enc('0\nSECTION\nxx\n'))).toThrow(/damaged/);
  });
});

describe('DWG through LibreDWG', () => {
  let lib: LibreDwgLike;
  beforeAll(async () => {
    const { LibreDwg } = await import('@mlightcad/libredwg-web');
    lib = await LibreDwg.create(join(process.cwd(), 'node_modules/@mlightcad/libredwg-web/wasm')) as unknown as LibreDwgLike;
  });

  it('LibreDWG\'s database becomes the same shapes as our DXF reader gives', () => {
    // LibreDWG also reads DXF into the database a DWG gives; its DXF import merges our test
    // blocks into the model, so only the shapes outside blocks are compared
    const ptr = lib.dwg_read_data(plateDxf(), DXF_FILE)!;
    const d = buildDrawing(rawFromDwgDatabase(lib.convert(ptr), '2018', 'DXF'));
    lib.dwg_free(ptr);
    expect(d.fileUnit?.unit).toBe('mm');
    const outline = on(d, 'OUTLINE').find((s) => s.kind === 'poly')!;
    expect(outline.closed).toBe(true);
    expect(shapeLength(outline)).toBeCloseTo(OUTLINE_LEN, 9);
    expect(shapeArea(outline)).toBeCloseTo(OUTLINE_AREA, 9);
    expect(shapeArea(on(d, 'HOLES').find((s) => s.kind === 'poly')!)).toBeCloseTo(SLOT_AREA, 9);
    expect(on(d, 'HOLES').find((s) => s.circle?.r === 15)!.circle).toEqual({ cx: 55, cy: 50, r: 15 });
    const arc = on(d, 'OUTLINE').find((s) => s.kind === 'arc')!;
    expect([shapeLength(arc), arc.color]).toEqual([5 * Math.PI, 0x00ff00]);
    expect(d.layers.find((l) => l.name === 'Defpoints')!.plot).toBe(false);
    expect(d.texts.map((t) => t.text)).toContain('MOUNT PLATE Ø30');
  });

  it('refuses what isn\'t a readable DWG', () => {
    expect(() => readDwg(lib, enc(plateDxf()))).toThrow(/isn't a DWG/);
    expect(() => readDwg(lib, enc('AC1009' + 'x'.repeat(100)))).toThrow(/before AutoCAD R13/);
    expect(() => readDwg(lib, enc('AC1032' + 'x'.repeat(100)))).toThrow(/couldn't read this DWG/);
  });
});

describe('cad-viewer command line with drawings', () => {
  it('prints a DXF\'s units, extents and layers', () => {
    const dir = mkdtempSync(join(tmpdir(), '3dt-dxf-'));
    writeFileSync(join(dir, 'plate.dxf'), plateDxf(1, 1 / 25.4));
    const r = spawnSync(process.execPath, [join(process.cwd(), 'src/cli/main.ts'), 'cad-viewer', 'info', join(dir, 'plate.dxf'), '--units', 'mm', '--json'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.format).toBe('DXF');
    expect(j.units.file.unit).toBe('in');
    expect(j.size.x).toBeCloseTo(160, 4);
    expect(j.layers.map((l: { name: string }) => l.name)).toEqual(['OUTLINE', 'HOLES', 'CENTER', 'DIMS', 'Defpoints']);
    expect(j.skipped).toEqual({ HATCH: 1 });
  });
  it('the same numbers as drawingInfo', () => {
    const l = loadDrawing('plate.dxf', enc(plateDxf()));
    expect(drawingInfo(l, unitsFor('in')).size!.x).toBeCloseTo(160 / 25.4, 6);
  });
});
