#!/usr/bin/env python3
"""Do the truth points land on their marks when pdf.js draws the page?

verify.py proves the truth files against MuPDF and poppler. The app itself is planned to draw
PDFs with pdf.js, and renderers do not all put a scanned image on exactly the same pixels
(poppler's Splash backend stretches it by one pixel, see the README). This optional check
closes that gap: it draws every PDF fixture page with pdf.js in headless Chromium, at the
page's own resolution, and measures every mark with verify.py's mark finder and verify.py's
limits. It is separate from verify.py because it needs Node, Playwright and an installed
pdfjs-dist, none of which the generator needs.

    tools/fixtures/.venv/bin/python tools/fixtures/check_pdfjs.py --pdfjs path/to/node_modules/pdfjs-dist

Without --pdfjs it looks for node_modules/pdfjs-dist at the top of the repository, so that
it tests the copy of pdf.js the app ships. Exit code 0 = every check passed, 1 = a check
failed, 2 = could not run (no Node, no Playwright, no pdfjs-dist, no fixtures).

What is checked, per PDF fixture:
  * it opens (with its user password if it has one) and has the page count the truth states;
  * a fixture with a user password does NOT open without it;
  * each page's size at scale dpi/72 and its /Rotate are what the truth states;
  * the canvas was really drawn (a canvas too large for the browser reads back as
    transparent black with no error at all; pages above --max-canvas-mp are therefore drawn
    at half resolution and reported as such);
  * every truth point has a mark, each within verify.TOL_MARK_PX of its truth coordinate, and
    the mean error is within verify.TOL_BIAS_PX;
  * blank pages come out blank.
Deliberately broken files (truncated.pdf, not-a-pdf.pdf) are reported, never judged: what a
viewer does with them is its own business.
"""
from __future__ import annotations

import argparse
import base64
import json
import math
import os
import shutil
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import verify  # noqa: E402  (the mark finder and the limits live there, on purpose: one definition)

ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))


