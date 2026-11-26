// 三人位沙发裁片（合成）：部位、等级约束、纹路方向、旋转/翻转策略
import type { Pattern, PatternPiece, Polygon, RotationPolicy, SofaPart } from '../core/types';
import { PART_NEED_GRADE } from '../core/types';
import { Rng, makeId } from '../core/rng';
import { roundedRect, bulgedRect, polygonArea, centerOnCentroid, ensureCCW } from '../core/geometry';

interface PieceSpec {
  name: string;
  part: SofaPart;
  w: number;
  h: number;
  r: number;
  count: number;
  allowFlip: boolean;
  rotation: RotationPolicy;
  /** 纹路参考角（本地坐标），坐垫/靠背等长片纹理沿长边 */
  grainRef: number;
  bulged?: boolean;
}

// 尺寸单位 mm。三人位沙发典型尺寸约 2200 × 950 × 900
const SPECS: PieceSpec[] = [
  // 三个坐垫面（最显眼，强制 A 级，纹路沿长边，角度仅允许 ±5°，不可翻转）
  { name: '坐垫面', part: 'seat-front', w: 560, h: 480, r: 45, count: 3, allowFlip: false, rotation: { kind: 'range', angleMinDeg: -5, angleMaxDeg: 5, stepDeg: 5 }, grainRef: 0, bulged: true },
  // 坐垫侧面围边
  { name: '坐垫围边-长', part: 'seat-side', w: 560, h: 120, r: 18, count: 3, allowFlip: true, rotation: { kind: 'free', stepDeg: 90 }, grainRef: 0 },
  { name: '坐垫围边-短', part: 'seat-side', w: 480, h: 120, r: 18, count: 6, allowFlip: true, rotation: { kind: 'free', stepDeg: 90 }, grainRef: 0 },
  // 三个靠背正面（A 级，角度 ±10°）
  { name: '靠背正面', part: 'back-front', w: 560, h: 420, r: 40, count: 3, allowFlip: false, rotation: { kind: 'range', angleMinDeg: -10, angleMaxDeg: 10, stepDeg: 5 }, grainRef: 0, bulged: true },
  // 靠背侧/顶围边
  { name: '靠背围边-顶', part: 'back-side', w: 560, h: 100, r: 15, count: 3, allowFlip: true, rotation: { kind: 'free', stepDeg: 90 }, grainRef: 0 },
  { name: '靠背围边-侧', part: 'back-side', w: 420, h: 100, r: 15, count: 6, allowFlip: true, rotation: { kind: 'free', stepDeg: 90 }, grainRef: 0 },
  // 左右扶手面（A 级，成对，允许翻转）
  { name: '扶手面', part: 'arm-top', w: 620, h: 220, r: 30, count: 2, allowFlip: true, rotation: { kind: 'range', angleMinDeg: -8, angleMaxDeg: 8, stepDeg: 4 }, grainRef: 0 },
  // 扶手外侧（B 级）
  { name: '扶手外侧', part: 'arm-outside', w: 600, h: 460, r: 25, count: 2, allowFlip: true, rotation: { kind: 'free', stepDeg: 30 }, grainRef: 0 },
  // 前裙围板（B 级，一整条）
  { name: '前裙围板', part: 'apron-front', w: 1900, h: 180, r: 12, count: 1, allowFlip: false, rotation: { kind: 'locked' }, grainRef: 0 },
  // 座下遮挡（C 级，自由摆放，任意角度）
  { name: '座下防尘片', part: 'under-cushion', w: 1800, h: 500, r: 10, count: 1, allowFlip: true, rotation: { kind: 'free', stepDeg: 15 }, grainRef: 0 },
  // 底部封底（D 级即可，自由）
  { name: '底部封底', part: 'bottom', w: 1850, h: 700, r: 8, count: 1, allowFlip: true, rotation: { kind: 'free', stepDeg: 15 }, grainRef: 0 },
  // 小补强片（C 级）
  { name: '角部补强', part: 'under-cushion', w: 150, h: 150, r: 20, count: 6, allowFlip: true, rotation: { kind: 'free', stepDeg: 30 }, grainRef: 0 },
];

export function generateSofaPattern(name = '米兰三人位沙发'): Pattern {
  const rng = new Rng(99);
  const pieces: PatternPiece[] = [];
  for (const spec of SPECS) {
    for (let k = 0; k < spec.count; k++) {
      const poly: Polygon = spec.bulged
        ? bulgedRect(spec.w, spec.h, spec.r, 6, 8)
        : roundedRect(spec.w, spec.h, spec.r, 6);
      const centered = centerOnCentroid(ensureCCW(poly));
      pieces.push({
        id: makeId('piece', rng),
        name: spec.count > 1 ? `${spec.name}-${k + 1}` : spec.name,
        part: spec.part,
        needGrade: PART_NEED_GRADE[spec.part],
        polygon: centered,
        allowFlip: spec.allowFlip,
        rotation: spec.rotation,
        grainRefAngle: spec.grainRef,
        areaMm2: polygonArea(centered),
      });
    }
  }
  return {
    id: makeId('pattern', rng),
    name,
    createdAt: Date.now(),
    pieces,
    setName: '三人位沙发 ×1 套',
  };
}

/** 默认每份裁片的实例数（当前每片即一份，count 已展开） */
export function defaultCounts(pattern: Pattern): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of pattern.pieces) counts[p.id] = 1;
  return counts;
}
