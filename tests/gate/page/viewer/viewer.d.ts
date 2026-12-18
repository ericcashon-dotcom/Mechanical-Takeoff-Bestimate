// Typings for the parts of the copied spike viewer (viewer.js) that the gate uses.
export interface SpikeView {
  zoom: number;
  rotation: 0 | 90 | 180 | 270;
  cx: number;
  cy: number;
}
export interface SpikeViewport {
  width: number;
  height: number;
}
export interface PyramidInfo {
  width: number;
  height: number;
  maxLevel: number;
  ext: string;
  levels: { width: number; height: number; cols?: number; rows?: number }[];
}
export interface ViewerState {
  view: SpikeView;
  vp: SpikeViewport;
  scale: { x: number; y: number };
  dpr: number;
  canvas: [number, number];
  cacheCount: number;
  inflight: number;
  wanted: number;
}
export const cfg: Record<string, unknown>;
export const stats: Record<string, unknown>;
export const band: { active: boolean; ax: number; ay: number; mx: number; my: number };
export let view: SpikeView;
export function sheetToScreen(v: SpikeView, vp: SpikeViewport, x: number, y: number): [number, number];
export function screenToSheet(v: SpikeView, vp: SpikeViewport, X: number, Y: number): [number, number];
export function zoomAt(v: SpikeView, vp: SpikeViewport, X: number, Y: number, f: number, min?: number, max?: number): SpikeView;
export function panBy(v: SpikeView, dX: number, dY: number): SpikeView;
export function boot(info: PyramidInfo, source: (level: number, col: number, row: number) => Promise<Blob>): Promise<{ info: PyramidInfo; segments: number; geomBuildMs: number }>;
export function fit(): void;
export function idle(): Promise<void>;
export function getState(): ViewerState;
export function setViewNow(v: SpikeView): void;
export function drive(kind: string, frames?: number, arg?: Record<string, unknown>): Promise<{ intervals: number[]; renderMs: number[] }>;
