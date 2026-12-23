import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHistory, groundOf, rememberGround } from '../src/web/store.ts';

const file = (name: string, size: number) => new File([new Uint8Array(size)], name);
const flip = [1, 0, 0, 0, -1, 0, 0, 0, -1];
let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
});

describe('the ground chosen for a file', () => {
  it('is remembered for that file only, until it is turned back', () => {
    rememberGround(file('a.stl', 10), flip);
    expect(groundOf(file('a.stl', 10))).toEqual(flip);
    expect(groundOf(file('a.stl', 11))).toBeNull();
    expect(groundOf(file('b.stl', 10))).toBeNull();
    rememberGround(file('a.stl', 10), null);
    expect(groundOf(file('a.stl', 10))).toBeNull();
  });
  it('keeps the latest 200 files, and survives damaged storage', () => {
    for (let i = 0; i < 201; i++) rememberGround(file(`${i}.stl`, 1), flip);
    expect(groundOf(file('0.stl', 1))).toBeNull();
    expect(groundOf(file('200.stl', 1))).toEqual(flip);
    kept.set('3dt.cad.ground', '[["1 x.stl",[1,2]]]');
    expect(groundOf(file('x.stl', 1))).toBeNull();
    kept.set('3dt.cad.ground', '{}');
    expect(groundOf(file('x.stl', 1))).toBeNull();
  });
  it('goes with Clear history', async () => {
    rememberGround(file('a.stl', 10), flip);
    await clearHistory();
    expect(groundOf(file('a.stl', 10))).toBeNull();
  });
});
