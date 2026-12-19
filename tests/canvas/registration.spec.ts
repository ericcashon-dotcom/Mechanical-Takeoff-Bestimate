/**
 * Tile registration through the raster pipeline's OWN tiles (docs/ARCHITECTURE.md 8.12,
 * "Fixture matrix ... through the app's own pipeline"; docs/PLAN.md 1b), inside the pinned
 * Electron under the program's real policy.
 *
 * Each test drawing goes the whole way: `importFiles` (copy, open by byte ranges over
 * ptk://, the level-0 rule of 8.4, thumbnail), `openSheet` (the check of 8.5, the overview,
 * 4096 px blocks cut into 512 px tiles, halved levels, manifest), and then every truth mark
 * of its truth file is looked for in the level-0 tiles the handle hands out (`getTile`),
 * with the mark finder of tests/support/marks.ts.
 *
 * Requirement: every mark found, the worst within 1 px of where the truth file puts it, in
 * level-0 pixels. The bound is the architecture's and is never loosened here: a mark
 * further off, or not found, is a result. The level-0 size of every page is a stored
 * expectation as well (8.12): the truth file's own image size for a scan at its native
 * resolution, 300 DPI otherwise.
 */
import type { SheetNote } from '../../src/raster/api';
import { attach, clearRadius, expect, expectedLevel0, loadTruth, measureSheet, record, test } from './support/canvasFixtures';
import type { Canvas, SheetMeasurement, TruthPage } from './support/canvasFixtures';

/** [fixture, what it stands for, the tile format its pages must get (8.7)]. */
const SINGLE: readonly (readonly [string, string, 'webp-lossless' | 'jpeg-0.9'])[] = [
  ['plan-arch-d-g4.pdf', 'G4 scan', 'jpeg-0.9'],
  ['plan-jbig2.pdf', 'JBIG2 scan', 'jpeg-0.9'],
  ['plan-jpx.pdf', 'JPEG 2000 scan', 'jpeg-0.9'],
  ['plan-arch-d-jpeg.pdf', 'JPEG scan', 'jpeg-0.9'],
  ['vector-cad.pdf', 'vector page', 'webp-lossless'],
  ['plan-rotate-flag.pdf', 'page with /Rotate 90', 'jpeg-0.9'],
  ['plan-sideways.pdf', 'page stored sideways', 'jpeg-0.9'],
  ['plan-half-size.pdf', 'half-size print', 'jpeg-0.9'],
  ['plan-flate-rgb.pdf', 'Flate RGB scan', 'jpeg-0.9'],
  ['quick-letter-skew.pdf', 'skewed letter scan', 'jpeg-0.9'],
  ['plan-arch-e-g4.pdf', '36 x 48 in G4 scan', 'jpeg-0.9'],
  // 276 MP at 400 DPI: above the 200 MP limit of the native rule, so 300 DPI; pdf.js
  // down-samples the image, which must be noted (8.11 Q3). The regression test of 8.12.
  ['plan-arch-e-400dpi-jpeg.pdf', '276 MP JPEG scan', 'jpeg-0.9'],
];

const MULTI = ['set-12-sheets.pdf', 'mixed-orientation.pdf'] as const;

interface Row {
  readonly fixture: string;
  readonly page: number;
  readonly name: string;
  readonly level0: readonly [number, number];
  readonly expected: readonly [number, number];
  readonly dpi: number | null;
  readonly rule: string;
  readonly format: string;
  readonly status: string;
  readonly tiles: { final: number; provisional: number; missing: number };
  readonly notes: readonly SheetNote[];
  readonly renderMs: number | null;
  readonly m: SheetMeasurement;
}

async function importAndMeasure(canvas: Canvas, fixture: string): Promise<{ rows: Row[]; outcome: string; importMs: number }> {
  const truth = loadTruth(fixture);
  const imported = await canvas.call('importFixtures', [fixture]);
  const outcome = imported.results[0]?.outcome ?? 'no result';
  const rows: Row[] = [];
  if (outcome !== 'imported') return { rows, outcome, importMs: imported.ms };
  const importNotes = imported.results[0]?.outcome === 'imported' ? imported.results[0].notes : [];
  for (const [index, sheet] of imported.sheets.entries()) {
    const tp: TruthPage | undefined = truth.pages[index];
    if (tp === undefined) throw new Error(`${fixture}: no truth page ${String(index)}`);
    const want = expectedLevel0(tp);
    const handle = await canvas.call('open', sheet.id);
    const settled = await canvas.call('settle', handle);
    const store = await canvas.call('store');
    const manifest = store.sets.find((s) => s.sheetId === sheet.id)?.manifest as { format?: string } | null | undefined;
    const m = await measureSheet(canvas, handle, tp, { width: sheet.widthPx, height: sheet.heightPx }, sheet.pxPerInch ?? want.dpi);
    await canvas.call('closeHandle', handle);
    // Nothing is kept between sheets: the next sheet starts from an empty tile store.
    await canvas.call('clearTiles');
    rows.push({
      fixture,
      page: index + 1,
      name: sheet.name,
      level0: [sheet.widthPx, sheet.heightPx],
      expected: [want.width, want.height],
      dpi: sheet.pxPerInch,
      rule: want.rule,
      format: manifest?.format ?? '(no manifest)',
      status: settled.status.kind,
      tiles: settled.tiles,
      notes: [...importNotes.filter((n) => n.sheetId === sheet.id).map((n) => n.note), ...settled.notes],
      renderMs: settled.settledMs,
      m,
    });
  }
  return { rows, outcome, importMs: imported.ms };
}

