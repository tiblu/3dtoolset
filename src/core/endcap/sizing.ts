/**
 * Square / rectangular tube end cap sizing.
 * A 1:1 port of parse_size / finger_layout / size_cap / check / summary from
 * the original Python reference (reference_cadquery.py, now only in git history at 06c5e11),
 * tested against its frozen output in fixtures/endcap/sizing.json.
 * No DOM, no I/O: runs in the browser (worker) and in Node (CLI).
 */

// ---------------- fixed design rules (mm) ----------------
export const PLUG_CLEARANCE = 0.5;     // per side, rigid plug body vs SMALLEST bore
export const BUMP_INTERFERENCE = 0.5;  // per side, finger bump vs LARGEST bore
export const HEAD_OVERHANG = 0.0;      // per side, extra beyond LARGEST outside
export const HEAD_CHAMFER = 1.0;       // on the visible (bed) edge
export const PLUG_WALL = 1.8;          // = finger thickness (4 x 0.45 mm lines)
export const SLOT_W = 1.5;             // slot between finger and rigid corner
export const WELD_GAP = 4.0;           // gap between the 2 fingers of a side (weld seam relief)
export const BUMP_LAND = 1.5;          // flat contact land height on bump
export const BUMP_LEAD = 5.0;          // lead-in ramp height
export const MAX_STRAIN = 0.009;       // target peak finger strain in the smallest bore (PETG)
export const MIN_FINGER_2 = 5.0;       // narrowest finger that still gets the 2-per-side layout
export const MAX_FINGER_W = 20.0;      // wider fingers just add insertion force
export const MIN_FINGER_1 = 6.0;       // single fingers narrower than this eat into the corner land
export const MIN_FINGER = 3.0;         // smallest finger that is still worth printing
export const LINE_W = 0.45;            // extrusion width used to count perimeters

/** Parameters that set a base value before anything is derived. */
export const BASE_PARAMS = [
  'tube_wall_nom', 'tube_OD_tol', 'tube_ID_tol', 'plug_clearance', 'bump_interference',
  'head_overhang', 'head_chamfer', 'plug_wall', 'slot_w', 'bump_land', 'bump_lead',
] as const;
/** Auto-sized values that can also be forced (apply to all sides). */
export const OVERRIDABLE = [
  'head_t', 'head_corner_r', 'plug_corner_r', 'plug_len', 'corner_land',
  'center_gap', 'fingers_per_side', 'finger_w',
] as const;
export const ALLOWED_OVERRIDES: readonly string[] = [...BASE_PARAMS, ...OVERRIDABLE].sort();

export type Overrides = Record<string, number>;

export interface FingerLayout { n: number; gap: number; fw: number; edge: number; flat: number }

export interface CapSize {
  tube_x: number; tube_y: number; tube_wall_nom: number;
  tube_OD_tol: number; tube_ID_tol: number;
  plug_clearance: number; bump_interference: number; head_overhang: number; head_chamfer: number;
  plug_wall: number; slot_w: number; bump_land: number; bump_lead: number;
  tube_ID_min_x: number; tube_ID_max_x: number; tube_OD_max_x: number; head_x: number; plug_x: number; bump_span_x: number;
  tube_ID_min_y: number; tube_ID_max_y: number; tube_OD_max_y: number; head_y: number; plug_y: number; bump_span_y: number;
  head_t: number; head_corner_r: number; plug_corner_r: number;
  bump_prot: number; defl_at_ID_min: number; defl_at_ID_max: number;
  plug_len: number;
  fingers_x: FingerLayout; fingers_y: FingerLayout;
  root_strain: number;
}

/** Input that can't be read (bad size text, unknown parameter...). */
export class InputError extends Error {
  readonly field: 'size' | 'tol' | 'overrides';
  constructor(message: string, field: 'size' | 'tol' | 'overrides' = 'size') { super(message); this.field = field; }
}

/** A valid input that can't make a buildable cap. `reasons` are the individual check() failures. */
export class BuildError extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super('Cannot build this cap:\n  - ' + reasons.join('\n  - '));
    this.reasons = reasons;
  }
}

/** Python's round(): halves go to the even neighbour. */
export function pyRound(x: number): number {
  const f = Math.floor(x);
  const diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

const floor1 = (x: number) => Math.floor(x * 10) / 10;

/** '70x70x4', '30 x 40 x 2', '70x4', '50x50x2,5' -> [outside X, outside Y, wall]. */
export function parseSize(text: string): [number, number, number] {
  const parts = text.trim().split(/\s*[xX*×]\s*/).filter((n) => n !== '');
  const nums = parts.map((n) => {
    const s = n.replace(',', '.');
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return NaN;
    return Number(s);
  });
  if (nums.length === 2) nums.splice(0, 0, nums[0]);
  if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n))) {
    throw new InputError(`Can't read tube size '${text}'. Use OUTSIDExOUTSIDExWALL, e.g. 70x70x4 or 30x40x2`, 'size');
  }
  return [nums[0], nums[1], nums[2]];
}

