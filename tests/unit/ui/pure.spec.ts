import { describe, expect, it } from 'vitest';
import { nextMenuIndex } from '../../../src/ui/common/ContextMenu';
import { relativeTime } from '../../../src/ui/common/relativeTime';
import { isTypingTarget, mayFireShortcut } from '../../../src/ui/common/shortcuts';
import { sheetCountText } from '../../../src/ui/home/ProjectCard';

/** The parts of the UI that are plain functions. What needs a page is in tests/e2e. */
describe('the shortcut gate (ui-notes: never in a text box, never under a dialog or menu)', () => {
  it('knows a typing target', () => {
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'input', type: 'text' }, { tagName: 'INPUT', type: 'search' }, { tagName: 'INPUT', type: 'number' }, { tagName: 'INPUT', type: 'PASSWORD' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
      expect(isTypingTarget(target), JSON.stringify(target)).toBe(true);
    }
    for (const target of [null, {}, { tagName: 'BUTTON' }, { tagName: 'DIV' }, { tagName: 'CANVAS' }, { tagName: 'BODY' }, { tagName: 'INPUT', type: 'checkbox' }, { tagName: 'INPUT', type: 'radio' }, { tagName: 'INPUT', type: 'button' }, { tagName: 'INPUT', type: 'range' }]) {
      expect(isTypingTarget(target), JSON.stringify(target)).toBe(false);
    }
  });

  it('lets a shortcut fire only when nothing stands in its way', () => {
    const free = { target: { tagName: 'BODY' }, overlayOpen: false };
    expect(mayFireShortcut(free)).toBe(true);
    expect(mayFireShortcut({ ...free, target: null })).toBe(true);
    expect(mayFireShortcut({ ...free, target: { tagName: 'BUTTON' } })).toBe(true);
    expect(mayFireShortcut({ ...free, target: { tagName: 'INPUT', type: 'text' } })).toBe(false);
    expect(mayFireShortcut({ ...free, target: { tagName: 'TEXTAREA' } })).toBe(false);
    expect(mayFireShortcut({ ...free, overlayOpen: true })).toBe(false);
    expect(mayFireShortcut({ ...free, composing: true })).toBe(false);
    expect(mayFireShortcut({ ...free, defaultPrevented: true })).toBe(false);
  });
});

describe('relativeTime', () => {
  // Local time on purpose: "yesterday" is about the calendar day where the program runs.
  const now = new Date(2026, 11, 18, 14, 30, 0);
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it.each([
    [0, 'just now'],
    [59_000, 'just now'],
    [-5 * MIN, 'just now'],
    [MIN, '1 minute ago'],
    [59 * MIN, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [14 * HOUR, '14 hours ago'],
    [15 * HOUR, 'yesterday'],
    [DAY + 14 * HOUR, 'yesterday'],
    [2 * DAY, '2 days ago'],
    [30 * DAY, '30 days ago'],
  ])('%i ms ago reads "%s"', (ms, expected) => {
    expect(relativeTime(ago(ms), now)).toBe(expected);
  });

  it('gives the date itself after 30 days, and null for something that is not a date', () => {
    expect(relativeTime(new Date(2026, 10, 1, 9, 0, 0).toISOString(), now)).toBe('1 Nov 2026');
    expect(relativeTime(new Date(2025, 0, 31, 9, 0, 0).toISOString(), now)).toBe('31 Jan 2025');
    expect(relativeTime('not a date', now)).toBeNull();
    expect(relativeTime('', now)).toBeNull();
  });
});

describe('context menu keyboard', () => {
  const items = [{}, { disabled: true }, {}, {}, { disabled: true }];
  it('moves over enabled items only, and wraps', () => {
    expect(nextMenuIndex(items, -1, 'Home')).toBe(0);
    expect(nextMenuIndex(items, 0, 'End')).toBe(3);
    expect(nextMenuIndex(items, 0, 'ArrowDown')).toBe(2);
    expect(nextMenuIndex(items, 2, 'ArrowDown')).toBe(3);
    expect(nextMenuIndex(items, 3, 'ArrowDown')).toBe(0);
    expect(nextMenuIndex(items, 0, 'ArrowUp')).toBe(3);
    expect(nextMenuIndex(items, 2, 'ArrowUp')).toBe(0);
    expect(nextMenuIndex(items, -1, 'ArrowDown')).toBe(0);
    expect(nextMenuIndex(items, -1, 'ArrowUp')).toBe(3);
    expect(nextMenuIndex(items, 2, 'x')).toBe(2);
  });
  it('has nowhere to go when everything is disabled', () => {
    expect(nextMenuIndex([{ disabled: true }], -1, 'ArrowDown')).toBe(-1);
    expect(nextMenuIndex([], 0, 'Home')).toBe(-1);
  });
});

describe('the words on a project card', () => {
  it('count sheets in plain words', () => {
    expect(sheetCountText(0)).toBe('No sheets yet');
    expect(sheetCountText(1)).toBe('1 sheet');
    expect(sheetCountText(12)).toBe('12 sheets');
  });
});
