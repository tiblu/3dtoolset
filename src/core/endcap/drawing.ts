/**
 * Dimension drawings of the cap as SVG strings: A = plan section at the bump peak,
 * B = vertical section through a finger. Every dimension is a hoverable group: SMIL <set>
 * turns it white with a lime glow and shows lime dots on the points it measures between.
 * Pure string output: used by the web app and by the CLI (--drawing).
 */
import type { CapSize } from './sizing.ts';

const PART = '#FF8A1F', PARTF = 'rgba(255, 138, 31, 0.16)';
const DIM = '#7D8794', TXT = '#C9CFD6', KEY = '#96DB02', HOV = '#FFFFFF';
const MINB = '#FF7A90', MAXB = '#5AB0FF', OD = '#5C6570';
const FONT = 'JetBrains Mono, ui-monospace, monospace';

type Pt = [number, number];

/**
 * Dimensions that can be edited on the drawing. Each one sets a sizing parameter (an override,
 * the same as Advanced). Sizes that are derived (head, plug, across bumps, bump height) move
 * their base parameter by the change, so the typed size is what the cap gets.
 */
export interface DimEdit {
  /** What the editor calls it. */
  label: string;
  /** The override it sets. */
  param: string;
  /** The size as drawn. */
  value: (p: CapSize) => number;
  /** The parameter value that gives the size `v`. */
  toParam: (v: number, p: CapSize) => number;
}
const direct = (label: string, param: keyof CapSize): DimEdit =>
  ({ label, param, value: (p) => p[param] as number, toParam: (v) => v });
/** param moves by (v - size) / k: k = 2 when the size grows on both sides. */
const derived = (label: string, param: keyof CapSize, size: (p: CapSize) => number, k: number): DimEdit =>
  ({ label, param, value: size, toParam: (v, p) => (p[param] as number) + (v - size(p)) / k });
