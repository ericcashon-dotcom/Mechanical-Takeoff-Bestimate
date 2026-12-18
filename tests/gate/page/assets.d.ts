// Vite's `?url` import: the address of the file in the build.
declare module '*.wasm?url' {
  const url: string;
  export default url;
}
