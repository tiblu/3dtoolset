/** The parts of a loaded model: their order in a list, and which one a triangle is in. */
export interface PartRange { name: string; firstTri: number; triCount: number }

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Part indices by name, A to Z: case doesn't matter, "Bolt 2" comes before "Bolt 10", equal names keep the file's order. */
export function partsByName(parts: PartRange[]): number[] {
  return parts.map((_, i) => i).sort((a, b) => byName.compare(parts[a].name, parts[b].name) || a - b);
}

/** The part a triangle belongs to, -1 if none. */
export function partOfTri(parts: PartRange[], tri: number): number {
  return parts.findIndex((p) => tri >= p.firstTri && tri < p.firstTri + p.triCount);
}
