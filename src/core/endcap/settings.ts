/**
 * End cap settings: what the user (or a script) chooses, how it maps to the reference
 * sizing, and the shared names used by the app link and the command line.
 */
import { ALLOWED_OVERRIDES, BuildError, type CapSize, fmtG, InputError, type Overrides, parseSize, perimeters, sizeCap } from './sizing.ts';
import { downloadName } from '../tools.ts';
import { DEFAULT_MATERIAL, type Material, material as findMaterial, MATERIALS, type MaterialKey } from './materials.ts';

export const TOOL_SLUG = 'square-tube-end-cap';

export type Grip = 'stiff' | 'standard';
export type View = '3d' | 'dims';

export interface EndCapSettings {
  /** Tube size as typed: 70x70x4, 30x40x2, 70x4 ... */
  size: string;
  odTol: number;
  idTol: number;
  material: MaterialKey;
  /** The grip preset the overrides start from. With any override the grip shows as Custom. */
  fit: Grip;
  /** Advanced values, by the reference's parameter names. */
  overrides: Overrides;
  view: View;
}

export const DEFAULT_SETTINGS: EndCapSettings = {
  size: '70x70x4', odTol: 1, idTol: 1, material: DEFAULT_MATERIAL, fit: 'stiff', overrides: {}, view: '3d',
};

/** README "Stiff version": thicker fingers, more interference, plug length pinned to the standard value. */
export const STIFF = { plug_wall: 2.25, bump_interference: 0.7 } as const;

export interface Fix { label: string; patch: Partial<EndCapSettings> }
export interface Notice { level: 'warning' | 'info'; title: string; text: string; fixes: Fix[] }

export interface Resolved {
  ok: true;
  settings: EndCapSettings;
  tube: [number, number, number];
  p: CapSize;
  /** The overrides passed to the sizing: preset + the user's own. */
  overrides: Overrides;
  fit: Grip;                      // effective preset (Stiff falls back to Standard when the material can't take it)
  grip: 'Stiff' | 'Standard' | 'Custom';
  material: Material;
  strain: number;                 // root strain, fraction
  strainOk: boolean;
  gripAllowed: Record<Grip, boolean>;
  gripStrain: Record<Grip, number | null>;
  stiffBlocked: boolean;          // the user picked Stiff but the material can't take it
  perimeters: number;
  fileName: string;
  notices: Notice[];
}

export interface Unresolved {
  ok: false;
  settings: EndCapSettings;
  kind: 'input' | 'build';
  field: 'size' | 'tol' | 'overrides';
  message: string;
  reasons: string[];              // plain-language reasons (build errors)
}

const lEffNeeded = (p: CapSize, limit: number) => Math.sqrt(1.5 * p.plug_wall * p.defl_at_ID_min / limit);
/** Shortest plug that keeps the root strain within `limit`. */
export function plugLenForStrain(p: CapSize, limit: number): number {
  return Math.ceil(lEffNeeded(p, limit) + p.bump_lead + p.bump_land / 2);
}

function presetOverrides(fit: Grip, tube: [number, number, number], s: EndCapSettings): Overrides {
  if (fit === 'standard') return {};
  // pin plug_len to what the standard cap gets, so the thicker fingers keep their extra stiffness
  const std = sizeCap(tube[0], tube[1], tube[2], s.odTol, s.idTol, withoutKeys(s.overrides, Object.keys(STIFF)));
  return { ...STIFF, plug_len: std.plug_len };
}

function withoutKeys(o: Overrides, keys: string[]): Overrides {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
}

function plainReason(r: string): string {
  let m = /^tube too small for flexible fingers along ([XY]) \(flat side of plug only ([\d.]+) mm\)/.exec(r);
  if (m) return `The flat side of the plug is only ${m[2]} mm along ${m[1]}. Fingers need at least 3 mm. Lower the plug corner radius or slot width in Advanced, or use a bigger tube.`;
  m = /^fingers \+ slots along ([XY])/.exec(r);
  if (m) return `The fingers and slots along ${m[1]} are wider than the flat side of the plug. Make the fingers narrower or use 1 finger per side.`;
  if (r.startsWith('plug_corner_r must be larger')) return 'The plug corner radius must be larger than the finger thickness.';
  if (r.startsWith('plug_len too short')) return 'The plug is too short for the bump. Make the plug longer.';
  if (r.startsWith('head_corner_r out of range')) return 'The head corner radius is out of range: larger than the chamfer, smaller than half the head.';
  if (r.startsWith('bump does not protrude')) return 'The bumps don\'t reach past the plug. Check the tolerances and the bump interference.';
  return r;
}

