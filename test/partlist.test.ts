import { describe, expect, it } from 'vitest';
import { partOfTri, partsByName, type PartRange } from '../src/core/cad/parts.ts';

const parts = (...names: string[]): PartRange[] => names.map((name, i) => ({ name, firstTri: i * 10, triCount: 10 }));

describe('the CAD Viewer\'s parts list', () => {
  it('sorts by name, ignoring case and reading numbers as numbers', () => {
    const p = parts('Post', 'bolt 10', 'Base plate', 'Bolt 2', 'Post');
    expect(partsByName(p).map((i) => p[i].name)).toEqual(['Base plate', 'Bolt 2', 'bolt 10', 'Post', 'Post']);
    expect(partsByName(p).slice(-2)).toEqual([0, 4]); // the same name: the file's order
  });
  it('finds the part a triangle is in', () => {
    const p = parts('a', 'b', 'c');
    expect([0, 9, 10, 29, 30, -1].map((t) => partOfTri(p, t))).toEqual([0, 0, 1, 2, -1, -1]);
    expect(partOfTri([], 0)).toBe(-1);
  });
});
