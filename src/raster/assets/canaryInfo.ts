/**
 * What the canary of the start-up self-test must show (docs/ARCHITECTURE.md 8.11 Q1).
 * WRITTEN BY scripts/make-raster-canary.py together with canary.pdf; do not edit by hand.
 * A unit test holds the two together (tests/unit/raster/canary.spec.ts).
 */
export const CANARY = {
  "schema": "pipe-takeoff.raster-canary/1",
  "byteLength": 2955,
  "sha256": "5fc96f02eba2c25ce78797350cfc5f8c20f4f6aa8f13343a456326b082f0e3dd",
  "scale": 1,
  "pageSizePx": [
    128,
    128
  ],
  "pages": [
    {
      "codec": "g4",
      "box": [
        32,
        32,
        64,
        64
      ],
      "darkPixels": 4096
    },
    {
      "codec": "jbig2",
      "box": [
        32,
        32,
        64,
        64
      ],
      "darkPixels": 4096
    },
    {
      "codec": "jpx",
      "box": [
        32,
        32,
        64,
        64
      ],
      "darkPixels": 4096
    }
  ]
} as const;
