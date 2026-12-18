/**
 * Gate check: the orientation-tag probe of docs/ARCHITECTURE.md 8.1, written anew as a test
 * (its scratch scripts are not in the repository; docs/PLAN.md "Gate before 1b").
 *
 * The claim: Chromium applies the EXIF orientation tag whatever `imageOrientation` says. A
 * 300 x 100 JPEG with tag 6 decodes as 100 x 300 with `imageOrientation` unset, 'none',
 * 'from-image' and 'flipY'; one with tag 3 decodes as 300 x 100 with its ink moved from the
 * left end to the right (a silent half turn); the same bytes with the tag rewritten to 1
 * decode in stored order. On the main thread and in a worker.
 *
 * The pictures are made inside the page (300 x 100, an ink block at the left end) and the
 * Exif segment is spliced into the bytes there, so the test needs no fixture file.
 *
 * Also recorded, without a requirement: what the pinned Chromium does with the same tag in
 * a PNG `eXIf` chunk, which 8.1 lists as never tried.
 */
import type { DecodeProbe } from './page/protocol';
import { attach, expect, record, test } from './support/gateFixtures';

test('the pinned Chromium applies the EXIF orientation tag whatever imageOrientation says', async ({ app }) => {
  const gate = await attach(app);
  await gate.open('index.html');
  await gate.startWorker('w1');
  const probes: DecodeProbe[] = [await gate.call('main', 'decodeProbe', undefined), await gate.call('w1', 'decodeProbe', undefined)];

  const line = (p: DecodeProbe, file: string): string =>
    `${p.where}, ${file}: ${p.cases
      .filter((c) => c.file === file)
      .map((c) => `${c.option} ${String(c.width)}x${String(c.height)} ink ${c.ink}`)
      .join('; ')}`;
  const files = [...new Set(probes[0]?.cases.map((c) => c.file) ?? [])];
  record(
    'orientation',
    probes.flatMap((p) => files.map((file) => line(p, file))),
    probes,
  );

  for (const p of probes) {
    const of = (file: string) => p.cases.filter((c) => c.file === file);
    expect(of('jpeg, tag 6').length).toBe(4);
    for (const c of of('jpeg, no tag')) expect([c.width, c.height, c.ink], `${p.where}, no tag, ${c.option}`).toEqual([300, 100, 'left']);
    // Tag 6: turned a quarter, with every option.
    for (const c of of('jpeg, tag 6')) expect([c.width, c.height], `${p.where}, tag 6, ${c.option}`).toEqual([100, 300]);
    // Tag 3: a silent half turn, with every option.
    for (const c of of('jpeg, tag 3')) expect([c.width, c.height, c.ink], `${p.where}, tag 3, ${c.option}`).toEqual([300, 100, 'right']);
    // The tag rewritten to 1 (ARCHITECTURE 8.4): stored order.
    for (const c of of('jpeg, tag 6 rewritten to 1')) expect([c.width, c.height, c.ink], `${p.where}, tag rewritten to 1, ${c.option}`).toEqual([300, 100, 'left']);
    for (const c of of('png, no tag')) expect([c.width, c.height, c.ink], `${p.where}, png, ${c.option}`).toEqual([300, 100, 'left']);
    for (const c of of('png, eXIf tag 1')) expect([c.width, c.height, c.ink], `${p.where}, png tag 1, ${c.option}`).toEqual([300, 100, 'left']);
  }
});
