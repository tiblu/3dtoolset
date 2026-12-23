import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SETTINGS, type EndCapSettings, type Fix, fromQuery, type Grip, type Resolved, resolve, toCommand, toQuery, TOOL_SLUG } from '../../core/endcap/settings.ts';
import { MATERIALS, type MaterialKey } from '../../core/endcap/materials.ts';
import { advice, appLink, strainLines } from '../../core/endcap/report.ts';
import { DIM_EDITS, planSvg, sectionSvg, fmt } from '../../core/endcap/drawing.ts';
import { fmtG, MAX_STRAIN, type CapSize } from '../../core/endcap/sizing.ts';
import type { TriMesh } from '../../core/endcap/geometry.ts';
import { toBinarySTL } from '../../core/mesh/stl.ts';
import { to3MF } from '../../core/mesh/threemf.ts';
import { replaceQuery } from '../router.ts';
import { addRecent, pref, setPref } from '../store.ts';
import { CapView, UndoButton } from './CapView.tsx';
import { alertToast } from '../app.tsx';
import { FullViewButton } from '../fullview.tsx';
import { IconCheck, IconChevron, IconUndo, IconCube, IconDownload, IconLink, IconRuler, IconTerminal, IconWarn } from '../icons.tsx';

const COMMON = ['20x20x2', '30x30x2', '40x40x2', '30x40x2', '70x70x4'];

const ADVANCED: { key: string; label: string; unit: string; auto: (p: CapSize) => string }[] = [
  { key: 'plug_len', label: 'Plug length', unit: 'mm', auto: (p) => fmtG(p.plug_len) },
  { key: 'plug_wall', label: 'Finger thickness', unit: 'mm', auto: (p) => fmtG(p.plug_wall) },
  { key: 'bump_interference', label: 'Bump interference', unit: 'mm', auto: (p) => fmtG(p.bump_interference) },
  { key: 'plug_clearance', label: 'Plug clearance', unit: 'mm', auto: (p) => fmtG(p.plug_clearance) },
  { key: 'bump_lead', label: 'Bump lead-in', unit: 'mm', auto: (p) => fmtG(p.bump_lead) },
  { key: 'bump_land', label: 'Bump land', unit: 'mm', auto: (p) => fmtG(p.bump_land) },
  { key: 'fingers_per_side', label: 'Fingers per side', unit: '', auto: (p) => xy(p.fingers_x.n, p.fingers_y.n) },
  { key: 'finger_w', label: 'Finger width', unit: 'mm', auto: (p) => xy(p.fingers_x.fw, p.fingers_y.fw) },
  { key: 'center_gap', label: 'Weld-seam gap', unit: 'mm', auto: (p) => xy(p.fingers_x.gap, p.fingers_y.gap) },
  { key: 'slot_w', label: 'Slot width', unit: 'mm', auto: (p) => fmtG(p.slot_w) },
  { key: 'corner_land', label: 'Corner land', unit: 'mm', auto: () => 'auto' },
  { key: 'plug_corner_r', label: 'Plug corner radius', unit: 'mm', auto: (p) => fmtG(p.plug_corner_r) },
  { key: 'head_t', label: 'Head thickness', unit: 'mm', auto: (p) => fmtG(p.head_t) },
  { key: 'head_corner_r', label: 'Head corner radius', unit: 'mm', auto: (p) => fmtG(p.head_corner_r) },
  { key: 'head_chamfer', label: 'Head chamfer', unit: 'mm', auto: (p) => fmtG(p.head_chamfer) },
  { key: 'head_overhang', label: 'Head overhang', unit: 'mm', auto: (p) => fmtG(p.head_overhang) },
];
function xy(a: number, b: number) { return a === b ? fmtG(a) : `${fmtG(a)}/${fmtG(b)}`; }

const pct = (v: number, d = 2) => (v * 100).toFixed(d);
const isTyping = (e: Event) => e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);

async function copy(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); alertToast(`${what} copied`); }
  catch { prompt(`Copy the ${what.toLowerCase()}:`, text); }
}

