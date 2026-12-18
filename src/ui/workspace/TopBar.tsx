/**
 * The top bar of the workspace. This stage: the way back to Projects and the project's
 * name. The save state, the tools and the scale chip arrive with the bare slice
 * (docs/ui-notes.md, "Top bar").
 */
import type { ReactNode } from 'react';
import { Button } from '../common/Button';
import { ArrowLeftIcon } from '../common/icons';

export function TopBar(props: { projectName: string; onBack: () => void }): ReactNode {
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
    </header>
  );
}
