/**
 * The tools, one segmented control (docs/ui-notes.md, "Top bar"): Select, Calibrate, Draw
 * and Measure. Each button shows icon and label, and its tooltip names its key. (Pan, H, is
 * not built: Space+drag and the middle button pan in every tool.)
 *
 * Draw is visibly not available on a sheet without a scale, and its tooltip says why. The
 * button stays reachable (`aria-disabled`, not `disabled`), so that the keyboard can land on
 * it and read the reason, and a click on it puts the same sentence in the status bar.
 *
 * A button clicked with the mouse gives the keyboard back (../common/focus.ts), so that Space
 * held over the drawing pans and does not press the button.
 */
import type { ReactNode } from 'react';
import { DRAW_NEEDS_SCALE } from '../../app/context';
import type { ToolId } from '../../app/context';
import { releaseFocusAfterPointerClick } from '../common/focus';
import { CalibrateIcon, DrawIcon, MeasureIcon, SelectIcon } from '../common/icons';
import { Tooltip } from '../common/Tooltip';

export interface ToolBarProps {
  readonly tool: ToolId;
  /** False when the project has no sheet: no tool is available. */
  readonly hasSheet: boolean;
  /** Whether the current sheet has a scale. */
  readonly calibrated: boolean;
  readonly onSelect: (tool: ToolId) => void;
}

interface ToolButton {
  readonly id: ToolId;
  readonly label: string;
  readonly key: string;
  readonly icon: ReactNode;
}

const TOOLS: readonly ToolButton[] = [
  { id: 'select', label: 'Select', key: 'V', icon: <SelectIcon /> },
  { id: 'calibrate', label: 'Calibrate', key: 'C', icon: <CalibrateIcon /> },
  { id: 'draw', label: 'Draw', key: 'D', icon: <DrawIcon /> },
  { id: 'measure', label: 'Measure', key: 'M', icon: <MeasureIcon /> },
];

/** The tooltip of a tool button. */
export function toolTooltip(tool: ToolId, label: string, key: string, calibrated: boolean, hasSheet: boolean): string {
  if (tool === 'draw' && hasSheet && !calibrated) return DRAW_NEEDS_SCALE;
  return `${label} (${key})`;
}

export function ToolBar(props: ToolBarProps): ReactNode {
  return (
    <div className="ptk-tools" role="group" aria-label="Tools">
      {TOOLS.map((tool) => {
        const unavailable = !props.hasSheet || (tool.id === 'draw' && !props.calibrated);
        const active = props.hasSheet && !unavailable && props.tool === tool.id;
        return (
          <Tooltip key={tool.id} text={toolTooltip(tool.id, tool.label, tool.key, props.calibrated, props.hasSheet)}>
            <button
              type="button"
              className={['ptk-tools__button', active ? 'ptk-tools__button--active' : '', unavailable ? 'ptk-tools__button--unavailable' : ''].filter((c) => c !== '').join(' ')}
              aria-pressed={active}
              aria-disabled={unavailable ? true : undefined}
              data-testid={`tool-${tool.id}`}
              onClick={(event) => {
                releaseFocusAfterPointerClick(event);
                props.onSelect(tool.id);
              }}
            >
              {tool.icon}
              {tool.label}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
