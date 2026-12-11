// occt-import-js ships no types; the core describes what it uses (src/core/cad/brep.ts)
declare module 'occt-import-js' {
  const factory: (options?: object) => Promise<unknown>;
  export default factory;
}

// pdf.js's own worker code, run in the same thread (its "fake worker"); used only as a module
declare module 'pdfjs-dist/build/pdf.worker.mjs';
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs';
