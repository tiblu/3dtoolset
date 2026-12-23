import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { TOOLS, toolBySlug } from '../core/tools.ts';
import { handOver, navigate, useRoute } from './router.ts';
import { Home } from './home.tsx';
import { AboutPage } from './AboutPage.tsx';
import { IconBurger, IconCap, IconGear, IconHelp, IconHome, IconLogo, IconSearch, IconShield, TOOL_ICONS } from './icons.tsx';
import { clearHistory, storageUsed } from './store.ts';
import { lastUnits } from './units.ts';
import { UNIT_NAMES } from '../core/units.ts';

// tool pages load on demand, so Home stays small
const PAGES: Record<string, () => Promise<ComponentType<{ query: string }>>> = {
  'cad-viewer': () => import('./cadviewer/CadViewerPage.tsx').then((m) => m.CadViewerPage),
  'gcode-viewer': () => import('./gcode/GcodePage.tsx').then((m) => m.GcodePage),
  'square-tube-end-cap': () => import('./endcap/EndCapPage.tsx').then((m) => m.EndCapPage),
};

function LazyPage({ slug, query }: { slug: string; query: string }) {
  const [Comp, setComp] = useState<ComponentType<{ query: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setComp(null); setFailed(false);
    PAGES[slug]().then((c) => live && setComp(() => c), () => live && setFailed(true));
    return () => { live = false; };
  }, [slug]);
  if (failed) return <div class="home"><div class="card-error"><div class="t">This tool didn't load.</div><div>Check the connection and reload the page. After one visit, tools work offline.</div></div></div>;
  return Comp ? <Comp query={query} /> : <div class="home muted">Loading…</div>;
}

/** The tool that opens a dropped file: the longest matching extension wins (.gcode.3mf goes to
 *  the G-code viewer, .3mf to the CAD Viewer); on a tie, the tool already open keeps it. */
function ACCEPTS(name: string, current: string) {
  const n = name.toLowerCase();
  let best: (typeof TOOLS)[number] | undefined, bestLen = 0;
  for (const t of TOOLS) for (const ext of t.accepts ?? []) {
    if (n.endsWith(ext) && (ext.length > bestLen || (ext.length === bestLen && t.slug === current))) { best = t; bestLen = ext.length; }
  }
  return best;
}
const ALL_EXTS = [...new Set(TOOLS.flatMap((t) => t.accepts ?? []))].join(' ');

