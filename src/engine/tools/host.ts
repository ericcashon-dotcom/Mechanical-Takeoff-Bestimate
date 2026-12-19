/**
 * What a tool is given by whoever makes it (the workspace): the document store, the engine's
 * view, and a few callbacks. Tools hold no React and open no dialog; what must be asked of
 * the user is asked through a callback (docs/ARCHITECTURE.md section 10).
 */
import type { DocStore, Id, IdGenerator, View } from '../../core/index';
import type { Tool } from './tool';

/** Something the tool did not do, with the sentence to show (status bar or notice). */
export interface ToolRefusal {
  readonly code: 'no-scale' | 'off-sheet' | 'command-refused';
  /** Plain words for the screen. */
  readonly message: string;
  /** For the log. */
  readonly detail?: string;
}

export interface ToolHost {
  /** The document store. Tools read the document from it and change it only through commands. */
  readonly store: Pick<DocStore, 'getState' | 'dispatch'>;
  /** The sheet on screen, or null. */
  currentSheetId(): Id | null;
  /** The view now: `engine.getView()`. */
  getView(): View;
  /** `engine.invalidateOverlay()`. */
  invalidateOverlay(): void;
  /** Makes the ids of runs and vertices. */
  readonly makeId: IdGenerator;
  /** The tool's hint changed (status bar). */
  readonly changed?: () => void;
  /** The tool refused a click. */
  readonly refused?: (refusal: ToolRefusal) => void;
}

/** A tool of the bare slice: it also says, in one plain sentence, what it expects next (docs/ui-notes.md, status bar). */
export interface HintedTool extends Tool {
  hint(): string;
}

/** ui-notes: the tooltip of the disabled Draw button, and what pressing D on a sheet with no scale says. */
export const NO_SCALE_MESSAGE = 'Calibrate this sheet first (C)';