function fingerLayout(p: Pick<CapSize, 'plug_corner_r' | 'slot_w'>, plugLenSide: number, overrides: Overrides): FingerLayout {
  const ov = (key: string, def: number) => (key in overrides ? overrides[key] : def);
  const flat = plugLenSide - 2 * p.plug_corner_r;
  const half = flat / 2;
  const land = ov('corner_land', Math.min(4.5, Math.max(1.5, 0.075 * plugLenSide))); // rigid flat by each corner
  let gap = ov('center_gap', WELD_GAP);
  let n = 'fingers_per_side' in overrides ? overrides.fingers_per_side : null;
  const fw2 = floor1(half - land - p.slot_w - gap / 2);
  if (n === null) n = fw2 >= MIN_FINGER_2 ? 2 : 1;
  let fw: number; let edge: number;
  if (n === 2) {
    fw = ov('finger_w', Math.min(fw2, MAX_FINGER_W));
    edge = gap / 2 + fw;
  } else if (n === 1) {
    gap = 0.0;
    fw = floor1(2 * (half - land - p.slot_w));
    if (fw < MIN_FINGER_1) { // small tube: give up the corner land; slot may end <= 0.5 mm into the corner radius
      fw = floor1(Math.min(MIN_FINGER_1, 2 * (half - p.slot_w + 0.5)));
    }
    fw = ov('finger_w', fw);
    edge = fw / 2;
  } else {
    throw new InputError('fingers_per_side must be 1 or 2', 'overrides');
  }
  return { n, gap, fw, edge, flat };
}

/** Derive every cap dimension from the tube. Throws InputError or BuildError. */
export function sizeCap(tubeX: number, tubeY: number, tubeWall: number, odTol = 1.0, idTol = 1.0, overrides: Overrides = {}): CapSize {
  const base: Record<string, number> = {
    tube_wall_nom: tubeWall, tube_OD_tol: odTol, tube_ID_tol: idTol,
    plug_clearance: PLUG_CLEARANCE, bump_interference: BUMP_INTERFERENCE,
    head_overhang: HEAD_OVERHANG, head_chamfer: HEAD_CHAMFER, plug_wall: PLUG_WALL,
    slot_w: SLOT_W, bump_land: BUMP_LAND, bump_lead: BUMP_LEAD,
  };
  const unknown = Object.keys(overrides).filter((k) => !(k in base) && !(OVERRIDABLE as readonly string[]).includes(k)).sort();
  if (unknown.length) {
    throw new InputError(`Unknown parameter(s): ${unknown.join(', ')}. Allowed: ${ALLOWED_OVERRIDES.join(', ')}`, 'overrides');
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (!Number.isFinite(v)) throw new InputError(`${k} must be a number`, 'overrides');
    if (k in base) base[k] = v;
  }
  const ov = (key: string, def: number) => (key in overrides ? overrides[key] : def);
  const p = base as unknown as CapSize;

  const t = p.tube_wall_nom;
  p.tube_x = tubeX; p.tube_y = tubeY;
  const big = Math.max(tubeX, tubeY);
  if (!(t > 0) || Math.min(tubeX, tubeY) <= 2 * t) {
    throw new InputError('Wall must be > 0 and smaller than half the outside size', 'size');
  }
  const P = p as unknown as Record<string, number>;
  for (const [a, od] of [['x', tubeX], ['y', tubeY]] as const) {
    P[`tube_ID_min_${a}`] = od - 2 * t - p.tube_ID_tol;
    P[`tube_ID_max_${a}`] = od - 2 * t + p.tube_ID_tol;
    P[`tube_OD_max_${a}`] = od + p.tube_OD_tol;
    P[`head_${a}`] = P[`tube_OD_max_${a}`] + 2 * p.head_overhang;
    P[`plug_${a}`] = P[`tube_ID_min_${a}`] - 2 * p.plug_clearance;
    P[`bump_span_${a}`] = P[`tube_ID_max_${a}`] + 2 * p.bump_interference;
  }

  // Head: ~2t outer corner radius like cold-formed tube (EN 10219: 1.6t..2.4t)
  p.head_t = ov('head_t', Math.min(6, Math.max(3, pyRound(big / 25))));
  p.head_corner_r = ov('head_corner_r', Math.max(2.0, 2 * t));

  // Plug: corner radius clears the tube's inner corner radius (<= ~1.5t)
  p.plug_corner_r = ov('plug_corner_r', Math.max(1.5 * t + 1, p.plug_wall + 1));
  p.bump_prot = (p.bump_span_x - p.plug_x) / 2; // same on every side
  p.defl_at_ID_min = (p.bump_span_x - p.tube_ID_min_x) / 2;
  p.defl_at_ID_max = (p.bump_span_x - p.tube_ID_max_x) / 2;
  if (!(p.defl_at_ID_min > 0) || !(p.bump_prot > 0)) {
    // the reference fails here with a math domain error; say what is wrong instead
    throw new BuildError(['bump does not protrude (check tolerances / interference)']);
  }

  // Finger length: long enough to keep root strain <= MAX_STRAIN at full deflection,
  // and ~0.4 x tube size (max 40) so bigger caps sit deeper.
  const lEff = Math.sqrt(1.5 * p.plug_wall * p.defl_at_ID_min / MAX_STRAIN);
  const lStrain = Math.ceil(lEff + p.bump_lead + p.bump_land / 2);
  p.plug_len = ov('plug_len', Math.max(lStrain, pyRound(Math.min(0.4 * big, 40))));

  // Finger layout: walls facing +/-Y run along X (plug_x long), walls facing +/-X run along Y
  p.fingers_x = fingerLayout(p, p.plug_x, overrides);
  p.fingers_y = fingerLayout(p, p.plug_y, overrides);

  p.root_strain = 1.5 * p.plug_wall * p.defl_at_ID_min / (p.plug_len - p.bump_lead - p.bump_land / 2) ** 2;
  check(p);
  return p;
}

