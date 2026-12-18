/**
 * One project on Home: a large button. Thumbnail of the first sheet (a placeholder until
 * thumbnails exist), project name, job number, when it was last saved, and the sheet count.
 * A project that cannot be opened shows the one sentence that says why instead.
 */
import type { ReactNode } from 'react';
import { cannotOpenSentence, usePlatform } from '../../app/context';
import type { ProjectSummary } from '../../platform/types';
import { SheetIcon } from '../common/icons';
import { relativeTime } from '../common/relativeTime';

export function sheetCountText(count: number): string {
  if (count === 0) return 'No sheets yet';
  return count === 1 ? '1 sheet' : `${String(count)} sheets`;
}

export function ProjectCard(props: { project: ProjectSummary; onOpen: () => void }): ReactNode {
  const { project } = props;
  const platform = usePlatform();
  const opens = project.status === 'opens';
  const name = project.name ?? project.folderName;
  const saved = project.savedAt !== undefined ? relativeTime(project.savedAt, new Date()) : null;
  return (
    <button
      type="button"
      className={opens ? 'ptk-card' : 'ptk-card ptk-card--cannot-open'}
      data-testid="project-card"
      data-project-name={name}
      data-status={project.status}
      onClick={props.onOpen}
    >
      <span className="ptk-card__thumb">
        <SheetIcon large />
      </span>
      <span className="ptk-card__text">
        <span className="ptk-card__name">{name}</span>
        {opens ? (
          <>
            <span className="ptk-card__line">{project.jobNumber !== undefined && project.jobNumber !== '' ? `Job ${project.jobNumber}` : '\u00a0'}</span>
            <span className="ptk-card__line ptk-card__line--muted">
              {saved !== null ? `Saved ${saved}` : '\u00a0'}
              {' · '}
              {sheetCountText(project.sheetCount ?? 0)}
            </span>
          </>
        ) : (
          <span className="ptk-card__line ptk-card__line--problem">{cannotOpenSentence(project, platform.appVersion)}</span>
        )}
      </span>
    </button>
  );
}
