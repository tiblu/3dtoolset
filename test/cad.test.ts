import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { toBinarySTL } from '../src/core/mesh/stl.ts';
import { to3MF } from '../src/core/mesh/threemf.ts';
import { readMeshFile, ReadError, extOf } from '../src/core/cad/readers.ts';
import { loadModel, modelInfo, reassumeUnit } from '../src/core/cad/info.ts';
import { weld, featureEdges, edgeTable } from '../src/core/cad/mesh.ts';
import {
  formatLength, formatArea, formatVolume, formatNumber, fraction, parseLength, normalizeUnits, unitFromName,
  DEFAULT_UNITS, type Units,
} from '../src/core/units.ts';

// 20 × 30 × 10 box, outward facing
const V = [[0, 0, 0], [20, 0, 0], [20, 30, 0], [0, 30, 0], [0, 0, 10], [20, 0, 10], [20, 30, 10], [0, 30, 10]];
const F = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const box = { positions: new Float32Array(V.flat()), indices: new Uint32Array(F.flat()) };
const enc = (s: string) => new TextEncoder().encode(s);

const asciiStl = () => {
  let s = 'solid box\n';
  for (const t of F) { s += 'facet normal 0 0 0\n outer loop\n'; for (const i of t) s += `  vertex ${V[i].join(' ')}\n`; s += ' endloop\nendfacet\n'; }
  return enc(s + 'endsolid box\n');
};
const obj = () => enc(V.map((p) => `v ${p.join(' ')}`).join('\n') + '\n' + F.map((t) => `f ${t.map((i) => `${i + 1}/1/1`).join(' ')}`).join('\n'));
const plyAscii = () => enc(`ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 12\nproperty list uchar int vertex_indices\nend_header\n${V.map((p) => p.join(' ')).join('\n')}\n${F.map((t) => `3 ${t.join(' ')}`).join('\n')}\n`);
const plyBinary = () => {
  const head = enc(`ply\nformat binary_little_endian 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 12\nproperty list uchar uint vertex_indices\nend_header\n`);
  const body = new DataView(new ArrayBuffer(8 * 12 + 12 * 13));
  let o = 0;
  for (const p of V) for (const c of p) { body.setFloat32(o, c, true); o += 4; }
  for (const t of F) { body.setUint8(o++, 3); for (const i of t) { body.setUint32(o, i, true); o += 4; } }
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head); out.set(new Uint8Array(body.buffer), head.length);
  return out;
};
/** glTF in metres, Y up: the box (in mm) scaled to metres and turned to Y up. */
const gltf = (glb: boolean) => {
  const pos = new Float32Array(V.flatMap(([x, y, z]) => [x / 1000, z / 1000, -y / 1000]));
  const idx = new Uint16Array(F.flat());
  const bin = new Uint8Array(pos.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer)); bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ name: 'box', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3' }, { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }],
    buffers: [glb ? { byteLength: bin.length } : { byteLength: bin.length, uri: 'data:application/octet-stream;base64,' + Buffer.from(bin).toString('base64') }],
  };
  if (!glb) return enc(JSON.stringify(json));
  let js = enc(JSON.stringify(json));
  const pad = (4 - (js.length % 4)) % 4;
  js = new Uint8Array([...js, ...Array(pad).fill(0x20)]);
  const total = 12 + 8 + js.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
  dv.setUint32(20 + js.length, bin.length, true); dv.setUint32(24 + js.length, 0x004e4942, true); out.set(bin, 28 + js.length);
  return out;
};

const expectBox = (name: string, data: Uint8Array) => {
  const m = loadModel(name, data);
  expect(m.stats.triangles).toBe(12);
  expect(m.stats.vertices).toBe(8);
  expect(m.stats.closed).toBe(true);
  expect(m.stats.flipped).toBe(false);
  expect(m.stats.volume!).toBeCloseTo(6000, 1);
  expect(m.stats.area).toBeCloseTo(2200, 1);
  const b = m.stats.bbox!;
  expect(b.max[0] - b.min[0]).toBeCloseTo(20, 3);
  expect(b.max[1] - b.min[1]).toBeCloseTo(30, 3);
  expect(b.max[2] - b.min[2]).toBeCloseTo(10, 3);
  return m;
};

