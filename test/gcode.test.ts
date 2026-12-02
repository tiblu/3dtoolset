import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { GcodeParser, parseGcode } from '../src/core/gcode/parser.ts';
import { sampleGcode } from '../src/core/gcode/sample.ts';
import { summarize } from '../src/core/gcode/summary.ts';
import { layerSvg } from '../src/core/gcode/render.ts';
import { unzipGcode3mf } from '../src/core/gcode/archive.ts';

describe('G-code parser', () => {
  it('reads the sample print', () => {
    const m = parseGcode(sampleGcode());
    const s = summarize(m);
    expect(s.layers).toBe(61); // purge line layer + 60 layers
    expect(s.layerHeight).toBe(0.2);
    expect(s.size).toEqual({ x: 38, y: 38, z: 12 });
    // our own E sum agrees with the footer comment
    expect(Math.abs(m.stats.filamentMm - s.filament.mm) / s.filament.mm).toBeLessThan(0.01);
    expect(s.features.map((f) => f.key)).toEqual(expect.arrayContaining(['outer-wall', 'inner-wall', 'sparse-infill', 'top-surface', 'skirt']));
    expect(s.unknownCommands).toBe(0);
  });

  it('gives the same result however the text is chunked', () => {
    const g = sampleGcode();
    const p = new GcodeParser();
    for (let i = 0; i < g.length; i += 777) p.push(g.slice(i, i + 777));
    const a = p.finish(), b = parseGcode(g);
    expect(a.positions).toEqual(b.positions);
    expect(a.layers).toEqual(b.layers);
  });

  it('handles relative moves, relative E, G92 and arcs', () => {
    const m = parseGcode([
      'G90', 'M83', 'G1 Z0.2 F600', 'G1 X0 Y0', ';TYPE:External perimeter',
      'G1 X10 Y0 E1 F1200', 'G91', 'G1 Y10 E1', 'G90', 'G92 E0',
      'G2 X10 Y30 I0 J10 E2', // half circle around (10,20)
      'G3 X10 Y10 R10 E2', 'G1 Z0.4', 'G1 X0 Y0 E1', 'FOO', '',
    ].join('\n'));
    expect(m.layers.length).toBe(2);
    const P = m.positions, n = m.feature.length;
    // end of last segment is X0 Y0 Z0.4
    expect([P[n * 6 - 3], P[n * 6 - 2], P[n * 6 - 1]].map((v) => +v.toFixed(3))).toEqual([0, 0, 0.4]);
    // clockwise from the bottom of the circle around (10,20) goes left, to x = 0
    let minX = Infinity; for (let i = 0; i < n; i++) minX = Math.min(minX, P[i * 6 + 3]);
    expect(minX).toBeCloseTo(0, 1);
    expect(m.stats.filamentMm).toBeCloseTo(7, 5);
    expect(m.stats.unknownCommands).toBe(1);
  });

  it('reads slicer time and filament comments', () => {
    const m = parseGcode('; estimated printing time (normal mode) = 1h 2m 3s\n; filament used [mm] = 1234.5\nG1 X1 E1\n');
    expect(m.stats.slicerSeconds).toBe(3723);
    expect(m.stats.slicerFilamentMm).toBe(1234.5);
    expect(parseGcode(';TIME:600\nG1 X1 E1\n').stats.slicerSeconds).toBe(600);
  });

  it('opens G-code inside a .gcode.3mf', () => {
    const zip = zipSync({ 'Metadata/plate_1.gcode': strToU8('G1 X1 E1\n'), '3D/3dmodel.model': strToU8('<model/>') });
    expect(new TextDecoder().decode(unzipGcode3mf(zip)!)).toBe('G1 X1 E1\n');
  });

  it('renders a layer as SVG', () => {
    const m = parseGcode(sampleGcode());
    const svg = layerSvg(m, 10);
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain('data-feature="outer-wall"');
    expect(() => layerSvg(m, 999)).toThrow(/doesn't exist/);
  });
});
