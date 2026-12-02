/**
 * Streaming G-code parser. Feed text in chunks (push), then finish(). Moves become line
 * segments in growable typed arrays, so a 100 MB file stays a few typed arrays, not objects.
 *
 * Understands G0/G1, G2/G3 (I/J and R arcs), G28, G90/G91, M82/M83, G92, G20/G21, T<n>,
 * feature comments (PrusaSlicer, Cura, Orca/Bambu), layer markers, and slicer header/footer
 * comments for time and filament. Unknown commands are counted, never fatal.
 */
import { CUSTOM, FEATURES, featureFromComment, OTHER, TRAVEL } from './features.ts';

class Grow<T extends Float32Array | Uint32Array | Uint8Array> {
  arr: T; n = 0;
  private make: (n: number) => T;
  constructor(make: (n: number) => T, cap = 4096) { this.make = make; this.arr = make(cap); }
  push(v: number) {
    if (this.n === this.arr.length) { const a = this.make(this.arr.length * 2); a.set(this.arr); this.arr = a; }
    this.arr[this.n++] = v;
  }
  done(): T { return this.arr.slice(0, this.n) as T; }
}

export interface GcodeLayer {
  z: number;
  /** first segment index */
  start: number;
  /** one past the last segment index */
  end: number;
  /** estimated seconds (distance / feed rate) */
  time: number;
  /** mm of filament */
  filament: number;
  height: number;
}

export interface GcodeStats {
  lines: number;
  moves: number;
  extrusionMoves: number;
  travelMoves: number;
  retractions: number;
  unknownCommands: number;
  unknownSamples: string[];
  /** mm of filament (net E) */
  filamentMm: number;
  filamentDiameter: number;
  /** g/cm³ when the file says so */
  filamentDensity: number | null;
  /** estimated by this parser: distance / feed rate, no acceleration */
  estimatedSeconds: number;
  /** as written by the slicer, when present */
  slicerSeconds: number | null;
  slicerFilamentMm: number | null;
  slicer: string | null;
  layerHeight: number | null;
  /** extents of extrusion moves */
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  speed: { min: number; max: number };
  width: { min: number; max: number };
  /** mm extruded path length per feature id */
  featureLength: number[];
  featureTime: number[];
  tools: number[];
}

export interface GcodeModel {
  /** 6 floats per segment: x0 y0 z0 x1 y1 z1 */
  positions: Float32Array;
  feature: Uint8Array;
  tool: Uint8Array;
  /** mm/s */
  speed: Float32Array;
  /** estimated line width in mm (0 for travel) */
  width: Float32Array;
  /** 1-based source line of each segment */
  line: Uint32Array;
  /** index of the layer each segment belongs to */
  layer: Uint32Array;
  layers: GcodeLayer[];
  stats: GcodeStats;
}

const DUR = /(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?!m))?\s*(?:(\d+(?:\.\d+)?)\s*s)?/;
function parseDuration(s: string): number | null {
  const m = DUR.exec(s.trim());
  if (!m || !m[0].trim()) return null;
  return (Number(m[1] ?? 0) * 86400) + (Number(m[2] ?? 0) * 3600) + (Number(m[3] ?? 0) * 60) + Number(m[4] ?? 0);
}

export class GcodeParser {
  private pos = new Grow((n) => new Float32Array(n), 6 * 8192);
  private feat = new Grow((n) => new Uint8Array(n), 8192);
  private tool = new Grow((n) => new Uint8Array(n), 8192);
  private spd = new Grow((n) => new Float32Array(n), 8192);
  private wid = new Grow((n) => new Float32Array(n), 8192);
  private lineNo = new Grow((n) => new Uint32Array(n), 8192);
  private lay = new Grow((n) => new Uint32Array(n), 8192);
  private layers: GcodeLayer[] = [];

  private x = 0; private y = 0; private z = 0; private e = 0;
  private f = 1800; // mm/min
  // Marlin: G91 makes every axis relative; M83 makes E relative and G90 doesn't undo it
  private absXYZ = true; private eRel = false; private unit = 1;
  private get absE() { return this.absXYZ && !this.eRel; }
  private curTool = 0;
  private curFeature = OTHER;
  private sawFeature = false;
  private markers = false;
  private pendingLayer = true;
  private lastExtrudeZ = NaN;
  private rest = '';
  private n = 0;
  // extents of the part, and separately of start/end code (purge lines), which the size leaves out
  private bmin = [Infinity, Infinity, Infinity]; private bmax = [-Infinity, -Infinity, -Infinity];
  private cmin = [Infinity, Infinity, Infinity]; private cmax = [-Infinity, -Infinity, -Infinity];
  readonly stats: GcodeStats = {
    lines: 0, moves: 0, extrusionMoves: 0, travelMoves: 0, retractions: 0, unknownCommands: 0, unknownSamples: [],
    filamentMm: 0, filamentDiameter: 1.75, filamentDensity: null, estimatedSeconds: 0, slicerSeconds: null,
    slicerFilamentMm: null, slicer: null, layerHeight: null, bbox: null,
    speed: { min: Infinity, max: 0 }, width: { min: Infinity, max: 0 },
    featureLength: FEATURES.map(() => 0), featureTime: FEATURES.map(() => 0), tools: [],
  };

