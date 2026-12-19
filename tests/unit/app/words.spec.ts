import { describe, expect, it } from 'vitest';
import { NOT_ADDED_SENTENCES, fileNotAddedText } from '../../../src/app/importer';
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

describe('the notice for a file that was not added (the table of docs/ARCHITECTURE.md 8.9)', () => {
  it('uses the table\'s own sentence where it is fixed text, whatever the import reported', () => {
    expect(fileNotAddedText({ outcome: 'password', originalName: 'locked.pdf', message: 'PasswordException' })).toBe(
      'locked.pdf: This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.',
    );
    expect(fileNotAddedText({ outcome: 'damaged', originalName: 'cut off.pdf', message: 'InvalidPDFException: Invalid PDF structure.' })).toBe('cut off.pdf: This file is damaged or is not a PDF, so it could not be added.');
    expect(fileNotAddedText({ outcome: 'not-responding', originalName: 'a.pdf', message: '' })).toBe(
      'a.pdf: The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff.',
    );
    expect(fileNotAddedText({ outcome: 'program-damaged', originalName: 'a.pdf', message: 'x' })).toBe('a.pdf: Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it.');
    expect(Object.keys(NOT_ADDED_SENTENCES).sort()).toEqual(['damaged', 'not-responding', 'password', 'program-damaged']);
  });

  it('shows the import\'s own words where only the import knows them', () => {
    // The bare slice's wording for an image (docs/PLAN.md 1b), which main's `sources.add` supplies.
    expect(fileNotAddedText({ outcome: 'unsupported', originalName: 'scan.png', message: 'This version can only add PDF files.' })).toBe('scan.png: This version can only add PDF files.');
    expect(fileNotAddedText({ outcome: 'too-large', originalName: 'big.pdf', message: 'This drawing is too large to add (40000 x 30000 pixels). Save it at a lower resolution or as a PDF and add that.' })).toBe(
      'big.pdf: This drawing is too large to add (40000 x 30000 pixels). Save it at a lower resolution or as a PDF and add that.',
    );
    expect(fileNotAddedText({ outcome: 'could-not-copy', originalName: 'a.pdf', message: 'There is not enough space on the disk.' })).toBe('a.pdf: There is not enough space on the disk.');
  });

  it('writes "This file could not be added: <message>." for any other error', () => {
    expect(fileNotAddedText({ outcome: 'failed', originalName: 'a.pdf', message: 'the page tree is a loop' })).toBe('a.pdf: This file could not be added: the page tree is a loop.');
    expect(fileNotAddedText({ outcome: 'failed', originalName: 'a.pdf', message: 'This file could not be added: the page tree is a loop.' })).toBe('a.pdf: This file could not be added: the page tree is a loop.');
    expect(fileNotAddedText({ outcome: 'failed', originalName: 'a.pdf', message: '  ' })).toBe('a.pdf: This file could not be added.');
  });
});
