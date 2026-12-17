#!/usr/bin/env python3
"""Generate the synthetic scanned-drawing test fixtures and their ground truth.

    tools/fixtures/.venv/bin/python tools/fixtures/generate.py            # everything
    tools/fixtures/.venv/bin/python tools/fixtures/generate.py --quick    # small fixtures only (seconds)
    tools/fixtures/.venv/bin/python tools/fixtures/generate.py --only plan-arch-d-g4.pdf
    tools/fixtures/.venv/bin/python tools/fixtures/generate.py --list

Output: fixtures/generated/NAME, fixtures/generated/NAME.truth.json and
fixtures/generated/manifest.json. Same inputs, same bytes: there are no
timestamps or random numbers that are not seeded. See README.md.
Then run verify.py: a fixture is only trusted once verify.py has passed it.
"""

from __future__ import annotations

import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
DEFAULT_OUT = os.path.normpath(os.path.join(HERE, "..", "..", "fixtures", "generated"))


def environment_problems() -> list[str]:
    """Differences between the running Python and the pinned requirements.txt.

    The same seeds only give the same bytes with the same libraries (FreeType draws the
    text, libtiff/libjpeg-turbo/OpenJPEG/zlib write the streams), so generating with
    anything else would quietly produce fixtures that differ from everybody else's.
    """
    from importlib import metadata

    problems = []
    if sys.version_info[:2] != (3, 13):
        problems.append(f"Python 3.13 expected, this is {sys.version_info[0]}.{sys.version_info[1]}")
    with open(os.path.join(HERE, "requirements.txt"), encoding="utf-8") as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            name, _, want = line.partition("==")
            try:
                have = metadata.version(name)
            except metadata.PackageNotFoundError:
                have = None
            if have != want:
                problems.append(f"{name}: requirements.txt pins {want}, this Python has {have or 'no such package'}")
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--quick", action="store_true", help="generate only the small, fast fixtures")
    ap.add_argument("--only", action="append", metavar="NAME", default=[],
                    help="generate only this fixture (file name; may be repeated)")
    ap.add_argument("--out", default=DEFAULT_OUT, help="output directory (default: fixtures/generated)")
    ap.add_argument("--list", action="store_true", help="list the fixtures and exit")
    ap.add_argument("--selftest", action="store_true", help="run the library-convention self-test and exit")
    ap.add_argument("--allow-unpinned", action="store_true",
                    help="run even if the installed packages differ from requirements.txt "
                         "(the output will then not be byte-identical to the pinned environment's)")
    args = ap.parse_args(argv)

    if not args.list:
        problems = environment_problems()
        if problems:
            print("This Python is not the pinned fixture environment:\n  " + "\n  ".join(problems), file=sys.stderr)
            if not args.allow_unpinned:
                print("Use tools/fixtures/.venv/bin/python (create it with: python3.13 -m venv tools/fixtures/.venv && "
                      "tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt), "
                      "or pass --allow-unpinned if you accept different bytes.", file=sys.stderr)
                return 2
            print("continuing because of --allow-unpinned", file=sys.stderr)

    try:
        from fixturegen import GENERATOR_VERSION
        from fixturegen.build import LOG_NAME, MANIFEST_NAME, generate, write_json, write_manifest
        from fixturegen.catalog import all_fixtures
        from fixturegen.selftest import run_selftest
    except ImportError as e:
        print(f"error: {e}\nRun this with the fixture virtualenv: tools/fixtures/.venv/bin/python "
              f"(create it with: python3.13 -m venv tools/fixtures/.venv && "
              f"tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt)", file=sys.stderr)
        return 2

    catalogue = all_fixtures()
    if args.list:
        for fx in catalogue:
            print(f"{fx.name:30s} {fx.kind:14s} {'quick' if fx.quick else '     '}  {fx.description}")
        return 0

    lines = run_selftest()
    if args.selftest:
        print("\n".join(lines))
        print(f"self-test passed ({len(lines)} checks)")
        return 0

    names = {fx.name for fx in catalogue}
    unknown = [n for n in args.only if n not in names]
    if unknown:
        print(f"error: unknown fixture(s): {', '.join(unknown)} (see --list)", file=sys.stderr)
        return 2
    chosen = [fx for fx in catalogue if (not args.only or fx.name in args.only) and (not args.quick or fx.quick)]
    if not chosen:
        print("error: nothing to generate with these options", file=sys.stderr)
        return 2

    print(f"fixture generator {GENERATOR_VERSION}: self-test passed ({len(lines)} checks); "
          f"generating {len(chosen)} of {len(catalogue)} fixtures into {args.out}")
    log = generate(chosen, args.out)
    manifest = write_manifest(args.out, log["skipped"])
    write_json(os.path.join(args.out, LOG_NAME), log)
    print(f"done in {log['totalSeconds']:.1f} s: {len(log['fixtures'])} written, {len(log['skipped'])} skipped; "
          f"manifest lists {manifest['presentCount']} of {manifest['fixtureCount']} fixtures as present")
    print(f"manifest: {os.path.join(args.out, MANIFEST_NAME)}")
    print("next: tools/fixtures/.venv/bin/python tools/fixtures/verify.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
