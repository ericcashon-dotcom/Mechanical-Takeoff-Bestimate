/**
 * The keys of the workspace in the bare slice (docs/ARCHITECTURE.md section 10, "Where keys
 * act"). Every one is registered with the ONE place that decides whether a shortcut may
 * fire (src/ui/common/shortcuts.ts): never in a text box, never under a dialog or a menu.
 *
 * A key that passed that rule is offered to the active tool first, through the workspace
 * session (`toolKey`): Enter and Esc end the run in progress, Backspace takes back its last
 * segment; these are the tool's own business. Only when the tool did not use the key does
 * the workspace act on it: V, C, D and M choose a tool, Ctrl+Z undoes, Ctrl+Y and
 * Ctrl+Shift+Z redo, Delete and Backspace delete the selected run, Esc clears the selection.
 * Ctrl+S saves at once, everywhere.
 *
 * Space goes the same way, for the canvas itself: holding it pans with the left button in
 * any tool, and "the Space rule follows the same focus test" (section 9.11), so the canvas
 * learns of the press only from here. It is handed on as it came, auto-repeats included
 * (`event.repeat`). Letting go needs no rule: the canvas watches `keyup` and the window's
 * `blur` itself.
 */
import type { ToolId, WorkspaceSession } from '../../app/context';
import { registerShortcut } from '../common/shortcuts';
import type { ShortcutSpec } from '../common/shortcuts';
import { pointerIsOverDrawing } from './CanvasHost';

/** The letter of each tool, as on its button's tooltip. */
export const TOOL_KEYS: Readonly<Record<ToolId, string>> = { select: 'v', calibrate: 'c', draw: 'd', measure: 'm' };

/** Registers the workspace's keys. Returns the function that removes them again. */
export function registerWorkspaceKeys(workspace: WorkspaceSession): () => void {
  const removers: (() => void)[] = [];
  const on = (spec: ShortcutSpec, act: (() => void) | null): void => {
    removers.push(
      registerShortcut(spec, (event) => {
        if (workspace.toolKey(event)) return;
        act?.();
      }),
    );
  };

  on({ key: TOOL_KEYS.select }, () => workspace.selectTool('select'));
  on({ key: TOOL_KEYS.calibrate }, () => workspace.selectTool('calibrate'));
  on({ key: TOOL_KEYS.draw }, () => workspace.selectTool('draw'));
  on({ key: TOOL_KEYS.measure }, () => workspace.selectTool('measure'));
  on({ key: 'z', ctrl: true, shift: false }, () => workspace.undo());
  on({ key: 'y', ctrl: true, shift: false }, () => workspace.redo());
  on({ key: 'z', ctrl: true, shift: true }, () => workspace.redo());
  // The tool's own keys first (Enter and Esc end a run, Esc clears a measurement or a half-made
  // calibration, Backspace takes back a segment); what no tool wants goes to the selection.
  on({ key: 'Enter' }, null);
  on({ key: 'Escape' }, () => workspace.clearSelection());
  on({ key: 'Backspace' }, () => workspace.deleteSelection());
  on({ key: 'Delete' }, () => workspace.deleteSelection());
  // The canvas's own key: pan while it is held (section 9.11). Held over the drawing, it pans
  // whatever has the keyboard: a button that has it does not get pressed instead.
  on({ key: ' ', claimsControlKey: pointerIsOverDrawing }, null);
  // Save now: works everywhere, in a text box and under a dialog too (section 10).
  removers.push(registerShortcut({ key: 's', ctrl: true, shift: false, everywhere: true }, () => workspace.saveNow()));

  return () => {
    for (const remove of removers) remove();
  };
}
