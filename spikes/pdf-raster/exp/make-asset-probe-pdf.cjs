// Writes tmp/gen/asset-probe.pdf: a tiny hand-made PDF that needs the asset folders the fixtures do not
// exercise: a DeviceCMYK image (pdf.js converts CMYK through its ICC/qcms path) and text in a
// NON-embedded CID font addressed through a predefined Adobe CMap (UniJIS-UCS2-H), which needs cmaps/.
// Also a non-embedded Helvetica line (standard_fonts/). Synthetic, no real content.
'use strict';
const fs = require('fs');
const path = require('path');
const W = 64, H = 64;
const cmyk = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; cmyk[i] = x * 4; cmyk[i + 1] = y * 4; cmyk[i + 2] = 128; cmyk[i + 3] = (x + y) % 16 === 0 ? 255 : 0; }
const content = Buffer.from([
  'q 200 0 0 200 50 250 cm /Im1 Do Q',
  'BT /F1 36 Tf 50 180 Td (Helvetica 1/2" = 1\'-0") Tj ET',
  // UTF-16BE code units for "PIPE 12" through UniJIS-UCS2-H (2-byte codes)
  'BT /F2 48 Tf 50 100 Td <0050004900500045002000310032> Tj ET',
].join('\n'));
const objs = [];
objs[1] = '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /D /P (AP-) /St 7 >>] >> >>';
objs[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
objs[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 500] /UserUnit 2 /Resources << /XObject << /Im1 4 0 R >> /Font << /F1 6 0 R /F2 7 0 R >> >> /Contents 5 0 R >>';
objs[4] = { dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Length ${cmyk.length} >>`, data: cmyk };
objs[5] = { dict: `<< /Length ${content.length} >>`, data: content };
objs[6] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
objs[7] = '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [8 0 R] >>';
objs[8] = '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 9 0 R /DW 1000 >>';
objs[9] = '<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>';
const parts = [Buffer.from('%PDF-1.6\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
const offs = [];
let len = parts[0].length;
for (let i = 1; i < objs.length; i++) {
  offs[i] = len;
  const o = objs[i];
  const b = typeof o === 'string' ? Buffer.from(`${i} 0 obj\n${o}\nendobj\n`, 'latin1') : Buffer.concat([Buffer.from(`${i} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
  parts.push(b); len += b.length;
}
let xref = `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
for (let i = 1; i < objs.length; i++) xref += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
parts.push(Buffer.from(xref + `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`, 'latin1'));
const out = path.join(__dirname, '..', 'tmp', 'gen', 'asset-probe.pdf');
fs.writeFileSync(out, Buffer.concat(parts));
console.log('wrote', out);