def build_jobs(directory: str, only: list[str], use_wasm: bool, max_canvas_px: float):
    manifest = json.load(open(os.path.join(directory, "manifest.json"), encoding="utf-8"))
    jobs, pages, truths = [], {}, {}
    for entry in manifest["fixtures"]:
        name = entry["name"]
        if not name.endswith(".pdf") or (only and name not in only) or not entry.get("present", True):
            continue
        truth = json.load(open(os.path.join(directory, name + ".truth.json"), encoding="utf-8"))
        truths[name] = truth
        enc = truth.get("encryption") or {}
        job = {"name": name, "password": enc.get("userPassword") or None, "useWasm": use_wasm, "pages": []}
        for page in truth.get("pages") or []:
            wpt, hpt = page["displayedSizePt"]
            img = page.get("image")
            dpi = float(img["dpi"]) if img else 300.0
            note = ""
            if wpt * hpt * (dpi / 72.0) ** 2 > max_canvas_px:
                dpi /= 2.0
                note = "HALF native resolution"
            scale = dpi / 72.0
            clear = (page.get("markClearRadiusPt") or 0.0) * scale
            pts = [(p["name"], p["xFrac"] * wpt * scale, p["yFrac"] * hpt * scale) for p in page.get("points", [])]
            job["pages"].append({"index": page["index"], "scale": scale, "half": int(math.ceil(clear)) + 8,
                                 "points": [[x, y] for _, x, y in pts]})
            pages[(name, page["index"])] = {
                "pts": pts, "clear": clear, "w": wpt * scale, "h": hpt * scale, "dpi": dpi, "note": note,
                "rotate": page.get("rotate") or 0, "blank": page.get("blank"),
                "what": (img or {}).get("filter") or ("vector" if page.get("vector") else "no content")}
        jobs.append(job)
        if job["password"]:
            jobs.append({"name": name, "password": None, "useWasm": use_wasm, "pages": [], "withoutPassword": True})
    return jobs, pages, truths


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Check the fixture truth under pdf.js (optional; see the module docstring).")
    ap.add_argument("--dir", default=verify.DEFAULT_DIR, help="fixture directory (default: fixtures/generated)")
    ap.add_argument("--pdfjs", default=None, help="an installed pdfjs-dist package directory (default: <repo>/node_modules/pdfjs-dist)")
    ap.add_argument("--only", action="append", default=[], metavar="NAME", help="check only this fixture (repeatable)")
    ap.add_argument("--no-wasm", action="store_true", help="tell pdf.js not to use its WebAssembly decoders (useWasm: false)")
    ap.add_argument("--max-canvas-mp", type=float, default=200.0,
                    help="pages with more megapixels than this are drawn at half resolution (default 200)")
    args = ap.parse_args(argv)

    directory = os.path.abspath(args.dir)
    pdfjs = os.path.abspath(args.pdfjs or os.path.join(ROOT, "node_modules", "pdfjs-dist"))
    if not os.path.isfile(os.path.join(directory, "manifest.json")):
        print(f"no manifest.json in {directory}: run generate.py first")
        return 2
    if not os.path.isfile(os.path.join(pdfjs, "build", "pdf.mjs")):
        print(f"no pdfjs-dist at {pdfjs} (looked for build/pdf.mjs): pass --pdfjs DIR")
        return 2
    if not shutil.which("node"):
        print("node is not on PATH")
        return 2

    jobs, pages, truths = build_jobs(directory, args.only, not args.no_wasm, args.max_canvas_mp * 1e6)
    if not jobs:
        print("no PDF fixtures selected")
        return 2
    tmp = os.path.join(directory, ".pdfjs-tmp")
    os.makedirs(tmp, exist_ok=True)
    try:
        jpath, opath = os.path.join(tmp, "jobs.json"), os.path.join(tmp, "out.json")
        with open(jpath, "w", encoding="utf-8") as f:
            json.dump(jobs, f)
        r = subprocess.run(["node", os.path.join(HERE, "check_pdfjs_render.cjs"), pdfjs, directory, jpath, opath],
                           capture_output=True, text=True, timeout=3600)
        if r.returncode != 0:
            print("the pdf.js helper failed (is Playwright installed?):")
            print(r.stderr[-3000:])
            return 2
        out = json.load(open(opath, encoding="utf-8"))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"check_pdfjs.py: pdf.js {out['pdfjs']} in Chromium {out['chromium']}; WebAssembly decoders "
          f"{'off' if args.no_wasm else 'on'}; fixtures in {directory}")
    print(f"limits (from verify.py): mark centre {verify.TOL_MARK_PX} px, mean bias {verify.TOL_BIAS_PX} px")
    problems: list[str] = []
    total, worst, npages = 0, 0.0, 0
    for asked, job in zip(jobs, out["jobs"]):
        name = job["name"]
        truth = truths[name]
        err = job.get("error")
        if asked.get("withoutPassword"):
            ok = bool(err) and err.startswith("PasswordException")
            print(f"{'ok  ' if ok else 'FAIL'} {name}: without the password: {err or 'OPENED'}")
            if not ok:
                problems.append(f"{name}: opened without its user password, or failed for another reason")
            continue
        if truth["kind"] == "broken":
            print(f"info {name}: deliberately broken file: {err or 'pdf.js OPENED it, %s page(s)' % job.get('numPages')}")
            continue
        if err:
            print(f"FAIL {name}: {err}")
            problems.append(f"{name}: does not open: {err}")
            continue
        bad_before = len(problems)
        if job["numPages"] != truth["pageCount"]:
            problems.append(f"{name}: {job['numPages']} pages, truth says {truth['pageCount']}")
        lines = []
        for rec in job["pages"]:
            m = pages[(name, rec["index"])]
            tag = f"page {rec['index'] + 1}"
            npages += 1
            if rec.get("error"):
                problems.append(f"{name} {tag}: render error: {rec['error']}")
                lines.append(f"       {tag}: RENDER ERROR {rec['error']}")
                continue
            if abs(rec["vpWidth"] - m["w"]) > 1e-6 or abs(rec["vpHeight"] - m["h"]) > 1e-6:
                problems.append(f"{name} {tag}: pdf.js page is {rec['vpWidth']:.4f} x {rec['vpHeight']:.4f} px, truth says {m['w']:.4f} x {m['h']:.4f}")
            if rec["rotate"] != m["rotate"]:
                problems.append(f"{name} {tag}: pdf.js reports /Rotate {rec['rotate']}, truth says {m['rotate']}")
            if rec["minAlpha"] != 255:
                problems.append(f"{name} {tag}: the {rec['width']}x{rec['height']} canvas was not drawn (it reads back transparent); "
                                f"lower --max-canvas-mp")
            head = (f"       {tag}: {m['what']}, {rec['width']}x{rec['height']} px @ {m['dpi']:g} DPI"
                    f"{' (' + m['note'] + ')' if m['note'] else ''}, /Rotate {rec['rotate']}")
            if not m["pts"]:
                if m["blank"] and rec["darkShare"] != 0:
                    problems.append(f"{name} {tag}: truth says blank, pdf.js drew something")
                lines.append(f"{head}; blank page, non-white share {rec['darkShare']:.5f}")
                continue
            gray = np.full((rec["height"], rec["width"]), 255, dtype=np.uint8)
            n = rec["n"]
            for x0, y0, b in rec["windows"]:
                gray[y0:y0 + n, x0:x0 + n] = np.frombuffer(base64.b64decode(b), dtype=np.uint8).reshape(n, n)
            s = verify.measure_points(gray, m["pts"], m["clear"])
            total += s["n"] - len(s["missing"])
            worst = max(worst, s["max"])
            if s["missing"]:
                problems.append(f"{name} {tag}: no mark found for {len(s['missing'])} of {s['n']} points, e.g. {s['missing'][:4]}")
            if s["over"]:
                problems.append(f"{name} {tag}: {len(s['over'])} marks further than {verify.TOL_MARK_PX} px from the truth, e.g. {s['over'][:4]}")
            if max(abs(s["meanDx"]), abs(s["meanDy"])) > verify.TOL_BIAS_PX:
                problems.append(f"{name} {tag}: mean error ({s['meanDx']:+.3f}, {s['meanDy']:+.3f}) px exceeds {verify.TOL_BIAS_PX}")
            lines.append(f"{head}; found {s['n'] - len(s['missing'])} of {s['n']} marks, max {s['max']:.3f} px, rms {s['rms']:.3f}, "
                         f"bias ({s['meanDx']:+.3f}, {s['meanDy']:+.3f}), fit scale {(s['fitScale'] - 1) * 1e6:+.0f} ppm")
        print(f"{'ok  ' if len(problems) == bad_before else 'FAIL'} {name}: {job['numPages']} page(s)")
        print("\n".join(lines))
    print("pdf.js files the page asked for: " + ", ".join(out.get("pdfjsFiles", [])))
    notes = [c for c in out["console"] if not c.startswith("log:")]
    if notes:
        print(f"browser console: {len(notes)} warning/error message(s), e.g. {notes[:3]}")
    for p in problems:
        print("PROBLEM:", p)
    print(f"RESULT: {'PASSED' if not problems else 'FAILED'}: {total} truth points on {npages} pages measured under pdf.js; "
          f"worst mark error {worst:.3f} px (limit {verify.TOL_MARK_PX}); {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
