// 2D 多边形几何工具，单位均为毫米
import type { Pt, Polygon } from './types';

export function pt(x: number, y: number): Pt {
  return { x, y };
}

export function centroid(poly: Polygon): Pt {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / poly.length, y: y / poly.length };
}

/** 有符号面积（逆时针为正） */
export function signedArea(poly: Polygon): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function polygonArea(poly: Polygon): number {
  return Math.abs(signedArea(poly));
}

/** 保证多边形为逆时针 */
export function ensureCCW(poly: Polygon): Polygon {
  return signedArea(poly) < 0 ? [...poly].reverse() : poly;
}

export function ensureCW(poly: Polygon): Polygon {
  return signedArea(poly) > 0 ? [...poly].reverse() : poly;
}

export function bbox(poly: Polygon): { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function translate(poly: Polygon, dx: number, dy: number): Polygon {
  return poly.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** 绕质心缩放 */
export function scalePolygon(poly: Polygon, factor: number): Polygon {
  const c = centroid(poly);
  return poly.map((p) => ({ x: c.x + (p.x - c.x) * factor, y: c.y + (p.y - c.y) * factor }));
}

/** 旋转（弧度，绕原点） */
export function rotate(poly: Polygon, angle: number): Polygon {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return poly.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

/** x 轴镜像 */
export function mirrorX(poly: Polygon): Polygon {
  return poly.map((p) => ({ x: -p.x, y: p.y }));
}

/** 完整仿射变换：(可选镜像) -> 旋转 -> 平移 */
export function transformPiece(
  poly: Polygon,
  x: number,
  y: number,
  angle: number,
  flipped: boolean,
): Polygon {
  let out = flipped ? mirrorX(poly) : poly;
  out = rotate(out, angle);
  return translate(out, x, y);
}

/** 把多边形坐标原点平移到质心 */
export function centerOnCentroid(poly: Polygon): Polygon {
  const c = centroid(poly);
  return translate(poly, -c.x, -c.y);
}

// ---------- 点与多边形 ----------
export function pointInPolygon(p: Pt, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    if (pi.y > p.y !== pj.y > p.y && p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** 点是否在多边形内或边上（距离判定用于边缘格） */
export function pointInOrOn(p: Pt, poly: Polygon, eps = 1e-9): boolean {
  if (pointInPolygon(p, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (distToSegment(p, a, b) <= eps) return true;
  }
  return false;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 线段相交（不含共线） */
export function segmentsIntersect(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x);
  if (Math.abs(d) < 1e-12) return false;
  const t = ((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d;
  const u = ((b1.x - a1.x) * (a2.y - a1.y) - (b1.y - a1.y) * (a2.x - a1.x)) / d;
  return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
}

/** 两多边形是否相交（边相交或互相包含） */
export function polygonsIntersect(a: Polygon, b: Polygon): boolean {
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (segmentsIntersect(a1, a2, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return pointInPolygon(a[0], b) || pointInPolygon(b[0], a);
}

/** 两多边形间距（0 表示接触/相交） */
export function polygonGap(a: Polygon, b: Polygon): number {
  if (polygonsIntersect(a, b)) return 0;
  let min = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const d = distToSegment(a1, b[j], b[(j + 1) % b.length]);
      if (d < min) min = d;
      const d2 = distToSegment(b[j], a1, a2);
      if (d2 < min) min = d2;
    }
  }
  return min;
}

/** 多边形周长 */
export function perimeter(poly: Polygon): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    p += Math.hypot(
      poly[(i + 1) % poly.length].x - poly[i].x,
      poly[(i + 1) % poly.length].y - poly[i].y,
    );
  }
  return p;
}

/** 凸包（Andrew monotone chain） */
export function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => (a.x - b.x || a.y - b.y));
  if (pts.length <= 1) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// ---------- 圆 / 椭圆 / 圆角矩形（造数据与手工标注用） ----------
export function circlePolygon(cx: number, cy: number, r: number, segments = 24): Polygon {
  const out: Polygon = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return out;
}

export function ellipsePolygon(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  segments = 28,
  rot = 0,
): Polygon {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const out: Polygon = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const ex = Math.cos(a) * rx;
    const ey = Math.sin(a) * ry;
    out.push({ x: cx + ex * c - ey * s, y: cy + ex * s + ey * c });
  }
  return out;
}

/** 圆角矩形（裁片常见外形），返回逆时针多边形 */
export function roundedRect(w: number, h: number, r: number, arcSeg = 6): Polygon {
  const hw = w / 2;
  const hh = h / 2;
  r = Math.min(r, hw, hh);
  const corners: [number, number, number][] = [
    [hw - r, -hh + r, -Math.PI / 2],
    [hw - r, hh - r, 0],
    [-hw + r, hh - r, Math.PI / 2],
    [-hw + r, -hh + r, Math.PI],
  ];
  const out: Polygon = [];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= arcSeg; i++) {
      const a = a0 + (i / arcSeg) * (Math.PI / 2);
      out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
  }
  return ensureCCW(out);
}

/** 带软包弧度的坐垫面：微鼓四边的圆角矩形 */
export function bulgedRect(w: number, h: number, r: number, bulge: number, seg = 10): Polygon {
  const base = roundedRect(w, h, r, seg);
  return base.map((p) => {
    const nx = p.x / (w / 2);
    const ny = p.y / (h / 2);
    // 向法线方向轻微外鼓
    const k = bulge * (1 - nx * nx) * (1 - ny * ny);
    const len = Math.hypot(p.x, p.y) || 1;
    return { x: p.x + (p.x / len) * k, y: p.y + (p.y / len) * k };
  });
}

/** 多边形简化（等距抽点），用于 DXF 导出前降点数 */
export function simplify(poly: Polygon, maxPoints: number): Polygon {
  if (poly.length <= maxPoints) return poly;
  const step = poly.length / maxPoints;
  const out: Polygon = [];
  for (let i = 0; i < maxPoints; i++) out.push(poly[Math.floor(i * step)]);
  return out;
}
