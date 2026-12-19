/**
 * Keyboard shortcuts: the ONE place that decides whether a shortcut may fire
 * (docs/ui-notes.md, Top bar, "Keys"): never while the cursor is in a text box, never while
 * a dialog or a menu is open, and never for a key that presses the control which has the
 * keyboard (Enter on a button). Every shortcut of the program is registered here; no
 * component listens for shortcut keys on its own.
 *
 * `mayFireShortcut` and `isTypingTarget` are pure, so the rule is unit-tested without a page.
 */

/** What the gate needs to know about the element that has the keyboard. */
export interface KeyTarget {
  readonly tagName?: string;
  /** For an <input>: its type attribute. */
  readonly type?: string;
  readonly isContentEditable?: boolean;
}

/** Input types that are not text boxes: a shortcut may fire while one of these has the keyboard. */
const NON_TEXT_INPUT_TYPES = ['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset', 'submit'];

/** True when typing goes into the element: a text box, a text area, a select or editable text. */
export function isTypingTarget(target: KeyTarget | null): boolean {
  if (target === null) return false;
  if (target.isContentEditable === true) return true;
  const tag = (target.tagName ?? '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return !NON_TEXT_INPUT_TYPES.includes((target.type ?? 'text').toLowerCase());
  return false;
}

/** Input types that Enter presses. */
const ENTER_INPUT_TYPES = ['button', 'submit', 'reset', 'image', 'file', 'color'];
/** Input types that Space presses or toggles. */
const SPACE_INPUT_TYPES = [...ENTER_INPUT_TYPES, 'checkbox', 'radio'];

/**
 * True when the key belongs to the control that has the keyboard: Enter or Space on a
 * button, Enter on a link. Such a key presses the control; it is never a shortcut as well
 * (a control's own keys are its own business).
 */
export function isControlsOwnKey(key: string, target: KeyTarget | null): boolean {
  if (target === null) return false;
  const enter = key === 'Enter';
  const space = key === ' ' || key === 'Spacebar';
  if (!enter && !space) return false;
  const tag = (target.tagName ?? '').toLowerCase();
  if (tag === 'button' || tag === 'summary') return true;
  if (tag === 'a') return enter;
  if (tag === 'input') return (enter ? ENTER_INPUT_TYPES : SPACE_INPUT_TYPES).includes((target.type ?? 'text').toLowerCase());
  return false;
}

export interface ShortcutSituation {
  /** The element that has the keyboard, or null. */
  readonly target: KeyTarget | null;
  /** `KeyboardEvent.key`. Without it, no key counts as the control's own. */
  readonly key?: string;
  /** True while a modal dialog or a menu is open. */
  readonly overlayOpen: boolean;
  /** True while an input method is composing text. */
  readonly composing?: boolean;
  /** True when something else has already handled the key. */
  readonly defaultPrevented?: boolean;
  /** The shortcut works everywhere, in a text box and under a dialog too (Ctrl+S). */
  readonly everywhere?: boolean;
  /**
   * The shortcut takes a key that would otherwise press the focused button (Space held over
   * the canvas pans, whatever has the keyboard). Never in a text box or under a dialog.
   */
  readonly controlKeyClaimed?: boolean;
}

/** The rule itself. */
export function mayFireShortcut(situation: ShortcutSituation): boolean {
  if (situation.defaultPrevented === true) return false;
  if (situation.composing === true) return false;
  if (situation.everywhere === true) return true;
  if (situation.overlayOpen) return false;
  if (situation.key !== undefined && situation.controlKeyClaimed !== true && isControlsOwnKey(situation.key, situation.target)) return false;
  return !isTypingTarget(situation.target);
}

export interface ShortcutSpec {
  /** `KeyboardEvent.key`, compared without regard to case: 'd', 'Delete', 'F2', '+'. */
  readonly key: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  /** Works in a text box and under a dialog too. Only Ctrl+S (ARCHITECTURE.md section 10). */
  readonly everywhere?: boolean;
  /** Asked at the moment of the key: true when the key should not press the focused button but act as the shortcut. */
  readonly claimsControlKey?: () => boolean;
}

interface Registered {
  readonly spec: ShortcutSpec;
  readonly handler: (event: KeyboardEvent) => void;
}

const registered = new Set<Registered>();
let listening = false;

function matches(spec: ShortcutSpec, event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== spec.key.toLowerCase()) return false;
  if (event.altKey || event.metaKey) return false;
  if (event.ctrlKey !== (spec.ctrl ?? false)) return false;
  // Shift is part of typing '+' and the like; it only counts when the shortcut names it.
  if (spec.shift !== undefined && event.shiftKey !== spec.shift) return false;
  return true;
}

/** True while a modal dialog or a menu of the program is open. */
function overlayIsOpen(): boolean {
  return document.querySelector('dialog[open], [role="menu"]') !== null;
}

function onKeyDown(event: KeyboardEvent): void {
  if (registered.size === 0) return;
  const target = event.target instanceof Element ? (event.target as HTMLElement & { type?: string }) : null;
  const situation: ShortcutSituation = {
    target,
    key: event.key,
    overlayOpen: overlayIsOpen(),
    composing: event.isComposing,
    defaultPrevented: event.defaultPrevented,
  };
  for (const entry of [...registered]) {
    if (!matches(entry.spec, event)) continue;
    const claimed = entry.spec.claimsControlKey?.() ?? false;
    if (!mayFireShortcut({ ...situation, everywhere: entry.spec.everywhere === true, controlKeyClaimed: claimed })) continue;
    event.preventDefault();
    entry.handler(event);
  }
}

/**
 * Registers a shortcut. It fires on keydown, only when the gate allows it. Returns the
 * function that removes it.
 */
export function registerShortcut(spec: ShortcutSpec, handler: (event: KeyboardEvent) => void): () => void {
  if (!listening) {
    window.addEventListener('keydown', onKeyDown);
    listening = true;
  }
  const entry: Registered = { spec, handler };
  registered.add(entry);
  return () => {
    registered.delete(entry);
  };
}