  /** Feed a chunk of text. */
  push(chunk: string) {
    const text = this.rest + chunk;
    let i = 0;
    for (;;) {
      const j = text.indexOf('\n', i);
      if (j < 0) break;
      this.line(text.slice(i, j));
      i = j + 1;
    }
    this.rest = text.slice(i);
  }

  /** Lines parsed so far. */
  get lineCount() { return this.n; }
  get layerCount() { return this.layers.length; }

  finish(): GcodeModel {
    if (this.rest) { this.line(this.rest); this.rest = ''; }
    this.closeLayer();
    const st = this.stats;
    st.lines = this.n;
    if (st.speed.min === Infinity) st.speed.min = 0;
    if (st.width.min === Infinity) st.width.min = 0;
    if (!this.sawFeature) {
      // no feature comments at all: the "start code" guess was wrong, it is all just extrusion
      const f = this.feat.arr;
      for (let i = 0; i < this.feat.n; i++) if (f[i] === CUSTOM) f[i] = OTHER;
      st.featureLength[OTHER] += st.featureLength[CUSTOM]; st.featureLength[CUSTOM] = 0;
      st.featureTime[OTHER] += st.featureTime[CUSTOM]; st.featureTime[CUSTOM] = 0;
    }
    if (!this.sawFeature || this.bmin[0] === Infinity) {
      for (let k = 0; k < 3; k++) { this.bmin[k] = Math.min(this.bmin[k], this.cmin[k]); this.bmax[k] = Math.max(this.bmax[k], this.cmax[k]); }
    }
    if (this.bmin[0] !== Infinity) st.bbox = { min: this.bmin as [number, number, number], max: this.bmax as [number, number, number] };
    if (st.layerHeight === null) {
      const hs = this.layers.slice(1).map((l) => l.height).filter((h) => h > 0).sort((a, b) => a - b);
      if (hs.length) st.layerHeight = Math.round(hs[Math.floor(hs.length / 2)] * 1000) / 1000;
    }
    if (!st.tools.length) st.tools = [0];
    return {
      positions: this.pos.done(), feature: this.feat.done(), tool: this.tool.done(), speed: this.spd.done(),
      width: this.wid.done(), line: this.lineNo.done(), layer: this.lay.done(), layers: this.layers, stats: st,
    };
  }

  private closeLayer() {
    const L = this.layers[this.layers.length - 1];
    if (L) L.end = this.feat.n;
  }

  private newLayer(z: number) {
    this.closeLayer();
    // a layer with travel only (start code, z-hops) is merged into the next one
    const prev = this.layers[this.layers.length - 1];
    if (prev && prev.filament <= 0) {
      this.layers.pop();
      const before = this.layers[this.layers.length - 1];
      this.layers.push({ ...prev, z, height: before ? z - before.z : z });
      return;
    }
    const before = prev;
    this.layers.push({ z, start: this.feat.n, end: this.feat.n, time: 0, filament: 0, height: before ? z - before.z : z });
  }

  private comment(c: string) {
    let m: RegExpExecArray | null;
    if ((m = /^\s*(?:TYPE|FEATURE)\s*:\s*(.+)$/i.exec(c))) { this.curFeature = featureFromComment(m[1]); this.sawFeature = true; return; }
    if (/^\s*(LAYER_CHANGE|LAYER:\s*-?\d+|CHANGE_LAYER)\s*$/i.test(c)) { this.markers = true; this.pendingLayer = true; return; }
    if ((m = /^\s*(?:estimated printing time(?: \(normal mode\))?|total estimated time|model printing time)\s*[:=]\s*(.+)$/i.exec(c))) {
      const s = parseDuration(m[1].split(';')[0]); if (s !== null && this.stats.slicerSeconds === null) this.stats.slicerSeconds = s; return;
    }
    if ((m = /^\s*TIME\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(c))) { this.stats.slicerSeconds = Number(m[1]); return; }
    if ((m = /^\s*filament used \[mm\]\s*=\s*([\d.]+)/i.exec(c))) { this.stats.slicerFilamentMm = Number(m[1]); return; }
    if ((m = /^\s*Filament used\s*:\s*([\d.]+)\s*m\b/i.exec(c))) { this.stats.slicerFilamentMm = Number(m[1]) * 1000; return; }
    if ((m = /^\s*total filament length \[mm\]\s*:\s*([\d.]+)/i.exec(c))) { this.stats.slicerFilamentMm = Number(m[1]); return; }
    if ((m = /^\s*filament_diameter\s*[=:]\s*([\d.]+)/i.exec(c))) { this.stats.filamentDiameter = Number(m[1]); return; }
    if ((m = /^\s*filament_density\s*[=:]\s*([\d.]+)/i.exec(c))) { const d = Number(m[1]); if (d > 0) this.stats.filamentDensity = d; return; }
    if ((m = /^\s*layer_height\s*[=:]\s*([\d.]+)/i.exec(c))) { this.stats.layerHeight = Number(m[1]); return; }
    if (this.stats.slicer === null) {
      if ((m = /generated by\s+(.+?)(?:\s+on\s+\d{4}|$)/i.exec(c))) { this.stats.slicer = m[1].trim(); return; }
      if ((m = /^\s*FLAVOR:/.exec(c))) { this.stats.slicer = 'Cura'; return; }
      if ((m = /^\s*(?:Generated with|Sliced by)\s+(.+)$/i.exec(c))) { this.stats.slicer = m[1].trim(); return; }
    }
  }

