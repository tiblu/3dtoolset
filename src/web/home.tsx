import { useEffect, useState } from 'preact/hooks';
import { TOOLS } from '../core/tools.ts';
import { IconCap, IconSearch, TOOL_ICONS } from './icons.tsx';
import { handOver, navigate } from './router.ts';
import { listRecent, onRecentChange, pref, recentFile, setPref, type RecentItem } from './store.ts';

type Sort = 'az' | 'za' | 'recent';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function Home() {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(pref('homeSort', 'az'));
  const [recent, setRecent] = useState<RecentItem[]>([]);
  useEffect(() => {
    const load = () => listRecent().then(setRecent);
    load();
    return onRecentChange(load);
  }, []);
  const ql = q.trim().toLowerCase();
  let tools = TOOLS.filter((t) => !ql || t.name.toLowerCase().includes(ql) || t.description.toLowerCase().includes(ql));
  if (sort === 'za') tools = [...tools].reverse();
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
            <option value="az">Name A–Z</option>
            <option value="za">Name Z–A</option>
            <option value="recent">Recently used</option>
          </select>
        </label>
      </div>
      <div class="grid">
        {tools.map((t) => {
          const Ico = TOOL_ICONS[t.slug] ?? IconCap;
          return (
            <a key={t.slug} class="card" href={`#/${t.slug}`}>
              <span class="tool-icon" style="width: 44px; height: 44px; border-radius: 11px"><Ico size={24} /></span>
              <h2>{t.name}</h2>
              <p>{t.description}</p>
              <span class="open">Open →</span>
            </a>
          );
        })}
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
