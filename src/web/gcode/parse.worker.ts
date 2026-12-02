/// <reference lib="webworker" />
/**
 * Parses a G-code file in chunks and reports progress. Also records where each line starts,
 * so the code panel can show any line without keeping a second copy as strings.
 */
import { GcodeParser } from '../../core/gcode/parser.ts';
import { unzipGcode3mf } from '../../core/gcode/archive.ts';
import { sampleGcode } from '../../core/gcode/sample.ts';

const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

self.onmessage = async (e: MessageEvent<{ file?: File; sample?: boolean }>) => {
  try {
    let bytes: Uint8Array;
    if (e.data.sample) bytes = new TextEncoder().encode(sampleGcode());
    else {
      const f = e.data.file!;
      bytes = new Uint8Array(await f.arrayBuffer());
      if (/\.3mf$/i.test(f.name)) {
        const inner = unzipGcode3mf(bytes);
        if (!inner) throw new Error('This 3MF file has no G-code inside. Slice it first, then export the plate as G-code (.gcode.3mf).');
        bytes = inner;
      }
    }
    // line start offsets
    let n = 1;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) n++;
    const starts = new Uint32Array(n);
    for (let i = 0, k = 1; i < bytes.length; i++) if (bytes[i] === 10 && k < n) starts[k++] = i + 1;

    const parser = new GcodeParser();
    const dec = new TextDecoder();
    const CH = 1 << 21;
    for (let i = 0; i < bytes.length; i += CH) {
      parser.push(dec.decode(bytes.subarray(i, Math.min(bytes.length, i + CH)), { stream: i + CH < bytes.length }));
      post({ type: 'progress', pct: Math.min(99, Math.round(((i + CH) / bytes.length) * 100)), layers: parser.layerCount });
    }
    const m = parser.finish();
    if (!m.feature.length) throw new Error('No moves found. Is this a G-code file?');
    post({ type: 'done', model: m, bytes, starts },
      [m.positions.buffer, m.feature.buffer, m.tool.buffer, m.speed.buffer, m.width.buffer, m.line.buffer, m.layer.buffer, bytes.buffer, starts.buffer]);
  } catch (err) {
    post({ type: 'error', error: String((err as Error)?.message ?? err) });
  }
};