  private line(raw: string) {
    this.n++;
    let s = raw;
    const sc = s.indexOf(';');
    if (sc >= 0) { this.comment(s.slice(sc + 1)); s = s.slice(0, sc); }
    s = s.trim();
    if (!s) return;
    if (s.charCodeAt(0) === 78 /* N */) s = s.replace(/^N\d+\s*/, '').replace(/\*\d+$/, '');
    // words: letter + number; tolerate missing spaces (G1X10Y20)
    const words = s.toUpperCase().match(/[A-Z][-+]?(?:\d+\.?\d*|\.\d+)?/g);
    if (!words) return;
    const cmd = words[0];
    const P: Record<string, number> = {};
    for (let k = 1; k < words.length; k++) { const w = words[k]; P[w[0]] = Number(w.slice(1)); }
    switch (cmd) {
      case 'G0': case 'G1': case 'G00': case 'G01': this.move(P, cmd === 'G0' || cmd === 'G00'); break;
      case 'G2': case 'G3': case 'G02': case 'G03': this.arc(P, cmd === 'G2' || cmd === 'G02'); break;
      case 'G28': {
        const any = 'X' in P || 'Y' in P || 'Z' in P;
        if (!any || 'X' in P) this.x = 0; if (!any || 'Y' in P) this.y = 0; if (!any || 'Z' in P) this.z = 0;
        break;
      }
      case 'G90': this.absXYZ = true; break;
      case 'G91': this.absXYZ = false; break;
      case 'M82': this.eRel = false; break;
      case 'M83': this.eRel = true; break;
      case 'G92':
        if ('X' in P) this.x = P.X * this.unit; if ('Y' in P) this.y = P.Y * this.unit;
        if ('Z' in P) this.z = P.Z * this.unit; if ('E' in P) this.e = P.E * this.unit;
        if (!('X' in P || 'Y' in P || 'Z' in P || 'E' in P)) { this.x = this.y = this.z = this.e = 0; }
        break;
      case 'G20': this.unit = 25.4; break;
      case 'G21': this.unit = 1; break;
      case 'G4': case 'G17': case 'G29': case 'G80': case 'G11': break;
      case 'G10': this.stats.retractions++; break;
      default:
        if (/^T\d+$/.test(cmd)) { this.curTool = Number(cmd.slice(1)); if (!this.stats.tools.includes(this.curTool)) this.stats.tools.push(this.curTool); break; }
        if (/^M\d/.test(cmd)) break; // machine settings: temperatures, fans, messages... not part of the toolpath
        this.unknown(raw);
    }
  }

  private unknown(raw: string) {
    this.stats.unknownCommands++;
    if (this.stats.unknownSamples.length < 10) this.stats.unknownSamples.push(`${this.n}: ${raw.trim().slice(0, 60)}`);
  }

  private target(P: Record<string, number>): [number, number, number, number] {
    const u = this.unit;
    const nx = 'X' in P ? (this.absXYZ ? P.X * u : this.x + P.X * u) : this.x;
    const ny = 'Y' in P ? (this.absXYZ ? P.Y * u : this.y + P.Y * u) : this.y;
    const nz = 'Z' in P ? (this.absXYZ ? P.Z * u : this.z + P.Z * u) : this.z;
    const de = 'E' in P ? (this.absE ? P.E * u - this.e : P.E * u) : 0;
    if ('F' in P && P.F > 0) this.f = P.F * u;
    return [nx, ny, nz, de];
  }

  private move(P: Record<string, number>, rapid: boolean) {
    const [nx, ny, nz, de] = this.target(P);
    this.segment(nx, ny, nz, de, rapid);
  }

