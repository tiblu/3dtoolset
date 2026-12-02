import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// runs the TypeScript source directly (Node strips the types), same code as the bundled CLI
const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli/main.ts', ...args], { encoding: 'utf8' });

describe('command line', () => {
  it('--list names every tool', () => {
    const r = cli('--list');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('square-tube-end-cap');
    expect(r.stdout).toContain('gcode-info');
  });
  it('dry run prints the same numbers as the app as JSON', () => {
    const r = cli('square-tube-end-cap', '--size', '70x70x4', '--material', 'pla', '--set', 'plug_len=30', '--dry-run', '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.grip).toBe('Custom');
    expect(j.strain.percent).toBeCloseTo(0.69, 2);
    expect(j.cap.overall.z).toBe(33);
    expect(j.url).toContain('plug_len=30');
    expect(j.files).toEqual([]);
  });
  it('exit codes: 2 for unreadable input, 1 for caps that cannot be built', () => {
    expect(cli('square-tube-end-cap', '--size', '70-70-4').status).toBe(2);
    expect(cli('square-tube-end-cap', '--size', '70x70x4', '--set', 'nope=1').status).toBe(2);
    const r = cli('square-tube-end-cap', '--size', '16x16x2', '--json');
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).error.reasons.length).toBe(2);
  });
  it('writes STL, 3MF and STEP', () => {
    const dir = mkdtempSync(join(tmpdir(), '3dt-'));
    const r = cli('square-tube-end-cap', '--size', '30x40x2', '--format', 'stl,3mf,step', '--out', dir, '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.files.length).toBe(3);
    for (const f of j.files) expect(existsSync(f)).toBe(true);
    expect(readFileSync(j.files[2], 'utf8')).toMatch(/^ISO-10303-21;/);
  });
  it('gcode-info summarises a file', () => {
    const r = cli('gcode-info', '--sample', '--json');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).layers).toBe(61);
    expect(cli('gcode-info', 'no-such-file.gcode').status).toBe(2);
  });
});
