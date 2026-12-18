/**
 * The Calibrate distance dialog (docs/ui-notes.md, "Dialogs and notices"; docs/ARCHITECTURE.md
 * sections 5 and 10), as the bare slice has it. A plain component: it gets the two clicked
 * points and the zoom at each click, and hands back what was typed and what it means
 * through `onSetScale`. It changes nothing itself.
 *
 *  - one field, "Real distance between the two points";
 *  - under it, in larger type than the field, the live reading in feet and inches
 *    (`= 40'-6"`; a typed decimal is decimal feet and is read back the same way), or the
 *    reason the text cannot be read;
 *  - when the sheet already has runs, what they total now and what they would total;
 *  - the amber note when the two clicks were made zoomed out, or close together. A note
 *    never blocks;
 *  - Set scale (the default button, Enter) and Cancel (Esc).
 *
 * The words and numbers are in calibrateWords.ts; every number comes from the core.
 */
import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Id, Point, ProjectDoc } from '../../core/index';
import { Button } from '../common/Button';
import { Dialog } from '../common/Dialog';
import { TextField } from '../common/TextField';
import { DISTANCE_UNUSABLE, impactWords, precisionNote, readDistance } from './calibrateWords';
import type { DistanceReading, ImpactWords } from './calibrateWords';

export interface CalibrateDialogProps {
  /** The first clicked point, in sheet pixels, and the view zoom (CSS pixels per sheet pixel) at that click. */
  readonly a: Point;
  readonly aZoom: number;
  /** The second clicked point and the zoom at that click. */
  readonly b: Point;
  readonly bZoom: number;
  /** The document and the sheet being calibrated, for the totals of a sheet that already has runs. */
  readonly doc: ProjectDoc;
  readonly sheetId: Id;
  /** Set scale: the parsed distance in feet, unrounded, and exactly what was typed. */
  readonly onSetScale: (entry: { distanceFt: number; enteredText: string }) => void;
  /** Cancel or Esc. */
  readonly onCancel: () => void;
}

/** The longest text the field takes. */
const MAX_DISTANCE_CHARS = 60;

export function CalibrateDialog(props: CalibrateDialogProps): ReactNode {
  const { a, b, aZoom, bZoom, doc, sheetId } = props;
  const [text, setText] = useState('');
  /** True once Set scale was tried with a text that cannot be used: the reason turns red. */
  const [tried, setTried] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const clicks = useMemo(() => ({ a, b, aZoom, bZoom }), [a, b, aZoom, bZoom]);
  const note = useMemo(() => precisionNote(clicks), [clicks]);

  let reading: DistanceReading = readDistance(text);
  let impact: ImpactWords | null = null;
  try {
    impact = impactWords(doc, sheetId, clicks, reading.kind === 'ok' ? reading.feet : null);
  } catch {
    // The core refused this distance for these points; nothing is shown that was not worked out.
    if (reading.kind === 'ok') reading = { kind: 'refused', message: DISTANCE_UNUSABLE };
  }
  if (note.kind === 'unusable') reading = { kind: 'refused', message: note.text };

  const submit = (): void => {
    if (reading.kind !== 'ok') {
      setTried(true);
      input.current?.focus();
      return;
    }
    props.onSetScale({ distanceFt: reading.feet, enteredText: text });
  };

  const echoState = reading.kind === 'ok' ? 'ok' : reading.kind === 'refused' || tried ? 'refused' : 'empty';
  return (
    <Dialog
      title="Calibrate distance"
      testId="cal-dialog"
      onSubmit={submit}
      onCancel={props.onCancel}
      buttons={
        <>
          <Button onClick={props.onCancel} testId="cal-cancel">
            Cancel
          </Button>
          <Button type="submit" variant="primary" testId="cal-apply">
            Set scale
          </Button>
        </>
      }
    >
      <TextField
        ref={input}
        label="Real distance between the two points"
        value={text}
        onChange={(value) => {
          setText(value);
          if (tried) setTried(false);
        }}
        placeholder={`e.g. 40' 6"  or  40-6`}
        maxLength={MAX_DISTANCE_CHARS}
        autoFocus
        testId="cal-distance-input"
      />
      <p
        className={`ptk-cal__echo ptk-cal__echo--${echoState}`}
        role="status"
        data-testid="cal-parse-echo"
        data-state={echoState}
        data-feet={reading.kind === 'ok' ? reading.feet : undefined}
      >
        {reading.kind === 'ok' ? reading.echo : reading.message}
      </p>
      {impact !== null ? (
        <p className="ptk-cal__impact" data-testid="cal-impact" data-run-count={impact.runCount} data-before-ft={impact.beforeFt} data-after-ft={impact.afterFt ?? undefined} data-change-pct={impact.changePct ?? undefined}>
          {impact.text}
        </p>
      ) : null}
      {note.kind === 'zoomed-out' ? (
        <p className="ptk-cal__note" data-testid="cal-zoom-warning" data-estimated-error-pct={note.estimatedErrorPct}>
          {note.text}
        </p>
      ) : null}
      {note.kind === 'short-baseline' ? (
        <p className="ptk-cal__note" data-testid="cal-short-baseline">
          {note.text}
        </p>
      ) : null}
    </Dialog>
  );
}
