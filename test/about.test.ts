import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDay, commitLabel, COMPONENTS, LICENCE, REPO_URL, sourceUrl, VERSION, versionText } from '../src/core/about.ts';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const commit = '787c7e42fcde9837c8255ed94b02224d8362d6e9';

describe('about', () => {
  it('version, licence and repository match package.json', () => {
    expect(VERSION).toBe(pkg.version);
    expect(LICENCE).toBe(pkg.license);
    expect(pkg.repository.url).toContain(REPO_URL);
  });
  it('Built with names every dependency, with the licence its package states', () => {
    expect(COMPONENTS.flatMap((c) => c.packages).sort()).toEqual(Object.keys(pkg.dependencies).sort());
    for (const c of COMPONENTS) for (const p of c.packages) {
      const { license } = JSON.parse(readFileSync(join('node_modules', p, 'package.json'), 'utf8'));
      expect(c.licence.split(' · '), p).toContain(license.replace(/-(only|or-later)$/, ''));
    }
  });
  it('links to the exact commit, or to the repository when it is unknown', () => {
    const build = { commit, modified: false, date: '2026-12-11' };
    expect(sourceUrl(build)).toBe(`${REPO_URL}/tree/${commit}`);
    expect(commitLabel(build)).toBe('787c7e4');
    expect(commitLabel({ ...build, modified: true })).toBe('787c7e4 with local changes');
    expect(versionText(build).split('\n')[0]).toBe(`3dtoolset ${VERSION} (787c7e4, built 11 Dec 2026)`);
    expect(sourceUrl({ ...build, commit: null })).toBe(REPO_URL);
    expect(commitLabel(null)).toBeNull();
    expect(buildDay('2027-01-05')).toBe('5 Jan 2027');
  });
  it('--version prints version, licence, no-warranty line and source', () => {
    const r = spawnSync(process.execPath, ['src/cli/main.ts', '--version'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.startsWith(`3dtoolset ${VERSION}`)).toBe(true);
    expect(r.stdout).toContain(LICENCE);
    expect(r.stdout).toContain('ABSOLUTELY NO WARRANTY');
    expect(r.stdout).toContain(REPO_URL);
  });
});
