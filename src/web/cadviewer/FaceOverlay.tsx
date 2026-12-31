/**
 * The face under the cursor or the clicked one, as in the end cap designer: its dimensions
 * drawn on the model and a card that lists them. A clicked flat face also gets the lengths of
 * the edges that its length and width don't give. The scene tints the face; this draws the
 * rest and keeps it in place as the camera moves.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { faceSizes, faceTitle, ownEdges, type FaceEdge, type FaceShape, type FaceSize } from '../../core/cad/face.ts';
import { formatArea, formatLength, type Units } from '../../core/units.ts';
import { IconClose, IconEye } from '../icons.tsx';
import type { CadScene } from './scene.ts';

export interface FacePick { shape: FaceShape; tris: number[] }

/** "Ø 8.00 mm", "4 × Ø 8.00 mm", "R 5.00 mm", "120.00 mm" */
export function sizeText(s: FaceSize, u: Units): string {
  const sign = s.id === 'diameter' || s.id === 'hole' || s.id === 'boss' ? 'Ø ' : s.id === 'radius' ? 'R ' : '';
  return `${s.count && s.count > 1 ? `${s.count} × ` : ''}${sign}${formatLength(s.mm, u)}`;
}

/** "R 5.00 mm · 7.85 mm" for an arc, "28.28 mm" for any other edge */
const edgeText = (e: FaceEdge, u: Units) => `${e.arc ? `R ${formatLength(e.arc.radius, u)} · ` : ''}${formatLength(e.mm, u)}`;

/** With more edges than this their labels would cover the part: then only the one pointed at is shown. */
const MAX_LABELS = 6;
const letter = (i: number) => String.fromCharCode(97 + i);

const NO_EDGES: FaceEdge[] = [];

