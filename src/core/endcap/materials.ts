/** Print materials for the end cap. */

export type MaterialKey = 'petg' | 'asa' | 'abs' | 'pla';

export interface Material {
  key: MaterialKey;
  name: string;
  /** Root strain the fingers may hold for years, bent across the layer lines. */
  strainLimit: number;
  /** g/cm³, for the weight estimate. */
  density: number;
  /** First line of the printing advice. */
  advice: string;
  /** What it's good for, shown under the material choice. */
  note: string;
  /** Only PETG comes from the reference design; the others are estimates to confirm by print-and-flex tests. */
  limitSource: 'reference' | 'estimate';
}

export const MATERIALS: readonly Material[] = [
  { key: 'petg', name: 'PETG', strainLimit: 0.013, density: 1.27, advice: 'PETG · 0.2 mm layers · 0.4 mm nozzle', note: 'Tough and a little flexible. Good indoors and outdoors.', limitSource: 'reference' },
  { key: 'asa', name: 'ASA', strainLimit: 0.010, density: 1.07, advice: 'ASA · 0.2 mm layers · enclosure recommended', note: 'Stays tough in sunlight: the best pick for tube outdoors.', limitSource: 'estimate' },
  { key: 'abs', name: 'ABS', strainLimit: 0.010, density: 1.04, advice: 'ABS · 0.2 mm layers · enclosure needed', note: 'Takes heat well. Use it indoors: sunlight yellows it and makes it brittle.', limitSource: 'estimate' },
  { key: 'pla', name: 'PLA', strainLimit: 0.007, density: 1.24, advice: 'PLA · 0.2 mm layers · indoors only', note: 'Stiff and brittle, softens from about 50 °C. Indoors, away from heat.', limitSource: 'estimate' },
];

export const DEFAULT_MATERIAL: MaterialKey = 'petg';

export function material(key: string): Material | undefined {
  return MATERIALS.find((m) => m.key === key.toLowerCase());
}