export function App() {
  const route = useRoute();
  const tool = toolBySlug(route.path);
  const about = route.path === 'about';
  const title = tool?.name ?? (about ? 'About' : null);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<null | 'settings' | 'help'>(null);
  const [dragName, setDragName] = useState<string | null>(null);
  const burger = useRef<HTMLButtonElement>(null);

  useEffect(() => { document.title = title ? `${title} · 3D Toolset` : '3D Toolset'; }, [title]);
  useEffect(() => { if (route.path && !tool && !about) navigate(''); }, [route.path, tool, about]);

  // keyboard: Ctrl/Cmd+K opens the menu, ? opens help, Esc closes
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setMenu(true); }
      else if (e.key === 'Escape' && menu) { setMenu(false); burger.current?.focus(); }
      else if (e.key === '?' && !typing) setDialog('help');
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [menu]);

  // global drop: a file dropped anywhere goes to the tool that opens it
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      const item = e.dataTransfer?.items?.[0];
      setDragName(item ? 'file' : 'file');
    };
    const over = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragName(null); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; setDragName(null);
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      const t = ACCEPTS(f.name, route.path);
      if (!t) { alertToast(`No tool opens ${f.name} yet. Files that open: ${ALL_EXTS}`); return; }
      handOver(f);
      if (route.path === t.slug) dispatchEvent(new CustomEvent('3dt:file')); else navigate(t.slug);
    };
    addEventListener('dragenter', enter); addEventListener('dragover', over); addEventListener('dragleave', leave); addEventListener('drop', drop);
    return () => { removeEventListener('dragenter', enter); removeEventListener('dragover', over); removeEventListener('dragleave', leave); removeEventListener('drop', drop); };
  }, [route.path]);

  return (
    <div class="shell">
      <header class="topbar">
        <button ref={burger} type="button" class="burger" aria-label="All tools" aria-expanded={menu} aria-controls="tool-menu" onClick={() => setMenu(!menu)}><IconBurger /></button>
        <a href="#/" class="logo" aria-label="3D Toolset, home" onClick={() => setMenu(false)}><IconLogo /><span class="word">3D Toolset</span></a>
        {title && <><span aria-hidden="true" class="crumb-sep">/</span><span class="crumb">{title}</span></>}
        <div class="spacer" />
        <span class="badge-local" title="Files are read in this browser and never uploaded. Works offline after the first visit."><IconShield /><span class="word">Runs on this device</span></span>
        <button type="button" class="icon-btn" aria-label="Settings" onClick={() => setDialog('settings')}><IconGear /></button>
        <button type="button" class="icon-btn" aria-label="Help and keyboard shortcuts" onClick={() => setDialog('help')}><IconHelp /></button>
      </header>
      {menu && <ToolMenu current={route.path} close={(focusBurger) => { setMenu(false); if (focusBurger) burger.current?.focus(); }} />}
      <div class="main-area">
        {tool ? <LazyPage key={tool.slug} slug={tool.slug} query={route.query} /> : about ? <AboutPage /> : <Home />}
      </div>
      {dialog === 'settings' && <SettingsDialog close={() => setDialog(null)} />}
      {dialog === 'help' && <HelpDialog close={() => setDialog(null)} />}
      {dragName && <div class="drag-veil" aria-hidden="true"><div>Drop to open</div></div>}
      <Toasts />
    </div>
  );
}

function ToolMenu({ current, close }: { current: string; close: (focusBurger: boolean) => void }) {
  const [q, setQ] = useState('');
  const nav = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const ql = q.trim().toLowerCase();
  const list = TOOLS.filter((t) => !ql || t.name.toLowerCase().includes(ql) || t.description.toLowerCase().includes(ql));
  // focus trap
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !nav.current) return;
    const f = Array.from(nav.current.querySelectorAll<HTMLElement>('input, a[href], button'));
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <>
      <button type="button" class="scrim" aria-label="Close menu" tabIndex={-1} onClick={() => close(true)} />
      <nav id="tool-menu" class="drawer" aria-label="All tools" ref={nav} onKeyDown={onKey}>
        <label class="search">
          <IconSearch />
          <span class="sr-only">Find a tool</span>
          <input ref={input} type="search" placeholder="Find a tool" value={q} onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) { navigate(list[0].slug); close(false); } }} />
          <kbd>Ctrl K</kbd>
        </label>
        <a href="#/" class="menu-link" onClick={() => close(false)}><IconHome />Home · all tools</a>
        <div style="display: flex; flex-direction: column; gap: 6px">
          <div class="section-label">Tools</div>
          <ul class="tool-list">
            {list.map((t) => {
              const Ico = TOOL_ICONS[t.slug] ?? IconCap;
              return (
                <li key={t.slug}>
                  <a href={`#/${t.slug}`} class="tool-item" aria-current={t.slug === current ? 'page' : undefined} onClick={() => close(false)}>
                    <span class="tool-icon"><Ico /></span>
                    <span style="flex: 1 1 auto; min-width: 0"><span class="name">{t.name}</span><span class="desc">{t.description}</span></span>
                  </a>
                </li>
              );
            })}
            {!list.length && <li class="muted" style="padding: 8px 12px">No tool matches “{q}”.</li>}
          </ul>
        </div>
        <div class="drawer-note">Esc closes this menu. The CAD Viewer comes first, then the tools that make parts, then the G-code viewer.</div>
        <a href="#/about" class="menu-link about-link" aria-current={current === 'about' ? 'page' : undefined} onClick={() => close(false)}>About 3D Toolset · free software, GPL-3.0</a>
      </nav>
    </>
  );
}

