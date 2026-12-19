/**
 * The Lengths panel, right of the canvas (docs/ui-notes.md, "Lengths panel";
 * docs/ARCHITECTURE.md section 11). This sheet | Whole project; one row per run ("Run 3",
 * its segments, its length), the total and the run count, and the note on rounding. Every
 * number comes from the core through ./lengthsWords.ts; nothing is stored.
 *
 * A click on a row highlights its run on the drawing, whatever tool is active, until another
 * row is clicked, the same row again, or the sheet changes; in Whole project a row of
 * another sheet brings that sheet on screen first. Hovering a row highlights its run while
 * the pointer is on it. Neither changes the selection or the tool.
 */
import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { LengthsScope } from '../../app/context';
import type { Id, ProjectDoc } from '../../core/index';
import { releaseFocusAfterPointerClick } from '../common/focus';
import { ROUNDING_NOTE, lengthsOf, runCountText, segmentCountText } from './lengthsWords';
import type { LengthsView } from './lengthsWords';

export interface LengthsPanelProps {
  readonly doc: ProjectDoc;
  readonly currentSheetId: Id | null;
  readonly scope: LengthsScope;
  readonly highlight: Id | null;
  readonly selection: readonly Id[];
  readonly onScope: (scope: LengthsScope) => void;
  readonly onRow: (runId: Id) => void;
  readonly onHover: (runId: Id | null) => void;
}

export function LengthsPanel(props: LengthsPanelProps): ReactNode {
  const { doc, currentSheetId, scope } = props;
  const view = useMemo((): LengthsView | Error => {
    try {
      return lengthsOf(doc, scope, currentSheetId);
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
  }, [doc, scope, currentSheetId]);

  const scopeButton = (which: LengthsScope, label: string): ReactNode => (
    <button
      type="button"
      className={`ptk-lengths__scope${scope === which ? ' ptk-lengths__scope--active' : ''}`}
      aria-pressed={scope === which}
      data-testid={which === 'sheet' ? 'lengths-scope-sheet' : 'lengths-scope-project'}
      onClick={(event) => {
        releaseFocusAfterPointerClick(event);
        props.onScope(which);
      }}
    >
      {label}
    </button>
  );

  return (
    <aside className="ptk-lengths" aria-label="Lengths" data-testid="lengths-panel" data-scope={scope}>
      <h2 className="ptk-lengths__heading">Lengths</h2>
      <div className="ptk-lengths__scopes" role="group" aria-label="What to list">
        {scopeButton('sheet', 'This sheet')}
        {scopeButton('project', 'Whole project')}
      </div>
      {view instanceof Error ? (
        <p className="ptk-lengths__problem" role="alert" data-testid="lengths-problem">
          The lengths could not be worked out: {view.message}
        </p>
      ) : (
        <>
          <div className="ptk-lengths__list">
            {view.empty !== null ? (
              <p className="ptk-lengths__empty" data-testid="lengths-empty">
                {view.empty}
              </p>
            ) : null}
            {view.groups.map((group) => (
              <section key={group.sheetId} className="ptk-lengths__group" data-testid="lengths-group" data-sheet-id={group.sheetId}>
                {scope === 'project' ? (
                  <h3 className="ptk-lengths__group-head" data-testid="lengths-subtotal" data-sheet-id={group.sheetId} data-total-ft={group.totalFt}>
                    <span className="ptk-lengths__sheet">{group.sheetName}</span>
                    <span className="ptk-lengths__count">{runCountText(group.rows.length)}</span>
                    <span className="ptk-lengths__length">{group.totalText}</span>
                  </h3>
                ) : null}
                <ul className="ptk-lengths__rows">
                  {group.rows.map((row) => (
                    <li key={row.runId}>
                      <button
                        type="button"
                        className={['ptk-lengths__row', props.highlight === row.runId ? 'ptk-lengths__row--highlighted' : '', props.selection.includes(row.runId) ? 'ptk-lengths__row--selected' : ''].filter((c) => c !== '').join(' ')}
                        aria-pressed={props.highlight === row.runId}
                        data-testid="lengths-row"
                        data-run-id={row.runId}
                        data-run-number={row.number}
                        data-sheet-id={row.sheetId}
                        data-length-ft={row.lengthFt}
                        data-selected={props.selection.includes(row.runId) ? 'true' : 'false'}
                        onClick={(event) => {
                          releaseFocusAfterPointerClick(event);
                          props.onRow(row.runId);
                        }}
                        onPointerEnter={() => props.onHover(row.runId)}
                        onPointerLeave={() => props.onHover(null)}
                      >
                        <span className="ptk-lengths__name">Run {row.number}</span>
                        <span className="ptk-lengths__count">{segmentCountText(row.segmentCount)}</span>
                        <span className="ptk-lengths__length" data-testid="lengths-row-length">
                          {row.text}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {view.empty === null ? (
            <footer className="ptk-lengths__footer">
              <p className="ptk-lengths__total" data-testid="lengths-total" data-total-ft={view.totalFt} data-run-count={view.runCount}>
                <span>{scope === 'sheet' ? 'Sheet total' : 'Project total'}</span>
                <span className="ptk-lengths__length">{view.totalText}</span>
              </p>
              <p className="ptk-lengths__runs">{runCountText(view.runCount)}</p>
              <p className="ptk-lengths__note">{ROUNDING_NOTE}</p>
            </footer>
          ) : null}
        </>
      )}
    </aside>
  );
}
