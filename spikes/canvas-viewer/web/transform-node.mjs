// GENERATED copy of the transform section of viewer.js for Node tests.
// ---------------------------------------------------------------- transform
const R = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0], 180: [-1, 0, 0, -1], 270: [0, -1, 1, 0] }; // [a,b,c,d]: X=a·x+c·y, Y=b·x+d·y
export function sheetToScreen(v, vp, x, y) {
  const [a, b, c, d] = R[v.rotation]; const dx = x - v.cx, dy = y - v.cy;
  return [(a * dx + c * dy) * v.zoom + vp.width / 2, (b * dx + d * dy) * v.zoom + vp.height / 2];
}
export function screenToSheet(v, vp, X, Y) {
  const [a, b, c, d] = R[v.rotation]; const sx = (X - vp.width / 2) / v.zoom, sy = (Y - vp.height / 2) / v.zoom;
  return [a * sx + b * sy + v.cx, c * sx + d * sy + v.cy]; // R⁻¹ = Rᵀ
}
export function zoomAt(v, vp, X, Y, f, min = 0.02, max = 16) {
  const z = Math.min(Math.max(v.zoom * f, min), max);
  if (z === v.zoom) return v;
  const [sx, sy] = screenToSheet(v, vp, X, Y); const k = v.zoom / z;
  return { zoom: z, rotation: v.rotation, cx: sx + (v.cx - sx) * k, cy: sy + (v.cy - sy) * k };
}
export function panBy(v, dX, dY) {
  const [a, b, c, d] = R[v.rotation]; const ux = dX / v.zoom, uy = dY / v.zoom;
  return { ...v, cx: v.cx - (a * ux + b * uy), cy: v.cy - (c * ux + d * uy) };
}
export function rotateBy(v, q) { return { ...v, rotation: (((v.rotation + 90 * q) % 360) + 360) % 360 }; }
