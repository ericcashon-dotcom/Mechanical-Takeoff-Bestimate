/**
 * The sheet rail, left of the canvas: one item per sheet (docs/ui-notes.md, "Sheet rail").
 * This stage: the heading with the count, and the empty state. The items arrive with the
 * bare slice.
 */
import type { ReactNode } from 'react';

export function SheetRail(props: { sheetCount: number }): ReactNode {
  return (
    <nav className="ptk-rail" aria-label="Sheets" data-testid="sheet-rail">
      <h2 className="ptk-rail__heading">Sheets ({props.sheetCount})</h2>
      {props.sheetCount === 0 ? <p className="ptk-rail__empty">No sheets yet</p> : null}
    </nav>
  );
}
