/**
 * SVG drawings for the CAD Viewer: paths, lines, polylines, polygons, rects, circles,
 * ellipses, text and <use>, with transforms, styles (attributes, style="", simple <style>
 * rules) and Inkscape/Illustrator layers. Units: an absolute width/height (mm, cm, in, pt,
 * pc) with a viewBox says what a user unit is; otherwise user units are CSS pixels, 96 per
 * inch by the SVG standard. Output is in mm, y up.
 */
import type { P2, RawDoc, RawEnt, RawLayer } from './drawing.ts';
import { IDENTITY, matApply, matMul, PathBuilder, type Mat } from './paths.ts';
import { ReadError } from './readers.ts';

// ---------- a small XML reader ----------
export interface XNode { tag: string; attrs: Record<string, string>; kids: XNode[]; text: string }
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unent = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m);

export function parseXml(src: string): XNode {
  const root: XNode = { tag: '#root', attrs: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1 && top.tag === m[2]) stack.pop(); else { const i = stack.map((n) => n.tag).lastIndexOf(m[2]); if (i > 0) stack.length = i; } }
    else if (m[3]) {
      const attrs: Record<string, string> = {};
      const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a: RegExpExecArray | null;
      while ((a = ar.exec(m[4]))) attrs[a[1]] = unent(a[2] ?? a[3] ?? '');
      const node: XNode = { tag: m[3].replace(/^svg:/, ''), attrs, kids: [], text: '' };
      top.kids.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += unent(m[6]);
  }
  return root;
}

// ---------- styles ----------
const NAMED: Record<string, number> = {
  black: 0, white: 0xffffff, red: 0xff0000, lime: 0x00ff00, green: 0x008000, blue: 0x0000ff, cyan: 0x00ffff, aqua: 0x00ffff,
  magenta: 0xff00ff, fuchsia: 0xff00ff, yellow: 0xffff00, gray: 0x808080, grey: 0x808080, silver: 0xc0c0c0, maroon: 0x800000,
  olive: 0x808000, navy: 0x000080, purple: 0x800080, teal: 0x008080, orange: 0xffa500, darkgray: 0xa9a9a9, darkgrey: 0xa9a9a9,
  lightgray: 0xd3d3d3, lightgrey: 0xd3d3d3, brown: 0xa52a2a,
};
/** CSS colour → 0xRRGGBB, null for none, undefined when unknown */
export function cssColor(v: string | undefined, current = 0): number | null | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent') return null;
  if (s === 'currentcolor') return current;
  if (s.startsWith('url(')) return 0x808080;
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) { const h = m[1]; return h.length === 3 || h.length === 4 ? parseInt(h[0] + h[0] + h[1] + h[1] + h[2] + h[2], 16) : parseInt(h.slice(0, 6), 16); }
  m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)/.exec(s);
  if (m) { const c = (x: string, p: string) => Math.max(0, Math.min(255, Math.round(p ? Number(x) * 2.55 : Number(x)))); return (c(m[1], m[2]) << 16) | (c(m[3], m[4]) << 8) | c(m[5], m[6]); }
  return NAMED[s];
}

interface Style { stroke: string; fill: string; color: string; display: string; visibility: string; dash: string; fontSize: string; anchor: string }
const PROP: Record<string, keyof Style> = { stroke: 'stroke', fill: 'fill', color: 'color', display: 'display', visibility: 'visibility', 'stroke-dasharray': 'dash', 'font-size': 'fontSize', 'text-anchor': 'anchor' };

function cssRules(root: XNode): { sel: string; decl: Record<string, string> }[] {
  const out: { sel: string; decl: Record<string, string> }[] = [];
  const walk = (n: XNode) => {
    if (n.tag === 'style') {
      const css = n.text.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const r of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const decl = declarations(r[2]);
        for (const sel of r[1].split(',')) out.push({ sel: sel.trim(), decl });
      }
    }
    n.kids.forEach(walk);
  };
  walk(root);
  return out;
}
const declarations = (s: string) => Object.fromEntries(s.split(';').map((d) => d.split(':')).filter((d) => d.length >= 2).map(([k, ...v]) => [k.trim().toLowerCase(), v.join(':').trim()]));

/** near-white: paper colour, left out (backgrounds, masks) */
const isWhite = (c: number) => ((c >> 16) & 255) > 240 && ((c >> 8) & 255) > 240 && (c & 255) > 240;

