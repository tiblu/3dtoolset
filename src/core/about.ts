/**
 * What the About page and `3dtoolset --version` say: version, licence, no-warranty notice and
 * the components 3D Toolset is built with. test/about.test.ts checks it against package.json.
 */

// filled in by the Vite builds (build-info.ts); missing when Node runs the source directly
declare const __BUILD__: BuildInfo | undefined;

export interface BuildInfo {
  /** full commit hash, or null outside a git checkout */
  commit: string | null;
  /** files differed from that commit when this was built */
  modified: boolean;
  /** build day, YYYY-MM-DD (UTC) */
  date: string;
}

export const VERSION = '0.1.0';
export const LICENCE = 'GPL-3.0-or-later';
export const REPO_URL = 'https://github.com/tiblu/3dtoolset';
export const BUILD: BuildInfo | null = typeof __BUILD__ === 'undefined' ? null : __BUILD__;

export const NO_WARRANTY = 'It comes with ABSOLUTELY NO WARRANTY, to the extent permitted by law. Check sizes and parts before you rely on them.';

/** The source this build was made from: that exact commit when it is known. */
export function sourceUrl(build: BuildInfo | null = BUILD): string {
  return build?.commit ? `${REPO_URL}/tree/${build.commit}` : REPO_URL;
}

/** '787c7e4', or '787c7e4 with local changes'; null when the commit is not known. */
export function commitLabel(build: BuildInfo | null = BUILD): string | null {
  return build?.commit ? build.commit.slice(0, 7) + (build.modified ? ' with local changes' : '') : null;
}

/** '2026-12-11' as '11 Dec 2026' */
export function buildDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

export interface Component {
  name: string;
  use: string;
  licence: string;
  url: string;
  /** the npm dependencies this row covers */
  packages: string[];
}

export const COMPONENTS: Component[] = [
  { name: 'three.js', use: '3D view', licence: 'MIT', url: 'https://threejs.org/', packages: ['three'] },
  { name: 'Preact', use: 'interface', licence: 'MIT', url: 'https://preactjs.com/', packages: ['preact'] },
  { name: 'three-mesh-bvh', use: 'picking, measuring', licence: 'MIT', url: 'https://github.com/gkjohnson/three-mesh-bvh', packages: ['three-mesh-bvh'] },
  { name: 'manifold-3d', use: 'end cap solids', licence: 'Apache-2.0', url: 'https://github.com/elalish/manifold', packages: ['manifold-3d'] },
  { name: 'replicad · OpenCascade', use: 'STEP export', licence: 'MIT · LGPL-2.1', url: 'https://replicad.xyz/', packages: ['replicad', 'replicad-opencascadejs'] },
  { name: 'occt-import-js · OpenCascade', use: 'STEP and IGES', licence: 'LGPL-2.1', url: 'https://github.com/kovacsv/occt-import-js', packages: ['occt-import-js'] },
  { name: 'LibreDWG', use: 'DWG drawings', licence: 'GPL-3.0', url: 'https://github.com/mlightcad/libredwg-web', packages: ['@mlightcad/libredwg-web'] },
  { name: 'pdf.js', use: 'PDF drawings', licence: 'Apache-2.0', url: 'https://mozilla.github.io/pdf.js/', packages: ['pdfjs-dist'] },
  { name: 'fflate', use: '3MF zip', licence: 'MIT', url: 'https://github.com/101arrowz/fflate', packages: ['fflate'] },
  { name: 'Inter · JetBrains Mono', use: 'fonts', licence: 'OFL-1.1', url: 'https://fontsource.org/', packages: ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono'] },
];

/** `3dtoolset --version` */
export function versionText(build: BuildInfo | null = BUILD): string {
  const commit = commitLabel(build);
  return [
    `3dtoolset ${VERSION}${build && commit ? ` (${commit}, built ${buildDay(build.date)})` : ''}`,
    `Licence ${LICENCE}: free software, you can share it and change it.`,
    NO_WARRANTY,
    `Source: ${sourceUrl(build)}`,
  ].join('\n');
}
