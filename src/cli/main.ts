/**
 * 3dtoolset: the command-line twin of the web app. Same core code, same WASM kernels,
 * so the files and numbers are the same as in the browser.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve as resolvePath } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { VERSION, versionText } from '../core/about.ts';
import { downloadName, TOOLS } from '../core/tools.ts';
import { DEFAULT_SETTINGS, fromOptions, resolve, TOOL_SLUG } from '../core/endcap/settings.ts';
import { ALLOWED_OVERRIDES } from '../core/endcap/sizing.ts';
import { MATERIALS } from '../core/endcap/materials.ts';
import { appLink, endCapReport } from '../core/endcap/report.ts';
import { buildCap } from '../core/endcap/geometry.ts';
import { toBinarySTL } from '../core/mesh/stl.ts';
import { to3MF } from '../core/mesh/threemf.ts';
import { planSvg, sectionSvg } from '../core/endcap/drawing.ts';
import { GcodeParser } from '../core/gcode/parser.ts';
import { summarize, formatDuration } from '../core/gcode/summary.ts';
import { layerSvg } from '../core/gcode/render.ts';
import { sampleGcode } from '../core/gcode/sample.ts';
import { unzipGcode3mf } from '../core/gcode/archive.ts';
import { drawingInfo, isDrawing, loadDrawingFile, loadModel, modelInfo, needsDwgKernel, needsKernel, setPdfScale } from '../core/cad/info.ts';
import type { PdfjsLike } from '../core/cad/pdf.ts';
import type { LibreDwgLike } from '../core/cad/dwg.ts';
import type { OcctModule } from '../core/cad/brep.ts';
import { ReadError } from '../core/cad/readers.ts';
import { MM_PER, normalizeUnits, unitsFor, type LengthUnit, type Precision } from '../core/units.ts';

const EXIT_OK = 0, EXIT_BUILD = 1, EXIT_INPUT = 2;

class CliError extends Error {
  code: number;
  constructor(message: string, code = EXIT_INPUT) { super(message); this.code = code; }
}

const out = (s: string) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
const err = (s: string) => process.stderr.write(s.endsWith('\n') ? s : s + '\n');

const MAIN_HELP = `3dtoolset ${VERSION}: tools for 3D modelling and 3D printing, from the command line.
The same tools run in the browser at https://tiblu.github.io/3dtoolset/

Usage:
  npx 3dtoolset <tool> [options]
  npx 3dtoolset --list          tools, one per line, with what they do
  npx 3dtoolset <tool> --help   options and examples for one tool
  npx 3dtoolset --version       version, licence and source

Tools:
${TOOLS.filter((t) => t.cli).map((t) => `  ${t.cli!.command.padEnd(22)}${t.cli!.summary}`).join('\n')}

Every tool: --json prints a machine-readable result on stdout. Exit codes: 0 ok,
1 the input is valid but can't be built, 2 the input can't be read.`;

const ENDCAP_HELP = `npx 3dtoolset ${TOOL_SLUG} [options]

Makes a push-in end cap for square or rectangular tube, as STL, 3MF or STEP. The fingers
grip the bore across the whole tolerance range; the numbers are the same as in the app.

Options (same names as the app link):
  --size SIZE        tube outside x outside x wall in mm: 70x70x4, 30x40x2, 70x4 (square),
                     separators x X × *, decimal comma ok. Default ${DEFAULT_SETTINGS.size}
  --tol T            tolerance ± in mm, outside,inside or one value for both. Default 1
  --od-tol T         outside tolerance only
  --id-tol T         inside (bore) tolerance only
  --material M       ${MATERIALS.map((m) => m.key).join(' | ')} (default ${DEFAULT_SETTINGS.material}). Sets the strain limit
  --fit F            stiff | standard (default stiff; falls back to standard when the
                     material can't take stiff)
  --set KEY=VALUE    advanced value, repeatable: ${ALLOWED_OVERRIDES.join(', ')}
  --format LIST      stl,3mf,step (comma separated). Default stl
  --out PATH         directory, or a file name when one format is asked. Default .
  --name NAME        base file name. Default: 3dtoolset_square-tube-end-cap_ then every
                     parameter, e.g. 3dtoolset_square-tube-end-cap_size-70x70x4_tol-1,1_mat-petg_fit-stiff
  --drawing          also write the dimension drawings: <name>_drawing-plan.svg, <name>_drawing-section.svg
  --json             print the result as JSON (numbers, warnings, files written)
  --dry-run          numbers only, write no files
  --url              print the app link for these settings and exit

Examples:
  npx 3dtoolset ${TOOL_SLUG} --size 70x70x4
  npx 3dtoolset ${TOOL_SLUG} --size 30x40x2 --tol 0.5,1 --material asa --format stl,step --out caps/
  npx 3dtoolset ${TOOL_SLUG} --size 70x70x4 --material pla --set plug_len=30 --dry-run --json`;

const GCODE_HELP = `npx 3dtoolset gcode-info FILE [options]

Reads a G-code file (.gcode, .gco, .g or .gcode.3mf) and reports what the viewer shows:
layers, size, print time (slicer comment, or an estimate), filament, feature mix, speeds.

Options:
  --json             print the summary as JSON
  --layers           include per-layer numbers (time, filament, moves) in the JSON
  --svg-layer N      write layer N (1 = first) seen from above as SVG; 'all' writes every layer
  --travel           draw travel moves in the SVG
  --out PATH         SVG file, or a directory for --svg-layer all. Default
                     3dtoolset_gcode-viewer_file-<name>_layer-<N>.svg (in ./layers for all)
  --sample           use the built-in sample print instead of FILE

Examples:
  npx 3dtoolset gcode-info print.gcode
  npx 3dtoolset gcode-info print.gcode --json --layers
  npx 3dtoolset gcode-info print.gcode --svg-layer 1 --out first-layer.svg`;

const CAD_HELP = `npx 3dtoolset cad-viewer info FILE [options]

Size, surface area and volume of a 3D file: STEP, IGES, BREP, STL, 3MF, OBJ, PLY,
glTF / GLB. For a 2D drawing (DXF, DWG, SVG, PDF): its units, extents, layers and what
it holds.

Options:
  --units U         show numbers in mm, cm, m, in or ft (ft prints feet + inches,
                    JSON numbers are in inches). Default: the file's own units, else mm.
  --precision P     0.1, 0.01, 0.001, or for inches 1/16, 1/32, 1/64
  --file-units U    what the numbers in a file without units mean (STL, OBJ, PLY, and
                    DXF/DWG without $INSUNITS). Default mm (inches for an imperial
                    drawing). Files that state units (STEP, IGES, 3MF, glTF) ignore it.
  --page N          PDF: the page to read (default 1)
  --scale 1:N       PDF: the drawing scale, so sizes are real, not on paper
  --json            the result as JSON, numbers in --units and in mm
  -h, --help

Examples:
  npx 3dtoolset cad-viewer info bracket.stl
  npx 3dtoolset cad-viewer info part.step --units in --json
  npx 3dtoolset cad-viewer info old-part.stl --file-units in --units mm
  npx 3dtoolset cad-viewer info plate.dwg --json
  npx 3dtoolset cad-viewer info drawing.pdf --page 2 --scale 1:5`;

function parse<O extends NonNullable<Parameters<typeof parseArgs>[0]>['options']>(argv: string[], options: O) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new CliError(`${(e as Error).message}. See --help.`);
  }
}

async function loadManifold() {
  const { default: Module } = await import('manifold-3d');
  const wasm = await Module();
  wasm.setup();
  return wasm;
}

/** occt-import-js (OpenCascade import, WASM) for STEP and IGES; its log stays off stdout. */
async function loadOcct(): Promise<OcctModule> {
  const require = createRequire(import.meta.url);
  const factory = require('occt-import-js') as (o: object) => Promise<OcctModule>;
  return factory({ print: () => {}, printErr: () => {} });
}