// ---------- units ----------
const ABS: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, q: 0.25 };
const PX = 25.4 / 96;
function length(v: string | undefined): { mm: number; abs: boolean } | null {
  if (!v) return null;
  const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]), u = m[2].toLowerCase();
  if (u === '%' || u === 'em' || u === 'ex') return null;
  return u in ABS ? { mm: n * ABS[u], abs: true } : { mm: n * PX, abs: false };
}
const num = (v: string | undefined, d = 0) => { const x = parseFloat(v ?? ''); return Number.isFinite(x) ? x : d; };

export function parseTransform(s: string | undefined): Mat {
  let m: Mat = IDENTITY;
  if (!s) return m;
  for (const t of s.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const a = t[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let n: Mat = IDENTITY;
    switch (t[1]) {
      case 'matrix': n = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case 'translate': n = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]; break;
      case 'scale': n = [a[0], 0, 0, a[1] ?? a[0], 0, 0]; break;
      case 'rotate': {
        const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s2 = Math.sin(r), cx = a[1] ?? 0, cy = a[2] ?? 0;
        n = [c, s2, -s2, c, cx - c * cx + s2 * cy, cy - s2 * cx - c * cy];
        break;
      }
      case 'skewX': n = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': n = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    m = matMul(m, n);
  }
  return m;
}

// ---------- path data ----------
export function drawPathData(pb: PathBuilder, d: string) {
  // a cursor over the string: arc flags are single characters and may touch ("a5 5 0 015 5")
  let pos = 0;
  const skip = () => { while (pos < d.length && /[\s,]/.test(d[pos])) pos++; };
  const numRe = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
  const isNum = () => { skip(); return pos < d.length && /[-+.\d]/.test(d[pos]); };
  const n = () => { skip(); numRe.lastIndex = pos; const m = numRe.exec(d); if (!m) return NaN; pos = numRe.lastIndex; return Number(m[0]); };
  const flag = () => { skip(); const c = d[pos]; if (c === '0' || c === '1') { pos++; return Number(c); } return NaN; };
  let cmd = '', x = 0, y = 0, sx = 0, sy = 0, lcx = 0, lcy = 0, lq: P2 | null = null;
  for (;;) {
    skip();
    if (pos >= d.length) break;
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(d[pos])) cmd = d[pos++];
    else if (!cmd || !isNum()) break;
    const rel = cmd === cmd.toLowerCase() && cmd !== 'z' ? 1 : 0;
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (C) {
      case 'M': { x = ox + n(); y = oy + n(); pb.moveTo(x, y); sx = x; sy = y; cmd = rel ? 'l' : 'L'; lq = null; lcx = x; lcy = y; break; }
      case 'L': x = ox + n(); y = oy + n(); pb.lineTo(x, y); lcx = x; lcy = y; lq = null; break;
      case 'H': x = ox + n(); pb.lineTo(x, y); lcx = x; lcy = y; lq = null; break;
      case 'V': y = oy + n(); pb.lineTo(x, y); lcx = x; lcy = y; lq = null; break;
      case 'C': { const x1 = ox + n(), y1 = oy + n(), x2 = ox + n(), y2 = oy + n(); const ex = ox + n(), ey = oy + n(); pb.curveTo(x1, y1, x2, y2, ex, ey); lcx = x2; lcy = y2; x = ex; y = ey; lq = null; break; }
      case 'S': { const x1 = 2 * x - lcx, y1 = 2 * y - lcy, x2 = ox + n(), y2 = oy + n(), ex = ox + n(), ey = oy + n(); pb.curveTo(x1, y1, x2, y2, ex, ey); lcx = x2; lcy = y2; x = ex; y = ey; lq = null; break; }
      case 'Q': { const x1 = ox + n(), y1 = oy + n(), ex = ox + n(), ey = oy + n(); pb.quadTo(x1, y1, ex, ey); lq = [x1, y1]; x = ex; y = ey; lcx = x; lcy = y; break; }
      case 'T': { const q: P2 = lq ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y]; const ex = ox + n(), ey = oy + n(); pb.quadTo(q[0], q[1], ex, ey); lq = q; x = ex; y = ey; lcx = x; lcy = y; break; }
      case 'A': { const rx = n(), ry = n(), rot = n(), large = flag(), sweep = flag(); const ex = ox + n(), ey = oy + n(); pb.arcTo(rx, ry, rot, !!large, !!sweep, ex, ey); x = ex; y = ey; lcx = x; lcy = y; lq = null; break; }
      case 'Z': pb.close(); x = sx; y = sy; lcx = x; lcy = y; lq = null; cmd = ''; break;
      default: pos++;
    }
    if (Number.isNaN(x) || Number.isNaN(y)) break;
  }
}

