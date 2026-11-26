import { describe, it, expect } from 'vitest';
import { writeDxf, parseDxf } from '../src/patterns/dxf';
import { roundedRect, polygonArea } from '../src/core/geometry';

describe('DXF 往返', () => {
  it('写出再解析，闭合多段线数量与面积一致', () => {
    const polys = [
      { name: 'A', polygon: roundedRect(500, 300, 30) },
      { name: 'B', polygon: roundedRect(120, 80, 10) },
    ];
    const dxf = writeDxf(polys);
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('EOF');
    const parsed = parseDxf(dxf);
    expect(parsed.closedPolylines.length).toBe(2);
    const areas = parsed.closedPolylines.map(polygonArea).sort((a, b) => b - a);
    expect(areas[0]).toBeCloseTo(polygonArea(polys[0].polygon), 1);
    expect(areas[1]).toBeCloseTo(polygonArea(polys[1].polygon), 1);
  });

  it('容忍缺失实体的脏文件', () => {
    const parsed = parseDxf('0\nEOF\n');
    expect(parsed.closedPolylines.length).toBe(0);
  });
});
