/** The angle readouts of docs/ARCHITECTURE.md section 10, Draw run step 2. */
import { describe, expect, it } from 'vitest';
import { ROTATIONS, sheetToScreen } from '../../../src/core/index';
import { angleFromHorizontalDeg, formatAngle, readoutText, turnOffPreviousDeg } from '../../../src/engine/tools/readout';

describe('angleFromHorizontalDeg', () => {
  it('is the angle with the horizontal, 0 to 90, whichever way the line runs', () => {
    const o = { x: 10, y: 10 };
    expect(angleFromHorizontalDeg(o, { x: 20, y: 10 }, 0)).toBe(0);
    expect(angleFromHorizontalDeg(o, { x: 0, y: 10 }, 0)).toBeCloseTo(0, 12);
    expect(angleFromHorizontalDeg(o, { x: 10, y: 30 }, 0)).toBeCloseTo(90, 12);
    expect(angleFromHorizontalDeg(o, { x: 10, y: -30 }, 0)).toBeCloseTo(90, 12);
    expect(angleFromHorizontalDeg(o, { x: 20, y: 20 }, 0)).toBeCloseTo(45, 12);
    expect(angleFromHorizontalDeg(o, { x: 0, y: 20 }, 0)).toBeCloseTo(45, 12);
    expect(angleFromHorizontalDeg(o, { x: 10 + Math.cos(Math.PI / 6), y: 10 - Math.sin(Math.PI / 6) }, 0)).toBeCloseTo(30, 9);
  });

  it('is measured on the sheet as displayed: it agrees with the screen for every rotation', () => {
    const viewport = { width: 800, height: 600 };
    const pairs = [
      [
        { x: 100, y: 100 },
        { x: 480, y: 215 },
      ],
      [
        { x: 300, y: 50 },
        { x: 120, y: 700 },
      ],
      [
        { x: 0, y: 0 },
        { x: 1, y: 1000 },
      ],
    ] as const;
    for (const rotation of ROTATIONS) {
      const view = { zoom: 1.7, rotation, cx: 200, cy: 300 };
      for (const [a, b] of pairs) {
        const sa = sheetToScreen(view, viewport, a);
        const sb = sheetToScreen(view, viewport, b);
        const onScreen = (Math.atan2(Math.abs(sb.y - sa.y), Math.abs(sb.x - sa.x)) * 180) / Math.PI;
        expect(angleFromHorizontalDeg(a, b, rotation)).toBeCloseTo(onScreen, 9);
      }
    }
  });

  it('has no angle for a line with no length', () => {
    expect(angleFromHorizontalDeg({ x: 5, y: 5 }, { x: 5, y: 5 }, 0)).toBeNull();
  });
});

describe('turnOffPreviousDeg', () => {
  it('is 0 straight on and 180 straight back, without a sign', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };
    expect(turnOffPreviousDeg(a, b, { x: 20, y: 0 })).toBe(0);
    expect(turnOffPreviousDeg(a, b, { x: 10, y: 10 })).toBeCloseTo(90, 12);
    expect(turnOffPreviousDeg(a, b, { x: 10, y: -10 })).toBeCloseTo(90, 12);
    expect(turnOffPreviousDeg(a, b, { x: 0, y: 0 })).toBeCloseTo(180, 12);
    expect(turnOffPreviousDeg(a, b, { x: 20, y: 10 })).toBeCloseTo(45, 12);
    expect(turnOffPreviousDeg(a, b, b)).toBeNull();
  });
});

describe('the readout text', () => {
  it('rounds the angle to the nearest degree and joins length and angle as ui-notes shows them', () => {
    expect(formatAngle(89.5)).toBe('90°');
    expect(formatAngle(89.49)).toBe('89°');
    expect(formatAngle(0.2)).toBe('0°');
    expect(readoutText(`24'-6"`, 90)).toBe(`24'-6"  90°`);
    expect(readoutText(null, 45)).toBe('45°');
    expect(readoutText(`3'-0"`, null)).toBe(`3'-0"`);
    expect(readoutText(null, null)).toBe('');
  });
});
