/**
 * The cap in 3D, with sizes on the model: hover a part and it turns lime, its main size is
 * drawn on it and a card lists all of its sizes. Click (tap) it and the card gets fields;
 * Enter or leaving a field applies it, like the editable drawing, and the model rebuilds in
 * place. Dragging still orbits: only a click that did not move opens the card.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as THREE from 'three';
import type { TriMesh } from '../../core/endcap/geometry.ts';
import type { CapSize } from '../../core/endcap/sizing.ts';
import { DIM_EDITS, fmt } from '../../core/endcap/drawing.ts';
import { classifyTriangles, partAt, partInfo, type PartInfo, type PartRef } from '../../core/endcap/parts.ts';
import { Viewport } from '../viewport.ts';
import { IconCheck, IconClose, IconUndo, IconWarn } from '../icons.tsx';

type V3 = [number, number, number];
interface Pick { part: PartRef; hit: V3 }

const MODEL = new THREE.Color(0xff8a1f);
const TINT = new THREE.Color(0xff8a1f).lerp(new THREE.Color(0x96db02), 0.72);

export function CapView({ mesh, meshP, p, visible, dim, sizeKey, custom, overrides, autoOf, onEdit }: {
  mesh: TriMesh | null;
  /** the sizes `mesh` was built from */
  meshP: CapSize | null;
  /** the sizes now (ahead of the mesh while it rebuilds) */
  p: CapSize | null;
  visible: boolean; dim: boolean; sizeKey: string;
  /** grip shows as Custom */
  custom: boolean;
  /** the size without its override, or null when it is not overridden */
  /** the Advanced values now, for undo */
  overrides: Record<string, number>;
  autoOf: (id: string) => number | null;
  /** null removes the override */
  onEdit: (param: string, value: number | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const vp = useRef<Viewport | null>(null);
  const fittedFor = useRef('');
  const model = useRef<{ solid: THREE.Mesh; colors: THREE.BufferAttribute; ids: Uint16Array; parts: PartRef[] } | null>(null);
  const [hover, setHover] = useState<Pick | null>(null);
  const [open, setOpen] = useState<Pick | null>(null);
  const active = open ?? hover;
  const meshPRef = useRef(meshP);
  meshPRef.current = meshP;

  useEffect(() => {
    vp.current = new Viewport(host.current!);
    return () => { vp.current?.dispose(); vp.current = null; };
  }, []);

  // the model, one colour per triangle so a part can be tinted
  useEffect(() => {
    const v = vp.current;
    if (!v || !mesh || !meshP) return;
    v.content.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    v.content.clear();
    const nt = mesh.indices.length / 3;
    const pos = new Float32Array(nt * 9);
    for (let i = 0; i < nt * 3; i++) pos.set(mesh.positions.subarray(mesh.indices[i] * 3, mesh.indices[i] * 3 + 3), i * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const colors = new THREE.BufferAttribute(new Float32Array(nt * 9), 3);
    g.setAttribute('color', colors);
    const solid = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.02, flatShading: true }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 28), new THREE.LineBasicMaterial({ color: 0x6e3405, transparent: true, opacity: 0.55 }));
    v.content.add(solid, edges);
    const { ids, parts } = classifyTriangles(meshP, mesh.positions, mesh.indices);
    model.current = { solid, colors, ids, parts };
    // a part that is gone (no weld-seam gap any more) closes its card
    const keep = (x: Pick | null) => (x && parts.some((q) => q.key === x.part.key) ? x : null);
    setHover(keep); setOpen(keep);
    tint(active && keep(active) ? active.part.key : null);
    const half = Math.max(mesh.bbox.max[0], mesh.bbox.max[1]);
    v.setGrid(half + 20);
    if (fittedFor.current !== sizeKey) { fittedFor.current = sizeKey; v.fit('iso'); }
    v.render();
  }, [mesh]);
  useEffect(() => { if (visible) vp.current?.resize(); }, [visible]);

  const tinted = useRef<string | null | undefined>(undefined);
  /** the tinted part's box, to put the card beside it */
  const partBox = useRef<THREE.Box3 | null>(null);
  function tint(key: string | null) {
    const m = model.current;
    if (!m) return;
    const id = key === null ? -1 : m.parts.findIndex((q) => q.key === key);
    const a = m.colors.array as Float32Array;
    for (let t = 0; t < m.ids.length; t++) {
      const c = m.ids[t] === id ? TINT : MODEL;
      for (let k = 0; k < 3; k++) { a[t * 9 + k * 3] = c.r; a[t * 9 + k * 3 + 1] = c.g; a[t * 9 + k * 3 + 2] = c.b; }
    }
    m.colors.needsUpdate = true;
    const box = new THREE.Box3(), pos = m.solid.geometry.getAttribute('position'), q = new THREE.Vector3();
    for (let t = 0; t < m.ids.length; t++) if (m.ids[t] === id) for (let k = 0; k < 3; k++) box.expandByPoint(q.fromBufferAttribute(pos, t * 3 + k));
    partBox.current = box.isEmpty() ? null : box;
    tinted.current = key;
    vp.current?.render();
  }
  useEffect(() => { const k = active?.part.key ?? null; if (k !== tinted.current) tint(k); }, [active?.part.key]);

  // pointer: hover with a mouse, click or tap to open; a drag orbits
  useEffect(() => {
    const v = vp.current!;
    const el = v.renderer.domElement;
    const ray = new THREE.Raycaster();
    const pickAt = (x: number, y: number): Pick | null => {
      const m = model.current;
      if (!m) return null;
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), v.camera);
      const hit = ray.intersectObject(m.solid, false)[0];
      if (!hit || hit.faceIndex == null || !hit.face || !meshPRef.current) return null;
      const at: V3 = [hit.point.x, hit.point.y, hit.point.z];
      const exact = partAt(meshPRef.current, at, [hit.face.normal.x, hit.face.normal.y, hit.face.normal.z], true);
      return { part: m.parts.find((q) => q.key === exact.key) ?? m.parts[m.ids[hit.faceIndex]], hit: at };
    };
    let frame = 0, last: PointerEvent | null = null, down: { x: number; y: number } | null = null;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      last = e;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const ev = last!;
        const pk = ev.buttons ? null : pickAt(ev.clientX, ev.clientY);
        el.style.cursor = pk ? 'pointer' : '';
        setHover((h) => (h?.part.key === pk?.part.key ? h : pk));
      });
    };
    const leave = () => { setHover(null); el.style.cursor = ''; };
    const pdown = (e: PointerEvent) => { down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null; };
    const up = (e: PointerEvent) => {
      if (!down || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 5) return;
      setOpen(pickAt(e.clientX, e.clientY));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointerdown', pdown);
    el.addEventListener('pointerup', up);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointerdown', pdown);
      el.removeEventListener('pointerup', up);
    };
  }, []);

  // the dimension is drawn from the sizes of the model on screen; the card shows the sizes now
  const shape = useMemo(() => (active && meshP ? partInfo(meshP, active.part, active.hit) : null), [active?.part.key, active?.hit, meshP]);
  // the field being edited: its size is the one drawn
  const [field, setField] = useState<number | null>(null);
  useEffect(() => setField(null), [open?.part.key]);
  const drawn = shape ? shape.fields[Math.min(field ?? shape.main, shape.fields.length - 1)].dim : null;
  const info = useMemo(() => (active && p ? partInfo(p, active.part, active.hit) : null), [active?.part.key, active?.hit, p]);

  // keep the overlay on the model as the camera moves
  const svg = useRef<SVGSVGElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const place = () => {
    const v = vp.current, s = svg.current;
    if (!v || !s || !shape || !drawn || !host.current) return;
    const w = host.current.clientWidth, h = host.current.clientHeight;
    const P = (q: V3) => { const t = new THREE.Vector3(...q).project(v.camera); return [(t.x + 1) / 2 * w, (1 - t.y) / 2 * h]; };
    const [a, b, ea, eb] = [P(drawn.a), P(drawn.b), P(drawn.ea), P(drawn.eb)];
    const set = (sel: string, at: Record<string, number | string>) => { const n = s.querySelector(sel); if (n) for (const k in at) n.setAttribute(k, String(at[k])); };
    set('.e1', { x1: ea[0], y1: ea[1], x2: a[0], y2: a[1] });
    set('.e2', { x1: eb[0], y1: eb[1], x2: b[0], y2: b[1] });
    set('.d', { x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
    set('.p1', { cx: a[0], cy: a[1] });
    set('.p2', { cx: b[0], cy: b[1] });
    // ticks at 45° to the screen, like the drawings
    set('.t', { d: [a, b].map(([x, y]) => `M${x - 4} ${y + 4}L${x + 4} ${y - 4}`).join('') });
    let cardBox: { x: number; y: number; w: number; h: number } | null = null;
    const c = card.current;
    if (c) {
      // beside the part (and its dimension), right if it fits, else left, else by the dimension
      const cw = c.offsetWidth, ch = c.offsetHeight, gap = 24;
      // placed by the main size, so it stays put while another field is edited
      const main = shape.fields[shape.main].dim, ma = P(main.a), mb = P(main.b);
      const xs = [ma[0], mb[0]], ys = [ma[1], mb[1]];
      const bb = partBox.current;
      if (bb) for (let k = 0; k < 8; k++) { const q = P([k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z]); xs.push(q[0]); ys.push(q[1]); }
      const l = Math.min(...xs), r = Math.max(...xs), cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      let x = r + gap + cw <= w - 12 ? r + gap : l - gap - cw >= 12 ? l - gap - cw : Math.max(ma[0], mb[0]) + 56;
      x = Math.max(12, Math.min(x, w - cw - 12));
      const y = Math.max(12, Math.min(cy - ch / 2, h - ch - 64));
      c.style.left = `${x}px`; c.style.top = `${y}px`;
      cardBox = { x, y, w: cw, h: ch };
    }
    const lb = label.current;
    if (lb) {
      // beside the line, on the side away from the part; slid along the line if the card covers the middle
      const dx = (a[0] + b[0] - ea[0] - eb[0]) / 2, dy = (a[1] + b[1] - ea[1] - eb[1]) / 2, len = Math.hypot(dx, dy);
      const ox = len > 1 ? (dx / len) * 22 : 22, oy = len > 1 ? (dy / len) * 16 : 0;
      const lw = lb.offsetWidth / 2 + 6, lh = lb.offsetHeight / 2 + 6;
      const at = (t: number) => [a[0] + (b[0] - a[0]) * t + ox, a[1] + (b[1] - a[1]) * t + oy];
      const free = ([x, y]: number[]) => !cardBox || x + lw < cardBox.x || x - lw > cardBox.x + cardBox.w || y + lh < cardBox.y || y - lh > cardBox.y + cardBox.h;
      const [lx, ly] = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].map(at).find(free) ?? at(0.5);
      lb.style.left = `${lx}px`; lb.style.top = `${ly}px`;
    }
  };
  useLayoutEffect(() => {
    const v = vp.current;
    if (!v) return;
    v.onBeforeRender = place;
    place();
  });

  const close = () => { setOpen(null); vp.current?.renderer.domElement.focus(); };

  return (
    <div ref={host} class={`stage3d${dim ? ' dim' : ''}`} style={visible ? '' : 'display: none'} aria-label="3D preview of the cap in print orientation">
      {shape && info && (
        <>
          <svg ref={svg} class="part-dim" aria-hidden="true">
            <line class="e1" /><line class="e2" /><line class="d" />
            <path class="t" />
            <circle class="p1" r="3.2" /><circle class="p2" r="3.2" />
          </svg>
          <span ref={label} class="part-dim-label" aria-hidden="true">{drawn?.label}</span>
          {open
            ? <PartEditor key={open.part.key} cardRef={card} info={info} p={p!} field={field} onField={setField} custom={custom} broken={dim} overrides={overrides} autoOf={autoOf} onEdit={onEdit} onClose={close} />
            : <PartCard cardRef={card} info={info} />}
        </>
      )}
    </div>
  );
}

