import { describe, expect, it } from 'vitest';
import fixtures from '../fixtures/endcap/sizing.json';
import { BuildError, InputError, parseSize, pyRound, sizeCap, summary } from '../src/core/endcap/sizing.ts';

type Case = {
  input: { size: string; od_tol: number; id_tol: number; overrides: Record<string, number> };
  output?: Record<string, unknown>;
  summary?: string;
  error?: string;
};

function closeTo(actual: unknown, expected: unknown, path: string) {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    expect(Math.abs((actual as number) - expected), `${path}: ${actual} vs ${expected}`).toBeLessThan(1e-7);
  } else if (expected && typeof expected === 'object') {
    for (const [k, v] of Object.entries(expected)) closeTo((actual as Record<string, unknown>)[k], v, `${path}.${k}`);
  } else {
    expect(actual, path).toEqual(expected);
  }
}

describe('sizing matches the frozen Python reference output', () => {
  for (const c of (fixtures as unknown as { cases: Case[] }).cases) {
    const { size, od_tol, id_tol, overrides } = c.input;
    const name = `${size} ${JSON.stringify(overrides)}`;
    it(name, () => {
      const run = () => {
        const [x, y, w] = parseSize(size);
        return sizeCap(x, y, w, od_tol, id_tol, overrides);
      };
      if (c.output) {
        const p = run();
        closeTo(p, c.output, 'p');
        expect(summary(p)).toBe(c.summary);
      } else {
        expect(run).toThrow();
        try { run(); } catch (e) {
          expect(e instanceof InputError || e instanceof BuildError).toBe(true);
          // our own wording where Python fails with an interpreter error
          if (!/math domain|could not convert/.test(c.error!)) expect((e as Error).message).toBe(c.error);
        }
      }
    });
  }
});

describe('helpers', () => {
  it('pyRound rounds halves to even, like Python', () => {
    expect([0.5, 1.5, 2.5, 2.8, 3.2, 1.6].map(pyRound)).toEqual([0, 2, 2, 3, 3, 2]);
  });
  it('parseSize accepts the reference grammar', () => {
    expect(parseSize('70x70x4')).toEqual([70, 70, 4]);
    expect(parseSize(' 30 X 40 × 2 ')).toEqual([30, 40, 2]);
    expect(parseSize('70x4')).toEqual([70, 70, 4]);
    expect(parseSize('50*50*2,5')).toEqual([50, 50, 2.5]);
    expect(() => parseSize('70-70-4')).toThrow(InputError);
    expect(() => parseSize('')).toThrow(InputError);
  });
});
