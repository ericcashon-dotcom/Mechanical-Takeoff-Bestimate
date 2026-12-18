/**
 * The workspace: the screen of one open project (docs/ui-notes.md, "Workspace"). This
 * stage builds its frame only. Each region is a component in its own file, so the engineers
 * of the bare slice can fill them side by side:
 *
 *   TopBar      src/ui/workspace/TopBar.tsx
 *   SheetRail   src/ui/rail/SheetRail.tsx
 *   CanvasHost  src/ui/workspace/CanvasHost.tsx
 *   StatusBar   src/ui/workspace/StatusBar.tsx
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useSession } from '../../app/context';
import type { ProjectFile } from '../../core/index';
import { SheetRail } from '../rail/SheetRail';
import { CanvasHost } from './CanvasHost';
import { StatusBar } from './StatusBar';
import { TopBar } from './TopBar';

export function Workspace(props: { file: ProjectFile }): ReactNode {
  const session = useSession();
  const { doc } = props.file;

  useEffect(() => {
    document.title = `${doc.info.name} - Pipe Takeoff`;
    return () => {
      document.title = 'Pipe Takeoff';
    };
  }, [doc.info.name]);

  return (
    <div className="ptk-workspace" data-testid="workspace">
      <TopBar projectName={doc.info.name} onBack={() => void session.backToProjects()} />
      <div className="ptk-workspace__middle">
        <SheetRail sheetCount={doc.sheetOrder.length} />
        <CanvasHost />
      </div>
      <StatusBar />
    </div>
  );
}