export function FaceOverlay({ scene, pick, pinned, units, part, onHide, onKeep, onEdge, onGround, onClose }: {
  scene: CadScene; pick: FacePick; pinned: boolean; units: Units;
  /** name of the part the face is on, when the file has more than one */
  part: string | null; onHide: () => void;
  onKeep: () => void; onEdge: (e: FaceEdge) => void; onGround: () => void; onClose: () => void;
}) {
  const { shape } = pick;
  const sizes = useMemo(() => faceSizes(shape), [shape]);
  const { title, note } = faceTitle(shape);
  // one line, label and pair of extension lines per dimension; how many never depends on the camera
  const drawn = scene.faceDims(shape);
  const edges = useMemo(() => (pinned ? ownEdges(shape, (mm) => formatLength(mm, units)) : NO_EDGES), [shape, pinned, units]);
  const all = edges.length <= MAX_LABELS;
  const [hotEdge, setHot] = useState<number | null>(null);
  const hot = hotEdge !== null && hotEdge < edges.length ? hotEdge : null;
  const svg = useRef<SVGSVGElement>(null);
  const edgeLines = useRef<SVGGElement>(null);
  const edgeLabels = useRef<(HTMLButtonElement | null)[]>([]);
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  const card = useRef<HTMLDivElement>(null);

  const place = () => {
    const s = svg.current, c = card.current;
    if (!s || !c) return;
    const { w, h } = scene.screen();
    const dims = scene.faceDims(shape);
    const lines = dims.map((d) => ({ a: scene.toScreen(d.a), b: scene.toScreen(d.b), ea: scene.toScreen(d.ea), eb: scene.toScreen(d.eb) }));

    // the card: beside the face and its dimensions; on a phone, along the bottom
    const cw = c.offsetWidth, ch = c.offsetHeight, gap = 28;
    const pts = [...scene.faceCorners(shape).map((p) => scene.toScreen(p)), ...lines.flatMap((l) => [l.a, l.b])];
    const l = Math.min(...pts.map((p) => p[0])), r = Math.max(...pts.map((p) => p[0]));
    const cy = (Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2;
    const fits = (x: number) => x >= 12 && x + cw <= w - 12;
    const x = w < 560 ? 12 : fits(r + gap) ? r + gap : fits(l - gap - cw) ? l - gap - cw : w - cw - 12;
    const y = w < 560 ? h - ch - 12 : Math.max(76, Math.min(cy - ch / 2, h - ch - 16));
    c.style.transform = `translate(${x}px, ${y}px)`;

    // labels: beside the middle of their line, slid along it when something is in the way
    const taken = [{ x0: x, y0: y, x1: x + cw, y1: y + ch }];
    // on a phone the toolbar is as wide as the view
    const bar = w < 560 ? c.closest('.cv-stage')?.querySelector<HTMLElement>('.cv-toolbar') : null;
    if (bar) taken.push({ x0: 0, y0: 0, x1: w, y1: bar.offsetHeight });
    lines.forEach(({ a, b, ea, eb }, i) => {
      const g = s.children[i], set = (n: number, at: Record<string, number | string>) => { for (const k in at) g?.children[n]?.setAttribute(k, String(at[k])); };
      set(0, { x1: ea[0], y1: ea[1], x2: a[0], y2: a[1] });
      set(1, { x1: eb[0], y1: eb[1], x2: b[0], y2: b[1] });
      set(2, { x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
      // ticks at 45° to the screen, like the drawings
      set(3, { d: [a, b].map(([px, py]) => `M${px - 4} ${py + 4}L${px + 4} ${py - 4}`).join('') });
      set(4, { cx: a[0], cy: a[1] });
      set(5, { cx: b[0], cy: b[1] });
      const el = labels.current[i];
      if (!el) return;
      const hw = el.offsetWidth / 2, hh = el.offsetHeight / 2;
      let nx = a[0] - ea[0] + b[0] - eb[0], ny = a[1] - ea[1] + b[1] - eb[1];
      if (Math.hypot(nx, ny) < 1) { nx = b[1] - a[1]; ny = a[0] - b[0]; if (ny > 0) { nx = -nx; ny = -ny; } } // across a circle: above the line
      const n = Math.hypot(nx, ny) || 1;
      const off = (Math.abs(nx) * hw + Math.abs(ny) * hh) / n + 7;
      const at = (t: number, side: number) => [a[0] + (b[0] - a[0]) * t + (nx / n) * off * side, a[1] + (b[1] - a[1]) * t + (ny / n) * off * side];
      const free = ([px, py]: number[]) => px - hw > 4 && px + hw < w - 4 && py - hh > 4 && py + hh < h - 4
        && taken.every((q) => px + hw + 4 < q.x0 || px - hw - 4 > q.x1 || py + hh + 3 < q.y0 || py - hh - 3 > q.y1);
      const tries = [1, -1].flatMap((side) => [0.5, 0.35, 0.65, 0.2, 0.8, 0.05, 0.95].map((t) => at(t, side)));
      const spot = tries.find(free), [lx, ly] = spot ?? tries[0];
      // no room (a phone, a small part): the card has the hole sizes, so only the main ones insist
      const drop = !spot && (dims[i].size.id === 'hole' || dims[i].size.id === 'boss');
      el.style.visibility = drop ? 'hidden' : '';
      if (drop) return;
      taken.push({ x0: lx - hw, y0: ly - hh, x1: lx + hw, y1: ly + hh });
      el.style.left = `${lx}px`; el.style.top = `${ly}px`;
    });

    // measurements kept earlier have labels of their own
    const stage = s.getBoundingClientRect();
    for (const el of edges.length ? c.closest('.cv-stage')?.querySelectorAll('.meas-label') ?? [] : []) {
      const r = el.getBoundingClientRect();
      if (r.width) taken.push({ x0: r.left - stage.left, y0: r.top - stage.top, x1: r.right - stage.left, y1: r.bottom - stage.top });
    }
    // edges: the label sits on its edge, or beside it when the edge is too short for that
    edges.forEach((e, i) => {
      const pts = e.path.map((p) => scene.toScreen(p));
      edgeLines.current?.children[i]?.setAttribute('points', pts.map((p) => p.join()).join(' '));
      const el = edgeLabels.current[i];
      if (!el) return;
      const hw = el.offsetWidth / 2, hh = el.offsetHeight / 2;
      const run = [0];
      for (let k = 1; k < pts.length; k++) run.push(run[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
      const total = run[run.length - 1];
      const on = (t: number) => {
        let k = 1;
        while (k < pts.length - 1 && run[k] < total * t) k++;
        const f = run[k] > run[k - 1] ? (total * t - run[k - 1]) / (run[k] - run[k - 1]) : 0;
        return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * f, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f];
      };
      const [p, q, m] = [pts[0], pts[pts.length - 1], on(0.5)];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, nx = (p[1] - q[1]) / l, ny = (q[0] - p[0]) / l;
      const off = Math.abs(nx) * hw + Math.abs(ny) * hh + 7;
      const beside = [1, -1].map((s) => [m[0] + nx * off * s, m[1] + ny * off * s]);
      const along = [0.5, 0.35, 0.65, 0.2, 0.8].map(on);
      const free = ([px, py]: number[]) => px - hw > 4 && px + hw < w - 4 && py - hh > 4 && py + hh < h - 4
        && taken.every((q) => px + hw + 4 < q.x0 || px - hw - 4 > q.x1 || py + hh + 3 < q.y0 || py - hh - 3 > q.y1);
      const tries = total > 2 * (Math.abs(ny) * hw + Math.abs(nx) * hh) + 12 ? [...along, ...beside] : beside;
      const spot = tries.find(free), [lx, ly] = spot ?? tries[0];
      // no room: the card has the length, and pointing at the edge shows it
      const drop = !spot && i !== hot;
      el.style.visibility = drop ? 'hidden' : '';
      if (drop) return;
      taken.push({ x0: lx - hw, y0: ly - hh, x1: lx + hw, y1: ly + hh });
      el.style.left = `${lx}px`; el.style.top = `${ly}px`;
    });
  };
  useLayoutEffect(() => {
    scene.onPlace = place;
    place();
    return () => { scene.onPlace = undefined; };
  });

  // the edge under the cursor. Found on screen, so that the lines never get in the way of turning the part.
  const last = useRef<{ x: number; y: number } | null>(null);
  const under = () => {
    if (!last.current) return null;
    const { x, y } = last.current;
    let best: number | null = null, near = 10;
    edges.forEach((e, i) => {
      const pts = e.path.map((p) => scene.toScreen(p));
      for (let k = 1; k < pts.length; k++) {
        const [a, b] = [pts[k - 1], pts[k]], dx = b[0] - a[0], dy = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y);
        if (d < near) { near = d; best = i; }
      }
    });
    return best;
  };
  useEffect(() => {
    const el = scene.vp.renderer.domElement;
    const move = (e: PointerEvent) => {
      if (e.type === 'pointermove' && e.buttons) return;
      const r = el.getBoundingClientRect();
      last.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      setHot(under());
    };
    setHot(under());
    el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
    return () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerdown', move); };
  }, [edges]);

  return (
    <div class="cv-face">
      <svg ref={svg} class="part-dim" aria-hidden="true">
        {drawn.map((_, i) => <g key={i}><line class="e1" /><line class="e2" /><line class="d" /><path class="t" /><circle r="3.2" /><circle r="3.2" /></g>)}
        <g ref={edgeLines}>{edges.map((_, i) => <polyline key={i} class={i === hot ? 'edge hot' : 'edge'} visibility={all || i === hot ? 'visible' : 'hidden'} />)}</g>
      </svg>
      {drawn.map((d, i) => <span key={i} ref={(el) => { labels.current[i] = el; }} class="part-dim-label" aria-hidden="true">{sizeText(d.size, units)}</span>)}
      {edges.map((e, i) => (all || i === hot) && (
        <button key={`e${i}`} ref={(el) => { edgeLabels.current[i] = el; }} type="button" class={i === hot ? 'part-dim-label edge hot' : 'part-dim-label edge'} title="Add to Measurements"
          onClick={() => onEdge(e)} onPointerEnter={() => setHot(i)} onFocus={() => setHot(i)}>{all ? `${letter(i)} ` : ''}{edgeText(e, units)}</button>
      ))}
      <div ref={card} class={`part-card${pinned ? ' pinned' : ''}`} role={pinned ? 'dialog' : 'status'} aria-label={pinned ? `${title} sizes` : undefined}>
        <div class="head"><b>{title}</b>{pinned
          ? <div class="btns">
              {part !== null && <button type="button" class="icon-btn" aria-label={`Hide ${part}`} title={`Hide ${part}. The Parts list shows it again.`} onClick={onHide}><IconEye /></button>}
              <button type="button" class="icon-btn" aria-label="Close" onClick={onClose}><IconClose size={14} /></button>
            </div>
          : <span>{note}</span>}</div>
        <dl>
          {sizes.map((s, i) => (
            <div key={i} class={s.id === 'hole' || s.id === 'boss' || shape.kind === 'curved' ? '' : 'main'}><dt>{s.label}</dt><dd class="mono">{sizeText(s, units)}</dd></div>
          ))}
          {shape.kind === 'flat' && shape.openings > 0 && <div><dt>Other openings</dt><dd class="mono">{shape.openings}</dd></div>}
          {all && edges.map((e, i) => (
            <div key={`e${i}`} class={i === hot ? 'edge hot' : 'edge'} onPointerEnter={() => setHot(i)} onPointerLeave={() => setHot(null)}><dt>Edge {letter(i)}</dt><dd class="mono">{edgeText(e, units)}</dd></div>
          ))}
          {!all && shape.kind === 'flat' && <div><dt>Edges</dt><dd class="mono">{shape.edges.length}</dd></div>}
          <div><dt>Area</dt><dd class="mono">{formatArea(shape.area, units)}</dd></div>
        </dl>
        {!all && <div class="hint">Point at an edge to see its length.</div>}
        {pinned
          ? <div class="acts">
              <button type="button" class="btn small" onClick={onKeep} title="Adds it to Measurements">Keep</button>
              {shape.kind === 'flat' && <button type="button" class="btn small" onClick={onGround} title="Turns the part so that this face is at the bottom">Put on ground</button>}
            </div>
          : <div class="foot">Click to hold it here</div>}
      </div>
    </div>
  );
}
