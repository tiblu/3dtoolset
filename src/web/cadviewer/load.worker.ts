/// <reference lib="webworker" />
/**
 * Reads a model file off the main thread: parse, weld, scale to mm, then find the edges,
 * round edges and face neighbours that measuring snaps to. STEP and IGES first load the
 * OpenCascade import kernel (occt-import-js, 7.6 MB, once; the service worker keeps it).
 */
import { isDrawing, loadDrawingFile, loadModel, needsDwgKernel, needsKernel } from '../../core/cad/info.ts';
import type { PdfjsLike } from '../../core/cad/pdf.ts';
import { extOf } from '../../core/cad/readers.ts';
import type { LibreDwgLike } from '../../core/cad/dwg.ts';
import { measureData } from '../../core/cad/measure.ts';
import { ReadError } from '../../core/cad/readers.ts';
import type { OcctModule } from '../../core/cad/brep.ts';
import type { LengthUnit } from '../../core/units.ts';

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

async function fetchWithProgress(url: string, total: number, step: string, what = 'the CAD kernel'): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new ReadError(`Couldn't load ${what} (${res.status}). Check the connection and try again.`);
  total = Number(res.headers.get('content-length')) || total;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0, last = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    const pct = Math.min(99, Math.floor((got / total) * 100));
    if (pct !== last) { last = pct; post({ type: 'progress', step, pct, got, total }); }
  }
  const all = new Uint8Array(got);
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  return all.buffer;
}

let kernel: Promise<OcctModule> | null = null;
function loadKernel(): Promise<OcctModule> {
  kernel ??= (async () => {
    const [{ default: factory }, { default: wasmUrl }] = await Promise.all([
      import('occt-import-js'), import('occt-import-js/dist/occt-import-js.wasm?url'),
    ]);
    const bytes = await fetchWithProgress(wasmUrl, 7_604_031, 'Loading the CAD kernel');
    return (factory as unknown as (o: object) => Promise<OcctModule>)({
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
        WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance));
        return {};
      },
      print: () => {}, printErr: () => {},
    });
  })();
  kernel.catch(() => { kernel = null; });
  return kernel;
}

let libredwg: Promise<LibreDwgLike> | null = null;
/** LibreDWG (GPL-3.0, 7.9 MB wasm), for DWG only: DXF is read in TypeScript. */
function loadLibreDwg(): Promise<LibreDwgLike> {
  libredwg ??= (async () => {
    const [{ LibreDwg, createModule }, { default: wasmUrl }] = await Promise.all([
      import('@mlightcad/libredwg-web'),
      // the package exports only its entry, so the wasm is imported by path
      import('../../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url'),
    ]);
    const bytes = await fetchWithProgress(wasmUrl, 7_879_291, 'Loading LibreDWG, the DWG reader', 'the DWG reader');
    const inst = await (createModule as unknown as (o: object) => Promise<unknown>)({
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
        WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance));
        return {};
      },
      print: () => {}, printErr: () => {},
    });
    return LibreDwg.createByWasmInstance(inst as never) as unknown as LibreDwgLike;
  })();
  libredwg.catch(() => { libredwg = null; });
  return libredwg;
}

let pdfjs: Promise<PdfjsLike> | null = null;
/** pdf.js (Apache-2.0), for PDF only; its own worker code runs here, in this worker. */
function loadPdfjs(): Promise<PdfjsLike> {
  pdfjs ??= (async () => {
    const [lib, wk] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.mjs')]);
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = wk;
    return lib as unknown as PdfjsLike;
  })();
  pdfjs.catch(() => { pdfjs = null; });
  return pdfjs;
}

self.onmessage = async (e: MessageEvent<{ file?: File; sample?: boolean; assume: LengthUnit; assume2d?: LengthUnit; page?: number }>) => {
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
    if (isDrawing(name)) {
      const isPdf = extOf(name) === 'pdf';
      if (isPdf) post({ type: 'progress', step: 'Loading the PDF reader' });
      const [dwg, pdf] = await Promise.all([needsDwgKernel(name) ? loadLibreDwg() : undefined, isPdf ? loadPdfjs() : undefined]);
      post({ type: 'progress', step: isPdf ? `Reading page ${e.data.page ?? 1}` : 'Reading the drawing' });
      post({ type: 'done2d', drawing: await loadDrawingFile(name, bytes, { assume: e.data.assume2d, dwg, pdfjs: pdf, page: e.data.page }) });
      return;
    }
    const occt = needsKernel(name) ? await loadKernel() : undefined;
    post({ type: 'progress', step: occt ? 'Turning the solids into triangles' : 'Reading the triangles' });
    const model = loadModel(name, bytes, e.data.assume, occt);
    post({ type: 'progress', step: 'Finding edges and holes' });
    const md = model.indices.length ? measureData(model.positions, model.indices, model.faces) : { edges: new Uint32Array(0), circles: new Float64Array(0), neighbours: new Int32Array(0) };
    const transfer: Transferable[] = [model.positions.buffer, model.indices.buffer, md.edges.buffer, md.circles.buffer, md.neighbours.buffer];
    if (model.faces) transfer.push(model.faces.buffer);
    post({ type: 'done', model, md, bytes: e.data.sample ? bytes : null }, transfer);
  } catch (err) {
    post({ type: 'error', error: String((err as Error)?.message ?? err), known: err instanceof ReadError || err instanceof SyntaxError });
  }
};
