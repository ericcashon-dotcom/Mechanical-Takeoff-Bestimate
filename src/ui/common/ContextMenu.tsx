/**
 * A context menu: a short list of commands at the pointer (or under the button that opened
 * it). Up and Down move, Home and End jump, Enter or Space chooses, Esc and a click
 * elsewhere close it, and the focus returns to where it was. While it is open no keyboard
 * shortcut fires (shortcuts.ts).
 *
 * The menu is open for as long as it is mounted.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
  /** A command that destroys something is shown in red. */
  readonly danger?: boolean;
  readonly testId?: string;
}

export interface ContextMenuProps {
  /** Where the menu opens, in window coordinates (CSS px). It is moved to stay inside the window. */
  readonly x: number;
  readonly y: number;
  readonly items: readonly MenuItem[];
  readonly onChoose: (id: string) => void;
  readonly onClose: () => void;
  readonly label: string;
  readonly testId?: string;
}

/** The index to move the focus to. Pure, so it is unit-tested. Disabled items are skipped. */
export function nextMenuIndex(items: readonly { readonly disabled?: boolean }[], current: number, key: string): number {
  const enabled = items.map((item, index) => (item.disabled === true ? -1 : index)).filter((index) => index >= 0);
  if (enabled.length === 0) return -1;
  const first = enabled[0] ?? -1;
  const last = enabled[enabled.length - 1] ?? -1;
  const position = enabled.indexOf(current);
  switch (key) {
    case 'Home':
      return first;
    case 'End':
      return last;
    case 'ArrowDown':
      return position < 0 ? first : (enabled[(position + 1) % enabled.length] ?? first);
    case 'ArrowUp':
      return position < 0 ? last : (enabled[(position - 1 + enabled.length) % enabled.length] ?? last);
    default:
      return current;
  }
}

export function ContextMenu(props: ContextMenuProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const { onClose, items, x, y } = props;

  // Place the menu, then give it the keyboard. Positions go through the CSSOM (custom
  // properties), which the Content-Security-Policy allows; a style="" attribute it does not.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (menu === null) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rect = menu.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
    const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
    menu.style.setProperty('--ptk-menu-x', `${String(left)}px`);
    menu.style.setProperty('--ptk-menu-y', `${String(top)}px`);
    const first = nextMenuIndex(items, -1, 'Home');
    const buttons = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    (buttons[first] ?? menu).focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
    // Placed once, when the menu opens.
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onClose();
    };
    const onBlur = (): void => onClose();
    // Capture: the menu closes before whatever was clicked reacts.
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="ptk-menu"
      role="menu"
      aria-label={props.label}
      tabIndex={-1}
      data-testid={props.testId}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
        const current = buttons.findIndex((button) => button === document.activeElement);
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          buttons[nextMenuIndex(items, current, event.key)]?.focus();
        }
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={item.danger ? 'ptk-menu__item ptk-menu__item--danger' : 'ptk-menu__item'}
          disabled={item.disabled}
          tabIndex={-1}
          data-testid={item.testId}
          onClick={() => {
            onClose();
            props.onChoose(item.id);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