function Dialog({ title, close, children }: { title: string; close: () => void; children: preact.ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={close} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-label={title}>
      <h2>{title}</h2>
      {children}
      <div class="row" style="justify-content: flex-end; margin-top: 16px"><button type="button" class="btn" onClick={() => ref.current?.close()}>Close</button></div>
    </dialog>
  );
}

function SettingsDialog({ close }: { close: () => void }) {
  const [used, setUsed] = useState<number | null>(null);
  const [cleared, setCleared] = useState(false);
  useEffect(() => { storageUsed().then(setUsed); }, [cleared]);
  return (
    <Dialog title="Settings" close={close}>
      <table>
        <tbody>
          <tr><td class="muted">Units</td><td>{(() => { const u = lastUnits(); return `${UNIT_NAMES[u.unit]} · ${u.precision}`; })()}</td></tr>
          <tr><td class="muted">Theme</td><td>Dark</td></tr>
          <tr><td class="muted">Stored on this device</td><td class="mono">{used === null ? '—' : `${(used / 1024 / 1024).toFixed(1)} MB`}</td></tr>
        </tbody>
      </table>
      <p class="hint">Units are your last choice in any tool; files that state their own units open in those. Recent items and copies of opened files (up to 50 MB each) stay in this browser. Nothing is uploaded.</p>
      <button type="button" class="btn" onClick={async () => { await clearHistory(); setCleared(true); }}>{cleared ? 'History cleared' : 'Clear history'}</button>
    </Dialog>
  );
}

function HelpDialog({ close }: { close: () => void }) {
  const rows: [string, string][] = [
    ['Ctrl K', 'Open the tool menu and find a tool'], ['?', 'This help'], ['Esc', 'Close menus and dialogs'],
    ['Middle-drag', '3D views, as in Fusion: pan (also right-drag, Shift+left-drag)'], ['Shift+middle-drag', '3D: orbit (also left-drag)'], ['Wheel', '3D: zoom (also Ctrl+Shift+middle-drag)'],
    ['Middle double-click, F6', '3D: fit without turning'], ['Shift+middle-click', '3D: orbit around this point'], ['0 1 2 3 · F', '3D: iso, top, front, right view · fit'],
    ['S M D A R', 'CAD Viewer, 3D: select, distance, diameter, angle, area'], ['S M R A P · F', 'CAD Viewer, drawings: select, distance, radius, angle, path · fit'], ['Alt (hold)', 'CAD Viewer: place a point without snapping'], ['Del · Esc', 'CAD Viewer: delete the selected measurement · cancel'], ['Ctrl Z · Ctrl Shift Z', 'CAD Viewer: undo · redo the last measurement change (also Ctrl Y)'],
    ['D', 'End cap: switch 3D / Dimensions'], ['↑ ↓ (Shift ×10)', 'G-code: layer up / down'], ['← →', 'G-code: one move back / forward'], ['Space', 'G-code: play / pause'],
  ];
  return (
    <Dialog title="Keyboard shortcuts" close={close}>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>
      <p class="hint">Everything runs in this browser; files are never uploaded. Every tool that makes files also runs from the command line: <span class="mono">npx 3dtoolset --help</span>.</p>
    </Dialog>
  );
}

// ---------- toasts ----------
let pushToast: ((s: string) => void) | null = null;
export function alertToast(text: string) { pushToast?.(text); }

function Toasts() {
  const [t, setT] = useState<string | null>(null);
  useEffect(() => {
    let timer = 0;
    pushToast = (s) => { setT(s); clearTimeout(timer); timer = window.setTimeout(() => setT(null), 2600); };
    return () => { pushToast = null; };
  }, []);
  return t ? <div class="toast" role="status">{t}</div> : null;
}
