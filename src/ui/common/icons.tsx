/**
 * The program's icons: inline SVG, 16 px, drawn with the text colour. No icon font and no
 * icon library. Every icon is decorative (`aria-hidden`); the control that shows it carries
 * the words.
 */
import type { ReactNode } from 'react';

function Icon(props: { children: ReactNode; large?: boolean }): ReactNode {
  return (
    <svg className={props.large ? 'ptk-icon ptk-icon--large' : 'ptk-icon'} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {props.children}
    </svg>
  );
}

export function PlusIcon(): ReactNode {
  return (
    <Icon>
      <path d="M8 3v10M3 8h10" />
    </Icon>
  );
}

export function ArrowLeftIcon(): ReactNode {
  return (
    <Icon>
      <path d="M13 8H3M7 4 3 8l4 4" />
    </Icon>
  );
}

export function CloseIcon(): ReactNode {
  return (
    <Icon>
      <path d="m4 4 8 8M12 4l-8 8" />
    </Icon>
  );
}

export function WarningIcon(): ReactNode {
  return (
    <Icon>
      <path d="M8 2 1.5 13.5h13L8 2ZM8 6.5v3.5M8 12v.2" />
    </Icon>
  );
}

export function CopyIcon(): ReactNode {
  return (
    <Icon>
      <path d="M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3" />
    </Icon>
  );
}

export function MoreIcon(): ReactNode {
  return (
    <Icon>
      <path d="M3.5 8h.1M8 8h.1M12.5 8h.1" />
    </Icon>
  );
}

/** A sheet of paper with a corner folded: the placeholder where a drawing's thumbnail will be. */
export function SheetIcon(props: { large?: boolean }): ReactNode {
  return (
    <Icon large={props.large}>
      <path d="M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3M5.5 8h5M5.5 10.5h5" />
    </Icon>
  );
}

/** A tick: the sheet has a scale. */
export function TickIcon(): ReactNode {
  return (
    <Icon>
      <path d="m3 8.5 3.2 3.2L13 4.8" />
    </Icon>
  );
}

/** A dimension line with its two end marks: the Calibrate tool. */
export function CalibrateIcon(): ReactNode {
  return (
    <Icon>
      <path d="M2.5 4.5v7M13.5 4.5v7M2.5 8h11M5 6 2.5 8 5 10M11 6l2.5 2-2.5 2" />
    </Icon>
  );
}

/** A line with a corner: the Draw tool. */
export function DrawIcon(): ReactNode {
  return (
    <Icon>
      <path d="M2.5 12.5h6v-8h5M2.5 12.6v-.2M8.5 12.6v-.2M8.5 4.6v-.2M13.5 4.6v-.2" />
    </Icon>
  );
}

export function SelectIcon(): ReactNode {
  return (
    <Icon>
      <path d="M4 2.5v10l2.8-2.6 1.9 4 1.6-.8-1.9-3.9 3.6-.2z" />
    </Icon>
  );
}

export function MeasureIcon(): ReactNode {
  return (
    <Icon>
      <path d="M2 11 11 2l3 3-9 9zM5 8l1.5 1.5M7 6l1 1M9 4l1.5 1.5" />
    </Icon>
  );
}

export function UndoIcon(): ReactNode {
  return (
    <Icon>
      <path d="M5 3 2 6l3 3M2 6h7.5a3.5 3.5 0 0 1 0 7H6" />
    </Icon>
  );
}

export function RedoIcon(): ReactNode {
  return (
    <Icon>
      <path d="m11 3 3 3-3 3M14 6H6.5a3.5 3.5 0 0 0 0 7H10" />
    </Icon>
  );
}
