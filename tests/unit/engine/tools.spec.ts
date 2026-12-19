/**
 * The tool letters while a tool is in progress (docs/ARCHITECTURE.md section 10, "Where keys
 * act"; decided at the join of the bare slice). A key reaches the active tool first; only
 * when the tool does not take it does the workspace act on it (src/ui/workspace/keys.ts).
 *
 *   - the letter of the active tool (D in Draw, C in Calibrate) while something is in
 *     progress is taken and changes nothing: the user is already in that tool, and choosing
 *     it again would end the run or drop the first end;
 *   - the other tool's letter is not taken: the workspace switches tool, and the tool's
 *     `cancel()` ends the run like Esc (what is committed stays);
 *   - with nothing in progress no letter is taken.
 */
import { describe, expect, it } from 'vitest';
import { createDocStore, createIdGenerator, importSheets, newProjectDoc, setCalibration } from '../../../src/core/index';
import type { Id, Point } from '../../../src/core/index';
import { createCalibrateTool, createDrawRunTool } from '../../../src/engine/api';
import type { ToolHost, ToolPointerEvent } from '../../../src/engine/api';

const NOW = '2026-12-19T00:00:00.000Z';

function rig(): { host: ToolHost; sheetId: Id } {
  const makeId = createIdGenerator();
  const store = createDocStore(newProjectDoc({ name: 'Keys' }, makeId, NOW));
  const sourceId = makeId();
  const sheetId = makeId();
  store.dispatch(
    importSheets({
      sources: [{ id: sourceId, kind: 'pdf', file: `${sourceId}.pdf`, originalName: 'a.pdf', byteLength: 1, sha256: '0'.repeat(64), pageCount: 1, importedAt: NOW }],
      sheets: [
        {
          id: sheetId,
          name: 'A',
          source: { sourceId, pageIndex: 0 },
          raster: { widthPx: 3000, heightPx: 2000, pxPerInch: 150, pxPerPoint: 150 / 72, orientationTag: null, orientationApplied: false, pdfPage: { view: [0, 0, 1440, 960], rotate: 0, userUnit: 1 } },
        },
      ],
    }),
  );
  store.dispatch(setCalibration(sheetId, { a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, aZoom: 1, bZoom: 1, distanceFt: 50, enteredText: '50', calibratedAt: NOW }));
  const host: ToolHost = {
    store,
    currentSheetId: () => sheetId,
    getView: () => ({ zoom: 1, rotation: 0, cx: 1500, cy: 1000 }),
    invalidateOverlay: () => undefined,
    makeId,
  };
  return { host, sheetId };
}

function press(at: Point, clickCount = 1): ToolPointerEvent {
  return { screen: at, sheet: at, button: 0, buttons: 1, modifiers: { shift: false, ctrl: false, alt: false, meta: false }, clickCount, pointerType: 'mouse', timeStamp: 0 };
}

function key(k: string, ctrl = false): { key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean } {
  return { key: k, ctrlKey: ctrl, shiftKey: false, altKey: false, metaKey: false };
}

describe('the tool letters while a tool is in progress', () => {
  it('Draw: D is taken while a run is in progress and changes nothing; C is left to the workspace', () => {
    const tool = createDrawRunTool(rig().host);
    expect(tool.onKeyDown?.(key('d'))).toBe(false);
    expect(tool.onKeyDown?.(key('c'))).toBe(false);
    tool.onPointerDown?.(press({ x: 100, y: 100 }));
    expect(tool.state()).toBe('started');
    expect(tool.onKeyDown?.(key('d'))).toBe(true);
    expect(tool.onKeyDown?.(key('D'))).toBe(true);
    expect(tool.state()).toBe('started');
    tool.onPointerDown?.(press({ x: 400, y: 100 }));
    expect(tool.state()).toBe('drawing');
    expect(tool.onKeyDown?.(key('d'))).toBe(true);
    expect(tool.state()).toBe('drawing');
    // Not the letter with Ctrl, and never the other tool's letter.
    expect(tool.onKeyDown?.(key('d', true))).toBe(false);
    expect(tool.onKeyDown?.(key('c'))).toBe(false);
    expect(tool.state()).toBe('drawing');
    // The workspace then cancels the tool: the run ends, what is committed stays.
    tool.cancel();
    expect(tool.state()).toBe('idle');
  });

  it('Calibrate: C between the two clicks clears the first end (start again), as Esc does; D is left to the workspace', () => {
    const tool = createCalibrateTool(rig().host, { askDistance: () => new Promise(() => undefined), now: () => NOW });
    expect(tool.onKeyDown?.(key('c'))).toBe(false);
    tool.onPointerDown?.(press({ x: 100, y: 100 }));
    expect(tool.state()).toBe('first');
    expect(tool.onKeyDown?.(key('d'))).toBe(false);
    expect(tool.state()).toBe('first');
    expect(tool.onKeyDown?.(key('c'))).toBe(true);
    expect(tool.state()).toBe('idle');
    tool.onPointerDown?.(press({ x: 100, y: 100 }));
    expect(tool.state()).toBe('first');
    expect(tool.onKeyDown?.(key('Escape'))).toBe(true);
    expect(tool.state()).toBe('idle');
    expect(tool.onKeyDown?.(key('Escape'))).toBe(false);
  });
});
