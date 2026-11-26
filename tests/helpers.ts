// 测试用合成场景（不依赖 DOM/Canvas）：矩形皮 + 指定疵点，直接生成等级栅格
import type { Defect, Hide, PatternPiece, Polygon } from '../src/core/types';
import { DEFECT_DEFAULT_GRADE } from '../src/core/types';
import { buildGradeGrid } from '../src/inspect/detection';
import { roundedRect, polygonArea, centerOnCentroid, ensureCCW, bbox } from '../src/core/geometry';
import { makeId, Rng } from '../src/core/rng';

let seq = 0;

export function makeRectHide(
  wMm: number,
  hMm: number,
  defects: { x: number; y: number; rx: number; ry: number; grade?: 'A' | 'B' | 'C' | 'D'; type?: Defect['type'] }[],
  cellMm = 5,
): { hide: Hide; grid: Uint8Array; cols: number; rows: number } {
  seq++;
  const outline: Polygon = [
    { x: 0, y: 0 },
    { x: wMm, y: 0 },
    { x: wMm, y: hMm },
    { x: 0, y: hMm },
  ];
  const rng = new Rng(1000 + seq);
  const defs: Defect[] = defects.map((d) => {
    const type = d.type ?? 'scar';
    const poly: Polygon = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      poly.push({ x: d.x + Math.cos(a) * d.rx, y: d.y + Math.sin(a) * d.ry });
    }
    return {
      id: makeId('def', rng),
      type,
      grade: d.grade ?? DEFECT_DEFAULT_GRADE[type],
      polygon: poly,
      confidence: 1,
    };
  });
  const hide: Hide = {
    id: makeId('hide', rng),
    batchId: 'test',
    name: `TEST-${seq}`,
    createdAt: Date.now(),
    imageName: 'none.png',
    imageWidthPx: 100,
    imageHeightPx: 100,
    calibration: { boardPx: [], boardSizeMm: 100, mmPerPx: 1 },
    outline,
    areaMm2: polygonArea(outline),
    belly: null,
    grainAngle: 0,
    defects: defs,
    inspected: true,
  };
  // 与生产默认一致：疵点外扩 1 格安全余量
  const { grid } = buildGradeGrid(hide, cellMm, 1);
  return { hide, grid: grid.data, cols: grid.cols, rows: grid.rows };
}

export function makePiece(
  name: string,
  w: number,
  h: number,
  opts: Partial<Pick<PatternPiece, 'part' | 'needGrade' | 'allowFlip' | 'rotation' | 'grainRefAngle'>> = {},
): PatternPiece {
  seq++;
  const poly = centerOnCentroid(ensureCCW(roundedRect(w, h, Math.min(12, w * 0.1, h * 0.1))));
  return {
    id: makeId('piece', new Rng(2000 + seq)),
    name,
    part: opts.part ?? 'bottom',
    needGrade: opts.needGrade ?? 'D',
    polygon: poly,
    allowFlip: opts.allowFlip ?? true,
    rotation: opts.rotation ?? { kind: 'free', stepDeg: 90 },
    grainRefAngle: opts.grainRefAngle ?? 0,
    areaMm2: polygonArea(poly),
  };
}

export function countsFor(pieces: PatternPiece[], n = 1): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of pieces) c[p.id] = n;
  return c;
}

export function bboxOf(poly: Polygon) {
  return bbox(poly);
}
