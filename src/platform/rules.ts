/**
 * Small rules both backends apply in the page, so that they refuse and answer alike.
 */
import { TILE_MANIFEST_NAME } from '../shared/validate';
import { PlatformError } from './types';

/** Refuses a byte range that is not `0 <= start <= end`, whole numbers. */
export function checkRange(start: unknown, end: unknown): { start: number; end: number } {
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new PlatformError('refused', 'the byte range is not two whole numbers with 0 <= start <= end');
  }
  return { start, end };
}

/** The media type of a file of a tile set, from its checked name. */
export function tileMediaType(name: string): string {
  if (name === TILE_MANIFEST_NAME) return 'application/json';
  return name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
}

export const THUMB_MEDIA_TYPE = 'image/png';
