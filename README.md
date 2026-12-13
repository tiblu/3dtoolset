# 3D Toolset

Tools for 3D modelling and 3D printing that run entirely in the browser. Files are read on your
device and never uploaded; after the first visit the site works offline (installable PWA).

**Website:** https://tiblu.github.io/3dtoolset/

| Tool | In the browser | From the command line |
|---|---|---|
| **G-code viewer** | Step through a sliced print layer by layer and move by move; colour by feature, speed, width, layer time or tool; read the G-code alongside. Opens `.gcode .gco .g .gcode.3mf`. | `gcode-info`: summary as JSON, layers as SVG |
| **Square tube end cap designer** | A push-in cap with flexible fingers for square and rectangular tube. Pick the tube size, tolerance, material and grip; check the 3D model and the dimension drawing; download STL, 3MF or STEP. | `square-tube-end-cap`: the same files and numbers |

## Command line (for scripts and AI agents)

Every tool that produces output also runs without a browser, with the same code, the same
inputs and the same results. Option names match the app's link parameters.

```sh
npx 3dtoolset --list
npx 3dtoolset square-tube-end-cap --size 70x70x4 --tol 1,1 --material petg --fit stiff --format stl,step --out caps/
npx 3dtoolset square-tube-end-cap --size 70x70x4 --material pla --set plug_len=30 --dry-run --json
npx 3dtoolset square-tube-end-cap --size 30x40x2 --url        # the app link for these settings
npx 3dtoolset gcode-info print.gcode --json --layers
npx 3dtoolset gcode-info print.gcode --svg-layer 1 --out first-layer.svg
```

- `--json` prints a machine-readable result; `--dry-run` writes no files.
- Exit codes: `0` ok, `1` valid input that can't be built, `2` input that can't be read.
- `npx 3dtoolset <tool> --help` lists every option with examples. The website also serves
  [`llms.txt`](https://tiblu.github.io/3dtoolset/llms.txt).

Until the package is published to npm, run it from GitHub (`npx github:tiblu/3dtoolset --list`)
or from a clone (`npm install && npm run cli -- --list`). Needs Node.js 20 or newer.

## How it is built

```
src/core/   all tool logic in TypeScript, no DOM: runs in the browser (in Web Workers) and in Node
  endcap/   sizing (port of the CadQuery reference), materials, settings ⇄ link/command,
            mesh (manifold-3d WASM), exact solid for STEP (replicad + OpenCascade WASM), drawings
  gcode/    streaming parser, summary, layer SVG, sample print
  mesh/     STL and 3MF writers
src/web/    the app: Preact + three.js, hash routes, PWA
src/cli/    the command-line twin
test/       vitest: golden fixtures, geometry vs the reference STLs, CLI, G-code
fixtures/   frozen output of the original Python/CadQuery reference: sizing numbers, STL volumes
scripts/    make_previews.py (Home card previews: npm run previews)
docs/       ux-spec.md
```

- `tsconfig.core.json` type-checks `src/core` without DOM types, so core can't depend on the browser.
- The end cap sizing is a 1:1 port of the original Python reference (`reference_cadquery.py`,
  no longer in the repo; it is in git history at 06c5e11). Its output is frozen in
  `fixtures/endcap/sizing.json` and the tests compare every number and the summary text. The
  generated mesh matches the reference STLs (volumes and bounding boxes frozen in
  `fixtures/endcap/geometry.json`) to within 0.03 % volume. The TypeScript core is now the
  source of truth: change a fixture only on purpose, when the design changes.
- The STEP kernel (OpenCascade, 23 MB) loads only the first time someone exports STEP, then
  the service worker keeps it for offline use.

## Development

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # vitest
npm run typecheck
npm run build        # dist/ (website) and dist-cli/ (command line)
npm run preview      # serve dist/
```

Pushing to `main` (or `master`) runs `.github/workflows/pages.yml`: fixture check, type
check, tests, build, then deploys `dist/` to GitHub Pages. In the repository settings, set
**Pages → Source** to **GitHub Actions** once.

## Licence

3D Toolset is free software under the [GNU General Public License v3.0 or later](LICENSE)
(GPL-3.0-or-later). Versions up to commit 50942b0 were released under MIT.

GPL-3 was chosen so the CAD Viewer can read DWG files with LibreDWG (GPL-3.0-or-later).
Files the tools produce (STL, 3MF, STEP, JSON, SVG) are your own and are not covered by
this licence.

## Licences of bundled components

three.js, three-mesh-bvh, Preact, fflate, manifold-3d and replicad are MIT/Apache-2.0. The STEP export uses
`replicad-opencascadejs` (OpenCascade), which is LGPL-2.1; the CAD Viewer reads STEP and IGES
with `occt-import-js` (OpenCascade), also LGPL-2.1. Both are loaded unmodified as separate
WebAssembly files. DWG drawings are read with LibreDWG through `@mlightcad/libredwg-web`
(GPL-3.0), which is why the whole project is GPL-3.0-or-later. PDF drawings are read with
Mozilla's pdf.js (`pdfjs-dist`, Apache-2.0). The app lists every component and its licence on
its [About page](https://tiblu.github.io/3dtoolset/#/about) (`src/core/about.ts`).