const unit = (id: string) => (id === 'plug_corner_r' || id === 'head_corner_r' ? 'mm radius' : 'mm');

function PartCard({ cardRef, info }: { cardRef: { current: HTMLDivElement | null }; info: PartInfo }) {
  return (
    <div ref={cardRef} class="part-card" role="status" aria-live="polite">
      <div class="head"><b>{info.title}</b><span>{info.note}</span></div>
      <dl>
        {info.fields.map((f, i) => (
          <div key={f.id} class={i === info.main ? 'main' : ''}><dt>{f.label}</dt><dd class="mono">{fmt(f.value)} mm</dd></div>
        ))}
      </dl>
      <div class="foot">Click the {info.title.toLowerCase()} to change {info.fields.length > 1 ? 'a size' : 'it'}</div>
    </div>
  );
}

/** The last applied field, kept while the cap can't be built with it. */
interface Failed { id: string; text: string; param: string; prev: number | undefined }

function PartEditor({ cardRef, info, p, field, onField, custom, broken, overrides, autoOf, onEdit, onClose }: {
  cardRef: { current: HTMLDivElement | null }; info: PartInfo; p: CapSize; custom: boolean;
  /** the focused field, drawn on the model */
  field: number | null; onField: (i: number | null) => void;
  /** the cap can't be built with the values now; `p` is then the last cap that could */
  broken: boolean; overrides: Record<string, number>;
  autoOf: (id: string) => number | null; onEdit: (param: string, value: number | null) => void; onClose: () => void;
}) {
  const [text, setText] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const [last, setLast] = useState<Failed | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  useEffect(() => { first.current?.focus(); first.current?.select(); }, []);
  // the field that broke the cap keeps what was typed, until the cap builds again
  const failed = broken && last ? last : null;
  useEffect(() => { if (!broken && last) setLast(null); });

  const shown = (id: string, v: number) => text[id] ?? (failed?.id === id ? failed.text : fmt(v));
  const num = (s: string) => Number(s.trim().replace(',', '.'));
  const apply = (id: string, v: number) => {
    const s = text[id];
    setText((t) => { const n = { ...t }; delete n[id]; return n; });
    if (s === undefined) return;
    const x = num(s);
    if (!(Number.isFinite(x) && x > 0)) return;
    if (failed?.id === id ? s.trim() === failed.text.trim() : fmt(x) === fmt(v)) return;
    const def = DIM_EDITS[id];
    // undo goes back to the value before the cap broke, however often the field is retried
    const prev = failed && failed.param === def.param ? failed.prev : overrides[def.param];
    setLast({ id, text: s.trim(), param: def.param, prev });
    onEdit(def.param, Number(def.toParam(x, p).toFixed(4)));
    setDone(true);
  };
  const undo = (f: Failed) => {
    setLast(null);
    setText((t) => { const n = { ...t }; delete n[f.id]; return n; });
    onEdit(f.param, f.prev ?? null);
    inputs.current[f.id]?.focus();
  };

  return (
    <div ref={cardRef} class="part-card editing" role="dialog" aria-label={`${info.title} sizes`}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div class="head">
        <b>{info.title}</b>
        <button type="button" class="icon-btn" aria-label="Close" onClick={onClose}><IconClose size={14} /></button>
      </div>
      <div class="fields">
        {info.fields.map((f, i) => {
          const t = shown(f.id, f.value);
          const isFailed = failed?.id === f.id && text[f.id] === undefined;
          const bad = !(Number.isFinite(num(t)) && num(t) > 0) || isFailed;
          const auto = autoOf(f.id);
          const back = isFailed && failed ? (failed.prev === undefined ? auto : DIM_EDITS[f.id].value(p)) : null;
          return (
            <label key={f.id} class={i === (field ?? info.main) ? 'main' : ''}>
              <span class="l"><span>{f.label}</span>{auto !== null && <span class="auto">auto {fmt(auto)}</span>}</span>
              <span class="in" data-invalid={bad}>
                <input ref={(el) => { inputs.current[f.id] = el; if (i === info.main) first.current = el; }}
                  type="text" inputMode="decimal" autoComplete="off" spellcheck={false}
                  value={t} aria-label={`${info.title} ${f.label.toLowerCase()}, ${unit(f.id)}`} aria-invalid={bad}
                  aria-describedby={isFailed ? 'part-card-err' : undefined}
                  onInput={(e) => setText((x) => ({ ...x, [f.id]: e.currentTarget.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(f.id, f.value); } }}
                  onFocus={() => onField(i)}
                  onBlur={() => { apply(f.id, f.value); onField(null); }} />
                {isFailed && failed
                  ? <UndoButton back={back} onUndo={() => undo(failed)} />
                  : <span>mm</span>}
              </span>
            </label>
          );
        })}
      </div>
      {failed
        ? <div class="err" id="part-card-err" role="alert"><IconWarn size={14} />The cap can't be built with this value. Change it, or undo.</div>
        : done && <div class="ok"><IconCheck size={14} />Model updated{custom ? ' · Grip is now Custom' : ''}</div>}
      <div class="foot">Enter applies · Esc closes · same values as Advanced</div>
    </div>
  );
}

/** In a field whose value the cap can't be built with: puts back the value from before. */
export function UndoButton({ back, onUndo }: { back: number | string | null; onUndo: () => void }) {
  const what = back === null ? 'Undo, back to auto' : `Undo, back to ${typeof back === 'number' ? `${fmt(back)} mm` : back}`;
  return (
    <button type="button" class="field-undo" title={what} aria-label={what}
      onMouseDown={(e) => e.preventDefault()} onClick={onUndo}><IconUndo size={14} /></button>
  );
}
