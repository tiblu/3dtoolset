/**
 * ASCII DXF reader: group codes → RawDoc (drawing.ts). Reads the header units, layers,
 * blocks and the 2D entities a drawing is made of; 3D-only and decorative entities are
 * counted and left out. Binary DXF is refused with a message.
 */
import type { P2, RawDoc, RawEnt, RawLayer } from './drawing.ts';
import { ReadError } from './readers.ts';

type Pair = [number, string];

export const DXF_VERSIONS: Record<string, string> = {
  AC1006: 'R10', AC1009: 'R12', AC1012: 'R13', AC1014: 'R14', AC1015: '2000', AC1018: '2004',
  AC1021: '2007', AC1024: '2010', AC1027: '2013', AC1032: '2018',
};

function decode(data: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return new TextDecoder('windows-1252').decode(data); }
}

function pairs(text: string): Pair[] {
  const lines = text.split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = Number(lines[i].trim());
    if (!Number.isInteger(c)) throw new ReadError(`This DXF file is damaged: line ${i + 1} should be a group code.`);
    out.push([c, lines[i + 1]]);
  }
  return out;
}

/** MTEXT formatting → plain text; %%c %%d %%p and \U+ escapes → characters. */
export function plainText(s: string, mtext: boolean): string {
  let t = s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (mtext) {
    t = t.replace(/\\P/g, '\n').replace(/\\~/g, ' ')
      .replace(/\\S([^;]*?)[#^/]([^;]*?);/g, '$1/$2')
      .replace(/\\[ACcFfHhQqTtWwp][^;]*;/g, '').replace(/\\[LlOoKkNX]/g, '')
      .replace(/\\([{}\\])/g, '\u0000$1').replace(/[{}]/g, '').replace(/\u0000/g, '');
  }
  return t.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%%/g, '%').replace(/%%[uUoO]/g, '');
}

const DEG = Math.PI / 180;

/** One entity's group codes (from its 0 code to the next). */
class E {
  type: string;
  g: Pair[];
  constructor(type: string, g: Pair[]) { this.type = type; this.g = g; }
  s(c: number, d = ''): string { for (const [k, v] of this.g) if (k === c) return v.trim(); return d; }
  n(c: number, d = 0): number { for (const [k, v] of this.g) if (k === c) { const x = Number(v); return Number.isFinite(x) ? x : d; } return d; }
  has(c: number) { return this.g.some(([k]) => k === c); }
  all(c: number): number[] { return this.g.filter(([k]) => k === c).map(([, v]) => Number(v)); }
  p(c: number): P2 { return [this.n(c), this.n(c + 10)]; }
}

function base(e: E): Omit<RawEnt, 't'> {
  const b: { layer: string; color?: number; rgb?: number; linetype?: string; normal?: [number, number, number]; paper?: boolean } = { layer: e.s(8, '0') };
  if (e.has(62)) b.color = e.n(62);
  if (e.has(420)) b.rgb = e.n(420) & 0xffffff;
  if (e.has(6)) b.linetype = e.s(6);
  if (e.has(210) || e.has(230)) b.normal = [e.n(210), e.n(220), e.n(230, 1)];
  if (e.n(67) === 1) b.paper = true;
  return b as Omit<RawEnt, 't'>;
}

function toRaw(e: E, sub: E[]): RawEnt | null {
  const b = base(e);
  if (e.n(60) === 1) return null; // invisible
  switch (e.type) {
    case 'LINE': return { ...b, t: 'line', a: e.p(10), b: e.p(11) };
    case 'CIRCLE': return { ...b, t: 'circle', c: e.p(10), r: e.n(40) };
    case 'ARC': return { ...b, t: 'arc', c: e.p(10), r: e.n(40), a0: e.n(50) * DEG, a1: e.n(51) * DEG };
    case 'LWPOLYLINE': {
      const v: P2[] = [], bulge: number[] = [];
      for (const [k, s] of e.g) {
        if (k === 10) { v.push([Number(s), 0]); bulge.push(0); }
        else if (k === 20 && v.length) v[v.length - 1][1] = Number(s);
        else if (k === 42 && v.length) bulge[bulge.length - 1] = Number(s);
      }
      return { ...b, t: 'poly', v, bulge, closed: (e.n(70) & 1) === 1 };
    }
    case 'POLYLINE': {
      const flags = e.n(70);
      if (flags & (16 | 64)) return { ...b, t: 'other', type: flags & 64 ? 'POLYFACE MESH' : 'POLYGON MESH' };
      // spline-fit polylines: draw the fitted vertices, skip the frame
      const vs = sub.filter((x) => x.type === 'VERTEX' && !(x.n(70) & 16));
      return { ...b, t: 'poly', v: vs.map((x) => x.p(10)), bulge: vs.map((x) => (flags & 8 ? 0 : x.n(42))), closed: (flags & 1) === 1 };
    }
    case 'ELLIPSE': return { ...b, t: 'ellipse', c: e.p(10), major: e.p(11), ratio: e.n(40, 1), p0: e.n(41), p1: e.n(42, Math.PI * 2) };
    case 'SPLINE': {
      const ctrl: P2[] = [], fit: P2[] = [];
      for (const [k, s] of e.g) {
        if (k === 10) ctrl.push([Number(s), 0]); else if (k === 20 && ctrl.length) ctrl[ctrl.length - 1][1] = Number(s);
        else if (k === 11) fit.push([Number(s), 0]); else if (k === 21 && fit.length) fit[fit.length - 1][1] = Number(s);
      }
      const w = e.all(41);
      return { ...b, t: 'spline', degree: e.n(71, 3), knots: e.all(40), ctrl, weights: w.length === ctrl.length ? w : undefined, fit, closed: (e.n(70) & 1) === 1 };
    }
    case 'POINT': return { ...b, t: 'point', p: e.p(10) };
    case 'SOLID': case 'TRACE': {
      // corners come as 1, 2, 4, 3
      const v = [e.p(10), e.p(11), e.p(13), e.p(12)];
      if (v[2][0] === v[3][0] && v[2][1] === v[3][1]) v.pop();
      return { ...b, t: 'solid', v };
    }
    case 'TEXT': case 'ATTRIB': case 'ATTDEF': {
      if (e.type === 'ATTDEF') return null; // definitions show only through their ATTRIBs
      if (e.type === 'ATTRIB' && (e.n(70) & 1)) return null;
      const h = e.n(72), v = e.n(e.type === 'TEXT' ? 73 : 74);
      const aligned = (h || v) && e.has(11);
      return { ...b, t: 'text', p: aligned ? e.p(11) : e.p(10), h: e.n(40, 1), rot: e.n(50) * DEG, text: plainText(e.s(1), false), halign: h === 4 ? 1 : h > 2 ? 0 : h, valign: h === 4 ? 2 : v };
    }
    case 'MTEXT': {
      let s = '';
      for (const [k, x] of e.g) if (k === 3) s += x;
      s += e.s(1);
      const ap = e.n(71, 1);
      const rot = e.has(11) ? Math.atan2(e.n(21), e.n(11)) : e.n(50) * DEG;
      return { ...b, t: 'text', p: e.p(10), h: e.n(40, 1), rot, text: plainText(s, true), halign: (ap - 1) % 3, valign: 3 - Math.floor((ap - 1) / 3) };
    }
    case 'INSERT': case 'DIMENSION': {
      const name = e.s(2);
      if (!name) return null;
      if (e.type === 'DIMENSION') return { ...b, t: 'insert', name, p: [0, 0], sx: 1, sy: 1, rot: 0, cols: 1, rows: 1, dx: 0, dy: 0, attribs: [] };
      const attribs = sub.filter((x) => x.type === 'ATTRIB').map((x) => toRaw(x, [])).filter((x): x is RawEnt => !!x);
      return { ...b, t: 'insert', name, p: e.p(10), sx: e.n(41, 1), sy: e.n(42, 1), rot: e.n(50) * DEG, cols: e.n(70, 1), rows: e.n(71, 1), dx: e.n(44), dy: e.n(45), attribs };
    }
    case 'LEADER': {
      const v: P2[] = [];
      for (const [k, s] of e.g) { if (k === 10) v.push([Number(s), 0]); else if (k === 20 && v.length) v[v.length - 1][1] = Number(s); }
      return { ...b, t: 'poly', v, bulge: v.map(() => 0), closed: false };
    }
    case 'VIEWPORT': case 'SEQEND': case 'VERTEX': case 'ENDBLK': return null;
    default: return { ...b, t: 'other', type: e.type };
  }
}

/** Groups pairs into entities, folding VERTEX/ATTRIB runs (up to SEQEND) into their owner. */
function entities(ps: Pair[], from: number, until: (p: Pair) => boolean): { list: { e: E; sub: E[] }[]; end: number } {
  const list: { e: E; sub: E[] }[] = [];
  let i = from;
  const one = (): E => {
    const type = ps[i][1].trim();
    const g: Pair[] = [];
    i++;
    while (i < ps.length && ps[i][0] !== 0) { if (ps[i][0] < 1000) g.push(ps[i]); i++; }
    return new E(type, g);
  };
  while (i < ps.length && !until(ps[i])) {
    if (ps[i][0] !== 0) { i++; continue; }
    const e = one();
    const sub: E[] = [];
    if (e.type === 'POLYLINE' || (e.type === 'INSERT' && e.n(66) === 1)) {
      while (i < ps.length && ps[i][0] === 0 && ps[i][1].trim() !== 'SEQEND' && (ps[i][1].trim() === 'VERTEX' || ps[i][1].trim() === 'ATTRIB')) sub.push(one());
      if (i < ps.length && ps[i][1].trim() === 'SEQEND') one();
    }
    list.push({ e, sub });
  }
  return { list, end: i };
}

export function readDxf(data: Uint8Array): RawDoc {
  if (data.length > 22 && new TextDecoder('latin1').decode(data.subarray(0, 18)) === 'AutoCAD Binary DXF') {
    throw new ReadError('This is a binary DXF. Save it as an ASCII DXF, or as DWG, and open that.');
  }
  const text = decode(data);
  if (!/^\s*0\s*\r?\n\s*SECTION/.test(text.slice(0, 2000)) && !/^\s*999\s*\r?\n/.test(text)) throw new ReadError("This file isn't a DXF drawing.");
  const ps = pairs(text);
  const doc: RawDoc = { format: 'DXF', version: '', insunits: null, measurement: null, layers: [], blocks: new Map(), ents: [] };
  const isSec = (p: Pair, name?: string) => p[0] === 0 && p[1].trim() === (name ?? 'ENDSEC');
  for (let i = 0; i < ps.length; i++) {
    if (!(ps[i][0] === 0 && ps[i][1].trim() === 'SECTION')) continue;
    const name = ps[i + 1]?.[1].trim();
    i += 2;
    if (name === 'HEADER') {
      for (; i < ps.length && !isSec(ps[i]); i++) {
        if (ps[i][0] !== 9) continue;
        const v = ps[i][1].trim(), next = ps[i + 1];
        if (v === '$ACADVER') doc.version = DXF_VERSIONS[next[1].trim()] ?? next[1].trim();
        else if (v === '$INSUNITS') doc.insunits = Number(next[1]);
        else if (v === '$MEASUREMENT') doc.measurement = Number(next[1]);
      }
    } else if (name === 'TABLES') {
      for (; i < ps.length && !isSec(ps[i]); i++) {
        if (!(ps[i][0] === 0 && ps[i][1].trim() === 'LAYER')) continue;
        const g: Pair[] = [];
        for (i++; i < ps.length && ps[i][0] !== 0; i++) g.push(ps[i]);
        i--;
        const e = new E('LAYER', g);
        const color = e.n(62, 7);
        const l: RawLayer = { name: e.s(2, '0'), color: Math.abs(color) || 7, off: color < 0, frozen: (e.n(70) & 1) === 1, plot: !e.has(290) || e.n(290) !== 0, linetype: e.s(6, 'CONTINUOUS') };
        if (e.has(420)) l.rgb = e.n(420) & 0xffffff;
        doc.layers.push(l);
      }
    } else if (name === 'BLOCKS') {
      while (i < ps.length && !isSec(ps[i])) {
        if (ps[i][0] === 0 && ps[i][1].trim() === 'BLOCK') {
          const g: Pair[] = [];
          for (i++; i < ps.length && ps[i][0] !== 0; i++) g.push(ps[i]);
          const b = new E('BLOCK', g);
          const r = entities(ps, i, (p) => p[0] === 0 && (p[1].trim() === 'ENDBLK' || p[1].trim() === 'ENDSEC'));
          i = r.end;
          const name = b.s(2);
          if (name) doc.blocks.set(name.toUpperCase(), { base: b.p(10), ents: r.list.map((x) => toRaw(x.e, x.sub)).filter((x): x is RawEnt => !!x) });
        } else i++;
      }
    } else if (name === 'ENTITIES') {
      const r = entities(ps, i, (p) => isSec(p));
      i = r.end;
      for (const x of r.list) { const raw = toRaw(x.e, x.sub); if (raw) doc.ents.push(raw); }
    } else {
      while (i < ps.length && !isSec(ps[i])) i++;
    }
  }
  return doc;
}