export const DIM_EDITS: Record<string, DimEdit> = {
  head_x: derived('Head along X', 'head_overhang', (p) => p.head_x, 2),
  head_y: derived('Head along Y', 'head_overhang', (p) => p.head_y, 2),
  bump_span_x: derived('Across bumps along X', 'bump_interference', (p) => p.bump_span_x, 2),
  bump_span_y: derived('Across bumps along Y', 'bump_interference', (p) => p.bump_span_y, 2),
  plug_x: derived('Plug along X', 'plug_clearance', (p) => p.plug_x, -2),
  plug_y: derived('Plug along Y', 'plug_clearance', (p) => p.plug_y, -2),
  bump_prot: derived('Bump height', 'bump_interference', (p) => p.bump_prot, 1),
  finger_w: { label: 'Finger width', param: 'finger_w', value: (p) => p.fingers_x.fw, toParam: (v) => v },
  center_gap: { label: 'Weld-seam gap', param: 'center_gap', value: (p) => p.fingers_x.gap, toParam: (v) => v },
  slot_w: direct('Slot width', 'slot_w'),
  plug_wall: direct('Finger thickness', 'plug_wall'),
  plug_corner_r: direct('Plug corner radius', 'plug_corner_r'),
  head_corner_r: direct('Head corner radius', 'head_corner_r'),
  head_t: direct('Head thickness', 'head_t'),
  plug_len: direct('Plug length', 'plug_len'),
  bump_lead: direct('Bump lead-in', 'bump_lead'),
  bump_land: direct('Bump land', 'bump_land'),
  head_chamfer: direct('Head chamfer', 'head_chamfer'),
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** 64.4, 15, 1.5 (at most 2 decimals, no trailing zeros) */
export const fmt = (v: number) => String(Number(v.toFixed(2)));
const f1 = (v: number) => v.toFixed(1);

class Sheet {
  out: string[] = [];
  private n = 0;
  private g: string | null = null;
  readonly S: number; readonly ox: number; readonly oy: number; readonly pref: string;
  /** Mark dimensions with data-edit, for the app's inline editor. Off for files. */
  editable = false;
  constructor(S: number, ox: number, oy: number, pref: string, W: number, H: number) {
    // ids must not contain '-': SMIL reads it as a time offset in begin="id.mouseover"
    this.S = S; this.ox = ox; this.oy = oy; this.pref = pref.replace(/[^A-Za-z0-9_]/g, '');
    this.out.push(`<defs><filter id="${this.pref}glow" filterUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><feDropShadow dx="0" dy="0" stdDeviation="2.2" flood-color="#96DB02" flood-opacity="0.9"></feDropShadow></filter></defs>`);
  }
  /** px → mm */
  px(v: number) { return v / this.S; }
  P(x: number, y: number): Pt { return [this.ox + x * this.S, this.oy - y * this.S]; }
  poly(pts: Pt[], stroke = PART, fill = PARTF, w = 1.4, dash?: string) {
    const d = pts.map(([x, y]) => this.P(x, y)).map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ');
    this.out.push(`<polygon points="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${w}" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}></polygon>`);
  }
  line(x1: number, y1: number, x2: number, y2: number, stroke = DIM, w = 0.8, dash?: string) {
    const [a, b] = this.P(x1, y1), [c, d] = this.P(x2, y2);
    this.out.push(`<line x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}" stroke="${stroke}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ''}></line>`);
  }
  private sets(attr: string, to: string) {
    return `<set attributeName="${attr}" to="${to}" begin="${this.g}.mouseover" end="${this.g}.mouseout"></set>`;
  }
  text(x: number, y: number, s: string, o: { fill?: string; anchor?: 'start' | 'middle' | 'end'; dx?: number; dy?: number; weight?: number; size?: number; hover?: boolean } = {}) {
    const { fill = TXT, anchor = 'middle', dx = 0, dy = 0, weight = 400, size = 12, hover = false } = o;
    let [a, b] = this.P(x, y); a += dx; b += dy;
    const st = hover && this.g ? this.sets('fill', HOV) : '';
    this.out.push(`<text x="${a.toFixed(1)}" y="${b.toFixed(1)}" text-anchor="${anchor}" fill="${fill}" font-size="${size}" font-weight="${weight}" font-family="${FONT}">${esc(s)}${st}</text>`);
    if (hover && this.g) {
      const w = s.length * 7.3 + 10;
      const x0 = anchor === 'middle' ? a - w / 2 : anchor === 'start' ? a - 5 : a - w + 5;
      this.out.push(`<rect x="${x0.toFixed(1)}" y="${(b - 14).toFixed(1)}" width="${w.toFixed(1)}" height="19" fill="#000" fill-opacity="0"></rect>`);
    }
  }
  private tick(x: number, y: number) {
    const [a, b] = this.P(x, y); const r = 4 * Math.SQRT1_2;
    this.out.push(`<line x1="${(a - r).toFixed(1)}" y1="${(b + r).toFixed(1)}" x2="${(a + r).toFixed(1)}" y2="${(b - r).toFixed(1)}" stroke="currentColor" stroke-width="1.4"></line>`);
  }
  private hit(x1: number, y1: number, x2: number, y2: number, w = 10) {
    const [a, b] = this.P(x1, y1), [c, d] = this.P(x2, y2);
    this.out.push(`<line x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}" stroke="#000" stroke-opacity="0" stroke-width="${w}"></line>`);
  }
  private open(color: string, title: string, edit?: string) {
    this.g = `${this.pref}d${++this.n}`;
    const ed = this.editable && edit ? ` data-edit="${edit}"` : '';
    const t = ed ? `${title}. Click to change it.` : title;
    this.out.push(`<g id="${this.g}" color="${color}" tabindex="0"${ed} style="cursor: ${ed ? 'pointer' : 'default'}"><title>${esc(t)}</title>`);
    this.out.push(this.sets('color', HOV) + this.sets('filter', `url(#${this.pref}glow)`));
  }
  private close(ends: Pt[]) {
    for (const [x, y] of ends) {
      const [a, b] = this.P(x, y);
      this.out.push(`<circle cx="${a.toFixed(1)}" cy="${b.toFixed(1)}" r="3.5" fill="${KEY}" stroke="#0B0D10" stroke-width="1.5" opacity="0">${this.sets('opacity', '1')}</circle>`);
    }
    this.out.push('</g>'); this.g = null;
  }
  hdim(x1: number, x2: number, yref1: number, yref2: number, y: number, label: string, o: { color?: string; tcol?: string; below?: boolean; weight?: number; title: string; edit?: string }) {
    const { color = DIM, tcol = TXT, below = false, weight = 400, title, edit } = o;
    this.open(color, title, edit);
    const ye = y + this.px(below ? -6 : 6);
    this.line(x1, yref1, x1, ye, 'currentColor', 0.6); this.hit(x1, yref1, x1, ye, 6);
    this.line(x2, yref2, x2, ye, 'currentColor', 0.6); this.hit(x2, yref2, x2, ye, 6);
    this.line(x1, y, x2, y, 'currentColor', 0.9); this.tick(x1, y); this.tick(x2, y); this.hit(x1, y, x2, y);
    this.text((x1 + x2) / 2, y, label, { fill: tcol, dy: below ? 16 : -6, weight, hover: true });
    this.close([[x1, yref1], [x2, yref2]]);
  }
  vdim(y1: number, y2: number, xref1: number, xref2: number, x: number, label: string, o: { color?: string; tcol?: string; left?: boolean; weight?: number; title: string; edit?: string }) {
    const { color = DIM, tcol = TXT, left = true, weight = 400, title, edit } = o;
    this.open(color, title, edit);
    const xe = x + this.px(left ? -6 : 6);
    this.line(xref1, y1, xe, y1, 'currentColor', 0.6); this.hit(xref1, y1, xe, y1, 6);
    this.line(xref2, y2, xe, y2, 'currentColor', 0.6); this.hit(xref2, y2, xe, y2, 6);
    this.line(x, y1, x, y2, 'currentColor', 0.9); this.tick(x, y1); this.tick(x, y2); this.hit(x, y1, x, y2);
    this.text(x, (y1 + y2) / 2, label, { fill: tcol, anchor: left ? 'end' : 'start', dx: left ? -7 : 7, dy: 4, weight, hover: true });
    this.close([[xref1, y1], [xref2, y2]]);
  }
  leader(x: number, y: number, tx: number, ty: number, label: string, title: string, anchor: 'start' | 'end' = 'start', edit?: string) {
    this.open(DIM, title, edit);
    this.line(x, y, tx, ty, 'currentColor', 0.8); this.hit(x, y, tx, ty, 8);
    const [a, b] = this.P(x, y);
    this.out.push(`<circle cx="${a.toFixed(1)}" cy="${b.toFixed(1)}" r="2" fill="currentColor"></circle>`);
    this.text(tx, ty, label, { anchor, dx: anchor === 'start' ? 4 : -4, dy: 4, hover: true });
    this.close([[x, y]]);
  }
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 10): Pt[] {
  const pts: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const a = ((a0 + ((a1 - a0) * k) / n) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function rrect(hx: number, hy: number, r: number, n = 8): Pt[] {
  r = Math.min(r, hx, hy);
  const pts: Pt[] = [];
  for (const [cx, cy, a] of [[hx - r, hy - r, 0], [-hx + r, hy - r, 90], [-hx + r, -hy + r, 180], [hx - r, -hy + r, 270]] as const) {
    pts.push(...arc(cx, cy, r, a, a + 90, n));
  }
  return pts;
}
const rect = (hx: number, hy: number): Pt[] => [[hx, hy], [-hx, hy], [-hx, -hy], [hx, -hy]];

/** Finger extents along a wall, as [from, to] pairs. */
function fingerSpans(f: CapSize['fingers_x']): [number, number][] {
  return f.n === 2 ? [[f.gap / 2, f.edge], [-f.edge, -f.gap / 2]] : [[-f.edge, f.edge]];
}
const fingerCentre = (f: CapSize['fingers_x']) => (f.n === 2 ? f.gap / 2 + f.fw / 2 : 0);

function svg(W: number, H: number, label: string, body: string[]): string {
  return `<svg viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" width="100%" style="display: block; max-width: ${W.toFixed(0)}px" role="group" aria-label="${esc(label)}">${body.join('')}</svg>`;
}

/** A · plan section at the bump peak, looking down on the plug. */
export function planSvg(p: CapSize, idPrefix = 'pl', editable = false): string {
  const hx = p.head_x / 2, hy = p.head_y / 2, qx = p.plug_x / 2, qy = p.plug_y / 2;
  const w = p.plug_wall, prot = p.bump_prot, cr = p.plug_corner_r;
  const square = Math.abs(p.head_x - p.head_y) < 1e-6;
  const S = Math.min(11, 355 / Math.max(p.head_x, p.head_y));
  const W = p.head_x * S + 205 + (square ? 0 : 140);
  const H = p.head_y * S + 165 + (square ? 0 : 30);
  const s = new Sheet(S, 112.5 + hx * S, 88.5 + hy * S, idPrefix, W, H);
  s.editable = editable;
  const px = (v: number) => s.px(v);

  // tube references: outside max / min (dotted grey), bore max (blue) / min (red)
  const odMin = [(p.tube_x - p.tube_OD_tol) / 2, (p.tube_y - p.tube_OD_tol) / 2];
  for (const [ax, ay, col, dash] of [
    [p.tube_OD_max_x / 2, p.tube_OD_max_y / 2, OD, '2 4'], [odMin[0], odMin[1], OD, '2 4'],
    [p.tube_ID_max_x / 2, p.tube_ID_max_y / 2, MAXB, '5 4'], [p.tube_ID_min_x / 2, p.tube_ID_min_y / 2, MINB, '5 4'],
  ] as const) s.poly(rect(ax, ay), col, 'none', 1, dash);
  s.poly(rrect(hx, hy, p.head_corner_r), '#4A525C', 'none', 1); // head outline, below the cut

  // rigid corners
  const slx = Math.min(p.fingers_x.edge + p.slot_w, qx - cr);
  const sly = Math.min(p.fingers_y.edge + p.slot_w, qy - cr);
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]] as const) {
    const outer: Pt[] = [[slx, qy], ...arc(qx - cr, qy - cr, cr, 90, 0), [qx, sly]];
    const inner: Pt[] = [[qx - w, sly], ...arc(qx - cr, qy - cr, Math.max(cr - w, 0.01), 0, 90), [slx, qy - w]];
    s.poly([...outer, ...inner].map(([x, y]) => [sx * x, sy * y] as Pt));
  }
  // fingers with the bump, cut at the bump peak
  for (const [a, b] of fingerSpans(p.fingers_x)) for (const sg of [1, -1]) {
    s.poly([[a, sg * (qy - w)], [b, sg * (qy - w)], [b, sg * (qy + prot)], [a, sg * (qy + prot)]]);
  }
  for (const [a, b] of fingerSpans(p.fingers_y)) for (const sg of [1, -1]) {
    s.poly([[sg * (qx - w), a], [sg * (qx - w), b], [sg * (qx + prot), b], [sg * (qx + prot), a]]);
  }

  // dimensions
  const fyc = fingerCentre(p.fingers_y), fxc = fingerCentre(p.fingers_x);
  s.hdim(-hx, hx, hy, hy, hy + px(57.5), square ? `head ${fmt(p.head_x)}` : `head ${fmt(p.head_x)} × ${fmt(p.head_y)}`,
    { title: `Head: ${fmt(p.head_x)} × ${fmt(p.head_y)} mm, edge to edge. Covers a tube up to ${fmt(p.tube_OD_max_x)} × ${fmt(p.tube_OD_max_y)} mm outside.`, edit: 'head_x' });
  s.hdim(-(qx + prot), qx + prot, fyc, fyc, hy + px(27.5), `across bumps ${fmt(p.bump_span_x)}`, {
    color: KEY, tcol: KEY, weight: 600,
    title: `Across bumps: ${fmt(p.bump_span_x)} mm, bump peak to bump peak. Bigger than the largest bore (${fmt(p.tube_ID_max_x)}), so the fingers always grip.`,
    edit: 'bump_span_x',
  });
  s.vdim(-qy, qy, -(qx - cr), -(qx - cr), -(hx + px(27.5)), `plug ${f1(p.plug_y)}`, {
    title: `Plug body: ${f1(p.plug_y)} mm, outer face to outer face. Clears the smallest bore (${fmt(p.tube_ID_min_y)}).`, edit: 'plug_y',
  });
  if (!square) {
    s.vdim(-(qy + prot), qy + prot, fxc, fxc, hx + px(27.5), `across bumps ${fmt(p.bump_span_y)}`, {
      left: false, color: KEY, tcol: KEY, weight: 600,
      title: `Across bumps along Y: ${fmt(p.bump_span_y)} mm. Bigger than the largest bore (${fmt(p.tube_ID_max_y)}).`, edit: 'bump_span_y',
    });
  }
  // finger chain on the -Y wall
  const fx = p.fingers_x, yc = -(hy + px(32.5)), yr = -(qy + prot);
  const fwT = `Finger width: ${fmt(fx.fw)} mm`;
  if (fx.n === 2) {
    s.hdim(fx.gap / 2, fx.edge, yr, yr, yc, fmt(fx.fw), { below: true, title: fwT, edit: 'finger_w' });
    s.hdim(-fx.gap / 2, fx.gap / 2, yr, yr, yc, fmt(fx.gap), { below: true, title: `Weld-seam gap: ${fmt(fx.gap)} mm between the two fingers, in the middle of the wall`, edit: 'center_gap' });
    s.hdim(-fx.edge, -fx.gap / 2, yr, yr, yc, fmt(fx.fw), { below: true, title: fwT, edit: 'finger_w' });
  } else {
    s.hdim(-fx.edge, fx.edge, yr, yr, yc, fmt(fx.fw), { below: true, title: `${fwT}, one finger centred on the wall (no weld-seam gap)`, edit: 'finger_w' });
  }
  if (!square) {
    s.hdim(-qx, qx, -(qy - cr), -(qy - cr), -(hy + px(62.5)), `plug ${f1(p.plug_x)}`, {
      below: true, title: `Plug body along X: ${f1(p.plug_x)} mm. Clears the smallest bore (${fmt(p.tube_ID_min_x)}).`, edit: 'plug_x',
    });
  }
  s.leader(Math.max(fx.edge + p.slot_w / 2, 0), -(qy - 0.5), Math.max(fx.edge + p.slot_w, 0) + px(32.5), -(hy + px(22.5)), `slot ${fmt(p.slot_w)}`,
    `Slot: ${fmt(p.slot_w)} mm between a finger and the rigid corner, so the finger can flex`, 'start', 'slot_w');
  const c45 = Math.SQRT1_2;
  s.leader(qx - cr + cr * c45, qy - cr + cr * c45, hx + px(22.5), hy + px(22.5), `R${fmt(cr)}`, `Plug corner radius: ${fmt(cr)} mm`, 'start', 'plug_corner_r');
  const R = p.head_corner_r;
  s.leader(-(hx - R + R * c45), hy - R + R * c45, -(hx + px(32.5)), hy + px(22.5), `R${fmt(R)}`, `Head corner radius: ${fmt(R)} mm`, 'end', 'head_corner_r');
  s.leader(qx - w / 2, fyc + 0.5, qx - w - px(45), fyc - px(20), `wall ${fmt(w)}`, `Finger thickness: ${fmt(w)} mm`, 'end', 'plug_wall');
  if ((qx - w) * 2 * S > 330) s.text(0, -px(30), 'section at bump peak', { fill: DIM });

  return svg(W, H, `Plan section at the bump peak: head ${fmt(p.head_x)} × ${fmt(p.head_y)}, across bumps ${fmt(p.bump_span_x)} × ${fmt(p.bump_span_y)}, plug ${f1(p.plug_x)} × ${f1(p.plug_y)}, fingers ${fmt(fx.fw)} wide, slots ${fmt(p.slot_w)}, plug corner R${fmt(cr)}, head corner R${fmt(R)}, wall ${fmt(w)}`, s.out);
}

