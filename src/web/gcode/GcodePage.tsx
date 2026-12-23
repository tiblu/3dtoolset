import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as THREE from 'three';
import { FEATURES, TRAVEL } from '../../core/gcode/features.ts';
import type { GcodeModel } from '../../core/gcode/parser.ts';
import { formatDuration, summarize } from '../../core/gcode/summary.ts';
import { Viewport } from '../viewport.ts';
import { ToolpathObject, GRADIENT, type ColorMode } from './scene.ts';
import { replaceQuery, takeHandOver } from '../router.ts';
import { ToolRecent } from '../recent.tsx';
import { addRecent } from '../store.ts';
import { alertToast } from '../app.tsx';
import { FullViewButton } from '../fullview.tsx';
import { IconClose, IconDown, IconFile, IconPause, IconPlay, IconReload, IconStepBack, IconStepFwd, IconUp } from '../icons.tsx';

type Loaded = { model: GcodeModel; bytes: Uint8Array; starts: Uint32Array; name: string };
type Phase = { k: 'empty' } | { k: 'loading'; name: string; pct: number; layers: number } | { k: 'error'; name: string; msg: string } | { k: 'loaded' };

const ACCEPT = '.gcode,.gco,.g,.3mf';
const isTyping = (e: Event) => e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);

interface FileHandleLike { getFile(): Promise<File> }
type OpenPicker = (o: object) => Promise<FileHandleLike[]>;

