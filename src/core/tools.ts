/**
 * The tool list: Home grid, burger menu, `3dtoolset --list` and llms.txt all read it.
 * Its order is the suggested order: the CAD Viewer first (open anything), then the tools that
 * make parts, the G-code viewer last.
 */

export const APP_URL = 'https://tiblu.github.io/3dtoolset/';

export interface ToolInfo {
  slug: string;
  name: string;
  /** one line, shown on the Home card and in the menu */
  description: string;
  /** what the command-line twin does, or null if the tool is view-only */
  cli: { command: string; summary: string; example: string } | null;
  accepts?: string[];
}

export const TOOLS: readonly ToolInfo[] = [
  {
    slug: 'cad-viewer',
    name: 'CAD Viewer',
    description: 'Open a STEP, IGES, mesh, DXF, DWG, PDF or SVG file and measure it: sizes, holes, distances, area and volume, in mm or inches.',
    accepts: ['.step', '.stp', '.igs', '.iges', '.brep', '.stl', '.3mf', '.obj', '.ply', '.glb', '.gltf', '.dxf', '.dwg', '.svg', '.pdf'],
    cli: {
      command: 'cad-viewer',
      summary: 'Size, area and volume of a 3D file, or the units, extents and layers of a DXF, DWG, SVG or PDF drawing, as JSON in the units you ask for.',
      example: 'npx 3dtoolset cad-viewer info part.step --units in --json',
    },
  },
  {
    slug: 'square-tube-end-cap',
    name: 'Square tube end cap designer',
    description: 'A push-in cap with flexible fingers for square and rectangular steel tube.',
    cli: {
      command: 'square-tube-end-cap',
      summary: 'Makes the cap as STL, 3MF or STEP for a tube size, with the fit and strain numbers as JSON.',
      example: 'npx 3dtoolset square-tube-end-cap --size 70x70x4 --tol 1 --material petg --fit stiff --format stl,step --out ./caps/',
    },
  },
  {
    slug: 'gcode-viewer',
    name: 'G-code viewer',
    description: 'Open a sliced print and step through it layer by layer, move by move.',
    accepts: ['.gcode', '.gco', '.g', '.gcode.3mf'],
    cli: {
      command: 'gcode-info',
      summary: 'Summary of a G-code file as JSON (layers, time, filament, features, speeds), and layers as SVG.',
      example: 'npx 3dtoolset gcode-info print.gcode --json --svg-layer 10 --out layer10.svg',
    },
  },
];

/**
 * Every downloaded or written file is named 3dtoolset_<tool>_<param>-<value>_..., with the
 * parameters (same names as the app link) in a fixed order, so the name says how to remake it.
 */
export function downloadName(tool: string, params: [string, string | number][]): string {
  const safe = (v: string) => v.replace(/[^A-Za-z0-9.,+-]+/g, '-');
  return ['3dtoolset', tool, ...params.map(([k, v]) => `${k}-${safe(String(v))}`)].join('_');
}

export function toolBySlug(slug: string): ToolInfo | undefined {
  return TOOLS.find((t) => t.slug === slug);
}

/** llms.txt: what the site is and how an agent can use each tool without a browser. */
export function llmsTxt(): string {
  const lines = [
    '# 3D Toolset',
    '',
    '> Free tools for 3D modelling and 3D printing. Everything runs in the browser on the',
    '> user\'s device: nothing is uploaded. Every tool that produces output also runs from the',
    '> command line with the same inputs and the same results (Node.js 20+).',
    '',
    `Website: ${APP_URL}`,
    'Command line: `npx 3dtoolset --list`, `npx 3dtoolset <tool> --help`',
    'Exit codes: 0 ok, 1 valid input that can\'t be built, 2 bad input. Add --json for machine-readable output.',
    '',
    '## Tools',
    '',
  ];
  for (const t of TOOLS) {
    lines.push(`- [${t.name}](${APP_URL}#/${t.slug}): ${t.description}`);
    if (t.cli) {
      lines.push(`  - Command: \`npx 3dtoolset ${t.cli.command}\`: ${t.cli.summary}`);
      lines.push(`  - Example: \`${t.cli.example}\``);
    }
  }
  lines.push('', '## Square tube end cap designer: links and options', '',
    'The app link and the command line use the same option names:',
    `\`${APP_URL}#/square-tube-end-cap?size=70x70x4&tol=1&mat=petg&fit=stiff\``,
    'is the same cap as `npx 3dtoolset square-tube-end-cap --size 70x70x4 --tol 1 --material petg --fit stiff`.',
    'Advanced values go in the link as `&plug_len=30` and on the command line as `--set plug_len=30`.', '');
  return lines.join('\n');
}
