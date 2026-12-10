/**
 * Display units, shared by every tool. Geometry is always kept in millimetres; units only
 * change how lengths, areas and volumes are written. Metric: mm, cm, m. Imperial: in, ft
 * (feet and inches). Precision is a step in the chosen unit (0.01) or, for inches, a
 * fraction (1/16, 1/32, 1/64).
 */

export type UnitSystem = 'metric' | 'imperial';
export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export type Precision = '1' | '0.1' | '0.01' | '0.001' | '0.0001' | '1/16' | '1/32' | '1/64';

export interface Units { system: UnitSystem; unit: LengthUnit; precision: Precision }

/** Millimetres per unit. ft is shown as feet and inches, so its sub-unit is the inch. */
export const MM_PER: Record<LengthUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export const METRIC_UNITS: LengthUnit[] = ['mm', 'cm', 'm'];
export const IMPERIAL_UNITS: LengthUnit[] = ['in', 'ft'];
export const METRIC_PRECISIONS: Precision[] = ['0.1', '0.01', '0.001'];
export const IMPERIAL_PRECISIONS: Precision[] = ['0.01', '0.001', '1/16', '1/32', '1/64'];

export const UNIT_NAMES: Record<LengthUnit, string> = { mm: 'Millimetres', cm: 'Centimetres', m: 'Metres', in: 'Inches', ft: 'Feet and inches' };
export const UNIT_LABELS: Record<LengthUnit, string> = { mm: 'mm', cm: 'cm', m: 'm', in: 'in', ft: 'ft + in' };

/** The default for a new part, and for a device that has never chosen. */
export const DEFAULT_UNITS: Units = { system: 'metric', unit: 'mm', precision: '0.01' };
export const DEFAULT_IMPERIAL: Units = { system: 'imperial', unit: 'in', precision: '0.001' };

export const systemOf = (u: LengthUnit): UnitSystem => (u === 'in' || u === 'ft' ? 'imperial' : 'metric');

/** Units a file states (mm, in, m...) shown the way a person expects: in → inches at 0.001. */
export function unitsFor(unit: LengthUnit): Units {
  if (unit === 'in') return DEFAULT_IMPERIAL;
  if (unit === 'ft') return { system: 'imperial', unit: 'ft', precision: '1/16' };
  return { system: 'metric', unit, precision: unit === 'mm' ? '0.01' : unit === 'cm' ? '0.001' : '0.001' };
}

/** Repairs units read from storage or a link: unknown values fall back to the default. */
export function normalizeUnits(u: Partial<Units> | null | undefined): Units {
  if (!u || !u.unit || !(u.unit in MM_PER)) return DEFAULT_UNITS;
  const system = systemOf(u.unit);
  const list = system === 'metric' ? METRIC_PRECISIONS : IMPERIAL_PRECISIONS;
  const precision = u.precision && list.includes(u.precision) ? u.precision : unitsFor(u.unit).precision;
  return { system, unit: u.unit, precision };
}

const isFraction = (p: Precision) => p.includes('/');
const decimals = (p: Precision) => (p === '1' ? 0 : p.split('.')[1]?.length ?? 2);

