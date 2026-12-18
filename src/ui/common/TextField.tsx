/**
 * A labelled one-line text box. The label is a real <label>; an error is announced and tied
 * to the box. While the cursor is in it, no keyboard shortcut fires (shortcuts.ts).
 */
import { useId } from 'react';
import type { ReactNode, Ref } from 'react';

export interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Shown as "(optional)" after the label. */
  readonly optional?: boolean;
  readonly placeholder?: string;
  readonly maxLength?: number;
  /** A problem with what was typed; shown under the box in red. */
  readonly error?: string | null;
  readonly hint?: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly ref?: Ref<HTMLInputElement>;
}

export function TextField(props: TextFieldProps): ReactNode {
  const id = useId();
  const error = props.error ?? null;
  const describedBy = error !== null ? `${id}-error` : props.hint !== undefined ? `${id}-hint` : undefined;
  return (
    <div className={error !== null ? 'ptk-field ptk-field--invalid' : 'ptk-field'}>
      <label className="ptk-field__label" htmlFor={id}>
        {props.label}
        {props.optional ? <span className="ptk-field__optional"> (optional)</span> : null}
      </label>
      <input
        ref={props.ref}
        id={id}
        className="ptk-field__input"
        type="text"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        maxLength={props.maxLength}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        data-autofocus={props.autoFocus ? '' : undefined}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error !== null ? true : undefined}
        aria-describedby={describedBy}
        data-testid={props.testId}
      />
      {error !== null ? (
        <span className="ptk-field__error" id={`${id}-error`} role="alert">
          {error}
        </span>
      ) : props.hint !== undefined ? (
        <span className="ptk-field__hint" id={`${id}-hint`}>
          {props.hint}
        </span>
      ) : null}
    </div>
  );
}
