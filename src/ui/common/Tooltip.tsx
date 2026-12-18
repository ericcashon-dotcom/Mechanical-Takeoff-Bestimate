/**
 * A text tooltip. It shows when the pointer rests on the control or the keyboard focus is
 * on it, and Esc hides it. Styling only (src/ui/styles/common.css): no timers, no
 * measuring. The bubble sits under the control; use `align` near a window edge.
 *
 * The words are drawn by the style sheet from the `data-tip` attribute, so they are not
 * part of the text content of whatever contains the control (a test that reads the text of
 * a notice or a list item does not also read its tooltips). Screen readers get them as the
 * bubble's label, tied to the control with `aria-describedby`.
 */
import { cloneElement, isValidElement, useId, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

export interface TooltipProps {
  readonly text: string;
  readonly align?: 'start' | 'center' | 'end' | undefined;
  /**
   * True when the control already carries the same words as its accessible name (an icon
   * button): the bubble is then hidden from screen readers so the words are not read twice.
   */
  readonly labelsControl?: boolean;
  readonly children: ReactNode;
}

export function Tooltip(props: TooltipProps): ReactNode {
  const { text, align = 'center', labelsControl = false, children } = props;
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  // The control is described by the bubble, unless the bubble only repeats its name.
  const described = !labelsControl && isValidElement(children) ? cloneElement(children as ReactElement<{ 'aria-describedby'?: string }>, { 'aria-describedby': id }) : children;
  const className = ['ptk-tooltip', align !== 'center' ? `ptk-tooltip--${align}` : '', dismissed ? 'ptk-tooltip--dismissed' : ''].filter((c) => c !== '').join(' ');
  return (
    <span
      className={className}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setDismissed(true);
      }}
      onPointerEnter={() => setDismissed(false)}
      onPointerLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
    >
      {described}
      <span className="ptk-tooltip__bubble" role="tooltip" id={id} aria-label={text} data-tip={text} aria-hidden={labelsControl ? true : undefined} />
    </span>
  );
}
