import { useEffect, useRef, useState } from 'preact/hooks';
import { TOOLS, type ToolInfo } from '../core/tools.ts';
import { IconCap, IconDownload, IconPlus, IconSearch, TOOL_ICONS } from './icons.tsx';
import { handOver, navigate } from './router.ts';
import { listRecent, onRecentChange, pref, recentFile, setPref, type RecentItem } from './store.ts';
import PREVIEWS from './previews.json';

/** suggested = the order of TOOLS: tools that make parts first, viewers last */
type Sort = 'suggested' | 'az' | 'za' | 'recent';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function Home() {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(pref('homeSort', 'suggested'));
  const [recent, setRecent] = useState<RecentItem[]>([]);
  useEffect(() => {
    const load = () => listRecent().then(setRecent);
    load();
    return onRecentChange(load);
  }, []);
  const ql = q.trim().toLowerCase();
  let tools = TOOLS.filter((t) => !ql || t.name.toLowerCase().includes(ql) || t.description.toLowerCase().includes(ql));
  if (sort === 'az') tools = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'za') tools = [...tools].sort((a, b) => b.name.localeCompare(a.name));
  if (sort === 'recent') {
    const last = (slug: string) => recent.find((r) => r.tool === slug)?.when ?? 0;
    tools = [...tools].sort((a, b) => last(b.slug) - last(a.slug) || a.name.localeCompare(b.name));
  }

  const openRecent = async (r: RecentItem, e: Event) => {
    if (!r.fileId) return;
    e.preventDefault();
    const blob = await recentFile(r.fileId);
    if (blob) { handOver(new File([blob], r.title)); navigate(r.tool); } else navigate(r.tool);
  };

  return (
    <main class="home">
      <div style="display: flex; flex-direction: column; gap: 6px">
        <h1>Tools for 3D modelling and 3D printing</h1>
        <p class="muted" style="margin: 0; line-height: 1.5">Everything runs in your browser. Files stay on this device, and the tools work offline after the first visit.</p>
      </div>
      <div class="home-controls">
        <label class="search">
          <IconSearch /><span class="sr-only">Filter tools</span>
          <input type="search" placeholder="Filter tools" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        </label>
        <label class="row" style="gap: 8px"><span class="muted small">Sort</span>
          <select class="select" value={sort} onChange={(e) => { const v = e.currentTarget.value as Sort; setSort(v); setPref('homeSort', v); }}>
            <option value="suggested">Suggested</option>
            <option value="az">Name A–Z</option>
            <option value="za">Name Z–A</option>
            <option value="recent">Recently used</option>
          </select>
        </label>
      </div>
      <div class="grid">
        {tools.map((t) => <ToolCard key={t.slug} tool={t} />)}
        {!tools.length && <div class="empty-note">No tool matches “{q}”.</div>}
      </div>
      <section style="display: flex; flex-direction: column; gap: 10px">
        <h2 class="section-label" style="padding: 0; margin: 0">Recent on this device</h2>
        {recent.length ? (
          <ul class="recent">
            {recent.map((r) => {
              const Ico = TOOL_ICONS[r.tool] ?? IconCap;
              return (
                <li key={r.id}>
                  <span class="tool-icon" style="width: 30px; height: 30px"><Ico size={16} /></span>
                  <a href={r.href} onClick={(e) => openRecent(r, e)}>{r.title}</a>
                  <span class="muted small">{TOOLS.find((t) => t.slug === r.tool)?.name}{r.fileId ? '' : r.bytes ? ' · file not kept (over 50 MB)' : ''}</span>
                  <span class="when">{ago(r.when)}</span>
                </li>
              );
            })}
          </ul>
        ) : <div class="empty-note">Nothing yet. Files you open and caps you download show up here; they stay in this browser.</div>}
      </section>
      <section class="home-cli">
        <b style="color: var(--text)">For scripts and AI agents:</b> every tool that makes files also runs from the command line, with the same
        options as the app links: <code class="mono">npx 3dtoolset --list</code>. A plain-text overview is at <a href="./llms.txt">llms.txt</a>.
      </section>
    </main>
  );
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Home card: a still from the tool itself (scripts/make_previews.py), a turntable of it on
 *  hover or focus, and the tool's own first actions. */
function ToolCard({ tool }: { tool: ToolInfo }) {
  const href = `#/${tool.slug}`;
  const shot = (PREVIEWS as Record<string, { label: string; alt: string }>)[tool.slug];
  const video = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [playing, setPlaying] = useState(false);
  const play = () => {
    const v = video.current;
    if (!v || reducedMotion()) return;
    v.currentTime = 0; // the still is frame 0, so the turn starts where the picture is
    v.play().catch(() => {});
  };
  const stop = (e?: FocusEvent) => {
    if (e?.relatedTarget instanceof Node && (e.currentTarget as Node).contains(e.relatedTarget)) return;
    video.current?.pause(); setPlaying(false);
  };
  const tags = tool.slug === 'square-tube-end-cap' ? ['Parametric', 'STL · 3MF · STEP'] : tool.accepts ?? [];
  return (
    <article class="card" onPointerEnter={play} onPointerLeave={() => stop()} onFocusIn={play} onFocusOut={stop}>
      <a class="shot" href={href} tabIndex={-1} aria-hidden="true">
        {shot ? (
          <>
            <img src={`./previews/${tool.slug}.webp`} alt="" loading="lazy" />
            <video ref={video} src={`./previews/${tool.slug}.mp4`} muted loop playsInline preload="none"
              class={playing ? 'on' : ''} onPlaying={() => setPlaying(true)} />
            {shot.label && <span class="label">{shot.label}</span>}
          </>
        ) : <span class="tool-icon" style="position: absolute; inset: 0; margin: auto; width: 56px; height: 56px">{(() => { const Ico = TOOL_ICONS[tool.slug] ?? IconCap; return <Ico size={28} />; })()}</span>}
      </a>
      <div class="body">
        <h2><a href={href}>{tool.name}</a></h2>
        {shot && <span class="sr-only">Preview: {shot.alt}.</span>}
        <p>{tool.description}</p>
        {!!tags.length && <div class="chips">{tags.map((x) => <span key={x} class={`chip${/^[.A-Z]{2,}|^\./.test(x) ? ' mono' : ''}`}>{x}</span>)}</div>}
        <div class="actions">
          {tool.slug === 'gcode-viewer' ? (
            <>
              <button type="button" class="btn primary" onClick={() => fileInput.current?.click()}><IconDownload />Open a G-code file</button>
              <a class="btn" href={`${href}?sample=1`}>Try a sample</a>
              <input ref={fileInput} type="file" hidden accept={tool.accepts?.join(',')}
                onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) { handOver(f); navigate(tool.slug); } }} />
            </>
          ) : tool.slug === 'square-tube-end-cap' ? (
            <a class="btn primary" href={href}><IconPlus />New end cap</a>
          ) : (
            <a class="btn primary" href={href}>Open</a>
          )}
        </div>
      </div>
    </article>
  );
}
