/** Test helpers for STEP files. */

/**
 * The same STEP solid in an inch file: every length divided by 25.4 and the length unit
 * swapped for CONVERSION_BASED_UNIT('INCH'). Good enough for the planes, lines, circles and
 * cylinders our test parts use.
 */
export function stepToInch(text: string): string {
  const R = (v: number) => { let s = String(+(v / 25.4).toPrecision(15)).replace('e', 'E'); if (!/[.E]/.test(s)) s += '.'; else if (/E/.test(s) && !/\./.test(s.split('E')[0])) s = s.replace('E', '.E'); return s; };
  const inch = text
    .replace(/CARTESIAN_POINT\('([^']*)',\(([^)]*)\)\)/g, (_m: string, n: string, c: string) => `CARTESIAN_POINT('${n}',(${c.split(',').map((v) => R(Number(v))).join(',')}))`)
    .replace(/CIRCLE\('([^']*)',#(\d+),([0-9.E+-]+)\)/g, (_m: string, n: string, a: string, r: string) => `CIRCLE('${n}',#${a},${R(Number(r))})`)
    .replace(/CYLINDRICAL_SURFACE\('([^']*)',#(\d+),([0-9.E+-]+)\)/g, (_m: string, n: string, a: string, r: string) => `CYLINDRICAL_SURFACE('${n}',#${a},${R(Number(r))})`)
    .replace(/\( LENGTH_UNIT\(\) NAMED_UNIT\(\*\) SI_UNIT\(\.MILLI\.,\.METRE\.\) \)/, "( CONVERSION_BASED_UNIT('INCH',#9001) LENGTH_UNIT() NAMED_UNIT(#9002) )");
  return inch.replace(/ENDSEC;\s*END-ISO/, "#9001 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9003);\n#9002 = DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);\n#9003 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );\nENDSEC;\nEND-ISO");
}
