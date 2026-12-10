// occt-import-js ships no types; the core describes what it uses (src/core/cad/brep.ts)
declare module 'occt-import-js' {
  const factory: (options?: object) => Promise<unknown>;
  export default factory;
}
