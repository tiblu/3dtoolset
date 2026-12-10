/**
 * A minimal IGES file for tests: one flat bilinear B-spline surface (entity 128), W × H in
 * the given unit (IGES unit flag 1 = inch, 2 = mm). Fixed 80-column records: S, G, D, P, T.
 */
export function igesPatch(w: number, h: number, unit: 'in' | 'mm'): string {
  const rec = (text: string, letter: string, n: number) => text.padEnd(72).slice(0, 72) + letter + String(n).padStart(7, '0');
  const h$ = (s: string) => `${s.length}H${s}`;
  const S = [rec('3D Toolset test patch', 'S', 1)];
  const g = [',', ';'].map(h$).concat([h$('patch'), h$('patch.igs'), h$('3D Toolset'), h$('1'), '32', '38', '6', '308', '15', h$('patch'), '1.0',
    unit === 'in' ? '1' : '2', h$(unit === 'in' ? 'INCH' : 'MM'), '1', '1.0', h$('20261210.120000'), '0.0001', '1000.0', h$('test'), h$('test'), '11', '0']).join(',') + ';';
  const G: string[] = [];
  for (let i = 0; i < g.length; i += 72) G.push(rec(g.slice(i, i + 72), 'G', G.length + 1));
  const params = ['128', '1', '1', '1', '1', '0', '0', '1', '0', '0', '0.', '0.', '1.', '1.', '0.', '0.', '1.', '1.', '1.', '1.', '1.', '1.',
    '0.', '0.', '0.', `${w}`, '0.', '0.', '0.', `${h}`, '0.', `${w}`, `${h}`, '0.', '0.', '1.', '0.', '1.'].join(',') + ';';
  const P: string[] = [];
  for (let i = 0; i < params.length; i += 64) P.push(params.slice(i, i + 64).padEnd(64) + '1'.padStart(8) + 'P' + String(P.length + 1).padStart(7, '0'));
  const f8 = (...v: (string | number)[]) => v.map((x) => String(x).padStart(8)).join('');
  const D = [rec(f8(128, 1, 0, 0, 0, 0, 0, 0, '00000000'), 'D', 1), rec(f8(128, 0, 0, P.length, 0, '', '', 'PATCH', 0), 'D', 2)];
  const T = [rec(`S${String(S.length).padStart(7, '0')}G${String(G.length).padStart(7, '0')}D${String(D.length).padStart(7, '0')}P${String(P.length).padStart(7, '0')}`, 'T', 1)];
  return [...S, ...G, ...D, ...P, ...T].join('\n') + '\n';
}
