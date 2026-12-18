import type { ESLint } from 'eslint';

/** The folders of src/ that the rule knows. */
export declare const ZONES: string[];
export declare const RULES: Record<string, { zones: string[]; packages: string[]; only?: Record<string, string[]> }>;
declare const plugin: ESLint.Plugin;
export default plugin;
