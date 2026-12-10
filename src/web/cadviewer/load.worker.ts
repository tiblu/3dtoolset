/// <reference lib="webworker" />
/**
 * Reads a model file off the main thread: parse, weld, scale to mm, then find the sharp
 * edges, round edges and face neighbours that measuring snaps to.
 */
import { loadModel } from '../../core/cad/info.ts';
import { measureData } from '../../core/cad/measure.ts';
import { ReadError } from '../../core/cad/readers.ts';
import type { LengthUnit } from '../../core/units.ts';

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

self.onmessage = async (e: MessageEvent<{ file?: File; sample?: boolean; assume: LengthUnit }>) => {
  try {
    let name: string, bytes: Uint8Array;
    if (e.data.sample) {
      post({ type: 'progress', step: 'Making the sample part' });
      const [{ default: Module }, { default: wasmUrl }, { sampleFlange, SAMPLE_NAME }] = await Promise.all([
        import('manifold-3d'), import('manifold-3d/manifold.wasm?url'), import('../../core/cad/sample.ts'),
      ]);
      const wasm = await Module({ locateFile: () => wasmUrl });
      wasm.setup();
      name = SAMPLE_NAME;
      bytes = sampleFlange(wasm);
    } else {
      const f = e.data.file!;
      name = f.name;
      post({ type: 'progress', step: 'Reading the file' });
      bytes = new Uint8Array(await f.arrayBuffer());
    }
    post({ type: 'progress', step: 'Reading the triangles' });
    const model = loadModel(name, bytes, e.data.assume);
    post({ type: 'progress', step: 'Finding edges and holes' });
    const md = model.indices.length ? measureData(model.positions, model.indices) : { edges: new Uint32Array(0), circles: new Float64Array(0), neighbours: new Int32Array(0) };
    post({ type: 'done', model, md, bytes: e.data.sample ? bytes : null },
      [model.positions.buffer, model.indices.buffer, md.edges.buffer, md.circles.buffer, md.neighbours.buffer]);
  } catch (err) {
    post({ type: 'error', error: String((err as Error)?.message ?? err), known: err instanceof ReadError || err instanceof SyntaxError });
  }
};
