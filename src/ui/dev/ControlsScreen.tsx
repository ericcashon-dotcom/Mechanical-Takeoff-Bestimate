/**
 * The test screen of the shared controls: it mounts every control of src/ui/common once, so
 * the end-to-end tests can drive each with the real mouse and keyboard on both backends.
 * It is reachable only through the test hook (`window.__ptk.showControls()`), which exists
 * only under the test switch; nothing in the program links to it.
 */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { usePlatform, useSession } from '../../app/context';
import { Button, IconButton } from '../common/Button';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { ContextMenu } from '../common/ContextMenu';
import type { MenuItem } from '../common/ContextMenu';
import { Dialog } from '../common/Dialog';
import { MoreIcon } from '../common/icons';
import { registerShortcut } from '../common/shortcuts';
import { TextField } from '../common/TextField';
import { Tooltip } from '../common/Tooltip';

const MENU_ITEMS: readonly MenuItem[] = [
  { id: 'open', label: 'Open', testId: 'controls-menu-open' },
  { id: 'unavailable', label: 'Not available', disabled: true, testId: 'controls-menu-disabled' },
  { id: 'delete', label: 'Delete…', danger: true, testId: 'controls-menu-delete' },
];

function Broken(): ReactNode {
  throw new Error('The controls screen was asked to fail while drawing');
}

export function ControlsScreen(): ReactNode {
  const session = useSession();
  const platform = usePlatform();
  const [text, setText] = useState('');
  const [dialog, setDialog] = useState<'none' | 'plain' | 'confirm'>('none');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [last, setLast] = useState('nothing yet');
  const [clicks, setClicks] = useState(0);
  const [shortcutCount, setShortcutCount] = useState(0);
  const [broken, setBroken] = useState(false);

  // The letter D as a shortcut, through the program's own gate.
  useEffect(() => registerShortcut({ key: 'd' }, () => setShortcutCount((n) => n + 1)), []);

  if (broken) return <Broken />;

  return (
    <div className="ptk-controls" data-testid="controls-screen">
      <h1 className="ptk-dialog__title">Shared controls</h1>
      <p data-testid="controls-last">Last: {last}</p>
      <p>
        Clicks: <span data-testid="controls-clicks">{clicks}</span> · Shortcut D fired: <span data-testid="controls-shortcut-count">{shortcutCount}</span>
      </p>

      <div className="ptk-controls__row">
        <Button testId="controls-button" onClick={() => setClicks((n) => n + 1)}>
          Button
        </Button>
        <Button variant="primary" testId="controls-button-primary" onClick={() => setClicks((n) => n + 1)}>
          Primary
        </Button>
        <Button variant="danger" testId="controls-button-danger" onClick={() => setClicks((n) => n + 1)}>
          Danger
        </Button>
        <Button disabled testId="controls-button-disabled" onClick={() => setClicks((n) => n + 1)}>
          Disabled
        </Button>
        <IconButton label="More" shortcut="M" icon={<MoreIcon />} tooltipAlign="start" testId="controls-icon-button" onClick={() => setClicks((n) => n + 1)} />
        <Tooltip text="A tooltip on plain text">
          <span tabIndex={0} data-testid="controls-tooltip-target">
            Hover or focus me
          </span>
        </Tooltip>
      </div>

      <div className="ptk-controls__field">
        <TextField label="Text field" value={text} onChange={setText} hint="Typing here must not fire shortcuts" testId="controls-text" />
      </div>

      <div className="ptk-controls__row">
        <Button testId="controls-open-dialog" onClick={() => setDialog('plain')}>
          Open dialog
        </Button>
        <Button testId="controls-open-confirm" onClick={() => setDialog('confirm')}>
          Open confirm
        </Button>
        <Button testId="controls-notice" onClick={() => session.notify('A notice that fades')}>
          Show notice
        </Button>
        <Button testId="controls-notice-error" onClick={() => session.notify('A notice that carries an error', { kind: 'error' })}>
          Show error notice
        </Button>
        <Button testId="controls-error" onClick={() => session.reportError(new Error('A test error from the controls screen'), 'the controls screen')}>
          Show error dialog
        </Button>
        <Button testId="controls-not-implemented" onClick={() => void platform.library.location().catch((err: unknown) => session.reportError(err, 'the controls screen'))}>
          Call a later member
        </Button>
        <Button testId="controls-break" onClick={() => setBroken(true)}>
          Fail while drawing
        </Button>
      </div>

      <div
        className="ptk-controls__area"
        data-testid="controls-menu-area"
        // Like a project card: it takes the keyboard, so the menu can give it back.
        tabIndex={0}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        Right-click here for a menu
      </div>

      {dialog === 'plain' ? (
        <Dialog
          title="A dialog"
          testId="controls-dialog"
          onSubmit={() => {
            setLast('dialog submitted');
            setDialog('none');
          }}
          onCancel={() => {
            setLast('dialog cancelled');
            setDialog('none');
          }}
          buttons={
            <>
              <Button testId="controls-dialog-cancel" onClick={() => (setLast('dialog cancelled'), setDialog('none'))}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" testId="controls-dialog-ok">
                OK
              </Button>
            </>
          }
        >
          <TextField label="First box" value={text} onChange={setText} autoFocus testId="controls-dialog-text" />
          <p tabIndex={0} data-testid="controls-dialog-paragraph">
            A paragraph that can take the keyboard.
          </p>
        </Dialog>
      ) : null}

      {dialog === 'confirm' ? (
        <ConfirmDialog
          title="Delete P-102?"
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            setLast('confirmed');
            setDialog('none');
          }}
          onCancel={() => {
            setLast('confirm cancelled');
            setDialog('none');
          }}
        >
          <p>6 runs drawn on it will be deleted too. Ctrl+Z brings them back.</p>
        </ConfirmDialog>
      ) : null}

      {menu !== null ? (
        <ContextMenu x={menu.x} y={menu.y} items={MENU_ITEMS} label="Test menu" testId="controls-menu" onChoose={(id) => setLast(`menu: ${id}`)} onClose={() => setMenu(null)} />
      ) : null}
    </div>
  );
}
