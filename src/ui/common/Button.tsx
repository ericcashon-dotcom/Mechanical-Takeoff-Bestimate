/**
 * Button and IconButton. Both are real <button> elements, so the keyboard works without
 * extra code. A button is `type="button"` unless it is the default button of a dialog
 * (`type="submit"`), which Enter triggers. `autoFocus` inside a Dialog gives the button the
 * keyboard when the dialog opens (the Dialog reads the `data-autofocus` mark).
 */
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Tooltip } from './Tooltip';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'quiet';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'> {
  readonly variant?: ButtonVariant;
  readonly large?: boolean;
  /** The stable test id (docs/ui-notes.md, "Test ids"). */
  readonly testId?: string;
  readonly ref?: Ref<HTMLButtonElement>;
  readonly children: ReactNode;
}

function classOf(variant: ButtonVariant, extra: string[]): string {
  return ['ptk-button', variant !== 'default' ? `ptk-button--${variant}` : '', ...extra].filter((c) => c !== '').join(' ');
}

export function Button(props: ButtonProps): ReactNode {
  const { variant = 'default', large = false, testId, children, type = 'button', ...rest } = props;
  return (
    <button {...rest} type={type} className={classOf(variant, large ? ['ptk-button--large'] : [])} data-testid={testId} data-autofocus={rest.autoFocus ? '' : undefined}>
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style' | 'children' | 'aria-label'> {
  /** What the button does; read by screen readers and shown as its tooltip. */
  readonly label: string;
  /** The shortcut key, shown in the tooltip after the label: "Fit (F)". */
  readonly shortcut?: string;
  readonly icon: ReactNode;
  readonly variant?: ButtonVariant;
  readonly testId?: string;
  /** Where the tooltip sits under the button; `end` for a button at the right edge of the window. */
  readonly tooltipAlign?: 'start' | 'center' | 'end';
  readonly ref?: Ref<HTMLButtonElement>;
}

/** A button that shows only an icon. It always has a text tooltip (docs/ui-notes.md, "Look"). */
export function IconButton(props: IconButtonProps): ReactNode {
  const { label, shortcut, icon, variant = 'quiet', testId, tooltipAlign, type = 'button', ...rest } = props;
  const tip = shortcut !== undefined ? `${label} (${shortcut})` : label;
  return (
    <Tooltip text={tip} align={tooltipAlign} labelsControl>
      <button {...rest} type={type} className={classOf(variant, ['ptk-button--icon'])} aria-label={label} data-testid={testId}>
        {icon}
      </button>
    </Tooltip>
  );
}