/** 12345.6 → "12 345.6" with a narrow no-break space between thousands. */
export function group(text: string): string {
  const [i, f] = text.split('.');
  const neg = i.startsWith('-');
  const g = (neg ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (neg ? '-' : '') + g + (f !== undefined ? '.' + f : '');
}

/** 1.296875 with 1/64 → "1 19/64". Reduced; whole numbers have no fraction. */
export function fraction(v: number, denom: number): string {
  const neg = v < 0;
  const n = Math.round(Math.abs(v) * denom);
  const whole = Math.floor(n / denom);
  let num = n % denom, den = denom;
  while (num && num % 2 === 0) { num /= 2; den /= 2; }
  const s = num ? `${whole ? whole + ' ' : ''}${num}/${den}` : String(whole);
  return (neg && n ? '-' : '') + s;
}

/** A length in mm as a number in the chosen unit, without the unit. ft gives 1′ 2 3/8″. */
export function formatNumber(mm: number, u: Units): string {
  const v = mm / MM_PER[u.unit];
  if (u.unit === 'ft') {
    const sign = mm < 0 ? '-' : '';
    const a = Math.abs(mm) / 25.4; // inches
    let ft = Math.floor(a / 12 + 1e-9);
    let rest = a - ft * 12;
    let inches = isFraction(u.precision) ? fraction(rest, Number(u.precision.split('/')[1])) : rest.toFixed(decimals(u.precision));
    if (parseFloat(inches) >= 12) { ft += 1; rest = 0; inches = isFraction(u.precision) ? '0' : (0).toFixed(decimals(u.precision)); }
    return `${sign}${ft}′ ${inches}″`;
  }
  if (isFraction(u.precision)) return fraction(v, Number(u.precision.split('/')[1]));
  return group(v.toFixed(decimals(u.precision)));
}

/** A length in mm with its unit: "120.00 mm", "4.724 in", "1′ 2 3/8″". */
export function formatLength(mm: number, u: Units): string {
  return u.unit === 'ft' ? formatNumber(mm, u) : `${formatNumber(mm, u)} ${u.unit}`;
}

/** Areas and volumes use the length unit squared or cubed (ft + in uses in). */
function powUnit(u: Units): LengthUnit { return u.unit === 'ft' ? 'in' : u.unit; }
const AREA_DEC: Record<LengthUnit, number> = { mm: 0, cm: 2, m: 6, in: 2, ft: 2 };
const VOL_DEC: Record<LengthUnit, number> = { mm: 0, cm: 2, m: 8, in: 2, ft: 2 };

export function formatArea(mm2: number, u: Units): string {
  const pu = powUnit(u), f = MM_PER[pu];
  return `${group((mm2 / f / f).toFixed(AREA_DEC[pu]))} ${pu}²`;
}

export function formatVolume(mm3: number, u: Units): string {
  const pu = powUnit(u), f = MM_PER[pu];
  return `${group((mm3 / f / f / f).toFixed(VOL_DEC[pu]))} ${pu}³`;
}

/** "120.00 × 80.00 × 40.00 mm" (ft + in writes each value with its marks). */
export function formatSize(mm: number[], u: Units): string {
  const parts = mm.map((v) => formatNumber(v, u));
  return u.unit === 'ft' ? parts.join(' × ') : `${parts.join(' × ')} ${u.unit}`;
}

/** Plain numbers in the chosen unit, for JSON and the command line (no rounding to precision). */
export function toUnit(mm: number, unit: LengthUnit): number { return mm / MM_PER[unit]; }

/**
 * Reads one length typed in the given unit and returns millimetres: 1.5, 1,5, 1-1/2, 1 1/2,
 * 3/16, and wall gauges 16ga / 14ga / 11ga (inches only). NaN when it can't be read.
 */
export const GAUGES_IN: Record<string, number> = { '18': 0.049, '16': 0.065, '14': 0.083, '13': 0.095, '12': 0.109, '11': 0.12, '10': 0.134, '7': 0.18 };
export function parseLength(text: string, unit: LengthUnit): number {
  const t = text.trim().toLowerCase().replace(',', '.');
  const ga = /^(\d+)\s*(ga|gauge)$/.exec(t);
  if (ga) return unit === 'in' && GAUGES_IN[ga[1]] !== undefined ? GAUGES_IN[ga[1]] * 25.4 : NaN;
  const mixed = /^(\d+)(?:\s+|-)(\d+)\/(\d+)$/.exec(t);
  let v: number;
  if (mixed) v = Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  else if (/^\d+\/\d+$/.test(t)) { const [a, b] = t.split('/').map(Number); v = a / b; }
  else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) v = Number(t);
  else return NaN;
  return Number.isFinite(v) ? v * MM_PER[unit === 'ft' ? 'in' : unit] : NaN;
}

/** "mm", "millimeter", "inch"... as written in files (3MF, STEP, DXF) to a LengthUnit. */
export function unitFromName(name: string): { unit: LengthUnit; scale: number } | null {
  const n = name.trim().toLowerCase();
  if (/^(mm|millimet(er|re)s?)$/.test(n)) return { unit: 'mm', scale: 1 };
  if (/^(cm|centimet(er|re)s?)$/.test(n)) return { unit: 'cm', scale: 10 };
  if (/^(m|met(er|re)s?)$/.test(n)) return { unit: 'm', scale: 1000 };
  if (/^(in|inch(es)?)$/.test(n)) return { unit: 'in', scale: 25.4 };
  if (/^(ft|foot|feet)$/.test(n)) return { unit: 'ft', scale: 304.8 };
  // shown in mm: microns are too small to be a display unit
  if (/^(um|µm|micron|micrometer|micrometre)s?$/.test(n)) return { unit: 'mm', scale: 0.001 };
  return null;
}