function download(data: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// one worker each, shared by every visit to the page
let meshWorker: Worker | null = null;
let stepWorker: Worker | null = null;

export function EndCapPage({ query }: { query: string }) {
  const initial = useMemo(() => {
    const base = { ...DEFAULT_SETTINGS, view: pref<EndCapSettings['view']>('endcapView', '3d') };
    return query ? fromQuery(query, base).settings : base;
  }, []);
  const [s, setS] = useState<EndCapSettings>(initial);
  const [sizeText, setSizeText] = useState(initial.size);
  const [tolText, setTolText] = useState<[string, string]>([fmtG(initial.odTol), fmtG(initial.idTol)]);
  const [advText, setAdvText] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(initial.overrides).map(([k, v]) => [k, fmtG(v)])));
  const [advOpen, setAdvOpen] = useState(pref('endcapAdvanced', false));
  const [menu, setMenu] = useState<null | 'export' | 'share'>(null);
  const [mesh, setMesh] = useState<TriMesh | null>(null);
  const [meshP, setMeshP] = useState<CapSize | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<null | { pct: number; building?: boolean }>(null);

  const r = useMemo(() => resolve(s), [s]);
  const lastGood = useRef<Resolved | null>(null);
  if (r.ok) lastGood.current = r;
  const shown = r.ok ? r : lastGood.current;

  // follow the link when it changes from outside (back/forward, pasted link)
  const lastQuery = useRef(query);
  useEffect(() => {
    if (query === lastQuery.current) return;
    lastQuery.current = query;
    if (query === toQuery(s)) return;
    const next = fromQuery(query, { ...DEFAULT_SETTINGS, view: s.view }).settings;
    setS(next); setSizeText(next.size); setTolText([fmtG(next.odTol), fmtG(next.idTol)]);
    setAdvText(Object.fromEntries(Object.entries(next.overrides).map(([k, v]) => [k, fmtG(v)])));
  }, [query]);

  useEffect(() => {
    const q = toQuery(s);
    lastQuery.current = q;
    replaceQuery(TOOL_SLUG, q);
    setPref('endcapView', s.view);
  }, [s]);

  // mesh in a worker, debounced while typing
  const reqId = useRef(0);
  const pKey = shown ? JSON.stringify(shown.p) : '';
  useEffect(() => {
    if (!shown) return;
    const id = ++reqId.current, p = shown.p;
    setBusy(true);
    const t = setTimeout(() => {
      meshWorker ??= new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' });
      const w = meshWorker;
      const on = (e: MessageEvent) => {
        if (e.data.id !== id) return;
        w.removeEventListener('message', on);
        if (id !== reqId.current) return;
        setBusy(false);
        if (e.data.ok) { setMesh(e.data.mesh); setMeshP(p); } else alertToast(`The model failed to build: ${e.data.error}`);
      };
      w.addEventListener('message', on);
      w.postMessage({ id, p });
    }, 120);
    return () => clearTimeout(t);
  }, [pKey]);

  // keyboard: D toggles the view
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'd' || e.key === 'D') setS((x) => ({ ...x, view: x.view === '3d' ? 'dims' : '3d' }));
      if (e.key === 'Escape') setMenu(null);
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, []);

  // close menus on outside click
  useEffect(() => {
    if (!menu) return;
    const on = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.menu-wrap')) setMenu(null); };
    addEventListener('pointerdown', on);
    return () => removeEventListener('pointerdown', on);
  }, [menu]);

  const update = (patch: Partial<EndCapSettings>) => setS((x) => ({ ...x, ...patch }));
  const applyFix = (f: Fix) => {
    update(f.patch);
    if (f.patch.overrides) setAdvText(Object.fromEntries(Object.entries(f.patch.overrides).map(([k, v]) => [k, fmtG(v)])));
    if (f.patch.size) setSizeText(f.patch.size);
  };
  const pickGrip = (g: Grip) => { update({ fit: g, overrides: {} }); setAdvText({}); };
  const setTol = (i: 0 | 1, v: string) => {
    const t: [string, string] = [...tolText] as [string, string]; t[i] = v; setTolText(t);
    const n = Number(v.replace(',', '.'));
    if (v.trim() !== '' && Number.isFinite(n) && n >= 0) update(i === 0 ? { odTol: n } : { idTol: n });
  };
  const tolBad = (i: 0 | 1) => { const n = Number(tolText[i].replace(',', '.')); return tolText[i].trim() === '' || !Number.isFinite(n) || n < 0; };
  const setAdv = (key: string, v: string) => {
    setAdvText((t) => ({ ...t, [key]: v }));
    const o = { ...s.overrides };
    const n = Number(v.replace(',', '.'));
    if (v.trim() === '') delete o[key];
    else if (Number.isFinite(n)) o[key] = key === 'fingers_per_side' ? Math.round(n) : n;
    else return;
    update({ overrides: o });
  };

  /** A size without its override, for "auto 28" next to a changed field; null when not overridden. */
  const autoOf = (id: string) => {
    const def = DIM_EDITS[id];
    if (!def || !(def.param in s.overrides)) return null;
    const o = { ...s.overrides };
    delete o[def.param];
    const r2 = resolve({ ...s, overrides: o });
    return r2.ok ? def.value(r2.p) : null;
  };

  /** Would the cap build with this Advanced value? */
  const builds = (param: string, value: number) => resolve({ ...s, overrides: { ...s.overrides, [param]: value } }).ok;
  /** An Advanced value the cap can't be built with: it differs from the last cap that could. */
  const goodOverrides = lastGood.current?.settings.overrides;
  const brokeIt = (key: string) => !r.ok && (r.kind === 'build' || r.field === 'overrides') && !!goodOverrides && s.overrides[key] !== goodOverrides[key];
  const undoAdv = (key: string) => {
    const prev = goodOverrides?.[key];
    setAdv(key, prev === undefined ? '' : fmtG(prev));
    document.getElementById(`adv-${key}`)?.focus();
  };

  /** Back to the last cap that could be built, from the error card: what changed since, in words. */
  const good = !r.ok ? lastGood.current?.settings ?? null : null;
  const undoWhat = good ? [
    ...(good.size.trim() !== s.size.trim() ? [`size ${good.size}`] : []),
    ...(good.odTol !== s.odTol || good.idTol !== s.idTol ? [`tolerance ±${fmtG(good.odTol)} / ±${fmtG(good.idTol)}`] : []),
    ...(good.material !== s.material ? [MATERIALS.find((m) => m.key === good.material)?.name ?? good.material] : []),
    ...(good.fit !== s.fit ? [good.fit === 'stiff' ? 'Stiff' : 'Standard'] : []),
    ...ADVANCED.filter((a) => good.overrides[a.key] !== s.overrides[a.key])
      .map((a) => `${a.label.toLowerCase()} ${a.key in good.overrides ? fmtG(good.overrides[a.key]) + (a.unit ? ` ${a.unit}` : '') : 'auto'}`),
  ] : [];
  const undoAll = () => {
    if (!good) return;
    setS({ ...good, view: s.view });
    setSizeText(good.size); setTolText([fmtG(good.odTol), fmtG(good.idTol)]);
    setAdvText(Object.fromEntries(Object.entries(good.overrides).map(([k, v]) => [k, fmtG(v)])));
  };

  const sizeErr = !r.ok && r.kind === 'input' && r.field === 'size' ? r.message : null;
  const buildErr = !r.ok && r.kind === 'build' ? r : null;
  const otherErr = !r.ok && r.kind === 'input' && r.field !== 'size' ? r.message : null;
  const canExport = r.ok && !!mesh && !busy;
  const exportWhy = !r.ok ? (buildErr ? 'This cap can\'t be built: see the reasons' : 'Fix the input first') : busy ? 'Updating the model…' : '';

  const linkBase = location.href.split('#')[0];
  const link = appLink({ settings: s }, linkBase);
  const command = toCommand(s, ['stl']);

  const doDownload = async (fmtKey: 'stl' | '3mf' | 'step') => {
    if (!r.ok || !mesh) return;
    const name = r.fileName;
    const rememberIt = () => addRecent({ id: `endcap:${toQuery({ ...s, view: '3d' })}`, tool: TOOL_SLUG, title: `${r.tube.map(fmtG).join(' × ')} · ${r.grip} · ${r.material.name}`, href: `#/${TOOL_SLUG}?${toQuery(s)}` });
    if (fmtKey === 'stl') { download(toBinarySTL(mesh, `${name} made with 3D Toolset`), `${name}.stl`, 'model/stl'); setMenu(null); rememberIt(); return; }
    if (fmtKey === '3mf') {
      download(to3MF(mesh, { title: name, description: advice(r, mesh.volume).join('\n') }), `${name}.3mf`, 'model/3mf');
      setMenu(null); rememberIt(); return;
    }
    if (step) return;
    setStep({ pct: 0 });
    stepWorker ??= new Worker(new URL('./step.worker.ts', import.meta.url), { type: 'module' });
    const w = stepWorker;
    const on = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'progress') setStep({ pct: m.pct, building: m.building });
      else {
        w.removeEventListener('message', on);
        setStep(null);
        if (m.type === 'done') { download(m.step, `${name}.step`, 'model/step'); setMenu(null); rememberIt(); }
        else alertToast(`STEP export failed: ${m.error}`);
      }
    };
    w.addEventListener('message', on);
    w.postMessage({ id: Date.now(), p: r.p });
  };

  const p = shown?.p;
  const material = MATERIALS.find((m) => m.key === s.material) ?? MATERIALS[0];
  const custom = Object.keys(s.overrides).length > 0;

  let gripNote = '';
  if (r.ok) {
    const base = r.fit === 'stiff' ? 'Stiff' : 'Standard';
    if (custom) {
      const keys = Object.keys(s.overrides);
      gripNote = keys.length === 1 && keys[0] === 'plug_len'
        ? `${base} with the plug lengthened to ${fmtG(s.overrides.plug_len)} mm, so the fingers bend less.`
        : `${base} with your Advanced values: ${keys.map((k) => `${k} ${fmtG(s.overrides[k])}`).join(', ')}.`;
    } else if (r.stiffBlocked) {
      gripNote = `Stiff bends the fingers ${pct(r.gripStrain.stiff!)} %, over the ${pct(material.strainLimit, 1)} % limit for ${material.name}: using Standard. PETG takes Stiff.`;
    } else if (r.fit === 'stiff') {
      gripNote = `Thicker fingers (${fmtG(r.p.plug_wall)} mm) and more interference for a firm hold. Plug length stays at the standard ${fmtG(r.p.plug_len)} mm.`;
    } else {
      gripNote = `The reference design: ${fmtG(r.p.plug_wall)} mm fingers, ${fmtG(r.p.bump_interference)} mm bump interference.`;
    }
  }
  const gripChecked = (g: 'stiff' | 'standard' | 'custom') => (custom ? g === 'custom' : r.ok ? r.fit === g : s.fit === g);
  const stiffAllowed = r.ok ? r.gripAllowed.stiff : true;

  const tube = r.ok ? r.tube : null;

  return (
    <>
      <form class="side" aria-label="Cap settings" onSubmit={(e) => e.preventDefault()}>
        <div style="display: flex; flex-direction: column; gap: 4px">
          <h1>Square tube end cap designer</h1>
          <p class="lead">One print fits every tube in the tolerance range. Prints without supports.</p>
        </div>

        <div class="field">
          <label for="size">Tube size</label>
          <input id="size" class="input" type="text" value={sizeText} inputMode="decimal" autoComplete="off" spellcheck={false}
            aria-invalid={!!sizeErr || !!buildErr} aria-describedby="size-help size-parsed"
            onInput={(e) => { setSizeText(e.currentTarget.value); update({ size: e.currentTarget.value }); }} />
          <div id="size-help" class="hint">Outside X × outside Y × wall, in mm. <span class="mono">70x4</span> means square.</div>
          {sizeErr && <div class="field-error" role="alert">{sizeErr}</div>}
          {tube && p && (
            <div id="size-parsed" class="chips">
              <span class="chip">Outside <b>{fmtG(tube[0])} × {fmtG(tube[1])}</b></span>
              <span class="chip">Wall <b>{fmtG(tube[2])}</b></span>
              <span class="chip">Bore <b>{fmtG(tube[0] - 2 * tube[2])} × {fmtG(tube[1] - 2 * tube[2])}</b></span>
            </div>
          )}
          <div class="chips">
            <span class="muted">Common:</span>
            {COMMON.map((c) => (
              <button key={c} type="button" class="chip-btn" aria-pressed={sizeText.trim() === c} onClick={() => { setSizeText(c); update({ size: c }); }}>{c}</button>
            ))}
          </div>
        </div>

        <fieldset>
          <legend>Tube tolerance ±</legend>
          <div class="two">
            {(['Outside', 'Inside'] as const).map((lab, i) => (
              <label key={lab} class="unit-label">{lab}
                <span class="unit-input" data-invalid={tolBad(i as 0 | 1)}>
                  <input type="number" step="0.1" min="0" value={tolText[i]} onInput={(e) => setTol(i as 0 | 1, e.currentTarget.value)} />
                  <span>mm</span>
                </span>
              </label>
            ))}
          </div>
          {otherErr && <div class="field-error">{otherErr}</div>}
          <div class="hint">Measure a few tube ends if you can. A tighter range gives a firmer grip.</div>
        </fieldset>

        <fieldset>
          <legend>Material</legend>
          <div role="radiogroup" aria-label="Material" class="seg" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
            {MATERIALS.map((m) => (
              <button key={m.key} type="button" role="radio" aria-checked={s.material === m.key} onClick={() => update({ material: m.key as MaterialKey })}>{m.name}</button>
            ))}
          </div>
          <div class="note">{material.note}</div>
        </fieldset>

        <fieldset>
          <legend>Grip</legend>
          <div role="radiogroup" aria-label="Grip" class="seg" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <button type="button" role="radio" aria-checked={gripChecked('stiff')} aria-disabled={!stiffAllowed}
              title={stiffAllowed ? 'Thicker fingers, firmer hold' : `Too stiff for ${material.name}`}
              onClick={() => stiffAllowed && pickGrip('stiff')}>Stiff</button>
            <button type="button" role="radio" aria-checked={gripChecked('standard')} onClick={() => pickGrip('standard')}>Standard</button>
            <button type="button" role="radio" class="custom" aria-checked={gripChecked('custom')} aria-disabled={!custom}
              title="Selected when you change a value in Advanced" onClick={() => { setAdvOpen(true); setPref('endcapAdvanced', true); }}>Custom</button>
          </div>
          <div class="note">{gripNote}</div>
          {r.ok && r.notices.map((n) => (
            <div key={n.title} class={n.level === 'warning' ? 'card-warn' : 'card-info'} role="status">
              <div class="t">{n.title}</div>
              <div class="x">{n.text}</div>
              {!!n.fixes.length && (
                <div class="row">
                  {n.fixes.map((f, i) => <button key={f.label} type="button" class={`btn small${i === 0 ? ' primary' : ''}`} onClick={() => applyFix(f)}>{f.label}</button>)}
                </div>
              )}
            </div>
          ))}
        </fieldset>

        <div style="border-top: 1px solid var(--border); padding-top: 14px; display: flex; flex-direction: column; gap: 10px">
          <button type="button" class="adv-toggle" aria-expanded={advOpen} aria-controls="adv" onClick={() => { setAdvOpen(!advOpen); setPref('endcapAdvanced', !advOpen); }}>
            Advanced
            <span style={`display: inline-flex; transform: rotate(${advOpen ? 180 : 0}deg)`}><IconChevron /></span>
          </button>
          {advOpen && (
            <div id="adv" style="display: flex; flex-direction: column; gap: 10px">
              <div class="hint">Empty fields are sized automatically. Changing any value switches Grip to Custom.</div>
              <ul class="adv-list">
                {ADVANCED.map((a) => {
                  const v = advText[a.key] ?? '';
                  const broke = brokeIt(a.key);
                  const bad = (v.trim() !== '' && !Number.isFinite(Number(v.replace(',', '.')))) || broke;
                  const prev = goodOverrides?.[a.key];
                  return (
                    <li key={a.key}>
                      <label for={`adv-${a.key}`}><span>{a.label}</span><span class="code">{a.key}</span></label>
                      <span class="adv-in" data-set={a.key in s.overrides} data-invalid={bad}>
                        <input id={`adv-${a.key}`} type="text" inputMode="decimal" autoComplete="off" placeholder={p ? `auto ${a.auto(p)}` : 'auto'} value={v}
                          aria-invalid={bad} aria-describedby={broke ? 'adv-broke' : undefined}
                          onInput={(e) => setAdv(a.key, e.currentTarget.value)} />
                        {broke
                          ? <UndoButton back={prev === undefined ? (p ? `auto ${a.auto(p)}${a.unit ? ` ${a.unit}` : ''}` : null) : `${fmtG(prev)}${a.unit ? ` ${a.unit}` : ''}`} onUndo={() => undoAdv(a.key)} />
                          : <span>{a.unit}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {ADVANCED.some((a) => brokeIt(a.key)) && <div id="adv-broke" class="hint" style="color: var(--error-soft)" role="alert">The cap can't be built with the value in red. Change it, or undo.</div>}
              {custom && <button type="button" class="btn small" style="align-self: flex-start" onClick={() => { update({ overrides: {} }); setAdvText({}); }}>Clear all: back to {s.fit === 'stiff' ? 'Stiff' : 'Standard'}</button>}
            </div>
          )}
        </div>
      </form>

      <main class="preview" aria-label="Preview">
        <div class="toolbar">
          <div role="tablist" aria-label="Preview mode" class="mode floating">
            <button type="button" role="tab" aria-selected={s.view === '3d'} onClick={() => update({ view: '3d' })}><IconCube />3D</button>
            <button type="button" role="tab" aria-selected={s.view === 'dims'} onClick={() => update({ view: 'dims' })}><IconRuler />Dimensions</button>
          </div>
          <FullViewButton />
          <div class="spacer" />
          <span role="status" class={`status${busy ? ' busy' : ''}${!r.ok ? ' bad' : ''}`}>
            {!r.ok ? <><IconWarn />Can't build: showing the last good cap</> : busy ? 'Updating…' : <><IconCheck />Model up to date</>}
          </span>
          <div class="menu-wrap">
            <div role="group" aria-label="Share these settings" class="split">
              <button type="button" class="btn floating" style="width: 44px; min-height: 44px; padding: 0" aria-label="Copy link to these settings" title="Copy link" onClick={() => copy(link, 'Link')}><IconLink /></button>
              <button type="button" class="btn floating" style="min-height: 44px" aria-label="More ways to share: link or command line" aria-haspopup="menu" aria-expanded={menu === 'share'}
                onClick={() => setMenu(menu === 'share' ? null : 'share')}><IconChevron /></button>
            </div>
            {menu === 'share' && (
              <div role="menu" aria-label="Share these settings" class="popmenu" style="width: min(440px, 90vw)">
                <button type="button" role="menuitem" class="item" style="grid-template-columns: 36px minmax(0, 1fr)" onClick={() => { copy(link, 'Link'); setMenu(null); }}>
                  <span class="fmt" style="display: grid; place-items: center; height: 36px"><IconLink /></span>
                  <span style="display: flex; flex-direction: column; gap: 4px; min-width: 0">
                    <span class="t">Copy link</span>
                    <span class="d">Opens this exact cap in the app. The settings are in the link; nothing is stored on a server.</span>
                    <code>{link}</code>
                  </span>
                </button>
                <button type="button" role="menuitem" class="item" style="grid-template-columns: 36px minmax(0, 1fr)" onClick={() => { copy(command, 'Command'); setMenu(null); }}>
                  <span class="fmt" style="display: grid; place-items: center; height: 36px"><IconTerminal /></span>
                  <span style="display: flex; flex-direction: column; gap: 4px; min-width: 0">
                    <span class="t">Copy as command</span>
                    <span class="d">Makes the same files without a browser, for scripts and AI agents. Needs Node.js.</span>
                    <code>{command}</code>
                  </span>
                </button>
                <div class="foot">The link and the command use the same option names. <span class="mono">npx 3dtoolset --help</span> lists them all.</div>
              </div>
            )}
          </div>
          <div class="menu-wrap">
            <div class="split primary">
              <button type="button" class="btn primary" style="min-height: 44px" disabled={!canExport} title={canExport && r.ok ? `${r.fileName}.stl` : exportWhy} onClick={() => doDownload('stl')}><IconDownload />Download STL</button>
              <button type="button" class="btn primary" style="min-height: 44px" disabled={!r.ok} aria-label="More download formats: STL, 3MF, STEP" aria-haspopup="menu" aria-expanded={menu === 'export'}
                onClick={() => setMenu(menu === 'export' ? null : 'export')}><IconChevron /></button>
            </div>
            {menu === 'export' && r.ok && (
              <div role="menu" aria-label="Download as" class="popmenu" style="width: min(360px, 90vw)">
                {([
                  ['stl', 'STL', 'Mesh for any slicer. Same as the main button.'],
                  ['3mf', '3MF', 'Mesh with units and print notes. Opens head-down in PrusaSlicer, OrcaSlicer, Bambu Studio and Cura.'],
                  ['step', 'STEP', step ? (step.building ? 'Building the exact solid…' : `Preparing STEP export… ${step.pct} %`) : 'Exact solid for CAD (Fusion, FreeCAD, Onshape). The first time, the CAD engine loads (23 MB); it is kept for offline use.'],
                ] as const).map(([k, label, d]) => (
                  <button key={k} type="button" role="menuitem" class="item" style="grid-template-columns: 52px minmax(0, 1fr)" disabled={!canExport || (k === 'step' && !!step)} onClick={() => doDownload(k)}>
                    <span class="fmt">{label}</span>
                    <span style="display: flex; flex-direction: column; gap: 3px; min-width: 0">
                      <span class="t">Download {label}</span>
                      <span class="d">{d}</span>
                      {k === 'step' && step && <span class="progress" style="padding: 0; border: none; background: none; width: 100%"><span class="track" style="display: block"><span style={`display: block; height: 100%; background: var(--accent); width: ${step.pct}%`} /></span></span>}
                      <span class="f">{r.fileName}.{k}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <CapView mesh={mesh} meshP={meshP} p={shown?.p ?? null} visible={s.view === '3d'} dim={!r.ok} sizeKey={tube ? tube.join('x') : ''}
          custom={shown?.grip === 'Custom'} overrides={s.overrides} autoOf={autoOf} onEdit={(k, v) => setAdv(k, v === null ? '' : fmtG(v))} />

        {s.view === 'dims' && shown && (
          <div class={`sheet${!r.ok ? ' dim' : ''}`}>
            <Dimensions r={shown} volume={mesh?.volume ?? null} broken={!r.ok} overrides={s.overrides} builds={builds} onEdit={(k, v) => setAdv(k, v === null ? '' : fmtG(v))} />
          </div>
        )}
        {!shown && <div class="drop"><div class="card-error"><div class="t">Nothing to show yet</div><div>Type a tube size such as 70x70x4.</div></div></div>}

        {buildErr && (
          <div class="overlay-cards">
            <div class="card-error" role="alert">
              <div class="t">This cap can't be built</div>
              <ul>{buildErr.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
              <div class="row">
                {!!undoWhat.length && (
                  <button type="button" class="btn small primary" title={`Back to ${undoWhat.join(', ')}`} aria-label={`Undo: back to ${undoWhat.join(', ')}`} onClick={undoAll}>
                    <IconUndo size={14} />Undo
                  </button>
                )}
                <BuildFixes s={s} primary={!undoWhat.length} apply={(size) => { setSizeText(size); update({ size }); }} openAdvanced={() => { setAdvOpen(true); setPref('endcapAdvanced', true); }} />
              </div>
              <div class="small muted">Download is off until the cap can be built.</div>
            </div>
          </div>
        )}

        <div class="hints">
          <span class="pill">{s.view === '3d' ? 'Print orientation · hover a part to see its sizes, click it to change them · drag or Shift+middle-drag to orbit · right- or middle-drag to pan · wheel to zoom' : 'Hover or tab to a dimension to see where it starts and ends · click its value to change it'}</span>
        </div>
      </main>
    </>
  );
}

function BuildFixes({ s, primary, apply, openAdvanced }: { s: EndCapSettings; primary: boolean; apply: (size: string) => void; openAdvanced: () => void }) {
  // the smallest common size that builds with the same settings
  const better = COMMON.find((c) => c !== s.size.trim() && resolve({ ...s, size: c }).ok);
  return (
    <>
      {better && <button type="button" class={`btn small${primary ? ' primary' : ''}`} onClick={() => apply(better)}>Use {better}</button>}
      <button type="button" class="btn small" onClick={openAdvanced}>Open Advanced</button>
    </>
  );
}

function StrainMeter({ r }: { r: Resolved }) {
  const max = Math.max(1.5, Math.ceil(r.strain * 100 * 1.1 * 10) / 10);
  const lines = strainLines(r);
  // materials with the same limit share one line
  const ticks = new Map<number, { names: string[]; ok: boolean }>();
  for (const l of lines) {
    const t = ticks.get(l.limitPercent) ?? { names: [], ok: l.ok };
    t.names.push(l.material); ticks.set(l.limitPercent, t);
  }
  const sorted = [...ticks.entries()].sort((a, b) => a[0] - b[0]);
  const val = r.strain * 100;
  const fill = !r.strainOk ? '#FF6B6B' : r.strain > MAX_STRAIN + 1e-9 ? '#F5A524' : '#A8E43A';
  const okNames = lines.filter((l) => l.ok).map((l) => l.material);
  const badNames = lines.filter((l) => !l.ok).map((l) => l.material);
  const list = (a: string[]) => a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
  const verdict = !badNames.length ? `Fine for ${list(okNames)}.` : !okNames.length ? `Too much for every material here: make the fingers longer.` : `Fine for ${list(okNames)}. Too much for ${list(badNames)}.`;
  return (
    <section class="panel-card" aria-labelledby="strain-h">
      <div style="display: flex; justify-content: space-between; align-items: baseline">
        <h2 id="strain-h">Finger strain</h2>
        <span class="mono" style={`font-size: 15px; color: ${r.strainOk ? 'var(--text)' : 'var(--error-soft)'}`}>{pct(r.strain)} %</span>
      </div>
      <div class="meter">
        {sorted.map(([lim, t], i) => (
          <span key={lim} aria-hidden="true" class="lab" style={`left: ${(lim / max) * 100}%; top: ${i % 2 ? 38 : 2}px; color: ${t.ok ? '#A8E43A' : '#FF9B9B'}`}>{t.names.join('·')} {fmtG(lim)}</span>
        ))}
        <div class="bar" role="meter" aria-label="Worst-case finger root strain" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(val.toFixed(2))} aria-valuetext={`${val.toFixed(2)} percent`}>
          <div class="fill" style={`width: ${Math.min(100, (val / max) * 100)}%; background: ${fill}`} />
          {sorted.map(([lim, t]) => <div key={lim} class="tick" style={`left: ${(lim / max) * 100}%; background: ${t.ok ? '#A8E43A' : '#FF6B6B'}`} />)}
        </div>
      </div>
      <ul aria-label="Strain limit by material" class="mat-chips">
        {lines.map((l) => (
          <li key={l.key} class={`${l.ok ? 'ok' : 'bad'}${l.selected ? ' sel' : ''}`}><b>{l.material}</b><span class="mono">≤ {fmtG(l.limitPercent)} %</span><span>{l.ok ? 'OK' : 'too high'}</span></li>
        ))}
      </ul>
      <div class="note">Fingers bend {r.p.defl_at_ID_max.toFixed(2)} – {r.p.defl_at_ID_min.toFixed(2)} mm from largest to smallest bore. {verdict}</div>
      <div class="small" style="color: var(--text-3); line-height: 1.5">Limits are for printed fingers held bent for years, with the bend across the layer lines. Only PETG comes from the reference design; PLA, ABS and ASA are estimates.</div>
    </section>
  );
}

function Dimensions({ r, volume, broken, overrides, builds, onEdit }: {
  r: Resolved; volume: number | null; broken: boolean; overrides: Record<string, number>;
  builds: (param: string, value: number) => boolean; onEdit: (param: string, value: number | null) => void;
}) {
  const p = r.p;
  const plan = useMemo(() => planSvg(p, 'pl', true), [p]);
  const section = useMemo(() => sectionSvg(p, 'se', true), [p]);
  const fx = p.fingers_x, fy = p.fingers_y;
  const fingers = fx.n === fy.n ? `${fx.n} per side, all walls` : `${fx.n} per side along X, ${fy.n} along Y`;
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const bore = same(p.tube_ID_min_x, p.tube_ID_min_y) && same(p.tube_ID_max_x, p.tube_ID_max_y)
    ? `${fmt(p.tube_ID_min_x)} – ${fmt(p.tube_ID_max_x)}`
    : `${fmt(p.tube_ID_min_x)} – ${fmt(p.tube_ID_max_x)} × ${fmt(p.tube_ID_min_y)} – ${fmt(p.tube_ID_max_y)}`;
  const odMin = (v: number) => fmt(v - p.tube_OD_tol);
  return (
    <div class="sheet-inner">
      <figure class="fig plan">
        <EditableDrawing html={plan} p={p} broken={broken} overrides={overrides} builds={builds} onEdit={onEdit} />
        <figcaption><span><b>A</b> · Plan, cut at the bump peak, looking down</span><span>mm</span></figcaption>
      </figure>
      <div class="col">
        <figure class="fig">
          <EditableDrawing html={section} p={p} broken={broken} overrides={overrides} builds={builds} onEdit={onEdit} />
          <figcaption><span><b>B</b> · Section through a finger, print orientation (head on the bed)</span></figcaption>
        </figure>
        <div class="panel-card">
          <dl class="tb">
            <div><dt>Tube</dt><dd class="mono">{fmtG(r.tube[0])} × {fmtG(r.tube[1])} × {fmtG(r.tube[2])}</dd></div>
            <div><dt>Tolerance</dt><dd class="mono">±{fmtG(r.settings.odTol)} out · ±{fmtG(r.settings.idTol)} in</dd></div>
            <div><dt>Grip</dt><dd>{r.grip} · {r.material.name}</dd></div>
            <div><dt>Overall</dt><dd class="mono">{fmt(p.head_x)} × {fmt(p.head_y)} × {fmt(p.head_t + p.plug_len)}</dd></div>
            <div><dt>Fits bore</dt><dd class="mono">{bore}</dd></div>
            <div><dt>Covers outside</dt><dd class="mono">up to {fmt(p.tube_OD_max_x)} × {fmt(p.tube_OD_max_y)}</dd></div>
            <div><dt>Fingers</dt><dd>{fingers}</dd></div>
            <div><dt>Units</dt><dd>mm</dd></div>
          </dl>
          <div class="legend">
            <span><span style="width: 12px; height: 12px; border-radius: 2px; background: rgba(255, 138, 31, 0.25); border: 1.5px solid #FF8A1F" />cap, cut</span>
            <span><span style="width: 18px; border-top: 2px dashed #FF7A90" />smallest bore {fmt(p.tube_ID_min_x)}</span>
            <span><span style="width: 18px; border-top: 2px dashed #5AB0FF" />largest bore {fmt(p.tube_ID_max_x)}</span>
            <span><span style="width: 18px; border-top: 2px dotted #5C6570" />tube outside {odMin(p.tube_x)} – {fmt(p.tube_OD_max_x)}</span>
            <span><span style="width: 18px; border-top: 2px solid #96DB02" />fit-critical size</span>
          </div>
        </div>
        <div class="cards2">
          <StrainMeter r={r} />
          <section class="panel-card" aria-labelledby="print-h">
            <h2 id="print-h">Printing advice</h2>
            <ul class="advice">
              {advice(r, volume).map((a) => <li key={a}>{a}</li>)}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

interface DimEditing { id: string; text: string; x: number; y: number; w: number }

/** A drawing whose dimensions open a small editor on their value: click, or Enter when focused.
 *  Enter or leaving the field applies it, Escape cancels. */
function EditableDrawing({ html, p, broken, overrides, builds, onEdit }: {
  html: string; p: CapSize; broken: boolean; overrides: Record<string, number>;
  builds: (param: string, value: number) => boolean; onEdit: (param: string, value: number | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [ed, setEd] = useState<DimEditing | null>(null);
  // a value the cap can't be built with: the editor stays open on it, red, with an undo
  const [fail, setFail] = useState<{ id: string; text: string; param: string; prev: number | undefined } | null>(null);
  const refocus = useRef<string | null>(null);

  const open = (g: Element) => {
    const id = g.getAttribute('data-edit')!;
    const def = DIM_EDITS[id];
    const t = g.querySelector('text');
    if (!def || !t || !host.current) return;
    const hb = host.current.getBoundingClientRect(), tb = t.getBoundingClientRect();
    setEd({ id, text: fmt(def.value(p)), x: tb.left + tb.width / 2 - hb.left, y: tb.top + tb.height / 2 - hb.top, w: tb.width });
  };
  useEffect(() => { closed.current = false; input.current?.focus(); input.current?.select(); }, [ed?.id, ed?.x, ed?.y]);
  // the drawing is redrawn after an edit: put the focus back on the same dimension
  useEffect(() => {
    if (!refocus.current) return;
    (host.current?.querySelector(`[data-edit="${refocus.current}"]`) as HTMLElement | null)?.focus();
    refocus.current = null;
  }, [html]);
  // the cap builds again (fixed somewhere else): the failed editor goes
  useEffect(() => {
    if (broken || !fail) return;
    if (ed?.id === fail.id && ed.text.trim() === fail.text) setEd(null);
    setFail(null);
  }, [broken]);

  const v = ed ? Number(ed.text.trim().replace(',', '.')) : NaN;
  const failedHere = !!ed && broken && fail?.id === ed.id;
  const showFailed = failedHere && ed!.text.trim() === fail!.text;
  const bad = !!ed && (!(Number.isFinite(v) && v > 0) || showFailed);
  const closed = useRef(false);   // the input's blur after Enter/Escape must not apply twice
  const focusDim = (id: string) => (host.current?.querySelector(`[data-edit="${id}"]`) as HTMLElement | null)?.focus();
  const close = (apply: boolean, keepFocus: boolean) => {
    if (!ed || closed.current) return;
    if (apply && showFailed) return; // nothing new to apply: stay on the value, with its undo
    const def = DIM_EDITS[ed.id];
    const text = ed.text.trim();
    const changed = apply && Number.isFinite(v) && v > 0 && text !== (failedHere ? fail!.text : fmt(def.value(p)));
    if (changed) {
      const value = Number(def.toParam(v, p).toFixed(4));
      if (!builds(def.param, value)) {
        // apply it anyway (the error says why), but keep the field open on it
        setFail({ id: ed.id, text, param: def.param, prev: failedHere && fail!.param === def.param ? fail!.prev : overrides[def.param] });
        setEd({ ...ed, text });
        onEdit(def.param, value);
        return;
      }
    }
    closed.current = true;
    setEd(null);
    if (changed || !apply) setFail(null);
    if (keepFocus) {
      if (changed) refocus.current = ed.id;
      else focusDim(ed.id);
    }
    if (changed) onEdit(def.param, Number(def.toParam(v, p).toFixed(4)));
  };
  const undo = () => {
    if (!fail || !ed) return;
    const id = ed.id;
    closed.current = true;
    setEd(null);
    setFail(null);
    onEdit(fail.param, fail.prev ?? null);
    requestAnimationFrame(() => focusDim(id));
  };

  return (
    <div class="dwg" ref={host}
      onClick={(e) => { const g = (e.target as Element).closest('[data-edit]'); if (g) open(g); }}
      onKeyDown={(e) => {
        const g = e.target as Element;
        if ((e.key === 'Enter' || e.key === 'F2') && g.matches?.('[data-edit]')) { e.preventDefault(); open(g); }
      }}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {ed && (
        <span class="dim-edit" data-invalid={bad} style={`left: ${ed.x}px; top: ${ed.y}px; min-width: ${Math.max(ed.w + 16, 96)}px`}>
          <input ref={input} type="text" inputMode="decimal" autoComplete="off" spellcheck={false} value={ed.text}
            aria-label={`${DIM_EDITS[ed.id].label}, mm${showFailed ? ". The cap can't be built with this value" : ''}`} aria-invalid={bad}
            onInput={(e) => setEd({ ...ed, text: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); close(true, true); }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false, true); }
            }}
            onBlur={() => close(true, false)} />
          {showFailed
            ? <UndoButton back={DIM_EDITS[ed.id].value(p)} onUndo={undo} />
            : <span>mm</span>}
        </span>
      )}
    </div>
  );
}