/** B · vertical section through a finger on the walls facing ±X, print orientation. */
export function sectionSvg(p: CapSize, idPrefix = 'se', editable = false): string {
  const hx = p.head_x / 2, qx = p.plug_x / 2, w = p.plug_wall, prot = p.bump_prot;
  const ht = p.head_t, T = ht + p.plug_len;
  const zLandTop = T - p.bump_lead, zLandBot = zLandTop - p.bump_land, zBot = zLandBot - prot;
  const S = Math.min(11, 355 / Math.max(p.head_x, p.head_y));
  const W = p.head_x * S + 205, H = T * S + 145;
  const s = new Sheet(S, W / 2 - 10, H - 52, idPrefix, W, H);
  s.editable = editable;
  const px = (v: number) => s.px(v);
  const c = p.head_chamfer;

  for (const sg of [1, -1]) {
    s.line(sg * p.tube_ID_min_x / 2, ht, sg * p.tube_ID_min_x / 2, T + px(25), MINB, 1, '5 4');
    s.line(sg * p.tube_ID_max_x / 2, ht, sg * p.tube_ID_max_x / 2, T + px(25), MAXB, 1, '5 4');
  }
  s.poly([[-(hx - c), 0], [hx - c, 0], [hx, c], [hx, ht], [-hx, ht], [-hx, c]]);
  for (const sg of [1, -1]) {
    s.poly([[sg * (qx - w), ht], [sg * qx, ht], [sg * qx, zBot], [sg * (qx + prot), zLandBot], [sg * (qx + prot), zLandTop], [sg * qx, T], [sg * (qx - w), T]]);
  }
  s.vdim(0, ht, hx, hx, hx + px(27.5), fmt(ht), { left: false, title: `Head thickness: ${fmt(ht)} mm`, edit: 'head_t' });
  s.vdim(ht, T, qx, qx, hx + px(27.5), `plug ${fmt(p.plug_len)}`, { left: false, title: `Plug length: ${fmt(p.plug_len)} mm, from the head to the finger tips. This is how deep the cap goes into the tube.`, edit: 'plug_len' });
  s.vdim(zLandTop, T, -qx, -qx, -(hx + px(22.5)), fmt(p.bump_lead), { title: `Bump lead-in: ${fmt(p.bump_lead)} mm ramp at the finger tip that guides the cap into the tube`, edit: 'bump_lead' });
  s.vdim(zLandBot, zLandTop, -(qx + prot), -(qx + prot), -(hx + px(47.5)), fmt(p.bump_land), { title: `Bump land: ${fmt(p.bump_land)} mm flat top of the bump, the part that presses on the tube wall`, edit: 'bump_land' });
  s.hdim(-(qx + prot), -qx, T, T, T + px(20), fmt(prot), { color: KEY, tcol: KEY, title: `Bump height: ${fmt(prot)} mm out from the finger face`, edit: 'bump_prot' });
  s.leader(-(qx - w / 2), ht + px(45), -qx + px(70), ht + px(25), `wall ${fmt(w)}`, `Finger thickness: ${fmt(w)} mm`, 'start', 'plug_wall');
  s.leader(-(qx + prot / 2), (zBot + zLandBot) / 2, -qx + px(70), zLandBot - px(22.5), '45° max overhang', 'Underside of the bump is at 45°, so it prints without supports');
  s.leader(hx - c / 2, c / 2, hx + px(42.5), -px(30), `chamfer ${fmt(c)}`, `Chamfer: ${fmt(c)} mm on the bed edge of the head, against elephant foot`, 'start', 'head_chamfer');
  if ((qx - w) * 2 * S > 360) s.text(px(30), ht + px(55), 'section through a finger', { fill: DIM });

  return svg(W, H, `Vertical section through a finger: head ${fmt(ht)} thick, plug ${fmt(p.plug_len)} long, ${fmt(T)} overall; bump protrudes ${fmt(prot)} with a ${fmt(p.bump_lead)} mm lead-in and ${fmt(p.bump_land)} mm land; wall ${fmt(w)}; underside of bump at 45 degrees`, s.out);
}
