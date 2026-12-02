/// <reference lib="webworker" />
/**
 * STEP export: loads the OpenCascade kernel (≈23 MB, once; the service worker keeps it for
 * offline use) and builds the exact solid with replicad. Reports download progress.
 */
import opencascade from 'replicad-opencascadejs';
import ocWasmUrl from 'replicad-opencascadejs/wasm?url';
import { setOC } from 'replicad';
import { capToStep } from '../../core/endcap/step.ts';
import type { CapSize } from '../../core/endcap/sizing.ts';

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
let oc: Promise<void> | null = null;

async function fetchWithProgress(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Couldn't load the CAD engine (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 23_000_000;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0, lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    const pct = Math.min(99, Math.floor((got / total) * 100));
    if (pct !== lastPct) { lastPct = pct; post({ type: 'progress', pct }); }
  }
  const all = new Uint8Array(got);
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  return all.buffer;
}

function loadOC() {
  oc ??= (async () => {
    const bytes = await fetchWithProgress(ocWasmUrl);
    const OC = await (opencascade as unknown as (o: object) => Promise<unknown>)({
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
        WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance));
        return {};
      },
      print: () => {}, printErr: () => {},
    });
    setOC(OC as Parameters<typeof setOC>[0]);
  })();
  return oc;
}

self.onmessage = async (e: MessageEvent<{ id: number; p: CapSize }>) => {
  const { id, p } = e.data;
  try {
    await loadOC();
    post({ type: 'progress', pct: 100, building: true });
    const r = await capToStep(p);
    post({ type: 'done', id, step: r.step }, [r.step.buffer]);
  } catch (err) {
    oc = null;
    post({ type: 'error', id, error: String((err as Error)?.message ?? err) });
  }
};