  private arc(P: Record<string, number>, cw: boolean) {
    const [nx, ny, nz, de] = this.target(P);
    const u = this.unit;
    let cx: number, cy: number;
    if ('R' in P) {
      // centre from radius: the shorter arc for R > 0, the longer for R < 0
      const r = P.R * u, dx = nx - this.x, dy = ny - this.y, d = Math.hypot(dx, dy);
      if (d < 1e-9 || Math.abs(r) < d / 2 - 1e-6) { this.segment(nx, ny, nz, de, false); return; }
      const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4)) * ((r > 0) === cw ? -1 : 1);
      cx = this.x + dx / 2 - (h * dy) / d; cy = this.y + dy / 2 + (h * dx) / d;
    } else {
      cx = this.x + (P.I ?? 0) * u; cy = this.y + (P.J ?? 0) * u;
    }
    const r = Math.hypot(this.x - cx, this.y - cy);
    const a0 = Math.atan2(this.y - cy, this.x - cx);
    const a1 = Math.atan2(ny - cy, nx - cx);
    let sweep = a1 - a0;
    if (cw) { if (sweep >= -1e-9) sweep -= 2 * Math.PI; } else if (sweep <= 1e-9) sweep += 2 * Math.PI;
    const steps = Math.max(1, Math.min(360, Math.ceil(Math.abs(sweep) * r / 0.5)));
    const z0 = this.z;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const a = a0 + sweep * t;
      const px = k === steps ? nx : cx + r * Math.cos(a), py = k === steps ? ny : cy + r * Math.sin(a);
      this.segment(px, py, z0 + (nz - z0) * t, de / steps, false);
    }
  }

  private segment(nx: number, ny: number, nz: number, de: number, rapid: boolean) {
    const dx = nx - this.x, dy = ny - this.y, dz = nz - this.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const st = this.stats;
    const fs = this.f / 60;
    const t = len > 0 ? len / fs : de !== 0 ? Math.abs(de) / fs : 0;
    st.estimatedSeconds += t;
    st.filamentMm += de;
    const extruding = de > 1e-7 && len > 1e-6 && !rapid;
    if (de < -1e-7 && len < 1e-6) st.retractions++;

    if (extruding) {
      // with layer markers a new layer starts at the first extrusion after the marker,
      // without them at every extrusion on a new Z
      const newZ = !(Math.abs(nz - this.lastExtrudeZ) < 1e-4);
      if (this.layers.length === 0 || (this.markers ? this.pendingLayer : newZ)) this.newLayer(nz);
      this.pendingLayer = false;
      this.lastExtrudeZ = nz;
    }
    if (len > 1e-6) {
      if (this.layers.length === 0) this.newLayer(nz);
      const L = this.layers[this.layers.length - 1];
      const fid = extruding ? (this.sawFeature ? this.curFeature : CUSTOM) : TRAVEL;
      this.pos.push(this.x); this.pos.push(this.y); this.pos.push(this.z);
      this.pos.push(nx); this.pos.push(ny); this.pos.push(nz);
      this.feat.push(fid); this.tool.push(this.curTool); this.spd.push(fs); this.lineNo.push(this.n);
      this.lay.push(this.layers.length - 1);
      let w = 0;
      if (extruding) {
        const h = L.height > 0.01 && L.height < 2 ? L.height : (st.layerHeight ?? 0.2);
        const area = Math.PI * (st.filamentDiameter / 2) ** 2;
        // bead as a rounded rectangle: cross-section = h*(w-h) + π(h/2)²
        w = (de * area) / len / h + h * (1 - Math.PI / 4);
        if (!(w > 0 && w < 10)) w = 0;
        st.extrusionMoves++;
        st.featureLength[fid] += len; st.featureTime[fid] += t;
        if (fs < st.speed.min) st.speed.min = fs; if (fs > st.speed.max) st.speed.max = fs;
        if (w > 0) { if (w < st.width.min) st.width.min = w; if (w > st.width.max) st.width.max = w; }
        for (const [v, k] of [[this.x, 0], [this.y, 1], [this.z, 2], [nx, 0], [ny, 1], [nz, 2]] as const) {
          const lo = fid === CUSTOM ? this.cmin : this.bmin, hi = fid === CUSTOM ? this.cmax : this.bmax;
          if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v;
        }
        L.filament += de;
      } else {
        st.travelMoves++;
        st.featureLength[TRAVEL] += len; st.featureTime[TRAVEL] += t;
      }
      this.wid.push(w);
      st.moves++;
      L.time += t;
    } else if (this.layers.length) {
      this.layers[this.layers.length - 1].time += t;
    }
    this.x = nx; this.y = ny; this.z = nz; this.e += de;
  }
}

/** Parse a whole G-code text at once. */
export function parseGcode(text: string): GcodeModel {
  const p = new GcodeParser();
  p.push(text);
  return p.finish();
}
