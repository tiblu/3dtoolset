/** Hash routing: #/<tool>?<query>. Works on any static host. */
import { useEffect, useState } from 'preact/hooks';

export interface Route { path: string; query: string }

export function parseHash(hash = location.hash): Route {
  const h = hash.replace(/^#\/?/, '');
  const i = h.indexOf('?');
  return { path: i < 0 ? h : h.slice(0, i), query: i < 0 ? '' : h.slice(i + 1) };
}

export function useRoute(): Route {
  const [r, setR] = useState(parseHash);
  useEffect(() => {
    const on = () => setR(parseHash());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return r;
}

export function navigate(path: string, query = '') {
  location.hash = `#/${path}${query ? `?${query}` : ''}`;
}

/** Update the query of the current route without a new history entry. */
export function replaceQuery(path: string, query: string) {
  const url = `${location.pathname}${location.search}#/${path}${query ? `?${query}` : ''}`;
  if (url !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, '', url);
}

/** A file handed from the global drop target (or Recent) to the tool that opens it. */
let pending: File | null = null;
export function handOver(file: File) { pending = file; }
export function takeHandOver(): File | null { const f = pending; pending = null; return f; }
