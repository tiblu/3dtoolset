/**
 * A small DXF drawing for tests: the mounting plate from the design board.
 * 160 × 100 outline with R5 corners (LWPOLYLINE with bulges), four Ø6 holes from one block
 * (one insert rotated, one mirrored), a Ø30 hole, a 30 × 10 slot, centre lines, a dimension
 * (anonymous block *D1), a text, points on Defpoints, and a HATCH (not drawn).
 *
 * Exact numbers: outline length 480 + 10π, area 16 000 − (4 − π)·25; slot length 40 + 10π,
 * area 200 + 25π.
 */
export function plateDxf(insunits = 4, scale = 1): string {
  const out: string[] = [];
  let h = 0x100;
  const g = (...kv: (string | number)[]) => { for (let i = 0; i < kv.length; i += 2) out.push(String(kv[i]), String(kv[i + 1])); };
  const n = (v: number) => +(v * scale).toFixed(10);
  let owner = '';
  const ent = (type: string, layer: string, ...kv: (string | number)[]) => g(0, type, 5, (h++).toString(16).toUpperCase(), 330, owner, 100, 'AcDbEntity', 8, layer, ...kv);
  const block = (name: string, flags: number, bx: number, by: number) => { owner = rec[name]; g(0, 'BLOCK', 5, (h++).toString(16).toUpperCase(), 330, owner, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, name, 70, flags, 10, bx, 20, by, 30, 0, 3, name); };
  const endblk = () => g(0, 'ENDBLK', 5, (h++).toString(16).toUpperCase(), 330, owner, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd');
  const t225 = Math.tan(Math.PI / 8);

  g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1032', 9, '$INSUNITS', 70, insunits, 9, '$MEASUREMENT', 70, insunits === 1 ? 0 : 1, 0, 'ENDSEC');
  g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 6);
  for (const [name, color, lt, plot] of [['0', 7, 'CONTINUOUS', 1], ['OUTLINE', 7, 'CONTINUOUS', 1], ['HOLES', 4, 'CONTINUOUS', 1], ['CENTER', 1, 'CENTER', 1], ['DIMS', 8, 'CONTINUOUS', 1], ['Defpoints', 7, 'CONTINUOUS', 0]] as const) {
    g(0, 'LAYER', 2, name, 70, 0, 62, color, 6, lt, 290, plot);
  }
  g(0, 'ENDTAB');
  // block records, so LibreDWG's DXF import keeps the blocks apart from the model
  const rec: Record<string, string> = {};
  g(0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 70, 4);
  ['*Model_Space', '*Paper_Space', 'hole6', '*D1'].forEach((name, i) => { rec[name] = (0x20 + i).toString(16).toUpperCase(); g(0, 'BLOCK_RECORD', 5, rec[name], 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, name); });
  g(0, 'ENDTAB', 0, 'ENDSEC');

  g(0, 'SECTION', 2, 'BLOCKS');
  // a Ø6 hole with a little cross, drawn about (3, 3) with that as its base point
  block('*Model_Space', 0, 0, 0); endblk();
  block('*Paper_Space', 0, 0, 0); endblk();
  block('hole6', 0, n(3), n(3));
  ent('CIRCLE', '0', 10, n(3), 20, n(3), 30, 0, 40, n(3));
  ent('LINE', 'CENTER', 10, n(0), 20, n(3), 30, 0, 11, n(6), 21, n(3), 31, 0);
  endblk();
  block('*D1', 1, 0, 0);
  ent('LINE', 'DIMS', 62, 0, 10, 0, 20, n(-15), 30, 0, 11, n(160), 21, n(-15), 31, 0);
  ent('MTEXT', 'DIMS', 62, 0, 10, n(80), 20, n(-13), 30, 0, 40, n(3.5), 71, 8, 1, '160');
  ent('POINT', 'Defpoints', 10, 0, 20, 0, 30, 0);
  endblk();
  g(0, 'ENDSEC');

  g(0, 'SECTION', 2, 'ENTITIES');
  owner = rec['*Model_Space'];
  ent('LWPOLYLINE', 'OUTLINE', 100, 'AcDbPolyline', 90, 8, 70, 1, 43, 0,
    10, n(5), 20, 0, 10, n(155), 20, 0, 42, t225, 10, n(160), 20, n(5), 10, n(160), 20, n(95), 42, t225,
    10, n(155), 20, n(100), 10, n(5), 20, n(100), 42, t225, 10, 0, 20, n(95), 10, 0, 20, n(5), 42, t225);
  for (const [x, y, rot, sx] of [[10, 10, 0, 1], [150, 10, 90, 1], [10, 90, 0, -1], [150, 90, 0, 1]]) {
    ent('INSERT', 'HOLES', 2, 'HOLE6', 10, n(x), 20, n(y), 30, 0, 41, sx, 42, 1, 50, rot);
  }
  ent('CIRCLE', 'HOLES', 10, n(55), 20, n(50), 30, 0, 40, n(15));
  ent('LWPOLYLINE', 'HOLES', 90, 4, 70, 1, 10, n(100), 20, n(45), 10, n(120), 20, n(45), 42, 1, 10, n(120), 20, n(55), 10, n(100), 20, n(55), 42, 1);
  ent('LINE', 'CENTER', 6, 'BYLAYER', 10, n(35), 20, n(50), 30, 0, 11, n(75), 21, n(50), 31, 0);
  ent('LINE', 'CENTER', 10, n(55), 20, n(30), 30, 0, 11, n(55), 21, n(70), 31, 0);
  ent('ARC', 'OUTLINE', 62, 3, 10, n(130), 20, n(80), 30, 0, 40, n(5), 50, 0, 51, 180);
  ent('DIMENSION', 'DIMS', 2, '*D1', 10, n(160), 20, n(-15), 30, 0, 70, 0);
  ent('TEXT', 'OUTLINE', 10, n(5), 20, n(105), 30, 0, 40, n(4), 1, 'MOUNT PLATE %%c30');
  ent('POINT', 'Defpoints', 10, n(200), 20, n(200), 30, 0);
  ent('HATCH', 'OUTLINE', 2, 'SOLID', 70, 1);
  g(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}
