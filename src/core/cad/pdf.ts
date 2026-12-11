/**
 * Vector PDF pages through pdf.js (Apache-2.0): the page's drawing operators are walked with
 * their transforms, and the paths become drawing entities in millimetres on paper. Circles
 * that CAD programs write as Béziers come back as circles. Text comes from pdf.js's text
 * layer, which also gives the title block's scale ("SCALE 1:2") when there is one.
 * pdf.js is passed in: the web worker and Node load it their own way.
 */
import type { P2, RawDoc, RawEnt } from './drawing.ts';
import { IDENTITY, matApply, matMul, PathBuilder, type Mat } from './paths.ts';
import { ReadError } from './readers.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
export interface PdfjsLike {
  getDocument(src: object): { promise: Promise<Any> };
  OPS: Record<string, number>;
}

export const MM_PER_PT = 25.4 / 72;

export interface PdfPage {
  raw: RawDoc;
  pages: number;
  page: number;
  /** paper size as shown (after the page's rotation), mm */
  size: [number, number];
  /** "1:2" → 2 (real = paper × scale); null when the page doesn't say */
  titleScale: number | null;
  titleScaleText: string | null;
  images: number;
}

/** Paper size name for a size in mm, either way round, ±2 mm. */
export function paperName(w: number, h: number): string | null {
  const sizes: [string, number, number][] = [['A0', 841, 1189], ['A1', 594, 841], ['A2', 420, 594], ['A3', 297, 420], ['A4', 210, 297], ['A5', 148, 210],
    ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6], ['Tabloid', 279.4, 431.8], ['ANSI C', 431.8, 558.8], ['ANSI D', 558.8, 863.6], ['ANSI E', 863.6, 1117.6]];
  const [a, b] = w < h ? [w, h] : [h, w];
  const hit = sizes.find(([, x, y]) => Math.abs(x - a) <= 2 && Math.abs(y - b) <= 2);
  return hit ? `${hit[0]} ${w > h ? 'landscape' : 'portrait'}` : null;
}

/** The drawing scale a title block states, as real ÷ paper: "SCALE 1:2" → 2, "2:1" → 0.5. */
export function findScale(text: string): { scale: number; text: string } | null {
  const m = /\b(?:SCALE|SC|MÕÕT(?:KAVA)?|MAßSTAB|MASSSTAB|ÉCHELLE|ECHELLE|ESCALA|SKALA|SCALA|SKALE)\b\.?\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*[:/]\s*(\d+(?:[.,]\d+)?)/iu.exec(text);
  if (!m) return null;
  const a = Number(m[1].replace(',', '.')), b = Number(m[2].replace(',', '.'));
  if (!(a > 0 && b > 0)) return null;
  return { scale: b / a, text: `${m[1]}:${m[2]}` };
}

