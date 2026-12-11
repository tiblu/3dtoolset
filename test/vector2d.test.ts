import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDrawing, extents, shapeArea, shapeLength, type Drawing2D } from '../src/core/cad/drawing.ts';
import { cssColor, parseTransform, readSvg } from '../src/core/cad/svg.ts';
import { findScale, paperName, type PdfjsLike } from '../src/core/cad/pdf.ts';
import { drawingInfo, loadDrawingFile, setPdfScale, type LoadedDrawing } from '../src/core/cad/info.ts';
import { unitsFor } from '../src/core/units.ts';
import { plateSvg } from './fixtures/svg.ts';
import { flangePdf } from './fixtures/pdf.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const on = (d: Drawing2D, layer: string) => d.shapes.filter((s) => d.layers[s.layer].name === layer);
const OUTLINE_LEN = 480 + 10 * Math.PI, OUTLINE_AREA = 16000 - (4 - Math.PI) * 25;
const SLOT_LEN = 40 + 10 * Math.PI, SLOT_AREA = 200 + 25 * Math.PI;

describe('SVG drawings', () => {
  const d = buildDrawing(readSvg(enc(plateSvg())));

  it('takes units from width/height in mm and keeps Inkscape layers', () => {
    expect(d.format).toBe('SVG');
    expect(d.fileUnit).toMatchObject({ unit: 'mm', scale: 1 });
    expect(d.unitConvention).toBeFalsy();
    expect(d.layers.map((l) => [l.name, l.on])).toEqual([['Outline', true], ['Holes', true], ['Notes', false]]);
  });

  it('reads rounded rects, arcs and Bézier circles exactly, y up', () => {
    const [outline] = on(d, 'Outline');
    expect(shapeLength(outline)).toBeCloseTo(OUTLINE_LEN, 6);
    expect(shapeArea(outline)).toBeCloseTo(OUTLINE_AREA, 6);
    const holes = on(d, 'Holes');
    const circles = holes.filter((s) => s.kind === 'circle').map((s) => s.circle!);
    const small = circles.filter((c) => Math.abs(c.r - 3) < 1e-9).map((c) => [c.cx, c.cy].map((v) => +v.toFixed(6)));
    expect(small.sort()).toEqual([[170, 105], [170, 25], [30, 105], [30, 25]].sort());
    expect(circles.find((c) => Math.abs(c.r - 15) < 1e-9)).toMatchObject({ cx: expect.closeTo(75, 9), cy: expect.closeTo(65, 9) });
    expect(circles.find((c) => Math.abs(c.r - 8) < 1e-6)).toMatchObject({ cx: expect.closeTo(100, 6), cy: expect.closeTo(95, 6) });
    const slot = holes.find((s) => s.kind === 'poly')!;
    expect(shapeLength(slot)).toBeCloseTo(SLOT_LEN, 6);
    expect(shapeArea(slot)).toBeCloseTo(SLOT_AREA, 6);
  });

  it('applies <style> classes, skips white and keeps text', () => {
    expect(on(d, 'Holes').every((s) => s.color === 0xff0000)).toBe(true);
    expect(on(d, 'Outline').map((s) => s.color)).toEqual([-1]);
    expect(d.texts.map((t) => t.text)).toEqual(['MOUNT PLATE & Co']);
    expect(d.texts[0]).toMatchObject({ x: expect.closeTo(20, 9), y: expect.closeTo(119, 9) });
  });

  it('reads unitless SVG as CSS pixels, 96 per inch', () => {
    const px = buildDrawing(readSvg(enc(plateSvg('200', '130'))));
    expect(px.unitConvention).toBe(true);
    const e = extents(px)!;
    expect(e.max[0] - e.min[0]).toBeCloseTo(160 * 25.4 / 96, 9);
  });

  it('parses transforms, colours and refuses other files', () => {
    expect(parseTransform('translate(10 5) scale(2)')).toEqual([2, 0, 0, 2, 10, 5]);
    const r = parseTransform('rotate(90 10 0)');
    expect(r.map((v) => +v.toFixed(9) + 0)).toEqual([0, 1, -1, 0, 10, -10]);
    expect([cssColor('#f00'), cssColor('rgb(0, 128, 255)'), cssColor('none'), cssColor('Red')]).toEqual([0xff0000, 0x0080ff, null, 0xff0000]);
    expect(() => readSvg(enc('hello'))).toThrow(/isn't an SVG/);
  });
});

describe('PDF drawings', () => {
  let pdfjs: PdfjsLike;
  beforeAll(async () => {
    const [lib, wk] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.mjs')]);
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = wk;
    pdfjs = lib as unknown as PdfjsLike;
  });
  const load = (page = 1, rotate = 0) => loadDrawingFile('flange.pdf', flangePdf(rotate), { pdfjs, page });

  it('reads the page in mm on paper, with exact circles from Béziers', async () => {
    const l = await load();
    expect(l.pdf).toMatchObject({ pages: 2, page: 1, paper: 'A4 landscape', titleScale: 2, titleScaleText: '1:2', scale: null, images: 0 });
    const d = l.drawing;
    const circles = d.shapes.filter((s) => s.kind === 'circle').map((s) => s.circle!);
    // pdf.js hands paths over as 32-bit floats: exact to about 1e-5 mm
    expect(circles.filter((c) => Math.abs(c.r - 2) < 1e-4).map((c) => [Math.round(c.cx * 1e3) / 1e3, Math.round(c.cy * 1e3) / 1e3]).sort())
      .toEqual([[46, 66], [46, 94], [94, 66], [94, 94]]);
    const plate = d.shapes.find((s) => s.kind === 'poly' && s.closed)!;
    expect(shapeLength(plate)).toBeCloseTo(200, 3);
    expect(shapeArea(plate)).toBeCloseTo(2400, 2);
    expect(d.shapes.some((s) => s.color === 0xff0000)).toBe(true);
    expect(d.shapes.filter((s) => s.kind === 'solid')).toHaveLength(1); // the arrowhead; the white page fill is skipped
    expect(d.texts.map((t) => t.text)).toEqual(['SCALE 1:2', 'Sheet 1 of 2']);
  });

  it('turns paper sizes into real ones at a drawing scale', async () => {
    const l = setPdfScale(await load(), 2);
    const boss = l.drawing.shapes.find((s) => s.circle && s.circle.r > 15)!;
    expect(boss.circle!.r).toBeCloseTo(20, 4);
    const back = setPdfScale(l, null);
    expect(back.drawing.shapes.find((s) => s.circle && s.circle.r > 5)!.circle!.r).toBeCloseTo(10, 4);
    const info = drawingInfo(l, unitsFor('mm')) as { pdf: { scale: number; sizesAre: string } };
    expect(info.pdf).toMatchObject({ scale: 2, sizesAre: 'real (paper × scale)' });
  });

  it('reads other pages and follows /Rotate', async () => {
    const p2 = await load(2);
    expect(p2.pdf).toMatchObject({ page: 2, titleScale: null });
    expect(p2.drawing.shapes.map((s) => shapeLength(s))).toEqual([expect.closeTo(100, 4)]);
    const r = await load(1, 90);
    expect(r.pdf!.paper).toBe('A4 portrait');
    const c = r.drawing.shapes.filter((s) => s.circle && Math.abs(s.circle.r - 2) < 1e-4);
    expect(c).toHaveLength(4);
    const e = extents(r.drawing)!;
    expect(e.max[1] - e.min[1]).toBeGreaterThan(e.max[0] - e.min[0] - 100); // turned: the drawing runs up the page
  });

  it('finds the title block scale', () => {
    expect(findScale('SCALE 1:5')).toEqual({ scale: 5, text: '1:5' });
    expect(findScale('Mõõtkava 1 : 10')?.scale).toBe(10);
    expect(findScale('SCALE 2:1')?.scale).toBe(0.5);
    expect(findScale('Sheet 1 of 2')).toBeNull();
    expect(paperName(297, 210)).toBe('A4 landscape');
  });

  it('cli: reads a PDF page at a scale, and an SVG', () => {
    const dir = mkdtempSync(join(tmpdir(), '3dt-vec-'));
    writeFileSync(join(dir, 'flange.pdf'), flangePdf());
    writeFileSync(join(dir, 'plate.svg'), plateSvg());
    const run = (...a: string[]) => spawnSync(process.execPath, [join(process.cwd(), 'src/cli/main.ts'), 'cad-viewer', 'info', ...a], { encoding: 'utf8' });
    const r = run(join(dir, 'flange.pdf'), '--scale', '1:2', '--units', 'mm', '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.pdf).toMatchObject({ page: 1, pages: 2, paper: 'A4 landscape', titleBlockScale: '1:2', scale: 2 });
    const t = run(join(dir, 'flange.pdf'), '--page', '2');
    expect(t.status).toBe(0);
    expect(t.stdout).toMatch(/page 2 of 2/);
    expect(t.stdout).toMatch(/on paper/);
    expect(run(join(dir, 'flange.pdf'), '--page', '3').status).not.toBe(0);
    const s = JSON.parse(run(join(dir, 'plate.svg'), '--json').stdout);
    expect(s.format).toBe('SVG');
    expect(s.layers.map((x: { name: string }) => x.name)).toEqual(['Outline', 'Holes', 'Notes']);
  });
});

export type { LoadedDrawing };
