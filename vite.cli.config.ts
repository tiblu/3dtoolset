import { defineConfig } from 'vite';
import { buildDefine } from './build-info.ts';

// The command-line twin: same core, bundled into one Node ES module.
// WASM kernels (manifold-3d, replicad-opencascadejs) stay external and load from node_modules.
export default defineConfig({
  define: buildDefine(),
  build: {
    ssr: 'src/cli/main.ts',
    outDir: 'dist-cli',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: {
      external: ['manifold-3d', 'replicad', 'replicad-opencascadejs', 'occt-import-js', '@mlightcad/libredwg-web', /^pdfjs-dist/, 'fflate', /^node:/],
      output: { entryFileNames: '3dtoolset.mjs', banner: '#!/usr/bin/env node' },
    },
  },
  ssr: { noExternal: [] },
});
