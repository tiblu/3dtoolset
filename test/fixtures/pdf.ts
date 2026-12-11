/**
 * A small vector PDF for tests: the flange bracket drawn at 1:2 on A4 landscape, as a CAD
 * program would plot it. Coordinates are written in mm on paper and turned into points by
 * a `cm` at the start, the way many plotters do.
 *  - plate outline 60 × 40 mm on paper (120 × 80 at 1:2), lower left at (40, 60)
 *  - four Ø4 holes (Ø8 real), each four Bézier quarter circles; one through its own `cm`
 *  - boss Ø20 (Ø40 real) at the plate centre, drawn with `re`-free curves
 *  - a 0.5 mm-wide red centre line, a grey filled arrowhead, a white page background fill
 *  - title block text "SCALE 1:2", "Sheet 1 of 2"; page 2 holds one 100 mm line
 */
const K = 0.5522847498;

function circle(cx: number, cy: number, r: number): string {
  const k = r * K;
  return `${cx + r} ${cy} m ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} c ${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} c `
    + `${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} c ${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} c h S`;
}

/** `rotate`: the first page's /Rotate (how viewers turn it on screen) */
export function flangePdf(rotate = 0): Uint8Array {
  const pt = 72 / 25.4;
  const page1 = [
    // white page background (should not be drawn on a dark screen)
    `1 1 1 rg 0 0 842 595 re f`,
    `q ${pt} 0 0 ${pt} 0 0 cm 0.25 w 0 0 0 RG`,
    `40 60 m 100 60 l 100 100 l 40 100 l h S`,
    circle(46, 66, 2), circle(94, 66, 2), circle(46, 94, 2),
    `q 1 0 0 1 94 94 cm ${circle(0, 0, 2)} Q`,
    circle(70, 80, 10),
    `1 0 0 RG 70 65 m 70 95 l S`,
    `0.5 g 110 80 m 116 82 l 116 78 l h f`,
    `Q`,
    `BT /F1 10 Tf 1 0 0 1 600 60 Tm (SCALE 1:2) Tj ET`,
    `BT /F1 8 Tf 1 0 0 1 600 45 Tm (Sheet 1 of 2) Tj ET`,
  ].join('\n');
  const page2 = `q ${pt} 0 0 ${pt} 0 0 cm 0 0 0 RG 20 20 m 120 20 l S Q`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595]${rotate ? ` /Rotate ${rotate}` : ''} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${page1.length} >>\nstream\n${page1}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 7 0 R >>',
    `<< /Length ${page2.length} >>\nstream\n${page2}\nendstream`,
  ];
  let s = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(s.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(s);
}
