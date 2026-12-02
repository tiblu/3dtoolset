/** Plain numbers about a parsed G-code file, for the viewer's summary and the CLI's JSON. */
import { FEATURES } from './features.ts';
import type { GcodeModel } from './parser.ts';

export interface GcodeSummary {
  layers: number;
  layerHeight: number | null;
  size: { x: number; y: number; z: number } | null;
  bbox: GcodeModel['stats']['bbox'];
  filament: { mm: number; grams: number | null; diameter: number; fromSlicer: boolean };
  time: { seconds: number; source: 'slicer' | 'estimate'; estimateSeconds: number; slicerSeconds: number | null };
  slicer: string | null;
  moves: { total: number; extrusion: number; travel: number; retractions: number };
  speed: { min: number; max: number };
  width: { min: number; max: number };
  features: { key: string; name: string; lengthMm: number; seconds: number; share: number }[];
  tools: number[];
  unknownCommands: number;
  perLayer?: { layer: number; z: number; height: number; seconds: number; filamentMm: number; moves: number }[];
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function summarize(m: GcodeModel, perLayer = false): GcodeSummary {
  const s = m.stats;
  const mm = s.slicerFilamentMm ?? s.filamentMm;
  const area = Math.PI * (s.filamentDiameter / 2) ** 2;
  const grams = s.filamentDensity ? (mm * area / 1000) * s.filamentDensity : null;
  const extrudedTotal = s.featureLength.reduce((a, b, i) => (i === 0 ? a : a + b), 0) || 1;
  return {
    layers: m.layers.length,
    layerHeight: s.layerHeight,
    size: s.bbox ? { x: r3(s.bbox.max[0] - s.bbox.min[0]), y: r3(s.bbox.max[1] - s.bbox.min[1]), z: r3(s.bbox.max[2]) } : null,
    bbox: s.bbox && { min: s.bbox.min.map(r3) as [number, number, number], max: s.bbox.max.map(r3) as [number, number, number] },
    filament: { mm: r3(mm), grams: grams === null ? null : r3(grams), diameter: s.filamentDiameter, fromSlicer: s.slicerFilamentMm !== null },
    time: {
      seconds: Math.round(s.slicerSeconds ?? s.estimatedSeconds), source: s.slicerSeconds !== null ? 'slicer' : 'estimate',
      estimateSeconds: Math.round(s.estimatedSeconds), slicerSeconds: s.slicerSeconds,
    },
    slicer: s.slicer,
    moves: { total: s.moves, extrusion: s.extrusionMoves, travel: s.travelMoves, retractions: s.retractions },
    speed: { min: r3(s.speed.min), max: r3(s.speed.max) },
    width: { min: r3(s.width.min), max: r3(s.width.max) },
    features: FEATURES.filter((f) => s.featureLength[f.id] > 0).map((f) => ({
      key: f.key, name: f.name, lengthMm: r3(s.featureLength[f.id]), seconds: Math.round(s.featureTime[f.id]),
      share: f.id === 0 ? 0 : r3(s.featureLength[f.id] / extrudedTotal),
    })),
    tools: s.tools,
    unknownCommands: s.unknownCommands,
    perLayer: perLayer ? m.layers.map((l, i) => ({ layer: i + 1, z: r3(l.z), height: r3(l.height), seconds: Math.round(l.time * 10) / 10, filamentMm: r3(l.filament), moves: l.end - l.start })) : undefined,
  };
}

export function formatDuration(sec: number): string {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${s} s` : `${s} s`;
}
