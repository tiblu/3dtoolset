/** "Recent on this device": every tool's on Home, one tool's own files under its drop zone. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { toolBySlug } from '../core/tools.ts';
import { alertToast } from './app.tsx';
import { IconCap, TOOL_ICONS } from './icons.tsx';
import { parseHash } from './router.ts';
import { listRecent, onRecentChange, recentFile, type RecentItem } from './store.ts';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function useRecent(): RecentItem[] {
  const [recent, setRecent] = useState<RecentItem[]>([]);
  useEffect(() => {
    const load = () => listRecent().then(setRecent);
    load();
    return onRecentChange(load);
  }, []);
  return recent;
}

/** A viewer's entry without its file: too big to keep (generators never have one). */
const notKept = (r: RecentItem) => !r.fileId && !!toolBySlug(r.tool)?.accepts;

export function RecentRow({ item: r, showTool, children }: { item: RecentItem; showTool?: boolean; children: ComponentChildren }) {
  const Ico = TOOL_ICONS[r.tool] ?? IconCap;
  const note = [showTool && toolBySlug(r.tool)?.name, notKept(r) && 'file not kept (over 50 MB)'].filter(Boolean).join(' · ');
  return (
    <li>
      <span class="tool-icon" style="width: 30px; height: 30px"><Ico size={16} /></span>
      {children}
      {note && <span class="muted small">{note}</span>}
      <span class="when">{ago(r.when)}</span>
    </li>
  );
}

/** The files a tool opened before. `open` gets the copy kept here and the options in the
 *  entry's link (e.g. its units). Shows nothing until there is one. */
export function ToolRecent({ tool, open }: { tool: string; open: (file: File, query: string) => void }) {
  const items = useRecent().filter((r) => r.tool === tool);
  if (!items.length) return null;
  const reopen = async (r: RecentItem) => {
    const blob = await recentFile(r.fileId!);
    if (blob) open(new File([blob], r.title), parseHash(r.href).query);
    else alertToast(`The copy of ${r.title} is no longer in this browser. Choose the file again.`);
  };
  return (
    <section class="tool-recent" aria-labelledby="tool-recent-title">
      <h2 id="tool-recent-title" class="section-label">Recent on this device</h2>
      <ul class="recent">
        {items.map((r) => (
          <RecentRow key={r.id} item={r}>
            {r.fileId ? <button type="button" onClick={() => reopen(r)}>{r.title}</button> : <span class="muted name">{r.title}</span>}
          </RecentRow>
        ))}
      </ul>
    </section>
  );
}