export async function readPdf(pdfjs: PdfjsLike, data: Uint8Array, pageNo = 1): Promise<PdfPage> {
  if (new TextDecoder('latin1').decode(data.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new ReadError("This file isn't a PDF.");
  let doc: Any;
  try {
    doc = await pdfjs.getDocument({ data: data.slice(), isEvalSupported: false, verbosity: 0, stopAtErrors: false }).promise;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/password/i.test(msg)) throw new ReadError('This PDF is protected with a password. Save a copy without one and open that.');
    throw new ReadError(`pdf.js couldn't read this PDF: ${msg}`);
  }
  try {
    const pages: number = doc.numPages;
    const n = Math.min(Math.max(1, Math.round(pageNo)), pages);
    const page = await doc.getPage(n);
    const [x0, y0, x1, y1] = page.view as number[];
    const W = x1 - x0, H = y1 - y0, rot = (((page.rotate ?? 0) % 360) + 360) % 360;
    // page space → paper mm, y up, the page's rotation applied (clockwise, as shown)
    const s = MM_PER_PT;
    const base: Mat = rot === 90 ? [0, -s, s, 0, -y0 * s, x1 * s] : rot === 180 ? [-s, 0, 0, -s, x1 * s, y1 * s] : rot === 270 ? [0, s, -s, 0, y1 * s, -x0 * s] : [s, 0, 0, s, -x0 * s, -y0 * s];
    const size: [number, number] = rot % 180 ? [H * s, W * s] : [W * s, H * s];

    const ops = await page.getOperatorList();
    const OPS = pdfjs.OPS;
    const name: Record<number, string> = {};
    for (const [k, v] of Object.entries(OPS)) name[v] = k;
    const ents: RawEnt[] = [];
    const layers = new Set<string>();
    let images = 0;
    let ctm: Mat = IDENTITY;
    let stroke = '#000000', fill = '#000000';
    const stack: { ctm: Mat; stroke: string; fill: string }[] = [];
    const color = (hex: string) => parseInt(hex.slice(1, 7), 16);
    const isWhite = (hex: string) => { const c = color(hex); return ((c >> 16) & 255) > 240 && ((c >> 8) & 255) > 240 && (c & 255) > 240; };
    const tol = 0.01; // mm on paper
    for (let i = 0; i < ops.fnArray.length; i++) {
      const op = name[ops.fnArray[i]], a = ops.argsArray[i];
      switch (op) {
        case 'save': stack.push({ ctm, stroke, fill }); break;
        case 'restore': { const t = stack.pop(); if (t) ({ ctm, stroke, fill } = t); break; }
        case 'transform': ctm = matMul(ctm, a as Mat); break;
        case 'paintFormXObjectBegin': stack.push({ ctm, stroke, fill }); if (a?.[0]) ctm = matMul(ctm, Array.from(a[0]) as Mat); break;
        case 'paintFormXObjectEnd': { const t = stack.pop(); if (t) ({ ctm, stroke, fill } = t); break; }
        case 'setStrokeRGBColor': stroke = typeof a[0] === 'string' ? a[0] : rgbHex(a); break;
        case 'setFillRGBColor': fill = typeof a[0] === 'string' ? a[0] : rgbHex(a); break;
        case 'paintImageXObject': case 'paintInlineImageXObject': case 'paintImageMaskXObject': case 'paintImageXObjectRepeat': images++; break;
        case 'constructPath': {
          const paint = name[a[0]] ?? '';
          const doStroke = /stroke/i.test(paint), doFill = !doStroke && /fill/i.test(paint);
          if (!doStroke && !doFill) break;
          const hex = doStroke ? stroke : fill;
          if (isWhite(hex)) break;
          const d: ArrayLike<number> = Array.isArray(a[1]) ? a[1][0] : a[1];
          if (!d) break;
          const pb = new PathBuilder(matMul(base, ctm), tol);
          for (let k = 0; k < d.length;) {
            const c = d[k++];
            if (c === 0) { pb.moveTo(d[k], d[k + 1]); k += 2; }
            else if (c === 1) { pb.lineTo(d[k], d[k + 1]); k += 2; }
            else if (c === 2) { pb.curveTo(d[k], d[k + 1], d[k + 2], d[k + 3], d[k + 4], d[k + 5]); k += 6; }
            else if (c === 3) { pb.quadTo(d[k], d[k + 1], d[k + 2], d[k + 3]); k += 4; }
            else if (c === 4) pb.close();
            else break;
          }
          const c = color(hex);
          const layer = doStroke ? 'Lines' : 'Fills';
          layers.add(layer);
          for (const e of pb.entities({ layer, ...(c === 0 ? {} : { rgb: c }) } as Omit<RawEnt, 't'>)) {
            // straight-sided fills are drawn filled; curved ones as their outline
            if (doFill && e.t === 'poly' && e.closed && e.bulge.every((b) => !b) && e.v.length <= 64) ents.push({ ...e, t: 'solid', v: e.v } as RawEnt);
            else ents.push(e);
          }
          break;
        }
      }
    }

    // text: from the text layer, which knows the characters
    const tc = await page.getTextContent();
    const words: string[] = [];
    for (const it of tc.items as Any[]) {
      if (!it.str || !it.str.trim()) continue;
      words.push(it.str);
      const m: Mat = matMul(base, it.transform as Mat);
      const p: P2 = matApply(m, 0, 0);
      const fs = Math.hypot(m[2], m[3]);
      layers.add('Text');
      ents.push({ layer: 'Text', t: 'text', p, h: fs * 0.72, rot: Math.atan2(m[1], m[0]), text: it.str, halign: 0, valign: 0 });
    }
    const found = findScale(words.join(' '));
    const raw: RawDoc = {
      format: 'PDF', version: '', insunits: 4, measurement: 1,
      unitSource: 'millimetres on paper (PDF points, 1/72 in)',
      layers: [...layers].map((nm) => ({ name: nm, color: 7, off: false, frozen: false, plot: true, linetype: 'CONTINUOUS' })),
      blocks: new Map(), ents,
    };
    return { raw, pages, page: n, size, titleScale: found?.scale ?? null, titleScaleText: found?.text ?? null, images };
  } finally {
    doc.destroy?.();
  }
}

const rgbHex = (a: ArrayLike<number>) => '#' + [0, 1, 2].map((i) => Math.round(Number(a[i]) || 0).toString(16).padStart(2, '0')).join('');
