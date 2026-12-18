#!/usr/bin/env python3
"""B7c: rotate each rotated screenshot back (numpy rot90, exact) and compare with the rotation-0 shot."""
import json, os
import numpy as np
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rows = json.load(open(os.path.join(ROOT, 'tmp/rot/shots.json')))
ref = {}
out = []
for r in rows:
    a = np.asarray(Image.open(r['file']).convert('RGB')).astype(np.int16)
    # view rotation R clockwise on screen -> undo with R/90 counter-clockwise quarter turns
    b = np.rot90(a, k=r['rot'] // 90)
    if r['rot'] == 0:
        ref[r['z']] = b; continue
    d = np.abs(b - ref[r['z']]).max(axis=2)
    # the screen centre (400,400) maps to the same sheet point; an exact quarter turn of an 800 px square about
    # its centre maps pixel centres onto pixel centres, so any shift shows up as a difference
    best = None
    for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
            dd = np.abs(np.roll(np.roll(b, oy, 0), ox, 1)[4:-4, 4:-4] - ref[r['z']][4:-4, 4:-4]).max(axis=2)
            m = float((dd > 40).mean())
            if best is None or m < best[0]: best = (m, ox, oy, float(dd.mean()))
    row = {'zoom': r['z'], 'rotation': r['rot'], 'shareDiff>40_at0': round(float((d[4:-4, 4:-4] > 40).mean()), 5), 'meanDiff_at0': round(float(d.mean()), 3), 'bestShift': [best[1], best[2]], 'shareDiff>40_best': round(best[0], 5)}
    out.append(row); print(json.dumps(row))
json.dump(out, open(os.path.join(ROOT, 'results/b7c-rotation.json'), 'w'), indent=1)