/** 3dtoolset_square-tube-end-cap_size-70x70x4_tol-1,1_mat-petg_fit-stiff[_plug_len-30...]: every
 *  parameter, as in the link. `fit` is the grip actually used (Stiff falls back for some materials). */
export function fileName(s: EndCapSettings, tube: [number, number, number], fit: Grip): string {
  return downloadName(TOOL_SLUG, [
    ['size', `${fmtG(tube[0])}x${fmtG(tube[1])}x${fmtG(tube[2])}`],
    ['tol', `${fmtG(s.odTol)},${fmtG(s.idTol)}`],
    ['mat', s.material],
    ['fit', fit],
    ...Object.keys(s.overrides).sort().map((k): [string, string] => [k, fmtG(s.overrides[k])]),
  ]);
}

function tryStrain(tube: [number, number, number], s: EndCapSettings, fit: Grip): number | null {
  try {
    return sizeCap(tube[0], tube[1], tube[2], s.odTol, s.idTol, { ...presetOverrides(fit, tube, s), ...s.overrides }).root_strain;
  } catch { return null; }
}

/** Everything the UI and the CLI show, from the settings. Never throws. */
export function resolve(settings: EndCapSettings): Resolved | Unresolved {
  const s = { ...settings, overrides: { ...settings.overrides } };
  const fail = (kind: Unresolved['kind'], field: Unresolved['field'], message: string, reasons: string[] = []): Unresolved =>
    ({ ok: false, settings: s, kind, field, message, reasons });
  const mat = findMaterial(s.material);
  if (!mat) return fail('input', 'overrides', `Unknown material '${s.material}'. Use one of: ${MATERIALS.map((m) => m.key).join(', ')}`);
  if (!(s.odTol >= 0) || !(s.idTol >= 0)) return fail('input', 'tol', 'Tolerances must be 0 or more.');
  let tube: [number, number, number];
  try { tube = parseSize(s.size); } catch (e) { return fail('input', 'size', (e as Error).message); }

  try {
    const gripStrain = { standard: tryStrain(tube, s, 'standard'), stiff: tryStrain(tube, s, 'stiff') };
    const gripAllowed = {
      standard: true,
      stiff: gripStrain.stiff !== null && gripStrain.stiff <= mat.strainLimit + 1e-9,
    };
    const stiffBlocked = s.fit === 'stiff' && !gripAllowed.stiff;
    const fit: Grip = stiffBlocked ? 'standard' : s.fit;
    const overrides = { ...presetOverrides(fit, tube, s), ...s.overrides };
    const p = sizeCap(tube[0], tube[1], tube[2], s.odTol, s.idTol, overrides);
    const custom = Object.keys(s.overrides).length > 0;
    const strain = p.root_strain;
    const strainOk = strain <= mat.strainLimit + 1e-9;
    const notices: Notice[] = [];

    if (!strainOk) {
      const pct = (strain * 100).toFixed(2);
      const lim = (mat.strainLimit * 100).toFixed(1);
      const fixes: Fix[] = [];
      const longer = plugLenForStrain(p, mat.strainLimit);
      if (longer > p.plug_len && longer <= 80) {
        fixes.push({ label: `Use longer fingers (${longer} mm)`, patch: { overrides: { ...s.overrides, plug_len: longer } } });
      }
      const petg = findMaterial('petg')!;
      if (mat.key !== 'petg' && strain <= petg.strainLimit) fixes.push({ label: 'Print in PETG', patch: { material: 'petg' } });
      const severe = strain > 2 * mat.strainLimit;
      notices.push({
        level: 'warning',
        title: severe ? 'Fingers may crack or stay bent' : `${custom ? 'This grip' : fit === 'stiff' ? 'Stiff' : 'Standard'} is a bit much for ${mat.name}`,
        text: `It bends the fingers ${pct} %, ${severe ? 'more than twice' : 'over'} the ${lim} % limit for ${mat.name}. They may crack or lose grip over time. Longer fingers bend less.`,
        fixes,
      });
    }
    for (const [axis, f] of [['X', p.fingers_x], ['Y', p.fingers_y]] as const) {
      if (f.n === 1) {
        notices.push({
          level: 'info',
          title: `No weld-seam gap on the walls along ${axis}`,
          text: `Those walls have one finger, centred. If your tube has an inside weld bead there, grind it flush at the tube end.`,
          fixes: [],
        });
      }
    }
    return {
      ok: true, settings: s, tube, p, overrides, fit,
      grip: custom ? 'Custom' : fit === 'stiff' ? 'Stiff' : 'Standard',
      material: mat, strain, strainOk, gripAllowed, gripStrain, stiffBlocked,
      perimeters: perimeters(p), fileName: fileName(s, tube, fit), notices,
    };
  } catch (e) {
    if (e instanceof BuildError) return fail('build', 'size', 'This cap can\'t be built', e.reasons.map(plainReason));
    if (e instanceof InputError) return fail('input', e.field, e.message);
    return fail('build', 'size', 'This cap can\'t be built', [String((e as Error).message ?? e)]);
  }
}

