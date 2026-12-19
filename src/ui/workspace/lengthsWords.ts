/**
 * What the Lengths panel shows (docs/ui-notes.md, "Lengths panel"; docs/ARCHITECTURE.md
 * section 11), worked out from the document alone. Plain functions, unit-tested without a
 * page.
 *
 * Geometry is the source of truth: nothing here is stored. Every length is the core's
 * (`runLengthFt`), every total is the core's (`sheetTotalFt`, `projectTotalFt`, summed
 * unrounded), and every number on screen is feet and inches (`formatFeetInches`, to the
 * nearest inch). A row is rounded on its own; the total is the exact sum rounded once, so
 * the rows need not add up to the total to the inch, and the panel says so.
 */
import { formatFeetInches, projectTotalFt, runLengthFt, sheetTotalFt } from '../../core/index';
import type { Id, ProjectDoc } from '../../core/index';
import type { LengthsScope } from '../../app/context';

export const ROUNDING_NOTE = 'Rows are rounded to the inch; the total is the exact sum.';
export const EMPTY_SHEET = 'Nothing drawn on this sheet yet.';
export const EMPTY_PROJECT = 'Nothing drawn in this project yet.';

export interface LengthRowView {
  readonly runId: Id;
  /** The run's stored number: "Run 3". It never changes and is never reused on its sheet. */
  readonly number: number;
  readonly sheetId: Id;
  readonly segmentCount: number;
  /** Unrounded feet. */
  readonly lengthFt: number;
  /** `42'-6"`. */
  readonly text: string;
}

export interface LengthGroupView {
  readonly sheetId: Id;
  readonly sheetName: string;
  readonly rows: readonly LengthRowView[];
  /** The sheet's total, unrounded feet (the core's `sheetTotalFt`). */
  readonly totalFt: number;
  readonly totalText: string;
}

export interface LengthsView {
  readonly scope: LengthsScope;
  /** One group per sheet with runs: the current sheet only for `sheet`, every sheet in sheet order for `project`. */
  readonly groups: readonly LengthGroupView[];
  /** The total of what is listed, unrounded feet: the sheet's or the project's, from the core. */
  readonly totalFt: number;
  readonly totalText: string;
  readonly runCount: number;
  /** What the panel says when nothing is listed, else null. */
  readonly empty: string | null;
}

/** "1 run", "14 runs". */
export function runCountText(count: number): string {
  return count === 1 ? '1 run' : `${String(count)} runs`;
}

/** "2 segments". */
export function segmentCountText(count: number): string {
  return count === 1 ? '1 segment' : `${String(count)} segments`;
}

function groupOf(doc: ProjectDoc, sheetId: Id): LengthGroupView | null {
  const sheet = doc.sheets[sheetId];
  if (sheet === undefined) return null;
  const rows: LengthRowView[] = [];
  for (const runId of doc.runOrder) {
    const run = doc.runs[runId];
    if (run?.sheetId !== sheetId) continue;
    const lengthFt = runLengthFt(doc, runId);
    rows.push({ runId, number: run.number, sheetId, segmentCount: run.vertices.length - 1, lengthFt, text: formatFeetInches(lengthFt) });
  }
  rows.sort((a, b) => a.number - b.number);
  const total = sheetTotalFt(doc, sheetId);
  // A sheet with runs and no scale cannot be made by the commands; it is reported, not guessed at.
  if (total.totalFt === null) throw new Error(`the sheet ${sheet.name} has runs but no scale`);
  return { sheetId, sheetName: sheet.name, rows, totalFt: total.totalFt, totalText: formatFeetInches(total.totalFt) };
}

/** The panel for one scope. Throws only for a document the commands cannot make. */
export function lengthsOf(doc: ProjectDoc, scope: LengthsScope, currentSheetId: Id | null): LengthsView {
  if (scope === 'sheet') {
    const group = currentSheetId !== null ? groupOf(doc, currentSheetId) : null;
    const rows = group?.rows.length ?? 0;
    const totalFt = group?.totalFt ?? 0;
    return { scope, groups: group !== null && rows > 0 ? [group] : [], totalFt, totalText: formatFeetInches(totalFt), runCount: rows, empty: rows === 0 ? EMPTY_SHEET : null };
  }
  const groups: LengthGroupView[] = [];
  for (const sheetId of doc.sheetOrder) {
    const group = groupOf(doc, sheetId);
    if (group !== null && group.rows.length > 0) groups.push(group);
  }
  const total = projectTotalFt(doc);
  if (total.uncalibratedSheetsWithRuns.length > 0) throw new Error('a sheet has runs but no scale');
  return { scope, groups, totalFt: total.totalFt, totalText: formatFeetInches(total.totalFt), runCount: total.runCount, empty: total.runCount === 0 ? EMPTY_PROJECT : null };
}
