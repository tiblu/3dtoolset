/** G-code inside a .gcode.3mf (Bambu Studio / Orca): a zip with Metadata/plate_N.gcode. */
import { unzipSync } from 'fflate';

export function unzipGcode3mf(data: Uint8Array): Uint8Array | null {
  const files = unzipSync(data, { filter: (f) => /\.gcode$/i.test(f.name) });
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return names.length ? files[names[0]] : null;
}
