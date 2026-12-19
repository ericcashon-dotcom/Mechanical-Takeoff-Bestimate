/**
 * Where the drawing is shown (docs/ARCHITECTURE.md section 9). This component draws
 * nothing itself: while the project has a sheet it holds one empty element, the stage, that
 * the canvas engine is mounted into, and it hands that element to the workspace session
 * (`onStage`). React never puts anything inside the stage. The stage is kept on whole
 * device pixels at any display scale (./pixelSnap.ts).
 *
 * A project without sheets shows the way to add its drawings instead, so the region is
 * never an empty box (docs/ui-notes.md, "New project dialog"; bare slice: "Add files…"
 * only, PDF files only).
 */
import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../common/Button';
import { PlusIcon } from '../common/icons';
import { keepOnDevicePixels } from './pixelSnap';

/** The stage on screen, if any. */
let stageOnScreen: HTMLElement | null = null;

/** True while the pointer is over the drawing (Space then pans, whatever has the keyboard). */
export function pointerIsOverDrawing(): boolean {
  return stageOnScreen?.matches(':hover') ?? false;
}

export interface CanvasHostProps {
  readonly sheetCount: number;
  /** True while files are being added: the button waits. */
  readonly adding: boolean;
  readonly onAddFiles: () => void;
  /** The stage element appeared, or went (null). Must be the same function on every render. */
  readonly onStage: (stage: HTMLElement | null) => void;
  /** A press of the main mouse button on the stage. */
  readonly onPress: () => void;
}

export function CanvasHost(props: CanvasHostProps): ReactNode {
  const { onStage } = props;
  const stageRef = useCallback(
    (stage: HTMLDivElement | null) => {
      if (stage === null) return undefined;
      // On whole device pixels before the canvas is mounted in it, and from then on (9.5).
      const container = stage.parentElement;
      const stopSnapping = container !== null ? keepOnDevicePixels(stage, container) : () => undefined;
      stageOnScreen = stage;
      onStage(stage);
      return () => {
        if (stageOnScreen === stage) stageOnScreen = null;
        onStage(null);
        stopSnapping();
      };
    },
    [onStage],
  );
  return (
    <main className="ptk-canvas-host" aria-label="Drawing" data-testid="canvas-host">
      {props.sheetCount === 0 ? (
        <div className="ptk-canvas-host__start" data-testid="drop-zone">
          <p className="ptk-canvas-host__empty">This project has no drawings yet</p>
          <Button variant="primary" large testId="add-files" disabled={props.adding} onClick={props.onAddFiles}>
            <PlusIcon />
            Add files…
          </Button>
          <p className="ptk-canvas-host__note">Choose the PDF files of your drawings.</p>
        </div>
      ) : (
        <div
          ref={stageRef}
          className="ptk-canvas-host__stage"
          data-testid="canvas-stage"
          onPointerDownCapture={(event) => {
            // A press on the drawing takes the keyboard away from a button or a field elsewhere,
            // whatever the canvas does with the press itself: Enter after it finishes the run,
            // it does not press the tool button that was clicked before.
            const holder = document.activeElement;
            if (holder instanceof HTMLElement && holder !== document.body && !event.currentTarget.contains(holder)) holder.blur();
            if (event.button === 0) props.onPress();
          }}
        />
      )}
    </main>
  );
}
