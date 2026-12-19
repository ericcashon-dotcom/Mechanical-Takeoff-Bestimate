/**
 * The canvas engine's public API (docs/ARCHITECTURE.md section 9, and section 10 for the
 * tools). Everything outside `src/engine` imports the engine through this file.
 *
 * Plain TypeScript, no React: `createEngine(host, deps)` mounts three canvases into a host
 * element; the document comes from a `DocStore` (the caller passes each new version to
 * `engine.setDocument`), tiles come from the raster service (section 8.14).
 */
export { FIT_PADDING_CSS_PX, createEngine } from './engine';
export type { Engine, EngineDeps, EngineFrameReport, EngineSheetArgs, EngineTestHooks } from './engine';
export { drawGeometry } from './geometry';
export type { DrawnLabel, GeometryDrawParams } from './geometry';
export { HAIRLINE_BELOW_ZOOM } from './geometryLayer';
export type { Hit, RunHit } from './hitTest';
export type { ToolPointerEvent } from './input';
export type { OverlayContext } from './overlay';
export { constantStyles } from './styles';
export type { LabelStyle, LineStyle, StyleLookup } from './styles';
export type { ViewportWarning } from './viewport';
export * from './tools/index';