// ---------- the drawing ----------
export function readSvg(data: Uint8Array): RawDoc {
  const text = new TextDecoder('utf-8').decode(data);
  if (!/<svg[\s>]/i.test(text.slice(0, 20000))) throw new ReadError("This file isn't an SVG drawing.");
  const root = parseXml(text);
  const svg = findFirst(root, 'svg');
  if (!svg) throw new ReadError("This file isn't an SVG drawing.");
  const vb = (svg.attrs.viewBox ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
  const W = length(svg.attrs.width), H = length(svg.attrs.height);
  let sx = PX, sy = PX, minx = 0, miny = 0, vbh: number;
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    [minx, miny] = vb;
    vbh = vb[3];
    if (W && H) { sx = W.mm / vb[2]; sy = H.mm / vb[3]; } else if (W) sx = sy = W.mm / vb[2]; else if (H) sx = sy = H.mm / vb[3];
  } else vbh = H ? H.mm / PX : 0;
  const absolute = !!(W?.abs || H?.abs);
  // user units → mm, y up
  const base: Mat = [sx, 0, 0, -sy, -minx * sx, (miny + vbh) * sy];
  const rules = cssRules(root);
  const ids = new Map<string, XNode>();
  const index = (n: XNode) => { if (n.attrs.id) ids.set(n.attrs.id, n); n.kids.forEach(index); };
  index(root);

  const ents: RawEnt[] = [];
  const layers = new Map<string, RawLayer>();
  let images = 0;
  const layerOf = (name: string, off = false) => {
    if (!layers.has(name)) layers.set(name, { name, color: 7, off, frozen: false, plot: true, linetype: 'CONTINUOUS' });
    return name;
  };
  const styleOf = (n: XNode, parent: Style): Style => {
    const st: Style = { ...parent, display: 'inline' };
    const apply = (decl: Record<string, string>) => { for (const [k, v] of Object.entries(decl)) if (PROP[k] && v !== 'inherit') st[PROP[k]] = v; };
    for (const [k, v] of Object.entries(n.attrs)) if (PROP[k] && v !== 'inherit') st[PROP[k]] = v;
    const classes = (n.attrs.class ?? '').split(/\s+/).filter(Boolean);
    for (const r of rules) if (r.sel === n.tag || (r.sel.startsWith('.') && classes.includes(r.sel.slice(1))) || (r.sel.startsWith('#') && r.sel.slice(1) === n.attrs.id)) apply(r.decl);
    if (n.attrs.style) apply(declarations(n.attrs.style));
    return st;
  };
  const tol = 0.005; // mm

  const walk = (n: XNode, m: Mat, st0: Style, layer: string, depth: number) => {
    if (depth > 64) return;
    if (/^(defs|clipPath|mask|pattern|marker|symbol|style|metadata|title|desc|script|linearGradient|radialGradient|filter|foreignObject)$/.test(n.tag) || n.tag.includes(':')) return;
    const st = styleOf(n, st0);
    const isLayer = n.tag === 'g' && (n.attrs['inkscape:groupmode'] === 'layer' || (depth === 1 && !!(n.attrs['inkscape:label'] || n.attrs.id)));
    if (st.display === 'none' && !isLayer) return;
    if (isLayer) layer = layerOf(n.attrs['inkscape:label'] || n.attrs.id || 'Layer', st.display === 'none');
    const M = matMul(m, parseTransform(n.attrs.transform));
    const draw = (fn: (pb: PathBuilder) => void, closedShape: boolean) => {
      if (st.visibility === 'hidden' || st.visibility === 'collapse') return;
      const cur = cssColor(st.color) ?? 0;
      const stroke = cssColor(st.stroke ?? 'none', cur), fill = cssColor(st.fill ?? 'black', cur);
      const c = stroke ?? (closedShape ? fill : null) ?? (stroke === undefined ? 0 : null);
      if (c === null || c === undefined || isWhite(c)) return;
      const pb = new PathBuilder(matMul(base, M), tol);
      fn(pb);
      const b: Record<string, unknown> = { layer: layerOf(layer) };
      if (c !== 0) b.rgb = c;
      if (st.dash && st.dash !== 'none') b.linetype = 'DASHED';
      for (const e of pb.entities(b as Omit<RawEnt, 't'>)) ents.push(e);
    };
    const a = n.attrs;
    switch (n.tag) {
      case 'svg': case 'g': case '#root': case 'a': case 'switch':
        for (const k of n.kids) walk(k, n.tag === 'svg' && depth > 0 ? matMul(M, [1, 0, 0, 1, num(a.x), num(a.y)]) : M, st, layer, depth + 1);
        return;
      case 'use': {
        const ref = (a.href ?? a['xlink:href'] ?? '').replace(/^#/, '');
        const t = ids.get(ref);
        if (t && t !== n) {
          const MM = matMul(M, [1, 0, 0, 1, num(a.x), num(a.y)]);
          if (t.tag === 'symbol') for (const k of t.kids) walk(k, MM, st, layer, depth + 1);
          else walk(t, MM, st, layer, depth + 1);
        }
        return;
      }
      case 'path': if (a.d) draw((pb) => drawPathData(pb, a.d), true); return;
      case 'line': draw((pb) => { pb.moveTo(num(a.x1), num(a.y1)); pb.lineTo(num(a.x2), num(a.y2)); }, false); return;
      case 'polyline': case 'polygon': {
        const p = (a.points ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
        if (p.length < 4) return;
        draw((pb) => { pb.moveTo(p[0], p[1]); for (let k = 2; k + 1 < p.length; k += 2) pb.lineTo(p[k], p[k + 1]); if (n.tag === 'polygon') pb.close(); }, n.tag === 'polygon');
        return;
      }
      case 'rect': {
        const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
        if (!(w > 0 && h > 0)) return;
        let rx = a.rx !== undefined ? num(a.rx) : a.ry !== undefined ? num(a.ry) : 0, ry = a.ry !== undefined ? num(a.ry) : rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        draw((pb) => {
          if (!rx || !ry) { pb.moveTo(x, y); pb.lineTo(x + w, y); pb.lineTo(x + w, y + h); pb.lineTo(x, y + h); pb.close(); return; }
          pb.moveTo(x + rx, y); pb.lineTo(x + w - rx, y); pb.arcTo(rx, ry, 0, false, true, x + w, y + ry);
          pb.lineTo(x + w, y + h - ry); pb.arcTo(rx, ry, 0, false, true, x + w - rx, y + h);
          pb.lineTo(x + rx, y + h); pb.arcTo(rx, ry, 0, false, true, x, y + h - ry);
          pb.lineTo(x, y + ry); pb.arcTo(rx, ry, 0, false, true, x + rx, y); pb.close();
        }, true);
        return;
      }
      case 'circle': case 'ellipse': {
        const cx = num(a.cx), cy = num(a.cy), rx = n.tag === 'circle' ? num(a.r) : num(a.rx), ry = n.tag === 'circle' ? rx : num(a.ry);
        if (!(rx > 0 && ry > 0)) return;
        draw((pb) => { pb.moveTo(cx + rx, cy); pb.arcTo(rx, ry, 0, false, true, cx - rx, cy); pb.arcTo(rx, ry, 0, false, true, cx + rx, cy); pb.close(); }, true);
        return;
      }
      case 'text': {
        const str = textOf(n).replace(/\s+/g, ' ').trim();
        if (!str || st.visibility === 'hidden') return;
        const first = n.kids.find((k) => k.tag === 'tspan');
        const x = num(a.x ?? first?.attrs.x), y = num(a.y ?? first?.attrs.y);
        const T = matMul(base, M);
        const p = matApply(T, x, y);
        const fsUser = length(st.fontSize ?? '16')?.mm ?? 16 * PX;
        const fs = (fsUser / PX) * Math.hypot(T[2], T[3]);
        const cur = cssColor(st.color) ?? 0;
        const c = cssColor(st.fill ?? 'black', cur) ?? 0;
        const e: Record<string, unknown> = { layer: layerOf(layer), t: 'text', p, h: fs * 0.72, rot: Math.atan2(T[1], T[0]), text: str, halign: st.anchor === 'middle' ? 1 : st.anchor === 'end' ? 2 : 0, valign: 0 };
        if (isWhite(c)) return;
        if (c) e.rgb = c;
        ents.push(e as unknown as RawEnt);
        return;
      }
      case 'image': images++; return;
      default: return;
    }
  };
  const init: Style = { stroke: 'none', fill: 'black', color: 'black', display: 'inline', visibility: 'visible', dash: 'none', fontSize: '16', anchor: 'start' };
  walk(svg, IDENTITY, init, 'Drawing', 0);
  const unitSource = absolute ? `width ${svg.attrs.width ?? ''} × height ${svg.attrs.height ?? ''}` : 'CSS pixels, 96 per inch, by the SVG standard';
  const raw: RawDoc = { format: 'SVG', version: '', insunits: 4, measurement: 1, unitSource, unitConvention: !absolute, layers: [...layers.values()], blocks: new Map(), ents };
  if (images) raw.warning = `${images} embedded image${images > 1 ? 's' : ''} not shown.`;
  return raw;
}

function findFirst(n: XNode, tag: string): XNode | null {
  if (n.tag === tag) return n;
  for (const k of n.kids) { const f = findFirst(k, tag); if (f) return f; }
  return null;
}
const textOf = (n: XNode): string => n.text + n.kids.map(textOf).join(' ');
