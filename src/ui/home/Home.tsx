/**
 * The Home screen (docs/ui-notes.md, "Home screen"), as the bare slice has it: the list of
 * projects, New project, and click to open. The list is in the order the platform gives it:
 * last saved first.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { useSession, useSessionState } from '../../app/context';
import { Button } from '../common/Button';
import { PlusIcon } from '../common/icons';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectCard } from './ProjectCard';

export function Home(): ReactNode {
  const session = useSession();
  const { projects } = useSessionState();
  const [creating, setCreating] = useState(false);

  let content: ReactNode;
  if (projects.state === 'loading') {
    content = (
      <p className="ptk-home__message" data-testid="home-loading">
        Looking for your projects…
      </p>
    );
  } else if (projects.state === 'failed') {
    content = (
      <div className="ptk-home__empty" role="alert" data-testid="home-list-failed">
        <p className="ptk-home__empty-text">Your projects could not be listed: {projects.message}</p>
        <Button testId="home-retry" onClick={() => void session.refreshProjects()}>
          Retry
        </Button>
      </div>
    );
  } else if (projects.projects.length === 0) {
    content = (
      <div className="ptk-home__empty" data-testid="home-empty">
        <p className="ptk-home__empty-text">Create a project, then add your drawing PDFs</p>
        <Button variant="primary" large testId="home-empty-new-project" onClick={() => setCreating(true)}>
          <PlusIcon />
          New project
        </Button>
      </div>
    );
  } else {
    content = (
      <ul className="ptk-home__grid" aria-label="Projects" data-testid="home-projects">
        {projects.projects.map((project) => (
          <li key={project.handle} className="ptk-home__cell">
            <ProjectCard project={project} onOpen={() => void session.openProject(project.handle)} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="ptk-home" data-testid="home-screen">
      <header className="ptk-home__header">
        <h1 className="ptk-home__title">Pipe Takeoff</h1>
        <Button variant="primary" testId="home-new-project" onClick={() => setCreating(true)}>
          <PlusIcon />
          New project
        </Button>
      </header>
      <main className="ptk-home__main">{content}</main>
      {creating ? (
        <NewProjectDialog
          onCancel={() => setCreating(false)}
          onCreate={async (info) => {
            const opened = await session.createProject(info);
            // When the project could not be made, the dialog goes and the error dialog says why.
            setCreating(false);
            return opened;
          }}
        />
      ) : null}
    </div>
  );
}