async function loadStep() {
  const [{ default: opencascade }, replicad, step] = await Promise.all([
    import('replicad-opencascadejs'), import('replicad'), import('../core/endcap/step.ts'),
  ]);
  const require = createRequire(import.meta.url);
  const wasmPath = require.resolve('replicad-opencascadejs/wasm');
  // OpenCascade prints its STEP writer log on stdout; keep stdout clean for --json
  const OC = await (opencascade as unknown as (o: object) => Promise<unknown>)({ locateFile: () => wasmPath, print: () => {}, printErr: () => {} });
  replicad.setOC(OC as Parameters<typeof replicad.setOC>[0]);
  return step;
}

function writeFile(path: string, data: Uint8Array | string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

async function endCap(argv: string[]): Promise<number> {
  const { values } = parse(argv, {
    size: { type: 'string' }, tol: { type: 'string' }, 'od-tol': { type: 'string' }, 'id-tol': { type: 'string' },
    material: { type: 'string' }, mat: { type: 'string' }, fit: { type: 'string' }, set: { type: 'string', multiple: true },
    format: { type: 'string', default: 'stl' }, out: { type: 'string', default: '.' }, name: { type: 'string' },
    json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, url: { type: 'boolean' }, drawing: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  });
  if (values.help) { out(ENDCAP_HELP); return EXIT_OK; }
  const json = !!values.json;

  const opts: Record<string, string> = {};
  for (const k of ['size', 'tol', 'od-tol', 'id-tol', 'material', 'mat', 'fit'] as const) {
    const v = values[k]; if (typeof v === 'string') opts[k] = v;
  }
  for (const kv of (values.set as string[] | undefined) ?? []) {
    const i = kv.indexOf('=');
    if (i < 1) throw new CliError(`--set needs KEY=VALUE, got '${kv}'`);
    const key = kv.slice(0, i).trim();
    if (!ALLOWED_OVERRIDES.includes(key)) throw new CliError(`Unknown parameter '${key}' in --set. Allowed: ${ALLOWED_OVERRIDES.join(', ')}`);
    opts[key] = kv.slice(i + 1);
  }
  const formats = String(values.format).split(',').map((f) => f.trim().toLowerCase()).filter(Boolean);
  for (const f of formats) if (!['stl', '3mf', 'step'].includes(f)) throw new CliError(`Unknown format '${f}'. Use stl, 3mf, step`);

  const { settings, errors } = fromOptions(opts);
  if (errors.length) throw new CliError(errors.join('\n'));
  const r = resolve(settings);

  if (values.url) { out(appLink({ settings })); return EXIT_OK; }

  if (!r.ok) {
    const code = r.kind === 'input' ? EXIT_INPUT : EXIT_BUILD;
    if (json) out(JSON.stringify({ tool: TOOL_SLUG, ok: false, error: { kind: r.kind, field: r.field, message: r.message, reasons: r.reasons } }, null, 2));
    else err([r.message + (r.reasons.length ? ':' : ''), ...r.reasons.map((x) => `  - ${x}`)].join('\n'));
    return code;
  }

  const wasm = await loadManifold();
  const mesh = buildCap(wasm, r.p);
  const report = endCapReport(r, mesh.volume, formats);
  const files: string[] = [];

  if (!values['dry-run']) {
    const name = (values.name as string | undefined) ?? r.fileName;
    const outArg = String(values.out);
    const asFile = formats.length === 1 && extname(outArg) !== '' && !(existsDir(outArg));
    const target = (ext: string) => (asFile ? resolvePath(outArg) : resolvePath(outArg, `${name}.${ext}`));
    for (const f of formats) {
      let data: Uint8Array;
      if (f === 'stl') data = toBinarySTL(mesh, `${name} made with 3D Toolset`);
      else if (f === '3mf') data = to3MF(mesh, { title: name, description: report.printing.advice.join('\n') });
      else data = (await (await loadStep()).capToStep(r.p)).step;
      const path = target(f);
      writeFile(path, data);
      files.push(path);
    }
    if (values.drawing) {
      const dir = asFile ? dirname(resolvePath(outArg)) : resolvePath(outArg);
      for (const [suffix, svg] of [['plan', planSvg(r.p)], ['section', sectionSvg(r.p)]] as const) {
        const path = join(dir, `${name}_drawing-${suffix}.svg`);
        writeFile(path, standaloneSvg(svg));
        files.push(path);
      }
    }
  }

  if (json) {
    out(JSON.stringify({ ...report, files }, null, 2));
  } else {
    const p = r.p;
    out(`${r.fileName}: ${r.grip}, ${r.material.name}`);
    out(`  overall ${report.cap.overall.x} x ${report.cap.overall.y} x ${report.cap.overall.z} mm, plug length ${p.plug_len}, across bumps ${report.cap.acrossBumps.x} x ${report.cap.acrossBumps.y}`);
    out(`  fits bore ${report.fit.bore.x.join('..')} x ${report.fit.bore.y.join('..')}, covers outside up to ${report.fit.coversOutsideUpTo.x} x ${report.fit.coversOutsideUpTo.y}`);
    out(`  finger strain ${report.strain.percent} % (limit ${report.strain.limitPercent} % for ${r.material.name}: ${r.strainOk ? 'OK' : 'too high'})`);
    out(`  ${report.printing.advice.join('\n  ')}`);
    if (r.stiffBlocked) out(`  note: ${report.stiffNotAllowed}`);
    for (const w of r.notices) out(`  ${w.level}: ${w.title}. ${w.text}${w.fixes.length ? ` Fixes: ${w.fixes.map((f) => f.label).join('; ')}` : ''}`);
    for (const f of files) out(`  wrote ${f}`);
  }
  return EXIT_OK;
}

function existsDir(p: string) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

function standaloneSvg(svg: string) {
  // the drawing uses the app's dark sheet colours; give it a background when opened on its own
  return svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" style="background:#15181D" ').replace(/ style="display: block; max-width: \d+px"/, '');
}

async function gcodeInfo(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv, {
    json: { type: 'boolean' }, layers: { type: 'boolean' }, 'svg-layer': { type: 'string' }, travel: { type: 'boolean' },
    out: { type: 'string' }, sample: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  });
  if (values.help) { out(GCODE_HELP); return EXIT_OK; }
  const file = positionals[0];
  if (!file && !values.sample) throw new CliError('Give a G-code file, or --sample. See --help.');
  const parser = new GcodeParser();
  let name: string;
  if (values.sample) {
    parser.push(sampleGcode());
    name = 'sample-tower.gcode';
  } else {
    let data: Uint8Array;
    try { data = new Uint8Array(readFileSync(file)); } catch (e) { throw new CliError(`Can't read ${file}: ${(e as Error).message}`); }
    name = basename(file);
    if (/\.3mf$/i.test(file)) {
      const inner = unzipGcode3mf(data);
      if (!inner) throw new CliError(`${file} has no G-code inside (expected Metadata/plate_1.gcode)`);
      data = inner;
    }
    const dec = new TextDecoder();
    const CH = 1 << 22;
    for (let i = 0; i < data.length; i += CH) parser.push(dec.decode(data.subarray(i, i + CH), { stream: i + CH < data.length }));
  }
  const model = parser.finish();
  if (model.feature.length === 0) {
    const msg = `${name} has no moves: is it a G-code file?`;
    if (values.json) out(JSON.stringify({ tool: 'gcode-info', ok: false, error: { message: msg } }, null, 2)); else err(msg);
    return EXIT_INPUT;
  }
  const s = summarize(model, !!values.layers);
  const files: string[] = [];
  const stem = name.replace(/\.(gcode\.3mf|gcode|gco|g)$/i, '');
  const layerName = (n: string | number) => downloadName('gcode-viewer', [['file', stem], ['layer', n], ...(values.travel ? [['travel', 'on'] as [string, string]] : [])]);
  if (values['svg-layer'] !== undefined) {
    const arg = String(values['svg-layer']);
    if (arg === 'all') {
      const dir = resolvePath((values.out as string | undefined) ?? 'layers');
      model.layers.forEach((_, i) => {
        const path = join(dir, `${layerName(String(i + 1).padStart(4, '0'))}.svg`);
        writeFile(path, layerSvg(model, i, { travel: !!values.travel })); files.push(path);
      });
    } else {
      const n = Number(arg);
      if (!Number.isInteger(n) || n < 1 || n > model.layers.length) throw new CliError(`--svg-layer must be 1..${model.layers.length} or 'all'`);
      const path = resolvePath((values.out as string | undefined) ?? `${layerName(n)}.svg`);
      writeFile(path, layerSvg(model, n - 1, { travel: !!values.travel })); files.push(path);
    }
  }
  if (values.json) {
    out(JSON.stringify({ tool: 'gcode-info', ok: true, file: name, ...s, files }, null, 2));
  } else {
    out(`${name}${s.slicer ? ` (${s.slicer})` : ''}`);
    out(`  ${s.layers} layers${s.layerHeight ? ` × ${s.layerHeight} mm` : ''}${s.size ? `, ${s.size.x} x ${s.size.y} x ${s.size.z} mm` : ''}`);
    out(`  print time ${formatDuration(s.time.seconds)} (${s.time.source === 'slicer' ? 'from the slicer' : 'estimate, no acceleration'})`);
    out(`  filament ${(s.filament.mm / 1000).toFixed(2)} m${s.filament.grams !== null ? `, ${s.filament.grams.toFixed(1)} g` : ''}`);
    out(`  ${s.moves.extrusion} extrusion moves, ${s.moves.travel} travel, ${s.moves.retractions} retractions; speed ${s.speed.min}..${s.speed.max} mm/s`);
    out('  features: ' + s.features.filter((f) => f.key !== 'travel').map((f) => `${f.name} ${(f.share * 100).toFixed(1)} %`).join(', '));
    if (s.unknownCommands) out(`  ${s.unknownCommands} commands not understood (ignored)`);
    for (const f of files) out(`  wrote ${f}`);
  }
  return EXIT_OK;
}

