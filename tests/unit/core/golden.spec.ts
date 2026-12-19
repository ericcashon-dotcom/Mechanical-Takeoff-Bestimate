/**
 * The golden project file: tests/golden/v1/project.json, a schemaVersion 1 project.json made
 * by the real program through the bare slice (tests/e2e/slice.spec.ts with PTK_WRITE_GOLDEN,
 * on the fixture mixed-orientation.pdf): six sheets of one PDF, the first calibrated on its
 * 11'-6" dimension, four runs drawn through the fixture's truth points.
 *
 * It is kept so that a later change of the code that reads project files is caught if it
 * stops reading the files the program writes today. Checked here:
 *
 *   - the current code reads it as a current-version file, with no migration;
 *   - written again by `serializeProjectFile` (what every save writes), it is the same bytes:
 *     the text depends on the content alone. (A save by the program also sets `savedAt` and
 *     `appVersion` from the moment and the build, so a real save of this project is equal in
 *     everything but those two fields; that part is read from the code, not tested here.)
 *   - the lengths derived from it are the fixture's ground truth: geometry and calibration are
 *     read back exactly as the program stored them.
 *
 * Never edit the file by hand. If the format changes on purpose, a migration reads this file
 * and the test says which version it came from.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, parseProjectFile, segmentLengthsFt, serializeProjectFile, validateProjectDoc } from '../../../src/core/index';

const GOLDEN = path.join(__dirname, '..', '..', 'golden', 'v1', 'project.json');

/** The ground truth of mixed-orientation.pdf, page 1, in feet (its truth file). */
const TRUTH_FT = {
  checkLine: [28],
  run1: [24],
  run2: [3, 3, 1.5, 2.5, 3.5, 3],
  run3: [2.5, 2.1213203435596424, 2, 2.1213203435596424],
};

describe('the golden project file (schemaVersion 1)', () => {
  const text = fs.readFileSync(GOLDEN, 'utf8');

  it('is read by the current code as a current-version file, with no migration', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    const result = parseProjectFile(text);
    if (!result.ok) throw new Error(`refused: ${result.code}: ${result.message}`);
    expect(result.migratedFrom).toBeUndefined();
    expect(result.file.schemaVersion).toBe(1);
    expect(() => validateProjectDoc(result.file.doc)).not.toThrow();
    const doc = result.file.doc;
    expect(doc.sheetOrder.map((id) => doc.sheets[id]?.name)).toEqual(['P-001', 'P-002', 'P-003', 'P-004', 'P-005', 'P-006']);
    expect(Object.values(doc.sources).map((s) => s.kind)).toEqual(['pdf']);
  });

  it('written again, it is the same bytes', () => {
    const result = parseProjectFile(text);
    if (!result.ok) throw new Error(result.message);
    expect(serializeProjectFile(result.file)).toBe(text);
  });

  it('its runs measure the ground truth of the drawing', () => {
    const result = parseProjectFile(text);
    if (!result.ok) throw new Error(result.message);
    const doc = result.file.doc;
    const first = doc.sheets[doc.sheetOrder[0] ?? ''];
    expect(first?.calibration).toMatchObject({ distanceFt: 11.5, enteredText: `11' 6"` });
    const measured = Object.keys(doc.runs).map((id) => segmentLengthsFt(doc, id));
    const sorted = (lists: number[][]): number[][] => [...lists].sort((a, b) => a.length - b.length || (a[0] ?? 0) - (b[0] ?? 0));
    const want = sorted([TRUTH_FT.checkLine, TRUTH_FT.run1, TRUTH_FT.run2, TRUTH_FT.run3]);
    const got = sorted(measured);
    expect(got.map((l) => l.length)).toEqual(want.map((l) => l.length));
    for (const [i, lengths] of got.entries()) {
      for (const [j, feet] of lengths.entries()) {
        // Within a ten-thousandth of an inch: the points were clicked on the truth points.
        expect(Math.abs(feet - (want[i]?.[j] ?? NaN)) * 12).toBeLessThan(1e-4);
      }
    }
  });
});
