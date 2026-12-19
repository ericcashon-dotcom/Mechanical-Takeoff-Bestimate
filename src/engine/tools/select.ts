/**
 * The Select tool (docs/ARCHITECTURE.md section 10, Select; Phase 1 part): a click on a run
 * selects it, a click on empty paper clears the selection. The selection itself is the
 * workspace's (it draws with a halo whatever tool is active, 9.10); Delete is the
 * workspace's too, so that the command and its notice are in one place. Box select and
 * dragging are Phase 4.
 */
import type { ToolPointerEvent } from '../input';
import type { HintedTool, ToolHost } from './host';

/** How far from a run a click still selects it, CSS px on screen (chosen; the ui-notes give none). */
export const SELECT_TOLERANCE_CSS_PX = 6;

export const SELECT_HINT = 'Click a run to select it';

export interface SelectTool extends HintedTool {
  readonly id: 'select';
  state(): 'idle';
}

export function createSelectTool(host: ToolHost): SelectTool {
  return {
    id: 'select',
    cursor: () => 'default',
    state: () => 'idle',
    hint: () => SELECT_HINT,

    onPointerDown(e: ToolPointerEvent): void {
      if (e.button !== 0) return;
      const hits = host.hitTest?.(e.screen, SELECT_TOLERANCE_CSS_PX) ?? [];
      const first = hits[0];
      host.select?.(first !== undefined ? [first.runId] : []);
    },

    cancel(): void {
      // Nothing in progress: the selection belongs to the workspace.
    },
  };
}
