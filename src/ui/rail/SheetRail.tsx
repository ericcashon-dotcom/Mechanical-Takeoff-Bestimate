/**
 * The sheet rail, left of the canvas (docs/ui-notes.md, "Sheet rail"), in its plainest
 * form: the heading with the count and "+ Add" (whenever a project is open), the progress
 * line while drawings are being added, and one item per sheet in sheet order. A click on an
 * item switches to that sheet.
 */
import type { ReactNode } from 'react';
import type { ImportProgress } from '../../app/context';
import type { Id, ProjectDoc } from '../../core/index';
import { releaseFocusAfterPointerClick } from '../common/focus';
import { PlusIcon } from '../common/icons';
import { Tooltip } from '../common/Tooltip';
import { SheetItem } from './SheetItem';

/** "Adding Bid Set.pdf: page 23 of 60" (docs/ARCHITECTURE.md 8.9, Progress). */
export function importProgressText(progress: ImportProgress): string {
  if (progress.pageCount === null || progress.page < 1) return `Adding ${progress.fileName}…`;
  return `Adding ${progress.fileName}: page ${progress.page} of ${progress.pageCount}`;
}

export interface SheetRailProps {
  readonly doc: ProjectDoc;
  readonly currentSheetId: Id | null;
  readonly thumbnails: Readonly<Record<Id, string>>;
  readonly importing: ImportProgress | null;
  readonly onSelect: (sheetId: Id) => void;
  /** "+ Add": the file picker (several files at once), then the import. */
  readonly onAdd: () => void;
}

export function SheetRail(props: SheetRailProps): ReactNode {
  const { doc } = props;
  const count = doc.sheetOrder.length;
  const runsOn = new Map<Id, number>();
  for (const run of Object.values(doc.runs)) runsOn.set(run.sheetId, (runsOn.get(run.sheetId) ?? 0) + 1);
  return (
    <nav className="ptk-rail" aria-label="Sheets" data-testid="sheet-rail">
      <div className="ptk-rail__head">
        <h2 className="ptk-rail__heading">Sheets ({count})</h2>
        <Tooltip text="Add drawing files to this project (several at once)" align="start">
          <button
            type="button"
            className="ptk-button ptk-button--quiet ptk-rail__add"
            data-testid="add-sheets"
            disabled={props.importing !== null}
            onClick={(event) => {
              releaseFocusAfterPointerClick(event);
              props.onAdd();
            }}
          >
            <PlusIcon />
            Add
          </button>
        </Tooltip>
      </div>
      {props.importing !== null ? (
        <p className="ptk-rail__progress" role="status" data-testid="import-progress">
          {importProgressText(props.importing)}
        </p>
      ) : null}
      {count === 0 && props.importing === null ? <p className="ptk-rail__empty">No sheets yet</p> : null}
      {count > 0 ? (
        <ul className="ptk-rail__list">
          {doc.sheetOrder.map((sheetId) => {
            const sheet = doc.sheets[sheetId];
            if (sheet === undefined) return null;
            return (
              <li key={sheetId} className="ptk-rail__cell">
                <SheetItem
                  id={sheetId}
                  name={sheet.name}
                  calibrated={sheet.calibration !== null}
                  current={sheetId === props.currentSheetId}
                  thumbnail={props.thumbnails[sheetId] ?? null}
                  runCount={runsOn.get(sheetId) ?? 0}
                  onSelect={() => props.onSelect(sheetId)}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </nav>
  );
}
