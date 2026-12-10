/**
 * What the CAD Viewer says about a file, as one object: the command line prints it as JSON
 * and the web page shows the same numbers. Geometry is scaled to millimetres first; display
 * units only change how the numbers are written.
 */
import { formatArea, formatLength, formatSize, formatVolume, MM_PER, toUnit, type LengthUnit, type Units } from '../units.ts';
import { edgeTable, joinParts, meshStats, scaleInPlace, type MeshStats } from './mesh.ts';
import { formatOf, readMeshFile, ReadError, type PartNode, type ReadResult } from './readers.ts';
import { readBrep, type OcctModule } from './brep.ts';

export interface LoadedModel {
  name: string;
  format: string;
  notes: string[];
  /** units the file states, null when it states none */
  fileUnit: ReadResult['fileUnit'];
  /** what the file's numbers were taken to be in (fileUnit, or what the person chose) */
  sourceUnit: LengthUnit;
  /** in mm, joined */
  positions: Float32Array;
  indices: Uint32Array;
  /** CAD files: B-rep face per triangle */
  faces: Int32Array | null;
  /** CAD files: the assembly tree */
  tree: PartNode | null;
  parts: { name: string; firstTri: number; triCount: number }[];
  stats: MeshStats;
  turnedZUp: boolean;
}

/**
 * Reads a mesh file and scales it to mm. `assumeUnit` is used when the file states no units
 * (STL, OBJ, PLY); a file that states its units always wins.
 */
export function loadModel(name: string, data: Uint8Array, assumeUnit: LengthUnit = 'mm', occt?: OcctModule): LoadedModel {
  const r = readCadFile(name, data, occt);
  const j = joinParts(r.parts);
  const scale = r.fileUnit ? r.fileUnit.scale : MM_PER[assumeUnit === 'ft' ? 'in' : assumeUnit];
  scaleInPlace(j.positions, scale);
  const stats = meshStats(j.positions, j.indices, edgeTable(j.indices));
  return {
    name, format: r.format, notes: r.notes, fileUnit: r.fileUnit,
    sourceUnit: r.fileUnit ? r.fileUnit.unit : assumeUnit,
    positions: j.positions, indices: j.indices, faces: j.faces, tree: r.tree ?? null, parts: j.ranges, stats, turnedZUp: !!r.turnedZUp,
  };
}

/** Whether a file needs the CAD kernel (STEP, IGES, BREP). */
export const needsKernel = (name: string) => { try { return formatOf(name).kind === 'solid'; } catch { return false; } };

/** Any 3D file the viewer reads. STEP, IGES and BREP need the OpenCascade module. */
export function readCadFile(name: string, data: Uint8Array, occt?: OcctModule): ReadResult & { format: string } {
  const f = formatOf(name);
  if (f.kind !== 'solid') return readMeshFile(name, data);
  if (!occt) throw new ReadError(`${f.label} files need the CAD kernel, which isn't loaded.`);
  return { ...readBrep(occt, f.ext, data), format: f.label };
}

/** Rescales a loaded model whose file has no units when the person says what they are. */
export function reassumeUnit(m: LoadedModel, unit: LengthUnit): LoadedModel {
  if (m.fileUnit) return m;
  const f = (u: LengthUnit) => MM_PER[u === 'ft' ? 'in' : u];
  const positions = m.positions.slice();
  scaleInPlace(positions, f(unit) / f(m.sourceUnit));
  return { ...m, sourceUnit: unit, positions, stats: meshStats(positions, m.indices) };
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The JSON the command line prints. Numbers in `units.unit` (ft → inches), and in mm. */
export function modelInfo(m: LoadedModel, units: Units) {
  const s = m.stats;
  const u: LengthUnit = units.unit === 'ft' ? 'in' : units.unit;
  const size = s.bbox ? [0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]) : null;
  const vec = (v: number[]) => ({ x: r6(toUnit(v[0], u)), y: r6(toUnit(v[1], u)), z: r6(toUnit(v[2], u)) });
  return {
    file: m.name,
    format: m.format,
    notes: m.notes,
    units: {
      shown: u,
      file: m.fileUnit ? { unit: m.fileUnit.unit, source: m.fileUnit.source } : null,
      assumed: m.fileUnit ? null : m.sourceUnit,
    },
    parts: m.parts.map((p) => ({ name: p.name, triangles: p.triCount })),
    vertices: s.vertices,
    triangles: s.triangles,
    size: size ? vec(size) : null,
    bbox: s.bbox ? { min: vec(s.bbox.min), max: vec(s.bbox.max) } : null,
    area: r6(s.area / MM_PER[u] ** 2),
    volume: s.volume === null ? null : r6(s.volume / MM_PER[u] ** 3),
    closed: s.closed,
    insideOut: s.flipped,
    mm: {
      size: size ? { x: r6(size[0]), y: r6(size[1]), z: r6(size[2]) } : null,
      area: r6(s.area),
      volume: s.volume === null ? null : r6(s.volume),
    },
    text: {
      size: size ? formatSize(size, units) : null,
      area: formatArea(s.area, units),
      volume: s.volume === null ? null : formatVolume(s.volume, units),
      diagonal: size ? formatLength(Math.hypot(size[0], size[1], size[2]), units) : null,
    },
  };
}
