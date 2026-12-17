"""Synthetic "scanned drawing" fixture generator for Pipe Takeoff.

Everything in this package is test infrastructure. It never ships in the app.
See ../README.md for the coordinate conventions and the truth-file schema.
"""

# Bump when the pixels or the truth of any fixture change. It is written into
# every truth file and into manifest.json so a test can detect stale fixtures.
GENERATOR_VERSION = "1.0.0"

# Schema identifiers written into the JSON files.
TRUTH_SCHEMA = "pipe-takeoff.fixture-truth/1"
MANIFEST_SCHEMA = "pipe-takeoff.fixture-manifest/1"
