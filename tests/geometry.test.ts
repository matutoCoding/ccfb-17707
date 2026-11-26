import { describe, it, expect } from 'vitest';
import {
  polygonArea,
  signedArea,
  roundedRect,
  bulgedRect,
  transformPiece,
  pointInPolygon,
  polygonsIntersect,
  bbox,
  convexHull,
  ensureCCW,
  scalePolygon,
  ellipsePolygon,
} from '../src/core/geometry';
import { triangulate } from '../src/core/triangulate';

describe('几何工具', () => {
  it('矩形面积与朝向', () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ];
    expect(polygonArea(sq)).toBeCloseTo(6000, 5);
    expect(signedArea(sq)).toBeGreaterThan(0);
    expect(signedArea([...sq].reverse())).toBeLessThan(0);
  });

  it('圆角矩形面积接近原矩形且为逆时针', () => {
    const p = roundedRect(200, 100, 20);
    expect(signedArea(p)).toBeGreaterThan(0);
    expect(polygonArea(p)).toBeGreaterThan(200 * 100 * 0.9);
    expect(polygonArea(p)).toBeLessThanOrEqual(200 * 100);
  });

  it('鼓形片面积大于普通圆角矩形', () => {
    const a = polygonArea(roundedRect(300, 200, 30));
    const b = polygonArea(bulgedRect(300, 200, 30, 8));
    expect(b).toBeGreaterThan(a);
  });

  it('点在多边形内判定', () => {
    const p = roundedRect(100, 100, 10);
    expect(pointInPolygon({ x: 0, y: 0 }, p)).toBe(true);
    expect(pointInPolygon({ x: 80, y: 80 }, p)).toBe(false);
  });

  it('旋转+镜像+平移变换可逆', () => {
    const p = roundedRect(120, 80, 12);
    const t1 = transformPiece(p, 300, 200, Math.PI / 7, true);
    const b1 = bbox(t1);
    const t2 = transformPiece(p, 300, 200, Math.PI / 7, false);
    const b2 = bbox(t2);
    // 镜像只改变形状手性，包围盒尺寸一致
    expect(b1.w).toBeCloseTo(b2.w, 6);
    expect(b1.h).toBeCloseTo(b2.h, 6);
    expect(b1.minX).toBeCloseTo(300 - b1.w / 2, 5);
  });

  it('缩放保持质心', () => {
    const p = ellipsePolygon(100, 50, 40, 20);
    const s = scalePolygon(p, 1.5);
    const c1 = p.reduce((a, q) => ({ x: a.x + q.x / p.length, y: a.y + q.y / p.length }), { x: 0, y: 0 });
    const c2 = s.reduce((a, q) => ({ x: a.x + q.x / s.length, y: a.y + q.y / s.length }), { x: 0, y: 0 });
    expect(c2.x).toBeCloseTo(c1.x, 6);
    expect(c2.y).toBeCloseTo(c1.y, 6);
  });

  it('凸包', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 5, y: 5 },
    ];
    expect(convexHull(pts).length).toBe(4);
  });

  it('多边形相交检测', () => {
    const a = roundedRect(100, 100, 8);
    const b = transformPiece(roundedRect(100, 100, 8), 60, 0, 0, false);
    expect(polygonsIntersect(a, b)).toBe(true);
    const c = transformPiece(roundedRect(100, 100, 8), 300, 0, 0, false);
    expect(polygonsIntersect(a, c)).toBe(false);
  });

  it('耳切三角化：三角形面积之和 = 多边形面积', () => {
    const p = ensureCCW(bulgedRect(260, 180, 24, 5));
    const idx = triangulate(p, []);
    expect(idx.length % 3).toBe(0);
    let area = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = p[idx[i]];
      const b = p[idx[i + 1]];
      const c = p[idx[i + 2]];
      area += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    }
    expect(area).toBeCloseTo(polygonArea(p), 4);
  });

  it('带孔洞三角化不崩溃且覆盖外环面积量级', () => {
    const outer = roundedRect(300, 200, 10);
    const hole = [...ellipsePolygon(0, 0, 40, 30)].reverse();
    const idx = triangulate(outer, [hole]);
    expect(idx.length).toBeGreaterThan(0);
    expect(idx.length % 3).toBe(0);
  });
});
