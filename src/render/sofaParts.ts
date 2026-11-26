// 沙发部件布局与皮质材质（纯数据，无 WebGL 依赖，可在 Node 测试中引用）
import type { Vec3 } from './mat4';

export interface SofaMaterial {
  baseColor: [number, number, number]; // 0..1
  tint: [number, number, number]; // 色差微调，默认 1,1,1
  gloss: number;
  grainScale: number;
  grainDepth: number;
}

export const GRADE_MATERIAL: Record<'A' | 'B' | 'C' | 'D', Omit<SofaMaterial, 'tint'>> = {
  A: { baseColor: [0.62, 0.44, 0.27], gloss: 0.85, grainScale: 26, grainDepth: 0.5 },
  B: { baseColor: [0.58, 0.41, 0.25], gloss: 0.6, grainScale: 24, grainDepth: 0.7 },
  C: { baseColor: [0.53, 0.37, 0.23], gloss: 0.4, grainScale: 22, grainDepth: 0.95 },
  D: { baseColor: [0.47, 0.33, 0.21], gloss: 0.28, grainScale: 20, grainDepth: 1.2 },
};

export interface SofaPartSpec {
  key: string;
  label: string;
  pos: Vec3;
  size: { w: number; h: number; d: number };
  radius: number;
  material: SofaMaterial;
  rotY?: number;
}

/** 三人位沙发的部件布局（单位 mm，原点在沙发底部中心） */
export function buildSofaParts(overrides?: Partial<Record<string, SofaMaterial>>): SofaPartSpec[] {
  const mat = (g: 'A' | 'B' | 'C' | 'D', tint: [number, number, number] = [1, 1, 1]): SofaMaterial => ({
    ...GRADE_MATERIAL[g],
    tint,
  });
  const parts: SofaPartSpec[] = [];

  parts.push({ key: 'base', label: '底座框架', pos: [0, 260, 0], size: { w: 2200, h: 420, d: 900 }, radius: 30, material: mat('C', [0.95, 0.97, 1.0]) });
  parts.push({ key: 'apron', label: '前裙围板', pos: [0, 300, 470], size: { w: 1960, h: 200, d: 70 }, radius: 14, material: mat('B', [1.03, 1.0, 0.96]) });
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * 640;
    parts.push({
      key: `seat-${i}`,
      label: `坐垫面 ${i + 1}`,
      pos: [x, 560, 180],
      size: { w: 580, h: 170, d: 540 },
      radius: 48,
      material: mat('A', i === 1 ? [1.02, 1.01, 0.98] : [0.99, 1.0, 1.02]),
    });
  }
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * 640;
    parts.push({
      key: `back-${i}`,
      label: `靠背正面 ${i + 1}`,
      pos: [x, 950, -300],
      size: { w: 580, h: 520, d: 160 },
      radius: 42,
      material: mat('A', [1.0, 0.99, 1.03]),
      rotY: -0.08,
    });
  }
  parts.push({ key: 'arm-l', label: '左扶手面', pos: [-1180, 720, 50], size: { w: 200, h: 360, d: 920 }, radius: 34, material: mat('A', [1.04, 1.0, 0.97]) });
  parts.push({ key: 'arm-r', label: '右扶手面', pos: [1180, 720, 50], size: { w: 200, h: 360, d: 920 }, radius: 34, material: mat('A', [0.97, 1.0, 1.03]) });
  parts.push({ key: 'armout-l', label: '左扶手外侧', pos: [-1290, 500, 0], size: { w: 60, h: 480, d: 860 }, radius: 20, material: mat('B') });
  parts.push({ key: 'armout-r', label: '右扶手外侧', pos: [1290, 500, 0], size: { w: 60, h: 480, d: 860 }, radius: 20, material: mat('B') });

  if (overrides) {
    for (const p of parts) {
      const o = overrides[p.key];
      if (o) p.material = o;
    }
  }
  return parts;
}