export function GcodePage({ query }: { query: string }) {
  const [phase, setPhase] = useState<Phase>({ k: 'empty' });
  const [data, setData] = useState<Loaded | null>(null);
  const worker = useRef<Worker | null>(null);
  const handle = useRef<FileHandleLike | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const cancel = () => { worker.current?.terminate(); worker.current = null; };
  useEffect(() => cancel, []);

  const load = (src: { file?: File; sample?: boolean }) => {
    cancel();
    const name = src.sample ? 'sample-tower.gcode' : src.file!.name;
    setPhase({ k: 'loading', name, pct: 0, layers: 0 });
    const w = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') setPhase({ k: 'loading', name, pct: m.pct, layers: m.layers });
      else if (m.type === 'done') {
        w.terminate(); worker.current = null;
        setData({ model: m.model, bytes: m.bytes, starts: m.starts, name });
        setPhase({ k: 'loaded' });
        if (src.file) addRecent({ id: `gcode:${name}`, tool: 'gcode-viewer', title: name, href: '#/gcode-viewer' }, src.file);
      } else {
        w.terminate(); worker.current = null;
        setPhase({ k: 'error', name, msg: m.error });
      }
    };
    w.postMessage(src);
  };

  // #/gcode-viewer?sample=1 (Home's "Try a sample") opens the built-in sample
  useEffect(() => {
    if (new URLSearchParams(query).get('sample') !== '1') return;
    replaceQuery('gcode-viewer', '');
    load({ sample: true });
  }, [query]);

  // files handed over by the global drop target or Recent
  useEffect(() => {
    const take = () => { const f = takeHandOver(); if (f) { handle.current = null; load({ file: f }); } };
    take();
    addEventListener('3dt:file', take);
    return () => removeEventListener('3dt:file', take);
  }, []);

  // paste G-code text
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      if (isTyping(e)) return;
      const text = e.clipboardData?.getData('text');
      if (text && /^\s*(;|G\d|M\d|T\d)/m.test(text)) load({ file: new File([text], 'pasted.gcode') });
    };
    addEventListener('paste', on);
    return () => removeEventListener('paste', on);
  }, []);

  const choose = async () => {
    const picker = (window as unknown as { showOpenFilePicker?: OpenPicker }).showOpenFilePicker;
    if (picker) {
      try {
        const [h] = await picker({ types: [{ description: 'G-code', accept: { 'text/plain': ['.gcode', '.gco', '.g'], 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml': ['.3mf'] } }] });
        handle.current = h;
        load({ file: await h.getFile() });
      } catch { /* cancelled */ }
    } else fileInput.current?.click();
  };
  const reload = async () => {
    if (handle.current) load({ file: await handle.current.getFile() });
    else choose();
  };

  const picker = <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) { handle.current = null; load({ file: f }); } e.currentTarget.value = ''; }} />;

  if (phase.k === 'loaded' && data) {
    return <>{picker}<Viewer key={data.name + data.model.feature.length} data={data} choose={choose} reload={reload} canReload={!!handle.current} /></>;
  }
  return (
    <main class="preview" aria-label="G-code viewer">
      {picker}
      <div class="drop">
        {phase.k === 'loading' ? (
          <div class="progress" role="status">
            <div class="row" style="justify-content: space-between"><b>Reading {phase.name}</b><span class="mono">{phase.pct} %</span></div>
            <div class="track"><div style={`width: ${phase.pct}%`} /></div>
            <div class="row" style="justify-content: space-between"><span class="muted small">{phase.layers} layers so far</span><button type="button" class="btn small" onClick={() => { cancel(); setPhase({ k: 'empty' }); }}>Cancel</button></div>
          </div>
        ) : (
          <div class="dropzone">
            <span class="tool-icon" style="width: 56px; height: 56px; border-radius: 14px"><IconFile size={28} /></span>
            <h1>Drop a G-code file here</h1>
            <p class="muted" style="margin: 0; line-height: 1.5">.gcode · .gco · .g · .gcode.3mf. The file is read in this browser and never uploaded.</p>
            {phase.k === 'error' && (
              <div class="card-error" role="alert" style="text-align: left; width: 100%">
                <div class="t">Couldn't open {phase.name}</div><div>{phase.msg}</div>
              </div>
            )}
            <div class="row" style="justify-content: center">
              <button type="button" class="btn primary" onClick={choose}>{phase.k === 'error' ? 'Choose another file' : 'Choose file'}</button>
              <button type="button" class="btn" onClick={() => { handle.current = null; load({ sample: true }); }}>Open a sample</button>
            </div>
            <p class="hint" style="margin: 0">Or paste G-code text with <kbd>Ctrl V</kbd>. From the command line: <span class="mono">npx 3dtoolset gcode-info print.gcode</span></p>
          </div>
        )}
        {phase.k !== 'loading' && <ToolRecent tool="gcode-viewer" open={(f) => { handle.current = null; load({ file: f }); }} />}
      </div>
    </main>
  );
}

function Viewer({ data, choose, reload, canReload }: { data: Loaded; choose: () => void; reload: () => void; canReload: boolean }) {
  const m = data.model;
  const L = m.layers.length;
  const summary = useMemo(() => summarize(m), [m]);
  const [range, setRange] = useState<[number, number]>([0, L - 1]);
  const [seg, setSeg] = useState(m.layers[L - 1].end - 1);
  const [mode, setMode] = useState<ColorMode>('feature');
  const [grad, setGrad] = useState<{ min: number; max: number; unit: string } | null>(null);
  const [vis, setVis] = useState<boolean[]>(() => FEATURES.map((f) => f.id !== TRAVEL));
  const [onlyTop, setOnlyTop] = useState(false);
  const [showBed, setShowBed] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 4 | 16 | 0>(4);
  const [codeOpen, setCodeOpen] = useState(true);

  const host = useRef<HTMLDivElement>(null);
  const vp = useRef<Viewport | null>(null);
  const tp = useRef<ToolpathObject | null>(null);
  const nozzle = useRef<THREE.Mesh | null>(null);

  useEffect(() => {
    const v = new Viewport(host.current!);
    vp.current = v;
    const t = new ToolpathObject(m);
    tp.current = t;
    v.content.add(t.lines);
    v.canPickLine = (h) => h.index !== undefined && t.isShown(h.index >> 1);
    const nz = new THREE.Mesh(new THREE.ConeGeometry(0.9, 3, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    nz.geometry.translate(0, 0, 1.5);
    nozzle.current = nz;
    v.scene.add(nz);
    const bb = m.stats.bbox;
    if (bb) {
      const cx = (bb.min[0] + bb.max[0]) / 2, cy = (bb.min[1] + bb.max[1]) / 2;
      v.setGrid(Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]) / 2 + 30, Math.round(cx / 10) * 10, Math.round(cy / 10) * 10);
      v.fit('iso', new THREE.Box3(new THREE.Vector3(...bb.min), new THREE.Vector3(...bb.max)));
    }
    return () => { t.dispose(); v.dispose(); };
  }, []);

  // push state into the shader
  useEffect(() => {
    const t = tp.current, v = vp.current; if (!t || !v) return;
    t.setLayers(range[0], range[1]); t.setMaxSeg(seg); t.setOnlyTop(onlyTop);
    vis.forEach((on, i) => t.setVisible(i, on));
    const P = m.positions, i = Math.max(0, Math.min(seg, m.feature.length - 1));
    nozzle.current?.position.set(P[i * 6 + 3], P[i * 6 + 4], P[i * 6 + 5]);
    v.render();
  }, [range, seg, vis, onlyTop]);
  useEffect(() => { const g = tp.current?.setColorMode(mode) ?? null; setGrad(g); vp.current?.render(); }, [mode]);
  useEffect(() => { vp.current?.scene.children.forEach((c) => { if (c instanceof THREE.Group && c !== vp.current!.content) c.visible = showBed; }); vp.current?.render(); }, [showBed]);

  const top = m.layers[range[1]];
  const setTop = (hi: number, keepSeg = false) => {
    hi = Math.max(0, Math.min(L - 1, hi));
    setRange(([lo]) => [Math.min(lo, hi), hi]);
    if (!keepSeg) setSeg(m.layers[hi].end - 1);
  };
  const stepMove = (d: number) => {
    let s = seg + d;
    if (s < top.start) { if (range[1] > 0) { setTop(range[1] - 1); } return; }
    if (s >= top.end) { if (range[1] < L - 1) { setRange(([lo]) => [lo, range[1] + 1]); s = m.layers[range[1] + 1].start; } else { setPlaying(false); return; } }
    setSeg(s);
  };

  // playback
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      setSeg((s) => {
        const layer = m.layer[Math.min(s, m.feature.length - 1)];
        const Ly = m.layers[layer];
        if (speed === 0 || s >= Ly.end - 1) {
          if (layer >= L - 1) { setPlaying(false); return s; }
          const next = m.layers[layer + 1];
          setRange(([lo]) => [lo, layer + 1]);
          return speed === 0 ? next.end - 1 : next.start;
        }
        return Math.min(Ly.end - 1, s + speed);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);

  // keyboard
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const n = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowUp') { setTop(range[1] + n); e.preventDefault(); }
      else if (e.key === 'ArrowDown') { setTop(range[1] - n); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { stepMove(n); e.preventDefault(); }
      else if (e.key === 'ArrowLeft') { stepMove(-n); e.preventDefault(); }
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { setPlaying((p) => !p); e.preventDefault(); }
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  });

  const jumpToLine = (line: number) => {
    // first segment at or after this source line
    const lines = m.line;
    let lo = 0, hi = lines.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lines[mid] < line) lo = mid + 1; else hi = mid; }
    const layer = m.layer[lo];
    setRange(([a]) => [Math.min(a, layer), layer]);
    setSeg(lo);
  };

  const present = new Set<number>();
  for (const f of summary.features) present.add(FEATURES.find((x) => x.key === f.key)!.id);
  const share = (id: number) => summary.features.find((f) => f.key === FEATURES[id].key)?.share ?? 0;
  const movesIn = top.end - top.start;
  const posInLayer = Math.max(0, seg - top.start + 1);

  return (
    <>
      <aside class="side" aria-label="File and display">
        <div style="display: flex; flex-direction: column; gap: 6px">
          <h1 style="word-break: break-all; font-size: 17px">{data.name}</h1>
          <div class="row">
            <button type="button" class="btn small" onClick={choose}>Open another</button>
            <button type="button" class="btn small" onClick={reload} title={canReload ? 'Read the file again from disk' : 'Pick the file again to reload it'}><IconReload />Reload</button>
          </div>
        </div>
        <section class="panel-card" style="background: transparent; padding: 0; border: none">
          <h2>Summary</h2>
          <dl class="stats">
            <dt>Layers</dt><dd>{summary.layers}{summary.layerHeight ? ` × ${summary.layerHeight} mm` : ''}</dd>
            {summary.size && <><dt>Size</dt><dd>{summary.size.x.toFixed(1)} × {summary.size.y.toFixed(1)} × {summary.size.z.toFixed(1)}</dd></>}
            <dt>Filament</dt><dd>{(summary.filament.mm / 1000).toFixed(2)} m{summary.filament.grams !== null ? ` · ${summary.filament.grams.toFixed(1)} g` : ''}</dd>
            <dt>Print time</dt><dd title={summary.time.source === 'slicer' ? 'From the slicer' : 'Estimate from distances and feed rates, no acceleration'}>{formatDuration(summary.time.seconds)}{summary.time.source === 'estimate' ? ' (est.)' : ''}</dd>
            <dt>Slicer</dt><dd style="font-family: var(--sans)">{summary.slicer ?? 'not in file'}</dd>
            {summary.unknownCommands > 0 && <><dt>Ignored</dt><dd title="Commands this viewer doesn't understand. They don't move the nozzle.">{summary.unknownCommands} cmds</dd></>}
          </dl>
        </section>
        <fieldset>
          <legend>Colour by</legend>
          <select class="select" value={mode} onChange={(e) => setMode(e.currentTarget.value as ColorMode)} aria-label="Colour by">
            <option value="feature">Feature</option>
            <option value="speed">Speed</option>
            <option value="width">Width</option>
            <option value="layerTime">Layer time</option>
            <option value="tool">Tool</option>
          </select>
          {grad && (
            <div style="display: flex; flex-direction: column; gap: 4px">
              <div class="gradient" style={`background: linear-gradient(90deg, ${mode === 'tool' ? '#FF8A1F, #58B8E8, #96DB02, #E85AB8, #F5D020' : GRADIENT.join(', ')})`} />
              <div class="row mono small" style="justify-content: space-between"><span>{mode === 'tool' ? 'T0' : grad.min.toFixed(mode === 'width' ? 2 : 0)} {grad.unit}</span><span>{mode === 'tool' ? 'T4' : grad.max.toFixed(mode === 'width' ? 2 : 0)} {grad.unit}</span></div>
            </div>
          )}
          <ul class="feat-list" aria-label="Show or hide features">
            {FEATURES.map((f) => {
              const has = present.has(f.id);
              return (
                <li key={f.key}>
                  <label class={has ? '' : 'none'} title={has ? '' : 'none in file'}>
                    <input type="checkbox" checked={vis[f.id] && has} disabled={!has} onChange={(e) => { const v = [...vis]; v[f.id] = e.currentTarget.checked; setVis(v); }} />
                    <span class="sw" style={`background: ${f.color}; opacity: ${has ? 1 : 0.3}`} />
                    {f.name}
                    <span class="pct">{has ? (f.id === TRAVEL ? '' : `${(share(f.id) * 100).toFixed(1)} %`) : 'none in file'}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <fieldset>
          <legend>Show</legend>
          <label class="row"><input type="checkbox" checked={onlyTop} onChange={(e) => setOnlyTop(e.currentTarget.checked)} />Only the current layer</label>
          <label class="row"><input type="checkbox" checked={showBed} onChange={(e) => setShowBed(e.currentTarget.checked)} />Bed grid</label>
        </fieldset>
      </aside>

      <div class="gcode-layout">
        <main class="preview" aria-label="Toolpath" style="flex: 1 1 auto">
          <div ref={host} class="stage3d" />
          <FullViewButton />
          <LayerSlider L={L} range={range} z={(i) => m.layers[i].z} onChange={(lo, hi) => { setRange([lo, hi]); if (hi !== range[1]) setSeg(m.layers[hi].end - 1); }} />
          <div class="scrubber floating">
            <button type="button" class="icon-btn" style="width: 34px; height: 34px" aria-label="One move back" onClick={() => stepMove(-1)}><IconStepBack /></button>
            <button type="button" class="icon-btn" style="width: 34px; height: 34px; color: var(--accent)" aria-label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)}>{playing ? <IconPause /> : <IconPlay />}</button>
            <button type="button" class="icon-btn" style="width: 34px; height: 34px" aria-label="One move forward" onClick={() => stepMove(1)}><IconStepFwd /></button>
            <input type="range" min={1} max={movesIn} value={posInLayer} aria-label="Move within the layer" aria-valuetext={`move ${posInLayer} of ${movesIn}`}
              onInput={(e) => setSeg(top.start + Number(e.currentTarget.value) - 1)} />
            <span class="pos">move {posInLayer.toLocaleString()} / {movesIn.toLocaleString()}</span>
            <select class="select" style="min-height: 34px" value={speed} aria-label="Playback speed" onChange={(e) => setSpeed(Number(e.currentTarget.value) as 1 | 4 | 16 | 0)}>
              <option value={1}>×1</option><option value={4}>×4</option><option value={16}>×16</option><option value={0}>layer at a time</option>
            </select>
          </div>
        </main>
        <CodePanel data={data} seg={seg} open={codeOpen} setOpen={setCodeOpen} jump={jumpToLine} />
      </div>
    </>
  );
}

function LayerSlider({ L, range, z, onChange }: { L: number; range: [number, number]; z: (i: number) => number; onChange: (lo: number, hi: number) => void }) {
  const rail = useRef<HTMLDivElement>(null);
  const pos = (i: number) => (L <= 1 ? 0 : 100 - (i / (L - 1)) * 100);
  const fromY = (y: number) => {
    const r = rail.current!.getBoundingClientRect();
    return Math.round((1 - Math.min(1, Math.max(0, (y - r.top) / r.height))) * (L - 1));
  };
  const drag = (which: 0 | 1) => (e: PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const v = fromY(ev.clientY);
      if (which === 1) onChange(Math.min(range[0], v), v); else onChange(v, Math.max(range[1], v));
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  };
  const key = (which: 0 | 1) => (e: KeyboardEvent) => {
    const n = e.shiftKey ? 10 : 1;
    const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? n : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -n : 0;
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const v = Math.max(0, Math.min(L - 1, range[which] + d));
    if (which === 1) onChange(Math.min(range[0], v), v); else onChange(v, Math.max(range[1], v));
  };
  return (
    <div class="layer-slider">
      <button type="button" class="step" aria-label="Layer up" onClick={() => onChange(range[0], Math.min(L - 1, range[1] + 1))}><IconUp /></button>
      <div class="rail" ref={rail} onPointerDown={(e) => { if (e.target === rail.current) { const v = fromY(e.clientY); onChange(Math.min(range[0], v), v); } }}>
        <div class="range" style={`top: ${pos(range[1])}%; bottom: ${100 - pos(range[0])}%`} />
        <button type="button" class="thumb lo" role="slider" aria-label="Lowest layer shown" aria-valuemin={1} aria-valuemax={L} aria-valuenow={range[0] + 1}
          aria-valuetext={`Layer ${range[0] + 1}, Z ${z(range[0]).toFixed(2)} millimetres`} style={`top: ${pos(range[0])}%`} onPointerDown={drag(0)} onKeyDown={key(0)} />
        <button type="button" class="thumb" role="slider" aria-label="Highest layer shown" aria-valuemin={1} aria-valuemax={L} aria-valuenow={range[1] + 1}
          aria-valuetext={`Layer ${range[1] + 1}, Z ${z(range[1]).toFixed(2)} millimetres`} style={`top: ${pos(range[1])}%`} onPointerDown={drag(1)} onKeyDown={key(1)} />
        <span class="tag" style={`top: ${pos(range[1])}%`}>{range[1] + 1} · Z {z(range[1]).toFixed(2)}</span>
        {range[0] > 0 && <span class="tag" style={`top: ${pos(range[0])}%`}>{range[0] + 1}</span>}
      </div>
      <button type="button" class="step" aria-label="Layer down" onClick={() => onChange(Math.min(range[0], Math.max(0, range[1] - 1)), Math.max(0, range[1] - 1))}><IconDown /></button>
    </div>
  );
}

function CodePanel({ data, seg, open, setOpen, jump }: { data: Loaded; seg: number; open: boolean; setOpen: (o: boolean) => void; jump: (line: number) => void }) {
  const { bytes, starts, model } = data;
  const nLines = starts.length;
  const dec = useMemo(() => new TextDecoder(), []);
  const [find, setFind] = useState('');
  const [hit, setHit] = useState<number | null>(null);
  const cur = model.line[Math.max(0, Math.min(seg, model.line.length - 1))];
  const focus = hit ?? cur;
  const text = (ln: number) => {
    const a = starts[ln - 1], b = ln < nLines ? starts[ln] - 1 : bytes.length;
    return dec.decode(bytes.subarray(a, Math.max(a, b))).replace(/\r$/, '');
  };
  const doFind = (from: number) => {
    const q = find.trim();
    if (!q) return;
    if (/^\d+$/.test(q)) { const ln = Math.min(nLines, Math.max(1, Number(q))); setHit(ln); jump(ln); return; }
    const ql = q.toLowerCase();
    for (let k = 1; k <= nLines; k++) {
      const ln = ((from - 1 + k) % nLines) + 1;
      if (text(ln).toLowerCase().includes(ql)) { setHit(ln); jump(ln); return; }
    }
    alertToast(`“${q}” isn't in the file`);
  };
  const rows: number[] = [];
  for (let ln = Math.max(1, focus - 5); ln <= Math.min(nLines, focus + 5); ln++) rows.push(ln);
  return (
    <section class="code-panel" aria-label="G-code">
      <div class="code-head">
        <button type="button" class="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide G-code' : 'Show G-code'}</button>
        <span class="mono small muted">line {cur.toLocaleString()} / {nLines.toLocaleString()}</span>
        <div class="spacer" />
        <label class="search" style="min-height: 32px; max-width: 280px">
          <span class="sr-only">Find in G-code</span>
          <input type="search" placeholder="Find: M600, ;TYPE:, line number" value={find} onInput={(e) => { setFind(e.currentTarget.value); setHit(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') doFind(hit ?? cur); }} />
        </label>
        {hit !== null && <button type="button" class="icon-btn" style="width: 32px; height: 32px" aria-label="Clear find" onClick={() => { setHit(null); setFind(''); }}><IconClose /></button>}
      </div>
      {open && (
        <div class="code-lines" role="list">
          {rows.map((ln) => {
            const t = text(ln);
            const sc = t.indexOf(';');
            return (
              <div key={ln} role="listitem" class={ln === cur ? 'cur' : ln === hit ? 'hit' : ''} onClick={() => jump(ln)}>
                <span class="n">{ln}</span>
                <span>{sc < 0 ? t : <>{t.slice(0, sc)}<span class="c">{t.slice(sc)}</span></>}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
