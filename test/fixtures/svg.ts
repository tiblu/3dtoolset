/**
 * An SVG version of the mounting plate, written the way Inkscape and laser-cutting tools do:
 * mm page with a viewBox, layers as groups, a <style> rule, <use> for repeated holes.
 *  - Outline layer: 160 × 100 rect with rx 5 (length 480 + 10π, area 16 000 − (4 − π)·25)
 *  - Holes layer: 4 × Ø6 by <use>, a Ø30 path of two arcs, a 30 × 10 slot (arcs), and a
 *    Ø16 circle written as four Béziers, all red through class "cut"
 *  - Notes layer, hidden: one line
 * The plate's lower left corner lands at (20, 15) mm in drawing coordinates (y up).
 */
export function plateSvg(width = '200mm', height = '130mm'): string {
  const k = 8 * 0.5522847498;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- made for 3D Toolset tests -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${width}" height="${height}" viewBox="0 0 200 130">
  <style>.cut { stroke: #ff0000; fill: none } .thin{stroke-width:0.1}</style>
  <defs><circle id="hole" cx="0" cy="0" r="3"/></defs>
  <g inkscape:groupmode="layer" inkscape:label="Outline" transform="translate(20,15)">
    <rect x="0" y="0" width="160" height="100" rx="5" fill="none" stroke="black"/>
    <text x="0" y="-4" font-size="4.2" fill="#000">MOUNT PLATE &amp; Co</text>
  </g>
  <g inkscape:groupmode="layer" inkscape:label="Holes" transform="translate(20,15)" class="cut">
    <use xlink:href="#hole" x="10" y="10"/><use href="#hole" x="150" y="10"/>
    <use href="#hole" x="10" y="90"/><use href="#hole" x="150" y="90"/>
    <path class="cut" d="M70,50a15,15 0 1,0 -30,0a15 15 0 1 0 30 0z"/>
    <path class="cut thin" d="M100 45h20a5 5 0 0 1 0 10H100a5 5 0 01 0-10z"/>
    <path class="cut" d="M 88 20 C 88 ${20 + k} ${80 + k} 28 80 28 C ${80 - k} 28 72 ${20 + k} 72 20 S ${80 - k} 12 80 12 C ${80 + k} 12 88 ${20 - k} 88 20 Z"/>
  </g>
  <g inkscape:groupmode="layer" inkscape:label="Notes" style="display:none">
    <line x1="0" y1="0" x2="10" y2="0" stroke="blue"/>
  </g>
  <rect x="0" y="0" width="200" height="130" fill="white"/>
</svg>
`;
}
