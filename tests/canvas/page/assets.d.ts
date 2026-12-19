// Vite's `?worker&url` import: the address of the worker's bundle in the build.
declare module '*?worker&url' {
  const url: string;
  export default url;
}

// Vite's `?url` import (the canary PDF of the raster worker, which the tests' worker imports with it).
declare module '*?url' {
  const url: string;
  export default url;
}
