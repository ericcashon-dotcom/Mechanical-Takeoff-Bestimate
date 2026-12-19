/**
 * The workspace: the screen of one open project (docs/ui-notes.md, "Workspace"). Each
 * region is a component in its own file:
 *
 *   TopBar           src/ui/workspace/TopBar.tsx       (ToolBar, ScaleChip, SaveStatus)
 *   SheetRail        src/ui/rail/SheetRail.tsx         (SheetItem)
 *   CanvasHost       src/ui/workspace/CanvasHost.tsx   (the element the canvas is mounted in)
 *   LengthsPanel     src/ui/workspace/LengthsPanel.tsx
 *   StatusBar        src/ui/workspace/StatusBar.tsx
 *   CalibrateDialog  src/ui/workspace/CalibrateDialog.tsx
 *
 * Everything it shows comes from the workspace session (src/app/workspace.ts) in one
 * piece, and everything the user does goes back to it; no region calls the platform or the
 * document store.
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useSession, useWorkspaceState } from '../../app/context';
import type { WorkspaceSession } from '../../app/context';
import { SheetRail } from '../rail/SheetRail';
import { CalibrateDialog } from './CalibrateDialog';
import { CanvasHost } from './CanvasHost';
import { registerWorkspaceKeys } from './keys';
import { LengthsPanel } from './LengthsPanel';
import { StatusBar } from './StatusBar';
import { TopBar } from './TopBar';

export function Workspace(props: { workspace: WorkspaceSession }): ReactNode {
  const { workspace } = props;
  const session = useSession();
  const state = useWorkspaceState(workspace);
  const { doc, currentSheetId, calibrating } = state;
  const sheet = currentSheetId !== null ? doc.sheets[currentSheetId] : undefined;

  useEffect(() => {
    document.title = `${doc.info.name} - Pipe Takeoff`;
    return () => {
      document.title = 'Pipe Takeoff';
    };
  }, [doc.info.name]);

  useEffect(() => registerWorkspaceKeys(workspace), [workspace]);

  return (
    <div className="ptk-workspace" data-testid="workspace" data-current-sheet={currentSheetId ?? ''} data-tool={state.tool}>
      <TopBar
        projectName={doc.info.name}
        save={state.save}
        onBack={() => void session.backToProjects()}
        tool={state.tool}
        sheet={sheet !== undefined ? { calibrated: sheet.calibration !== null } : null}
        scaleFlash={state.scaleFlash}
        onSelectTool={workspace.selectTool}
        undo={state.undo}
        redo={state.redo}
        onUndo={workspace.undo}
        onRedo={workspace.redo}
      />
      <div className="ptk-workspace__middle">
        <SheetRail doc={doc} currentSheetId={currentSheetId} thumbnails={state.thumbnails} importing={state.importing} onSelect={workspace.selectSheet} onAdd={() => void session.addFiles()} />
        <CanvasHost
          sheetCount={doc.sheetOrder.length}
          adding={state.importing !== null}
          onAddFiles={() => void session.addFiles()}
          onStage={workspace.setCanvasHost}
          onPress={workspace.sheetPressed}
        />
        {doc.sheetOrder.length > 0 ? (
          <LengthsPanel
            doc={doc}
            currentSheetId={currentSheetId}
            scope={state.lengthsScope}
            highlight={state.highlight}
            selection={state.selection}
            onScope={workspace.setLengthsScope}
            onRow={workspace.highlightRun}
            onHover={workspace.hoverRun}
          />
        ) : null}
      </div>
      <StatusBar hint={state.hint} zoom={state.zoom} picture={state.picture} importing={state.importing} measurement={state.measurement} />
      {calibrating !== null ? (
        <CalibrateDialog
          a={calibrating.a}
          aZoom={calibrating.aZoom}
          b={calibrating.b}
          bZoom={calibrating.bZoom}
          doc={doc}
          sheetId={calibrating.sheetId}
          onSetScale={workspace.applyCalibration}
          onCancel={workspace.cancelCalibration}
        />
      ) : null}
    </div>
  );
}
