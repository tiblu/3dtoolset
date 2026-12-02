import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, fromOptions, fromQuery, resolve, toCommand, toQuery } from '../src/core/endcap/settings.ts';
import { endCapReport } from '../src/core/endcap/report.ts';

describe('link and command line', () => {
  it('round-trips settings through the link', () => {
    const s = { ...DEFAULT_SETTINGS, size: '30x40x2', odTol: 0.5, idTol: 1, material: 'asa' as const, fit: 'standard' as const, overrides: { plug_len: 31, finger_w: 8 }, view: 'dims' as const };
    const q = toQuery(s);
    expect(q).toBe('size=30x40x2&tol=0.5,1&mat=asa&fit=standard&finger_w=8&plug_len=31&view=dims&v=1');
    expect(fromQuery(q).settings).toEqual(s);
  });
  it('makes the command with the same option names', () => {
    expect(toCommand({ ...DEFAULT_SETTINGS, overrides: { plug_len: 30 } }, ['stl', 'step']))
      .toBe('npx 3dtoolset square-tube-end-cap --size 70x70x4 --tol 1,1 --material petg --fit stiff --set plug_len=30 --format stl,step');
  });
  it('reports unknown options instead of ignoring them', () => {
    expect(fromOptions({ sizee: '70x70x4' }).errors).toEqual(["Unknown option 'sizee'"]);
    expect(fromOptions({ mat: 'nylon' }).errors[0]).toMatch(/Unknown material/);
  });
});

describe('file names', () => {
  it('are 3dtoolset_<tool>_ followed by every parameter', () => {
    const name = (s: Partial<typeof DEFAULT_SETTINGS>) => { const r = resolve({ ...DEFAULT_SETTINGS, ...s }); if (!r.ok) throw 0; return r.fileName; };
    expect(name({})).toBe('3dtoolset_square-tube-end-cap_size-70x70x4_tol-1,1_mat-petg_fit-stiff');
    // size is written as parsed; the grip is the one actually used; overrides sorted
    expect(name({ size: ' 30 X 40 × 2,5 ', odTol: 0.5, material: 'pla', overrides: { plug_len: 30, finger_w: 8 } }))
      .toBe('3dtoolset_square-tube-end-cap_size-30x40x2.5_tol-0.5,1_mat-pla_fit-standard_finger_w-8_plug_len-30');
  });
});

describe('materials and grips', () => {
  it('Stiff is the default and fine for PETG', () => {
    const r = resolve(DEFAULT_SETTINGS);
    if (!r.ok) throw 0;
    expect(r.grip).toBe('Stiff');
    expect(r.strain * 100).toBeCloseTo(1.16, 2);
    expect(r.perimeters).toBe(5);
    expect(r.notices).toEqual([]);
  });
  it('PLA falls back to Standard and offers longer fingers', () => {
    const r = resolve({ ...DEFAULT_SETTINGS, material: 'pla' });
    if (!r.ok) throw 0;
    expect(r.stiffBlocked).toBe(true);
    expect(r.grip).toBe('Standard');
    expect(r.strain * 100).toBeCloseTo(0.82, 2);
    const w = r.notices.find((n) => n.level === 'warning')!;
    expect(w.fixes.map((f) => f.label)).toEqual(['Use longer fingers (30 mm)', 'Print in PETG']);
    const fixed = resolve({ ...r.settings, ...w.fixes[0].patch });
    if (!fixed.ok) throw 0;
    expect(fixed.grip).toBe('Custom');
    expect(fixed.p.plug_len).toBe(30);
    expect(fixed.strain * 100).toBeCloseTo(0.69, 2);
    expect(fixed.strainOk).toBe(true);
  });
  it('ABS and ASA block Stiff but take Standard', () => {
    for (const material of ['abs', 'asa'] as const) {
      const r = resolve({ ...DEFAULT_SETTINGS, material });
      if (!r.ok) throw 0;
      expect(r.gripAllowed.stiff).toBe(false);
      expect(r.strainOk).toBe(true);
    }
  });
  it('explains caps that cannot be built', () => {
    const r = resolve({ ...DEFAULT_SETTINGS, size: '16x16x2' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('build');
    expect(r.reasons[0]).toMatch(/only 2.0 mm along X/);
    const bad = resolve({ ...DEFAULT_SETTINGS, size: '70-70-4' });
    expect(bad.ok || bad.kind).toBe('input');
  });
  it('report has the numbers the UI shows', () => {
    const r = resolve(DEFAULT_SETTINGS); if (!r.ok) throw 0;
    const rep = endCapReport(r, 28316.4);
    expect(rep.cap.overall).toEqual({ x: 71, y: 71, z: 31 });
    expect(rep.fit.bore.x).toEqual([61, 63]);
    expect(rep.printing.weightGrams).toBeCloseTo(35.96, 1);
    expect(rep.url).toBe('https://tiblu.github.io/3dtoolset/#/square-tube-end-cap?size=70x70x4&tol=1,1&mat=petg&fit=stiff&v=1');
  });
});
