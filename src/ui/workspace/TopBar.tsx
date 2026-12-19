/**
 * The top bar of the workspace (docs/ui-notes.md, "Top bar"), as the bare slice has it: the
 * way back to Projects, the project's name, the save state, the tools, undo and redo, and the scale chip
 * of the current sheet at the right. The name is only shown; renaming it in place is later
 * in Phase 1.
 */
import type { ReactNode } from 'react';
import type { SaveState, ToolId } from '../../app/context';
import type { HistoryStep } from '../../app/context';
import { Button } from '../common/Button';
import { ArrowLeftIcon } from '../common/icons';
import { HistoryButtons } from './HistoryButtons';
import { SaveStatus } from './SaveStatus';
import { ScaleChip } from './ScaleChip';
import { ToolBar } from './ToolBar';

export interface TopBarProps {
  readonly projectName: string;
  readonly save: SaveState;
  readonly onBack: () => void;
  readonly tool: ToolId;
  /** The current sheet, or null when the project has none. */
  readonly sheet: { readonly calibrated: boolean } | null;
  /** Goes up by one each time the scale chip should flash. */
  readonly scaleFlash: number;
  readonly onSelectTool: (tool: ToolId) => void;
  readonly undo: HistoryStep | null;
  readonly redo: HistoryStep | null;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}

export function TopBar(props: TopBarProps): ReactNode {
  return (
    <header className="ptk-topbar" aria-label="Project" data-testid="top-bar">
      <Button variant="quiet" testId="back-to-projects" onClick={props.onBack}>
        <ArrowLeftIcon />
        Projects
      </Button>
      <span className="ptk-topbar__divider" aria-hidden="true" />
      <h1 className="ptk-topbar__name" data-testid="project-name">
        {props.projectName}
      </h1>
      <span className="ptk-topbar__divider" aria-hidden="true" />
      <SaveStatus state={props.save} />
      <span className="ptk-topbar__divider" aria-hidden="true" />
      <ToolBar tool={props.tool} hasSheet={props.sheet !== null} calibrated={props.sheet?.calibrated ?? false} onSelect={props.onSelectTool} />
      <span className="ptk-topbar__divider" aria-hidden="true" />
      <HistoryButtons undo={props.undo} redo={props.redo} onUndo={props.onUndo} onRedo={props.onRedo} />
      <span className="ptk-topbar__space" />
      {props.sheet !== null ? <ScaleChip calibrated={props.sheet.calibrated} flash={props.scaleFlash} onCalibrate={() => props.onSelectTool('calibrate')} /> : null}
    </header>
  );
}