function line(r: Row): string {
  return (
    `${r.fixture}${r.page > 1 || r.name !== '' ? ` p.${String(r.page)} "${r.name}"` : ''}: level 0 ${String(r.level0[0])}x${String(r.level0[1])} at ${String(r.dpi)} DPI (${r.rule}), ${r.format}, ` +
    `marks ${String(r.m.found)}/${String(r.m.n)}, WORST ${String(r.m.max)} px, rms ${String(r.m.rms)}, bias ${String(r.m.meanDx)}, ${String(r.m.meanDy)}, ` +
    `${String(r.m.straddling)} marks across tile borders, ${String(r.tiles.final)} tiles in ${String(r.renderMs)} ms, notes: ${r.notes.map((n) => n.kind).join(', ') || 'none'}`
  );
}

function expectRow(r: Row): void {
  const label = `${r.fixture} page ${String(r.page)}`;
  expect(r.level0, `${label}: recorded level-0 size`).toEqual(r.expected);
  expect(r.status, `${label}: status`).toBe('ready');
  expect(r.tiles.provisional + r.tiles.missing, `${label}: every tile final`).toBe(0);
  expect(r.m.missingTiles, `${label}: every tile under a mark handed out`).toBe(0);
  expect(r.m.n, `${label}: the truth file has marks`).toBeGreaterThan(0);
  expect(r.m.missing, `${label}: every mark found`).toEqual([]);
  expect(r.m.found, label).toBe(r.m.n);
  expect(r.m.max, `${label}: worst mark error, level-0 px`).toBeLessThanOrEqual(1.0);
  // No false alarm of the decoder-failure note on a sound drawing (8.12, warning capture).
  expect(r.notes.filter((n) => n.kind === 'decode-warning'), `${label}: no decode warning`).toEqual([]);
}

test('every truth mark lands within 1 px through the pipeline\'s own level-0 tiles: 12 single-page drawings', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const rows: Row[] = [];
  const outcomes: Record<string, string> = {};
  for (const [fixture] of SINGLE) {
    const got = await importAndMeasure(canvas, fixture);
    outcomes[fixture] = got.outcome;
    rows.push(...got.rows);
  }
  const worst = Math.max(0, ...rows.map((r) => r.m.max));
  record('registration-single', [`worst mark error over ${String(rows.length)} drawings: ${String(worst)} px (requirement: within 1 px)`, ...rows.map(line)], { outcomes, rows });

  for (const [fixture, , format] of SINGLE) {
    expect(outcomes[fixture], `${fixture}: imported`).toBe('imported');
    const row = rows.find((r) => r.fixture === fixture);
    expect(row, fixture).toBeDefined();
    if (row === undefined) continue;
    expectRow(row);
    expect(row.format, `${fixture}: tile format`).toBe(format);
    // A one-page file without page labels is named after the file.
    expect(row.name, `${fixture}: sheet name`).toBe(fixture.replace(/\.pdf$/, ''));
    const kinds = row.notes.map((n) => n.kind);
    if (fixture === 'plan-arch-e-400dpi-jpeg.pdf') expect(kinds, `${fixture}: the down-sampled image is noted`).toContain('reduced-sharpness');
    else expect(kinds, `${fixture}: no note`).toEqual([]);
  }
  // The sizes the rule must give, written out for the drawings the brief names (8.12: a
  // stored expectation; a pdf.js upgrade that changes one fails here).
  const sizes = Object.fromEntries(rows.map((r) => [r.fixture, r.level0.join('x')]));
  expect(sizes).toMatchObject({
    'plan-arch-d-g4.pdf': '10900x7351',
    'plan-jbig2.pdf': '10863x7294',
    'plan-jpx.pdf': '7250x4876',
    'plan-arch-d-jpeg.pdf': '7308x4963',
    'vector-cad.pdf': '10800x7200',
    'plan-rotate-flag.pdf': '7200x10800',
    'plan-sideways.pdf': '7200x10800',
    'plan-half-size.pdf': '5400x3600',
    'plan-arch-e-400dpi-jpeg.pdf': '14400x10800',
  });
});

for (const fixture of MULTI) {
  test(`every truth mark lands within 1 px through the pipeline's own level-0 tiles: every page of ${fixture}`, async ({ app }) => {
    const canvas = await attach(app);
    await canvas.start();
    const truth = loadTruth(fixture);
    const got = await importAndMeasure(canvas, fixture);
    const worst = Math.max(0, ...got.rows.map((r) => r.m.max));
    record(`registration-${fixture.replace(/\.pdf$/, '')}`, [`${fixture}: ${String(got.rows.length)} pages imported in ${String(Math.round(got.importMs))} ms; worst mark error over all pages: ${String(worst)} px (requirement: within 1 px)`, ...got.rows.map(line)], got);

    expect(got.outcome).toBe('imported');
    expect(got.rows).toHaveLength(truth.pages.length);
    for (const [index, row] of got.rows.entries()) {
      expectRow(row);
      // One sheet per page, in page order, named by the page label (8.9).
      expect(row.name, `${fixture} page ${String(index + 1)}: sheet name`).toBe(truth.pages[index]?.pageLabel);
      expect(row.notes, `${fixture} page ${String(index + 1)}: no note`).toEqual([]);
    }
    void clearRadius;
  });
}
