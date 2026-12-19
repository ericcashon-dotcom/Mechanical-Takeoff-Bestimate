/**
 * The one interface every tool has (docs/ARCHITECTURE.md section 10). A tool is a small
 * state machine: no React, no dialog code, no listeners of its own. The engine hands it
 * pointer events (9.11); keys reach `onKeyDown` from the one keyboard handler of the window,
 * after the rule of section 10, "Where keys act".
 */
import type { OverlayContext } from '../overlay';
import type { ToolPointerEvent } from '../input';

/** The tools of Phase 1. The bare slice builds `calibrate` and `draw` (docs/PLAN.md 1b). */
export type ToolId = 'select' | 'pan' | 'calibrate' | 'draw' | 'measure';

/** What a tool needs of a key press: `KeyboardEvent` has it. */
export type ToolKeyEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>;

export interface Tool {
  readonly id: ToolId;
  /** The CSS cursor over the canvas while this tool is active. */
  cursor(): string;
  onPointerDown?(e: ToolPointerEvent): void;
  onPointerMove?(e: ToolPointerEvent): void;
  onPointerUp?(e: ToolPointerEvent): void;
  /** No Phase 1 tool implements it: a double-click is a press whose `clickCount` is 2 or more (9.11). */
  onDoubleClick?(e: ToolPointerEvent): void;
  /** true = handled */
  onKeyDown?(e: ToolKeyEvent): boolean;
  drawOverlay?(ctx: OverlayContext): void;
  /** Esc, tool switch, sheet switch. Leaves nothing half-made. */
  cancel(): void;
}
