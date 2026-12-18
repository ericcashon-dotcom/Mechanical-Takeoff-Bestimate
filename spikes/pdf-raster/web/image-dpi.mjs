// image-dpi.mjs — reads the scan resolution an image file DECLARES, from its header bytes only.
// Spike code, written from the format specs (PNG pHYs; JFIF APP0; EXIF APP1 = TIFF IFD0 tags 282/283/296;
// TIFF tags 282/283/296). Returns { xDpi, yDpi, source } or { xDpi: null, source: 'none', note }.
const u16 = (v, o, le) => v.getUint16(o, le), u32 = (v, o, le) => v.getUint32(o, le);

function tiffRes(view, base, ifdOffset, le) {
  // walk IFD0 entries for XResolution(282) YResolution(283) ResolutionUnit(296)
  const n = u16(view, base + ifdOffset, le);
  const tags = {};
  for (let i = 0; i < n; i++) {
    const e = base + ifdOffset + 2 + i * 12;
    const tag = u16(view, e, le), type = u16(view, e + 2, le);
    if (tag === 282 || tag === 283) { if (type !== 5) continue; const off = u32(view, e + 8, le); tags[tag] = u32(view, base + off, le) / u32(view, base + off + 4, le); }
    if (tag === 296) tags[296] = u16(view, e + 8, le);
  }
  if (!tags[282]) return null;
  const unit = tags[296] ?? 2; // TIFF default unit = inch
  const k = unit === 3 ? 2.54 : unit === 2 ? 1 : null;
  if (k === null) return { xDpi: null, source: 'tiff-tags', note: 'ResolutionUnit=none (aspect only)', raw: tags };
  return { xDpi: tags[282] * k, yDpi: (tags[283] ?? tags[282]) * k, source: 'tiff-tags', unit };
}

export function readDpi(buf) {
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    let o = 8;
    while (o + 8 <= b.length) {
      const len = u32(v, o, false), type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
      if (type === 'pHYs') { const px = u32(v, o + 8, false), py = u32(v, o + 12, false), unit = b[o + 16]; if (unit !== 1) return { xDpi: null, source: 'png-pHYs', note: 'unit unknown (aspect only)' }; return { xDpi: px * 0.0254, yDpi: py * 0.0254, source: 'png-pHYs', ppm: [px, py] }; }
      if (type === 'IDAT' || type === 'IEND') break;
      o += 12 + len;
    }
    return { xDpi: null, source: 'none', note: 'PNG without pHYs' };
  }
  // JPEG: prefer a JFIF density with real units, then EXIF
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2, jfif = null, exif = null;
    while (o + 4 <= b.length && b[o] === 0xff) {
      const m = b[o + 1], len = u16(v, o + 2, false);
      if (m === 0xda || m === 0xd9) break;
      if (m === 0xe0 && String.fromCharCode(...b.subarray(o + 4, o + 8)) === 'JFIF') {
        const units = b[o + 11], xd = u16(v, o + 12, false), yd = u16(v, o + 14, false);
        jfif = units === 1 ? { xDpi: xd, yDpi: yd, source: 'jfif' } : units === 2 ? { xDpi: xd * 2.54, yDpi: yd * 2.54, source: 'jfif(dots/cm)' } : { xDpi: null, source: 'jfif', note: 'units=0 (aspect only)' };
      }
      if (m === 0xe1 && String.fromCharCode(...b.subarray(o + 4, o + 8)) === 'Exif') {
        const t = o + 10; const le = b[t] === 0x49; exif = tiffRes(v, t, u32(v, t + 4, le), le);
        if (exif) exif.source = 'exif';
      }
      o += 2 + len;
    }
    if (jfif && jfif.xDpi) return jfif;
    if (exif && exif.xDpi) return exif;
    return jfif || exif || { xDpi: null, source: 'none', note: 'JPEG without density' };
  }
  // TIFF
  if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) {
    const le = b[0] === 0x49;
    return tiffRes(v, 0, u32(v, 4, le), le) || { xDpi: null, source: 'none', note: 'TIFF without resolution tags' };
  }
  return { xDpi: null, source: 'none', note: 'unknown format' };
}
