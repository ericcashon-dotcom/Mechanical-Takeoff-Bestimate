import { describe, expect, it } from 'vitest';
import { importProgressText } from '../../../src/ui/rail/SheetRail';
import { saveStatusText } from '../../../src/ui/workspace/SaveStatus';

/** The exact words of the save state and the progress line (docs/ui-notes.md). */
describe('the save state in the top bar', () => {
  it('reads ✓ Saved, Saving…, or Not saved with its cause', () => {
    expect(saveStatusText({ kind: 'saved' })).toBe('✓ Saved');
    expect(saveStatusText({ kind: 'saving' })).toBe('Saving…');
    expect(saveStatusText({ kind: 'not-saved', cause: 'disk full' })).toBe('Not saved — disk full');
  });
});

describe('the progress line while drawings are added', () => {
  it('names the file, and the page once the file is open', () => {
    expect(importProgressText({ fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 0, pageCount: null })).toBe('Adding Bid Set.pdf…');
    expect(importProgressText({ fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 0, pageCount: 60 })).toBe('Adding Bid Set.pdf…');
    expect(importProgressText({ fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 23, pageCount: 60 })).toBe('Adding Bid Set.pdf: page 23 of 60');
  });
});
