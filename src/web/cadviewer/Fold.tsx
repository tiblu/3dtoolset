/**
 * Units and Size in the CAD Viewer's side panel: one line each until opened. The board is
 * "CAD Viewer: Units and Size on one line each" on the design canvas.
 */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatNumber, type Units } from '../../core/units.ts';
import { IconDown, IconUp } from '../icons.tsx';
import { pref, setPref } from '../store.ts';

/** Closed at first; after that each section is how this device last left it. */
export function useFold(id: 'units' | 'size') {
  const key = `cad.open.${id}`;
  const [open, setOpen] = useState(() => pref(key, false));
  return { open, toggle: () => { setPref(key, !open); setOpen(!open); } };
}

/** A section whose whole heading line opens and closes it. `line` stands in for the heading while it's closed. */
export function Fold({ title, open, onToggle, line, aside, notice, children }: {
  title: string; open: boolean; onToggle: () => void;
  /** closed: in place of the title and the space after it */
  line?: ComponentChildren;
  /** open or closed: at the end of the line */
  aside?: ComponentChildren;
  /** open or closed: under the line */
  notice?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <section class="cv-fold">
      <h2><button type="button" aria-expanded={open} onClick={onToggle}>
        {!open && line ? line : <span class="t">{title}</span>}
        {aside}
        {open ? <IconUp size={16} /> : <IconDown size={16} />}
      </button></h2>
      {open && <div class="body">{children}</div>}
      {notice}
    </section>
  );
}

/** Ways to write the line, roomiest first: with its title, without, in smaller text, on two lines (styles.css). */
const FITS = ['title', 'bare', 'small', 'wrap'];

/** "Size  X 959.68 Y 698.59 Z 749.26 mm". Numbers are never rounded or cut: what gives way is the title, then the text size, then the single line. */
export function SizeLine({ title, size, units }: { title: string; size: number[]; units: Units }) {
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = el.current!;
    const fit = () => {
      const vals = box.lastElementChild as HTMLElement;
      for (const f of FITS) { box.dataset.fit = f; if (vals.scrollWidth <= vals.clientWidth) break; }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    document.fonts?.ready.then(fit);
    return () => ro.disconnect();
  }, [title, units, ...size]);
  return (
    <span class="cv-line" ref={el}>
      <span class="t">{title}</span>
      <span class="vals mono">
        {size.map((v, i) => (
          <span key={i}><span class={`ax ${'xyz'[i]}`}>{'XYZ'[i]}</span> {formatNumber(v, units)}{i === size.length - 1 && units.unit !== 'ft' ? ` ${units.unit}` : ''}</span>
        ))}
      </span>
    </span>
  );
}