const LENGTH_UNITS = Object.keys(MM_PER) as LengthUnit[];
function unitArg(v: unknown, flag: string): LengthUnit | undefined {
  if (v === undefined) return undefined;
  const s = String(v).toLowerCase();
  if (!LENGTH_UNITS.includes(s as LengthUnit)) throw new CliError(`${flag} must be one of ${LENGTH_UNITS.join(', ')}, got '${v}'`);
  return s as LengthUnit;
}

async function cadViewer(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv, {
    units: { type: 'string' }, precision: { type: 'string' }, 'file-units': { type: 'string' }, page: { type: 'string' }, scale: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  });
  if (values.help || !positionals.length) { out(CAD_HELP); return values.help ? EXIT_OK : EXIT_INPUT; }
  let [sub, file] = positionals;
  if (sub !== 'info') { file = sub; sub = 'info'; } // `cad-viewer part.stl` works too
  if (!file) throw new CliError('Give a file. See --help.');
  const shown = unitArg(values.units, '--units');
  const assume = unitArg(values['file-units'], '--file-units') ?? 'mm';
  let data: Uint8Array;
  try { data = new Uint8Array(readFileSync(file)); } catch (e) { throw new CliError(`Can't read ${file}: ${(e as Error).message}`); }
  if (isDrawing(file)) return cadDrawing(file, data, shown, values['file-units'] ? assume : undefined, values.precision as Precision | undefined, !!values.json, values.page as string | undefined, values.scale as string | undefined);
  let model;
  try { model = loadModel(basename(file), data, assume, needsKernel(file) ? await loadOcct() : undefined); } catch (e) {
    const msg = `${basename(file)}: ${(e as Error).message}`;
    if (!(e instanceof ReadError) && !(e instanceof SyntaxError)) throw e;
    if (values.json) out(JSON.stringify({ tool: 'cad-viewer', ok: false, error: { message: msg } }, null, 2)); else err(msg);
    return EXIT_INPUT;
  }
  const base = unitsFor(shown ?? model.sourceUnit);
  const units = normalizeUnits({ ...base, precision: (values.precision as Precision | undefined) ?? base.precision });
  if (values.precision !== undefined && units.precision !== values.precision) throw new CliError(`--precision ${values.precision} doesn't fit ${units.unit}. Metric: 0.1, 0.01, 0.001. Inches: 0.01, 0.001, 1/16, 1/32, 1/64`);
  const info = modelInfo(model, units);
  if (values.json) { out(JSON.stringify({ tool: 'cad-viewer', ok: true, ...info }, null, 2)); return EXIT_OK; }
  out(`${info.file} (${info.format}${info.notes.length ? ', ' + info.notes.join(', ') : ''})`);
  out(`  units in the file: ${info.units.file ? `${info.units.file.unit} (${info.units.file.source})` : `none, read as ${info.units.assumed}`}`);
  if (info.text.size) out(`  size     ${info.text.size}`);
  out(`  area     ${info.text.area}`);
  out(`  volume   ${info.text.volume ?? 'not closed, so no volume'}${info.insideOut ? ' (faces point inwards)' : ''}`);
  out(`  ${info.triangles} triangles, ${info.vertices} vertices${info.parts.length > 1 ? `, ${info.parts.length} parts` : ''}`);
  return EXIT_OK;
}

