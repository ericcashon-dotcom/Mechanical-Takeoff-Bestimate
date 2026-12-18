#!/usr/bin/env python3
"""B4 analysis: how faithfully does the screen show the level-0 scan at 1 sheet px = 1 device px?

For every screenshot listed in tmp/dpr/shots.json: take a 640 x 400 device-px window in the middle of the
canvas, find the integer offset into the level-0 raster that best matches it, and report
  exact   share of pixels identical to the source (source is bilevel 0/255)
  grey    share of pixels that are neither 0 nor 255 (any resampling blur creates grey)
  meanAbs mean absolute difference to the source at the best offset
Pixels covered by coloured geometry / labels are masked out (the scan is grey, all overlay colours are chromatic).
Also writes 3x nearest-neighbour enlarged crops to results/crops/.
"""
import json, math, os, sys
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
shots = json.load(open(os.path.join(ROOT, 'tmp/dpr/shots.json')))
tiles = os.path.join(ROOT, 'tmp/tiles/e-box/0')

def source_patch(x0, y0, w, h):
    out = np.full((h, w), 255, np.uint8)
    for r in range(y0 // 512, (y0 + h - 1) // 512 + 1):
        for c in range(x0 // 512, (x0 + w - 1) // 512 + 1):
            t = np.asarray(Image.open(os.path.join(tiles, f'{c}_{r}.png')).convert('L'))
            tx0, ty0 = c * 512, r * 512
            ax0, ay0 = max(x0, tx0), max(y0, ty0)
            ax1, ay1 = min(x0 + w, tx0 + t.shape[1]), min(y0 + h, ty0 + t.shape[0])
            if ax1 > ax0 and ay1 > ay0:
                out[ay0 - y0:ay1 - y0, ax0 - x0:ax1 - x0] = t[ay0 - ty0:ay1 - ty0, ax0 - tx0:ax1 - tx0]
    return out

res = []
for s in shots:
    img = np.asarray(Image.open(s['file']).convert('RGB')).astype(np.int16)
    st = s['state']; dpr = s['dpr']
    # device px of host centre
    hx = (st['host']['x'] + st['host']['w'] / 2) * dpr
    hy = (st['host']['y'] + st['host']['h'] / 2) * dpr
    W, H = 640, 400
    X0, Y0 = int(round(hx - W / 2)), int(round(hy - H / 2))
    win = img[Y0:Y0 + H, X0:X0 + W]
    grey = win.mean(axis=2)
    chroma = win.max(axis=2) - win.min(axis=2)
    mask = chroma > 8
    # dilate the mask by 2 px
    m = mask.copy()
    for dy in (-2, -1, 0, 1, 2):
        for dx in (-2, -1, 0, 1, 2):
            m |= np.roll(np.roll(mask, dy, 0), dx, 1)
    keep = ~m
    # expected sheet coordinate of the window's top-left device pixel (centre of pixel)
    v = st['view']; z = v['zoom']; sc = st['scale']['x']
    # device px -> CSS px relative to host -> sheet
    def dev_to_sheet(X, Y):
        cssx = X / dpr - st['host']['x']; cssy = Y / dpr - st['host']['y']
        return v['cx'] + (cssx - st['vp']['width'] / 2) / z, v['cy'] + (cssy - st['vp']['height'] / 2) / z
    sx, sy = dev_to_sheet(X0 + 0.5, Y0 + 0.5)
    # the window spans W device px = W/dpr css px = W/(dpr*z) sheet px
    span = W / (dpr * z)
    best = None
    if abs(span - W) < 1.0:  # 1:1 expected: integer offset search
        bx, by = int(math.floor(sx)), int(math.floor(sy))
        src = source_patch(bx - 6, by - 6, W + 12, H + 12).astype(np.int16)
        for oy in range(0, 13):
            for ox in range(0, 13):
                d = np.abs(src[oy:oy + H, ox:ox + W] - grey)[keep]
                ma = d.mean()
                if best is None or ma < best[0]:
                    best = (ma, ox - 6, oy - 6, (d < 1).mean())
    g = grey[keep]
    row = {'name': s['name'], 'dpr': dpr, 'mode': s['mode'], 'snap': s['snap'], 'backing': st['canvas'], 'hostDevice': [round(st['host']['w'] * dpr, 2), round(st['host']['h'] * dpr, 2)],
           'scale': st['scale'], 'sheetPxPerDevicePx': round(1 / (z * dpr), 4),
           'greyShare': round(float(((g > 0.5) & (g < 254.5)).mean()), 4),
           'exactShare': round(float(best[3]), 4) if best else None, 'meanAbsDiff': round(float(best[0]), 2) if best else None,
           'bestOffset': [best[1], best[2]] if best else None, 'maskedShare': round(float(m.mean()), 3)}
    res.append(row)
    print(json.dumps(row))
    crop = np.asarray(Image.open(s['file']).convert('RGB'))[Y0 + H // 2 - 70:Y0 + H // 2 + 50, X0 + W // 2 - 160:X0 + W // 2 + 40]
    Image.fromarray(crop).resize((crop.shape[1] * 3, crop.shape[0] * 3), Image.NEAREST).save(os.path.join(ROOT, 'results/crops', f"{s['name']}.png"))
json.dump(res, open(os.path.join(ROOT, 'results/b4-dpr.json'), 'w'), indent=1)
