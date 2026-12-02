/** Print feature types, mapped from the comments of common slicers. */

export interface FeatureType { id: number; key: string; name: string; color: string }

// Colours differ in lightness as well as hue; outer wall is the model orange.
export const FEATURES: readonly FeatureType[] = [
  { id: 0, key: 'travel', name: 'Travel', color: '#5C6570' },
  { id: 1, key: 'outer-wall', name: 'Outer wall', color: '#FF8A1F' },
  { id: 2, key: 'inner-wall', name: 'Inner wall', color: '#FFC08A' },
  { id: 3, key: 'overhang-wall', name: 'Overhang wall', color: '#4D7CFF' },
  { id: 4, key: 'solid-infill', name: 'Solid infill', color: '#B455E0' },
  { id: 5, key: 'top-surface', name: 'Top surface', color: '#FF5470' },
  { id: 6, key: 'bottom-surface', name: 'Bottom surface', color: '#9A7BFF' },
  { id: 7, key: 'sparse-infill', name: 'Sparse infill', color: '#B23B3B' },
  { id: 8, key: 'bridge', name: 'Bridge', color: '#58B8E8' },
  { id: 9, key: 'gap-fill', name: 'Gap fill', color: '#F2F2F2' },
  { id: 10, key: 'support', name: 'Support', color: '#3FB37F' },
  { id: 11, key: 'support-interface', name: 'Support interface', color: '#9BE07A' },
  { id: 12, key: 'skirt', name: 'Skirt / brim', color: '#22C1B5' },
  { id: 13, key: 'ironing', name: 'Ironing', color: '#E8C15A' },
  { id: 14, key: 'prime-tower', name: 'Prime tower', color: '#8A8F98' },
  { id: 15, key: 'custom', name: 'Custom / start code', color: '#6E7781' },
  { id: 16, key: 'other', name: 'Other extrusion', color: '#D0D4DA' },
];
export const TRAVEL = 0;
export const OTHER = 16;
export const CUSTOM = 15;

const ALIASES: Record<string, number> = {
  // PrusaSlicer / SuperSlicer
  'external perimeter': 1, 'perimeter': 2, 'overhang perimeter': 3, 'internal infill': 7, 'solid infill': 4,
  'top solid infill': 5, 'bridge infill': 8, 'internal bridge infill': 8, 'gap fill': 9, 'support material': 10,
  'support material interface': 11, 'skirt/brim': 12, 'skirt': 12, 'brim': 12, 'ironing': 13, 'wipe tower': 14, 'custom': 15,
  // Cura
  'wall-outer': 1, 'wall-inner': 2, 'skin': 4, 'fill': 7, 'support': 10, 'support-interface': 11, 'support-infill': 10,
  'support-roof': 11, 'support-bottom': 11, 'prime-tower': 14,
  // Orca / Bambu Studio
  'outer wall': 1, 'inner wall': 2, 'overhang wall': 3, 'sparse infill': 7, 'internal solid infill': 4,
  'top surface': 5, 'bottom surface': 6, 'bridge': 8, 'internal bridge': 8, 'gap infill': 9, 'support interface': 11,
  'support transition': 11, 'prime tower': 14,
};

/** Feature id for a `;TYPE:` / `; FEATURE:` value. */
export function featureFromComment(value: string): number {
  return ALIASES[value.trim().toLowerCase()] ?? OTHER;
}