describe('units', () => {
  const mm: Units = DEFAULT_UNITS;
  const inch: Units = { system: 'imperial', unit: 'in', precision: '0.001' };
  it('writes lengths in every unit', () => {
    expect(formatLength(120, mm)).toBe('120.00 mm');
    expect(formatLength(120, { ...mm, unit: 'cm', precision: '0.1' })).toBe('12.0 cm');
    expect(formatLength(1234.5, { ...mm, precision: '0.1' })).toBe('1 234.5 mm');
    expect(formatLength(25.4, inch)).toBe('1.000 in');
    expect(formatLength(38.1, { ...inch, precision: '1/16' })).toBe('1 1/2 in');
    expect(formatLength(355.6, { system: 'imperial', unit: 'ft', precision: '1/16' })).toBe('1′ 2″');
    expect(formatLength(304.8 * 2 - 0.1, { system: 'imperial', unit: 'ft', precision: '1/16' })).toBe('2′ 0″');
  });
  it('reduces fractions', () => {
    expect(fraction(0.5, 64)).toBe('1/2');
    expect(fraction(1.296875, 64)).toBe('1 19/64');
    expect(fraction(3, 16)).toBe('3');
    expect(formatNumber(4.7625, { ...inch, precision: '1/16' })).toBe('3/16');
  });
  it('areas and volumes use the unit squared and cubed', () => {
    expect(formatArea(2200, mm)).toBe('2 200 mm²');
    expect(formatVolume(16387.064, inch)).toBe('1.00 in³');
    expect(formatVolume(1e9, { ...mm, unit: 'm' })).toBe('1.00000000 m³');
  });
  it('reads typed lengths: decimals, fractions, gauges', () => {
    expect(parseLength('1,5', 'mm')).toBe(1.5);
    expect(parseLength('1-1/2', 'in')).toBeCloseTo(38.1);
    expect(parseLength('1 1/2', 'in')).toBeCloseTo(38.1);
    expect(parseLength('3/16', 'in')).toBeCloseTo(4.7625);
    expect(parseLength('16ga', 'in')).toBeCloseTo(1.651);
    expect(parseLength('16ga', 'mm')).toBeNaN();
    expect(parseLength('abc', 'mm')).toBeNaN();
  });
  it('repairs stored units and reads unit names', () => {
    expect(normalizeUnits(null)).toEqual(DEFAULT_UNITS);
    expect(normalizeUnits({ unit: 'in', precision: '0.1' })).toEqual({ system: 'imperial', unit: 'in', precision: '0.001' });
    expect(normalizeUnits({ unit: 'in', precision: '1/32' }).precision).toBe('1/32');
    expect(unitFromName('millimeter')).toEqual({ unit: 'mm', scale: 1 });
    expect(unitFromName('inch')).toEqual({ unit: 'in', scale: 25.4 });
    expect(unitFromName('micron')?.scale).toBe(0.001);
    expect(unitFromName('parsec')).toBeNull();
  });
});

