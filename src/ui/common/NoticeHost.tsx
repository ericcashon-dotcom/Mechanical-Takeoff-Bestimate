/**
 * Notices: short messages at the bottom centre of the window (docs/ui-notes.md, Dialogs
 * and notices). An ordinary notice fades after about six seconds; one that carries an
 * error, or is marked to stay, stays until it is closed. The timer stops while the pointer
 * is on the notice or the keyboard is in it, so it cannot vanish while being read.
 */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { IconButton } from './Button';
import { CloseIcon, WarningIcon } from './icons';

/** How long an ordinary notice stays. */
export const NOTICE_STAY_MS = 6000;
/** The fade (the `--ptk-fade` token). */
const NOTICE_FADE_MS = 120;

export interface NoticeItem {
  readonly id: number;
  readonly kind: 'info' | 'error';
  readonly text: string;
  readonly sticky: boolean;
  /** A link in the notice, such as Undo. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

export interface NoticeHostProps {
  readonly notices: readonly NoticeItem[];
  readonly onDismiss: (id: number) => void;
}

function NoticeView(props: { notice: NoticeItem; onDismiss: (id: number) => void }): ReactNode {
  const { notice, onDismiss } = props;
  const [held, setHeld] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (notice.sticky || held) return undefined;
    const timer = window.setTimeout(() => setLeaving(true), NOTICE_STAY_MS);
    return () => window.clearTimeout(timer);
  }, [notice.sticky, held]);

  useEffect(() => {
    if (!leaving) return undefined;
    const timer = window.setTimeout(() => onDismiss(notice.id), NOTICE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving, notice.id, onDismiss]);

  const className = ['ptk-notice', notice.kind === 'error' ? 'ptk-notice--error' : '', leaving ? 'ptk-notice--leaving' : ''].filter((c) => c !== '').join(' ');
  return (
    <div
      className={className}
      // An error interrupts the screen reader; anything else waits its turn.
      role={notice.kind === 'error' ? 'alert' : 'status'}
      data-testid="notice"
      data-kind={notice.kind}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {notice.kind === 'error' ? (
        <span className="ptk-notice__icon">
          <WarningIcon />
        </span>
      ) : null}
      <span className="ptk-notice__text" data-testid="notice-text">
        {notice.text}
      </span>
      {notice.action !== undefined ? (
        <button type="button" className="ptk-notice__action" data-testid="notice-action" onClick={notice.action.run}>
          {notice.action.label}
        </button>
      ) : null}
      <IconButton label="Close" icon={<CloseIcon />} tooltipAlign="end" testId="notice-close" onClick={() => onDismiss(notice.id)} />
    </div>
  );
}

export function NoticeHost(props: NoticeHostProps): ReactNode {
  return (
    <div className="ptk-notices" data-testid="notice-host">
      {props.notices.map((notice) => (
        <NoticeView key={notice.id} notice={notice} onDismiss={props.onDismiss} />
      ))}
    </div>
  );
}
