// Types of vite-pdfjs-assets.mjs, for the TypeScript files that import it (vite.config.ts).
import type { Plugin } from 'vite';

/** The files of a build that the pdf.js manifest lists besides pdf.js's own, relative to `rendererDir`. */
export function listedBuildFiles(rendererDir: string, assetFolders?: readonly string[]): string[];

/** Copies the shipped pdf.js files next to a built page and writes their manifest (docs/ARCHITECTURE.md 8.10). */
export function pdfjsAssetsPlugin(options: { rendererDir: string }): Plugin;