async function loadLibreDwg(): Promise<LibreDwgLike> {
  const require = createRequire(import.meta.url);
  const { LibreDwg } = await import('@mlightcad/libredwg-web');
  // the package exports only its entry (dist/…); the wasm sits in ../wasm next to it
  const dir = dirname(dirname(require.resolve('@mlightcad/libredwg-web')));
  return LibreDwg.create(join(dir, 'wasm')) as unknown as LibreDwgLike;
}

async function loadPdfjs(): Promise<PdfjsLike> {
  const [lib, wk] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.mjs')]);
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = wk;
  return lib as unknown as PdfjsLike;
}

async function cadDrawing(file: string, data: Uint8Array, shown: LengthUnit | undefined, assume: LengthUnit | undefined, precision: Precision | undefined, json: boolean, page?: string, scale?: string): Promise<number> {
  const pageNo = page === undefined ? 1 : Number(page);
  if (!Number.isInteger(pageNo) || pageNo < 1) throw new CliError('--page wants a page number: 1, 2, …');
  let ratio: number | null = null;
  if (scale !== undefined) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(scale);
    if (!m || !(Number(m[1]) > 0 && Number(m[2]) > 0)) throw new CliError('--scale wants a drawing scale like 1:2, 1:10 or 2:1');
    ratio = Number(m[2]) / Number(m[1]);
  }
  let l;
  try {
    const isPdf = extname(file).toLowerCase() === '.pdf';
    l = await loadDrawingFile(basename(file), data, { assume, dwg: needsDwgKernel(file) ? await loadLibreDwg() : undefined, pdfjs: isPdf ? await loadPdfjs() : undefined, page: pageNo });
    if (l.pdf && pageNo > l.pdf.pages) throw new CliError(`${basename(file)} has ${l.pdf.pages} page${l.pdf.pages > 1 ? 's' : ''}.`);
    if (ratio !== null) { if (!l.pdf) throw new CliError('--scale is for PDF drawings.'); l = setPdfScale(l, ratio); }
  } catch (e) {
    if (e instanceof CliError) throw e;
    const msg = `${basename(file)}: ${(e as Error).message}`;
    if (!(e instanceof ReadError)) throw e;
    if (json) out(JSON.stringify({ tool: 'cad-viewer', ok: false, error: { message: msg } }, null, 2)); else err(msg);
    return EXIT_INPUT;
  }
  const base = unitsFor(shown ?? l.sourceUnit);
  const units = normalizeUnits({ ...base, precision: precision ?? base.precision });
  if (precision !== undefined && units.precision !== precision) throw new CliError(`--precision ${precision} doesn't fit ${units.unit}. Metric: 0.1, 0.01, 0.001. Inches: 0.01, 0.001, 1/16, 1/32, 1/64`);
  const info = drawingInfo(l, units);
  if (json) { out(JSON.stringify({ tool: 'cad-viewer', ok: true, ...info }, null, 2)); return EXIT_OK; }
  out(`${info.file} (${info.format}${info.version ? ' ' + info.version : ''}, 2D drawing${info.pdf ? `, page ${info.pdf.page} of ${info.pdf.pages}${info.pdf.paper ? ', ' + info.pdf.paper : ''}` : ''})`);
  if (info.pdf) out(`  scale    ${info.pdf.scale ? `1:${+info.pdf.scale.toFixed(4)}, sizes below are real` : `not set, sizes below are on paper${info.pdf.titleBlockScale ? ` (the title block says ${info.pdf.titleBlockScale}; add --scale ${info.pdf.titleBlockScale})` : ' (add --scale 1:N)'}`}`);
  out(`  units in the file: ${info.units.file ? `${info.units.file.unit} (${info.units.file.source})` : `none, read as ${info.units.assumed}`}`);
  out(`  extents  ${info.text.size ?? 'empty'} (visible, plotted layers)`);
  out(`  layers   ${info.layers.map((x) => `${x.name} ${x.shapes || `${x.texts} texts`}${x.on ? '' : ' (off)'}${x.plotted ? '' : ' (not plotted)'}`).join(', ')}`);
  out(`  shapes   ${Object.entries(info.shapes).map(([k, n]) => `${n} ${k}`).join(', ')}${info.texts ? `, ${info.texts} texts` : ''}`);
  const sk = Object.entries(info.skipped);
  if (sk.length) out(`  not drawn ${sk.map(([k, n]) => `${n} ${k}`).join(', ')}`);
  if (info.warning) out(`  note: ${info.warning}`);
  if (info.paperSpaceEntities) out(`  ${info.paperSpaceEntities} entities on paper-space layouts (not drawn)`);
  return EXIT_OK;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { out(MAIN_HELP); return cmd ? EXIT_OK : EXIT_INPUT; }
  if (cmd === '--version' || cmd === '-v') { out(versionText()); return EXIT_OK; }
  if (cmd === '--list') {
    for (const t of TOOLS) if (t.cli) out(`${t.cli.command}\t${t.cli.summary}\n\texample: ${t.cli.example}`);
    return EXIT_OK;
  }
  if (cmd === TOOL_SLUG) return endCap(rest);
  if (cmd === 'gcode-info' || cmd === 'gcode-viewer') return gcodeInfo(rest);
  if (cmd === 'cad-viewer') return cadViewer(rest);
  throw new CliError(`Unknown tool '${cmd}'. Run --list to see the tools.`);
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    const code = e instanceof CliError ? e.code : EXIT_BUILD;
    if (process.argv.includes('--json')) out(JSON.stringify({ ok: false, error: { message: (e as Error).message } }, null, 2));
    else err((e as Error).message);
    process.exitCode = code;
  },
);
