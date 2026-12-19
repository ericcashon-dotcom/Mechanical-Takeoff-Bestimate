/**
 * The keys of the workspace in the bare slice (docs/ARCHITECTURE.md section 10, "Where keys
 * act"). Every one is registered with the ONE place that decides whether a shortcut may
 * fire (src/ui/common/shortcuts.ts): never in a text box, never under a dialog or a menu.
 *
 * A key that passed that rule is offered to the active tool first, through the workspace
 * session (`toolKey`): Enter and Esc end the run in progress, Backspace takes back its last
 * segment; these are the tool's own business. Only when the tool did not use the key does
 * the workspace act on it: C and D choose a tool, Ctrl+Z undoes, Ctrl+Y and Ctrl+Shift+Z
 * redo.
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

/** The letter of each tool, as on its button's tooltip. */
export const TOOL_KEYS: Readonly<Record<ToolId, string>> = { calibrate: 'c', draw: 'd' };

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

  on({ key: TOOL_KEYS.calibrate }, () => workspace.selectTool('calibrate'));
  on({ key: TOOL_KEYS.draw }, () => workspace.selectTool('draw'));
  on({ key: 'z', ctrl: true, shift: false }, () => workspace.undo());
  on({ key: 'y', ctrl: true, shift: false }, () => workspace.redo());
  on({ key: 'z', ctrl: true, shift: true }, () => workspace.redo());
  // The tool's own keys: nothing happens when no tool wants them.
  on({ key: 'Enter' }, null);
  on({ key: 'Escape' }, null);
  on({ key: 'Backspace' }, null);
  // The canvas's own key: pan while it is held (section 9.11).
  on({ key: ' ' }, null);

  return () => {
    for (const remove of removers) remove();
  };
}
