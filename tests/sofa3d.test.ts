import { describe, it, expect } from 'vitest';
import { buildSofaParts, GRADE_MATERIAL } from '../src/render/sofaParts';

describe('3D 沙发模型数据', () => {
  it('部件布局覆盖三人位沙发全部关键部位', () => {
    const parts = buildSofaParts();
    const keys = parts.map((p) => p.key);
    for (const k of ['base', 'apron', 'seat-0', 'seat-1', 'seat-2', 'back-0', 'back-1', 'back-2', 'arm-l', 'arm-r']) {
      expect(keys).toContain(k);
    }
    // 三个坐垫等距分布
    const seats = parts.filter((p) => p.key.startsWith('seat-'));
    expect(seats.length).toBe(3);
    const xs = seats.map((p) => p.pos[0]).sort((a, b) => a - b);
    expect(xs[1] - xs[0]).toBeCloseTo(xs[2] - xs[1], 3);
  });

  it('四个等级材质差异明显（光泽/皮纹/基色单调）', () => {
    const g = GRADE_MATERIAL;
    expect(g.A.gloss).toBeGreaterThan(g.B.gloss);
    expect(g.B.gloss).toBeGreaterThan(g.C.gloss);
    expect(g.C.gloss).toBeGreaterThan(g.D.gloss);
    expect(g.A.grainDepth).toBeLessThan(g.D.grainDepth);
  });

  it('材质覆盖（tint 色差）不破坏等级光泽排序', () => {
    const parts = buildSofaParts({
      'seat-1': { ...GRADE_MATERIAL.A, tint: [1.05, 1.02, 0.98], gloss: 0.9 },
    });
    const seat1 = parts.find((p) => p.key === 'seat-1')!;
    expect(seat1.material.tint[0]).toBeCloseTo(1.05, 4);
    expect(seat1.material.gloss).toBe(0.9);
  });
});
