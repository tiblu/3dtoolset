/**
 * The measurement list with undo and redo (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y), shared by the 3D
 * and 2D views. Every change the user makes (a new measurement, a face or shape added to one,
 * a delete, Clear all) is one step. Rescaling for other units isn't a step: it is applied to
 * the whole history, so undo never brings back a measurement in the old units.
 */
import { useRef, useState } from 'preact/hooks';

const MAX_STEPS = 200;

export function useMeasureHistory<T extends { id: string }>() {
  const [list, setList] = useState<T[]>([]);
  const cur = useRef<T[]>([]);
  const past = useRef<T[][]>([]);
  const future = useRef<T[][]>([]);
  const counter = useRef(0);

  const show = (next: T[]) => { cur.current = next; setList(next); };
  // M numbers continue from the highest one on screen, so undoing M3 and measuring again gives M3
  const renumber = (l: T[]) => { counter.current = l.reduce((n, m) => Math.max(n, Number(m.id.slice(1)) || 0), 0); };

  return {
    list,
    /** the list now, for event handlers that outlive a render */
    current: cur,
    nextId: () => `M${++counter.current}`,
    /** one undoable step */
    change(fn: (l: T[]) => T[]) {
      const next = fn(cur.current);
      if (next === cur.current) return;
      past.current.push(cur.current);
      if (past.current.length > MAX_STEPS) past.current.shift();
      future.current = [];
      show(next);
    },
    /** not a step: every state, past and future, follows (the same file in other units) */
    mapAll(fn: (m: T) => T) {
      past.current = past.current.map((l) => l.map(fn));
      future.current = future.current.map((l) => l.map(fn));
      show(cur.current.map(fn));
    },
    /** a new file: no measurements, no history */
    reset() { past.current = []; future.current = []; counter.current = 0; show([]); },
    undo(): boolean {
      const prev = past.current.pop();
      if (!prev) return false;
      future.current.push(cur.current);
      renumber(prev); show(prev);
      return true;
    },
    redo(): boolean {
      const next = future.current.pop();
      if (!next) return false;
      past.current.push(cur.current);
      renumber(next); show(next);
      return true;
    },
  };
}

/** Ctrl+Z / ⌘Z is undo; Ctrl+Shift+Z, ⌘⇧Z and Ctrl+Y are redo. Null for any other key. */
export function undoKey(e: KeyboardEvent): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}