/** The reference's build checks, as a list of reasons. */
export function checkReasons(p: CapSize): string[] {
  const errs: string[] = [];
  if (p.plug_corner_r <= p.plug_wall) errs.push('plug_corner_r must be larger than plug_wall');
  for (const a of ['x', 'y'] as const) {
    const f = a === 'x' ? p.fingers_x : p.fingers_y;
    if (f.fw < MIN_FINGER) {
      errs.push(`tube too small for flexible fingers along ${a.toUpperCase()} (flat side of plug only ${f.flat.toFixed(1)} mm); try a smaller plug_corner_r or slot_w with --set`);
    } else if (f.edge > f.flat / 2 + 0.5 + 1e-6) {
      errs.push(`fingers + slots along ${a.toUpperCase()} are wider than the flat side of the plug`);
    }
  }
  if (p.plug_len - p.bump_lead - p.bump_land - p.bump_prot <= 0) errs.push('plug_len too short for the bump');
  if (p.head_corner_r <= p.head_chamfer || 2 * p.head_corner_r >= Math.min(p.head_x, p.head_y)) errs.push('head_corner_r out of range');
  if (p.bump_prot <= 0) errs.push('bump does not protrude (check tolerances / interference)');
  return errs;
}

export function check(p: CapSize): void {
  const errs = checkReasons(p);
  if (errs.length) throw new BuildError(errs);
}

/** Python's '{:g}' for the values this tool prints. */
export function fmtG(v: number): string {
  if (v === 0) return '0';
  const s = v.toPrecision(6);
  if (s.includes('e')) {
    const [m, e] = s.split('e');
    const mm = m.includes('.') ? m.replace(/0+$/, '').replace(/\.$/, '') : m;
    const ee = Number(e);
    return `${mm}e${ee < 0 ? '-' : '+'}${String(Math.abs(ee)).padStart(2, '0')}`;
  }
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** Same text as the reference's summary(). */
export function summary(p: CapSize): string {
  const fingers = (f: FingerLayout) => `${f.n} x ${fmtG(f.fw)} wide` + (f.n === 2 ? `, ${fmtG(f.gap)} centre gap` : ', no weld-seam gap');
  const xy = (k: 'plug' | 'bump_span' | 'head') => {
    const P = p as unknown as Record<string, number>;
    return `${P[k + '_x'].toFixed(2)} x ${P[k + '_y'].toFixed(2)}`;
  };
  return (
    `Tube ${fmtG(p.tube_x)}x${fmtG(p.tube_y)}x${fmtG(p.tube_wall_nom)}: ` +
    `bore ${fmtG(p.tube_ID_min_x)}..${fmtG(p.tube_ID_max_x)} x ${fmtG(p.tube_ID_min_y)}..${fmtG(p.tube_ID_max_y)}, ` +
    `outside up to ${fmtG(p.tube_OD_max_x)} x ${fmtG(p.tube_OD_max_y)}\n` +
    `Plug body ${xy('plug')}, across bumps ${xy('bump_span')}, head ${xy('head')} x ${fmtG(p.head_t)} thick\n` +
    `Plug length ${fmtG(p.plug_len)}, corner R${fmtG(p.plug_corner_r)} (head R${fmtG(p.head_corner_r)})\n` +
    `Fingers per side: walls along X ${fingers(p.fingers_x)}; walls along Y ${fingers(p.fingers_y)}\n` +
    `Finger deflection ${p.defl_at_ID_max.toFixed(2)} (largest bore) .. ${p.defl_at_ID_min.toFixed(2)} ` +
    `(smallest bore), root strain ~${(p.root_strain * 100).toFixed(2)} %`
  );
}

/** Perimeters needed so a finger prints solid. */
export function perimeters(p: CapSize): number {
  return Math.ceil(p.plug_wall / LINE_W - 1e-9);
}
