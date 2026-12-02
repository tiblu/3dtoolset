/// <reference lib="webworker" />
/** Builds the cap mesh with manifold-3d off the main thread. */
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { buildCap } from '../../core/endcap/geometry.ts';
import type { CapSize } from '../../core/endcap/sizing.ts';

const ready = Module({ locateFile: () => wasmUrl }).then((m) => { m.setup(); return m; });

self.onmessage = async (e: MessageEvent<{ id: number; p: CapSize }>) => {
  const { id, p } = e.data;
  try {
    const wasm = await ready;
    const mesh = buildCap(wasm, p);
    (self as unknown as Worker).postMessage({ id, ok: true, mesh }, [mesh.positions.buffer, mesh.indices.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
