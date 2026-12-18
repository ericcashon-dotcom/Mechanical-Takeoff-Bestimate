#!/usr/bin/env python3
"""B5 analysis: zoomed-out quality of the tile pyramid against an ideal area-average of the level-0 scan.

For every out-* screenshot in tmp/smooth/shots.json:
  meanInk      mean darkness (255 - v) over the sheet, rendered;   idealMeanInk the same for the ideal
  inkVisible   median darkness of device pixels whose footprint on level 0 contains ANY ink
               ("is a thin scan line still visible here?"); ideal for comparison
  dark<200     share of sheet pixels darker than 200 (visibly marked), rendered vs ideal
  mae          mean |rendered - ideal| over the sheet (alignment to +-1 px searched)
"""
import json, math, os
import numpy as np
from PIL import Image, ImageDraw
Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
shots = json.load(open(os.path.join(ROOT, 'tmp/smooth/shots.json')))
T = os.path.join(ROOT, 'tmp/tiles/e-box/0')
info = json.load(open(os.path.join(ROOT, 'tmp/tiles/e-box/info.json')))
W0, H0 = info['width'], info['height']
L0 = np.zeros((H0, W0), np.uint8)
for r in range(math.ceil(H0 / 512)):
    for c in range(math.ceil(W0 / 512)):
        t = np.asarray(Image.open(os.path.join(T, f'{c}_{r}.png')).convert('L'))
        L0[r * 512:r * 512 + t.shape[0], c * 512:c * 512 + t.shape[1]] = t
img0 = Image.fromarray(L0)
cache = {}
def ideal(z):
    if z not in cache:
        w, h = round(W0 * z), round(H0 * z)
        avg = np.asarray(img0.resize((w, h), Image.BOX)).astype(np.float32)
        # "any ink in footprint": block-min over ceil(1/z) blocks, then nearest-resize
        k = math.ceil(1 / z)
        hh, ww = (H0 // k) * k, (W0 // k) * k
        mn = L0[:hh, :ww].reshape(hh // k, k, ww // k, k).min(axis=(1, 3))
        anyink = np.asarray(Image.fromarray((mn < 128).astype(np.uint8) * 255).resize((w, h), Image.NEAREST)) > 0
        cache[z] = (avg, anyink)
    return cache[z]
rows = []
for s in shots:
    if not s['name'].startswith('out-'):
        continue
    st = s['state']; v = st['view']; vp = st['vp']; z = v['zoom']
    X0 = (0 - v['cx']) * z + vp['width'] / 2; Y0 = (0 - v['cy']) * z + vp['height'] / 2
    avg, anyink = ideal(z)
    g = np.asarray(Image.open(s['file']).convert('L')).astype(np.float32)
    h, w = avg.shape
    best = None
    for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
            x0, y0 = int(round(X0)) + ox, int(round(Y0)) + oy
            reg = g[y0 + 3:y0 + h - 3, x0 + 3:x0 + w - 3]
            ref = avg[3:h - 3, 3:w - 3]
            if reg.shape != ref.shape:
                continue
            mae = float(np.abs(reg - ref).mean())
            if best is None or mae < best[0]:
                best = (mae, reg, ref, anyink[3:h - 3, 3:w - 3])
    mae, reg, ref, ink = best
    row = {'name': s['name'], 'zoom': round(z, 4), 'meanInk': round(float((255 - reg).mean()), 2), 'idealMeanInk': round(float((255 - ref).mean()), 2),
           'inkVisible': round(float(np.median(255 - reg[ink])), 1), 'idealInkVisible': round(float(np.median(255 - ref[ink])), 1),
           'dark200': round(float((reg < 200).mean()), 4), 'idealDark200': round(float((ref < 200).mean()), 4), 'mae': round(mae, 2),
           'jsMedianMs': s['renderJs']['median']}
    rows.append(row); print(json.dumps(row))
json.dump(rows, open(os.path.join(ROOT, 'results/b5-smooth-quality.json'), 'w'), indent=1)

# crops for eyeballing
def crop(name, box, scale):
    p = os.path.join(ROOT, 'tmp/smooth', name + '.png')
    im = Image.open(p).convert('RGB').crop(box)
    return name, im.resize((im.width * scale, im.height * scale), Image.NEAREST)
def sheet(items, out):
    wmax = max(i.width for _, i in items); h = sum(i.height + 18 for _, i in items)
    o = Image.new('RGB', (wmax, h), 'white'); d = ImageDraw.Draw(o); y = 0
    for n, i in items:
        d.text((3, y + 3), n, fill='black'); o.paste(i, (0, y + 18)); y += i.height + 18
    o.save(os.path.join(ROOT, 'results/crops', out))
sheet([crop(n, (500, 300, 700, 420), 3) for n in ['out-fit-box-low-bias0', 'out-fit-min-low-bias0', 'out-fit-pmean-low-bias0', 'out-fit-box-high-bias-1']], 'smooth-out-fit.png')
sheet([crop(n, (550, 350, 750, 450), 3) for n in ['out-z02-box-low-bias0', 'out-z02-min-low-bias0', 'out-z02-pmean-low-bias0']], 'smooth-out-z02.png')
sheet([crop(n, (500, 330, 700, 430), 2) for n in ['in-z4-off', 'in-z4-low', 'in-z4-high', 'in-z16-off', 'in-z16-low']], 'smooth-in.png')