// ---------------- link and command line: one set of names ----------------

export const LINK_VERSION = 1;

/** Query string for the app link: size, tol, mat, fit, [view], [overrides], v. */
export function toQuery(s: EndCapSettings): string {
  const q = new URLSearchParams();
  q.set('size', s.size.trim());
  q.set('tol', `${fmtG(s.odTol)},${fmtG(s.idTol)}`);
  q.set('mat', s.material);
  q.set('fit', s.fit);
  for (const k of Object.keys(s.overrides).sort()) q.set(k, fmtG(s.overrides[k]));
  if (s.view !== '3d') q.set('view', s.view);
  q.set('v', String(LINK_VERSION));
  return q.toString().replace(/%2C/gi, ',');
}

const num = (v: string) => Number(v.trim().replace(',', '.'));

/** Parse a tolerance: '1' (both) or '1,0.5' (outside,inside). In links and commands the comma
 *  always separates the two values; decimals use a dot. */
export function parseTol(text: string): [number, number] {
  const nums = text.split(/[,;\s]+/).filter(Boolean).map((t) => Number(t));
  if (nums.length === 1 && Number.isFinite(nums[0])) return [nums[0], nums[0]];
  if (nums.length === 2 && nums.every(Number.isFinite)) return [nums[0], nums[1]];
  throw new InputError(`Can't read tolerance '${text}'. Use one number for both, or outside,inside: 1 or 1,0.5`, 'tol');
}

/** Settings from link / command-line options. Unknown keys are reported, not ignored. */
export function fromOptions(opts: Record<string, string>, base: EndCapSettings = DEFAULT_SETTINGS): { settings: EndCapSettings; errors: string[] } {
  const s: EndCapSettings = { ...base, overrides: { ...base.overrides } };
  const errors: string[] = [];
  for (const [k, raw] of Object.entries(opts)) {
    const v = raw.trim();
    switch (k) {
      case 'size': s.size = v; break;
      case 'tol': try { [s.odTol, s.idTol] = parseTol(v); } catch (e) { errors.push((e as Error).message); } break;
      case 'od-tol': case 'od_tol': s.odTol = num(v); break;
      case 'id-tol': case 'id_tol': s.idTol = num(v); break;
      case 'mat': case 'material': {
        const m = findMaterial(v);
        if (m) s.material = m.key; else errors.push(`Unknown material '${v}'. Use one of: ${MATERIALS.map((x) => x.key).join(', ')}`);
        break;
      }
      case 'fit': case 'grip':
        if (v === 'stiff' || v === 'standard') s.fit = v; else errors.push(`Unknown fit '${v}'. Use stiff or standard.`);
        break;
      case 'view': if (v === '3d' || v === 'dims') s.view = v; break;
      case 'v': break;
      default:
        if (ALLOWED_OVERRIDES.includes(k)) {
          const n = num(v);
          if (Number.isFinite(n)) s.overrides[k] = k === 'fingers_per_side' ? Math.round(n) : n;
          else errors.push(`${k} must be a number, got '${v}'`);
        } else {
          errors.push(`Unknown option '${k}'`);
        }
    }
  }
  return { settings: s, errors };
}

export function fromQuery(query: string, base: EndCapSettings = DEFAULT_SETTINGS) {
  const opts: Record<string, string> = {};
  new URLSearchParams(query).forEach((v, k) => { opts[k] = v; });
  return fromOptions(opts, base);
}

/** The command line that makes the same files. */
export function toCommand(s: EndCapSettings, formats: string[] = ['stl']): string {
  const parts = ['npx', '3dtoolset', TOOL_SLUG, '--size', s.size.trim(),
    '--tol', `${fmtG(s.odTol)},${fmtG(s.idTol)}`,
    '--material', s.material, '--fit', s.fit];
  for (const k of Object.keys(s.overrides).sort()) parts.push('--set', `${k}=${fmtG(s.overrides[k])}`);
  parts.push('--format', formats.join(','));
  return parts.map((x) => (/^[\w.,=:/@%+-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`)).join(' ');
}