describe('mesh readers', () => {
  it('binary and ASCII STL', () => {
    expect(expectBox('a.stl', toBinarySTL(box)).notes).toEqual(['binary']);
    expect(expectBox('a.STL', asciiStl()).notes).toEqual(['ASCII']);
  });
  it('OBJ with v/vt/vn faces, PLY ascii and binary', () => {
    expectBox('a.obj', obj());
    expectBox('a.ply', plyAscii());
    expectBox('a.ply', plyBinary());
  });
  it('3MF keeps its units, and transforms build items', () => {
    const m = expectBox('a.3mf', to3MF(box, { title: 'box' }));
    expect(m.fileUnit?.unit).toBe('mm');
    // the same box in inches, moved by a build transform
    const model = `<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
      <object id="1" type="model" name="bracket"><mesh><vertices>${V.map((p) => `<vertex x="${p[0] / 25.4}" y="${p[1] / 25.4}" z="${p[2] / 25.4}"/>`).join('')}</vertices>
      <triangles>${F.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles></mesh></object>
      <object id="2" type="model"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 10 0 0"/></components></object>
      </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/></build></model>`;
    const zip = zipSync({ '_rels/.rels': strToU8('<Relationships><Relationship Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'), '3D/3dmodel.model': strToU8(model) });
    const im = expectBox('inch.3mf', zip);
    expect(im.fileUnit?.unit).toBe('in');
    expect(im.parts[0].name).toBe('bracket');
    expect(im.stats.bbox!.min[0]).toBeCloseTo(254, 2); // 10 in
    expect(im.stats.bbox!.min[2]).toBeCloseTo(127, 2); // 5 in
  });
  it('glTF and GLB: metres and Y up become mm and Z up', () => {
    for (const glb of [false, true]) {
      const m = expectBox(glb ? 'a.glb' : 'a.gltf', gltf(glb));
      expect(m.fileUnit?.unit).toBe('m');
      expect(m.turnedZUp).toBe(true);
    }
  });
  it('says clearly what it cannot read', () => {
    expect(() => readMeshFile('a.dwf', new Uint8Array())).toThrow(/DWF/);
    expect(() => readMeshFile('a.xyz', new Uint8Array())).toThrow(ReadError);
    expect(() => readMeshFile('a.step', new Uint8Array())).toThrow(/aren't readable in this version/);
    expect(() => readMeshFile('a.3mf', enc('not a zip'))).toThrow(/zip/);
    expect(() => readMeshFile('a.stl', enc('solid x\nendsolid'))).toThrow(/No triangles/);
    expect(() => readMeshFile('print.gcode.3mf', new Uint8Array())).toThrow(/G-code viewer/);
    expect(extOf('print.GCODE.3mf')).toBe('gcode.3mf');
  });
});

describe('mesh measures', () => {
  it('welds shared corners and finds the box edges', () => {
    const raw = new Float32Array(F.flatMap((t) => t.flatMap((i) => V[i])));
    const w = weld(raw);
    expect(w.positions.length / 3).toBe(8);
    // 12 box edges, the face diagonals are flat and left out
    expect(featureEdges(w.positions, w.indices, edgeTable(w.indices)).length / 2).toBe(12);
  });
  it('an open mesh has no volume; inside-out is noticed', () => {
    const open = { positions: box.positions, indices: box.indices.slice(0, 30) };
    expect(loadModel('a.stl', toBinarySTL(open)).stats.volume).toBeNull();
    const flipped = { positions: box.positions, indices: new Uint32Array(F.flatMap(([a, b, c]) => [a, c, b])) };
    const m = loadModel('a.stl', toBinarySTL(flipped));
    expect(m.stats.flipped).toBe(true);
    expect(m.stats.volume!).toBeCloseTo(6000, 1);
  });
  it('a file without units can be re-read as inches', () => {
    const m = reassumeUnit(loadModel('a.stl', toBinarySTL(box)), 'in');
    expect(m.stats.bbox!.max[0]).toBeCloseTo(508, 2);
    const info = modelInfo(m, normalizeUnits({ unit: 'in' }));
    expect(info.size).toEqual({ x: 20, y: 30, z: 10 });
    expect(info.units.assumed).toBe('in');
  });
});

describe('cad-viewer command line', () => {
  const MAIN = join(process.cwd(), 'src/cli/main.ts');
  const cli = (...args: string[]) => spawnSync(process.execPath, [MAIN, ...args], { encoding: 'utf8' });
  const dir = mkdtempSync(join(tmpdir(), '3dt-cad-'));
  writeFileSync(join(dir, 'box.stl'), toBinarySTL(box));
  writeFileSync(join(dir, 'box.glb'), gltf(true));
  writeFileSync(join(dir, 'bad.stl'), 'solid\nendsolid\n');
  it('prints size, area and volume', () => {
    const r = cli('cad-viewer', 'info', join(dir, 'box.stl'));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('20.00 × 30.00 × 10.00 mm');
    expect(r.stdout).toContain('6 000 mm³');
  });
  it('--units in --json, and files with their own units', () => {
    const j = JSON.parse(cli('cad-viewer', 'info', join(dir, 'box.stl'), '--units', 'in', '--json').stdout);
    expect(j.ok).toBe(true);
    expect(j.size.x).toBeCloseTo(0.787402, 5);
    expect(j.mm.volume).toBeCloseTo(6000, 1);
    const g = JSON.parse(cli('cad-viewer', 'info', join(dir, 'box.glb'), '--json').stdout);
    expect(g.units.shown).toBe('m');
    expect(g.mm.size.y).toBeCloseTo(30, 3);
  });
  it('exit code 2 for unreadable files and bad options', () => {
    const r = cli('cad-viewer', 'info', join(dir, 'bad.stl'), '--json');
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout).ok).toBe(false);
    expect(cli('cad-viewer', 'info', join(dir, 'box.stl'), '--units', 'furlong').status).toBe(2);
    expect(cli('cad-viewer', 'info', join(dir, 'box.stl'), '--units', 'mm', '--precision', '1/16').status).toBe(2);
  });
});
