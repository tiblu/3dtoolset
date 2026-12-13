import { execFileSync } from 'node:child_process';
import type { BuildInfo } from './src/core/about.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Vite `define` that stamps the commit and day into a build (read in src/core/about.ts). */
export function buildDefine(): Record<string, string> {
  const info: BuildInfo = { commit: null, modified: false, date: new Date().toISOString().slice(0, 10) };
  try {
    info.commit = git('rev-parse', 'HEAD');
    info.modified = git('status', '--porcelain', '--untracked-files=no') !== '';
  } catch { /* no git here, e.g. a source download: the commit stays unknown */ }
  return { __BUILD__: JSON.stringify(info) };
}
