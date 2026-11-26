// 验皮：标定板检测 + 四类疵点自动检测 + 等级栅格构建
import type { Calibration, Defect, DefectType, Hide, Polygon, Pt, Grade } from '../core/types';
import { DEFECT_DEFAULT_GRADE } from '../core/types';
import { convexHull, bbox, scalePolygon, translate } from '../core/geometry';
import { makeGrid, gradeRank, Grid2D } from '../core/grid';
import { Rng, makeId } from '../core/rng';
import {
  toGray,
  boxBlur,
  localStd,
  threshold,
  connectedComponents,
  dilate,
  colorDiffMap,
  type Component,
} from './imageproc';

// ---------- 标定板 ----------
/**
 * 检测画面中的标定板：寻找接近正方形、面积最大的深色四边形连通域。
 * 检测失败时返回 null，由 UI 提示人工点选四角。
 */
export function detectCalibrationBoard(img: ImageData, boardSizeMm: number): Calibration | null {
  const { width: w, height: h, data } = img;
  const gray = toGray(img);
  const blur = boxBlur(gray.data, w, h, 2);
  // 标定板造数时为深灰板 + 白色棋盘格；整体显著暗于皮面
  const mask = threshold(blur, 90, 'lt');
  const comps = connectedComponents(mask, w, h, { minSize: 400 });
  if (!comps.length) return null;
  comps.sort((a, b) => b.pixels.length - a.pixels.length);

  for (const c of comps) {
    const cw = c.maxX - c.minX;
    const ch = c.maxY - c.minY;
    if (cw < 20 || ch < 20) continue;
    const aspect = cw / ch;
    if (aspect < 0.75 || aspect > 1.33) continue;
    // 填充率检查（方块应接近实心矩形）
    const fill = c.pixels.length / (cw * ch);
    if (fill < 0.55) continue;
    const boardPx: Pt[] = [
      { x: c.minX, y: c.minY },
      { x: c.maxX, y: c.minY },
      { x: c.maxX, y: c.maxY },
      { x: c.minX, y: c.maxY },
    ];
    const edgePx = (Math.hypot(cw, ch) + cw + ch) / 3;
    return { boardPx, boardSizeMm, mmPerPx: boardSizeMm / edgePx };
  }
  return null;
}

// ---------- 疵点检测 ----------
export interface DetectOptions {
  mmPerPx: number;
  /** 图片原点在皮毫米坐标系中的位置（标定板换算后） */
  originMm: Pt;
  types?: DefectType[];
  onProgress?: (msg: string) => void;
}

export interface DetectResult {
  defects: Defect[];
  stats: Record<DefectType, number>;
}

const TYPE_LABEL: Record<DefectType, string> = {
  scar: '疤痕',
  hole: '虫眼',
  wrinkle: '褶皱',
  colordiff: '色差',
};

export function detectDefects(img: ImageData, opts: DetectOptions, rng = new Rng(7)): DetectResult {
  const types = opts.types ?? (['scar', 'hole', 'wrinkle', 'colordiff'] as DefectType[]);
  const { width: w, height: h } = img;
  const gray = toGray(img);
  const defects: Defect[] = [];
  const stats: Record<DefectType, number> = { scar: 0, hole: 0, wrinkle: 0, colordiff: 0 };

  const pxToMm = (poly: Polygon): Polygon =>
    poly.map((p) => ({
      x: opts.originMm.x + p.x * opts.mmPerPx,
      y: opts.originMm.y + p.y * opts.mmPerPx,
    }));

  const addDefects = (comps: Component[], type: DefectType, confidence: (c: Component) => number) => {
    for (const c of comps) {
      const hull = convexHull(
        c.pixels.slice(0, 600).map((i) => ({ x: i % w, y: (i / w) | 0 })),
      );
      // 外扩 1~2 像素保证疵点边界被覆盖
      const poly = pxToMm(scalePolygon(hull, 1.15));
      defects.push({
        id: makeId('def', rng),
        type,
        grade: DEFECT_DEFAULT_GRADE[type],
        polygon: poly,
        confidence: Math.round(confidence(c) * 100) / 100,
      });
      stats[type]++;
    }
  };

  // 虫眼：很小的极暗点。先轻度模糊抑制毛孔/皮纹噪点，阈值更暗、最小尺寸更大
  if (types.includes('hole')) {
    opts.onProgress?.('检测虫眼…');
    const smoothed = boxBlur(gray.data, w, h, 1);
    const dark = threshold(smoothed, 42, 'lt');
    const comps = connectedComponents(dark, w, h, { minSize: 8, maxSize: 120 });
    addDefects(comps.filter((c) => {
      const cw = c.maxX - c.minX;
      const ch = c.maxY - c.minY;
      // 近圆形小暗点，排除细长噪条
      const aspect = Math.max(cw, ch) / Math.max(1, Math.min(cw, ch));
      return cw <= 16 && ch <= 16 && aspect <= 2.2;
    }), 'hole', (c) => Math.min(1, 0.7 + c.pixels.length / 80));
  }

  // 疤痕：中等尺寸的暗斑（比虫眼大、比褶皱圆）
  if (types.includes('scar')) {
    opts.onProgress?.('检测疤痕…');
    const blur = boxBlur(gray.data, w, h, 3);
    const dark = threshold(blur, 78, 'lt');
    const comps = connectedComponents(dark, w, h, { minSize: 90, maxSize: 9000 });
    addDefects(comps.filter((c) => {
      const cw = c.maxX - c.minX;
      const ch = c.maxY - c.minY;
      const aspect = Math.max(cw, ch) / Math.max(1, Math.min(cw, ch));
      return aspect < 4.5; // 疤痕近块状，条状的归褶皱
    }), 'scar', (c) => Math.min(1, 0.6 + c.pixels.length / 4000));
  }

  // 褶皱：局部纹理方差高的长条区域（细笔触，用较小阈值 + 较大统计半径）
  if (types.includes('wrinkle')) {
    opts.onProgress?.('检测褶皱…');
    const std = localStd(gray, 6);
    const rough = threshold(std, 14, 'gt');
    const grown = dilate(rough, w, h, 4);
    const comps = connectedComponents(grown, w, h, { minSize: 200, maxSize: 40000 });
    addDefects(comps.filter((c) => {
      const cw = c.maxX - c.minX;
      const ch = c.maxY - c.minY;
      const aspect = Math.max(cw, ch) / Math.max(1, Math.min(cw, ch));
      return aspect >= 2.0; // 褶皱是长条形
    }), 'wrinkle', (c) => Math.min(1, 0.55 + c.pixels.length / 12000));
  }

  // 色差：大尺度局部颜色偏离
  if (types.includes('colordiff')) {
    opts.onProgress?.('检测色差…');
    const cd = colorDiffMap(img, 8);
    const mask = threshold(cd, 16, 'gt');
    const grown = dilate(mask, w, h, 6);
    const comps = connectedComponents(grown, w, h, { minSize: 1200, maxSize: 120000 });
    addDefects(comps, 'colordiff', (c) => Math.min(1, 0.5 + c.pixels.length / 40000));
  }

  return { defects, stats };
}

// ---------- 等级栅格 ----------
export interface GradeGridResult {
  grid: Grid2D;
  counts: Record<Grade, number>;
}

/**
 * 按皮轮廓 + 肚皮松 + 疵点构建等级栅格（rank 0..3，皮外 255）。
 * 规则：
 *  - 皮身默认 A 级；肚皮松区域降至 B
 *  - 色差=B，褶皱=C，疤痕/虫眼=D；同格取最差等级
 *  - 疵点外扩安全余量 cellsMargin 格
 */
export function buildGradeGrid(
  hide: Hide,
  cellMm: number,
  cellsMargin = 1,
  overrides: { polygon: Polygon; grade: Grade }[] = [],
): GradeGridResult {
  const hb = bbox(hide.outline);
  const grid = makeGrid(hb.minX, hb.minY, hb.maxX, hb.maxY, cellMm, 255);
  grid.rasterize(hide.outline, gradeRank('A'));

  if (hide.belly) {
    grid.rasterize(hide.belly, gradeRank('B'), (oldV, v) => (oldV === 255 ? oldV : Math.max(oldV, v)));
  }

  const applyPoly = (poly: Polygon, rank: number) => {
    // 外扩安全余量
    const cb = bbox(poly);
    const cx = (cb.minX + cb.maxX) / 2;
    const cy = (cb.minY + cb.maxY) / 2;
    const k = 1 + (cellsMargin * cellMm * 2) / Math.max(1, Math.hypot(cb.w, cb.h));
    const grown = scalePolygon(poly, k);
    grid.rasterize(grown, rank, (oldV, v) => (oldV === 255 ? oldV : Math.max(oldV, v)));
  };

  for (const d of hide.defects) applyPoly(d.polygon, gradeRank(d.grade));
  for (const o of overrides) applyPoly(o.polygon, gradeRank(o.grade));

  const counts: Record<Grade, number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const v of grid.data) {
    if (v === 255) continue;
    counts[['A', 'B', 'C', 'D'][v] as Grade]++;
  }
  return { grid, counts };
}

/** 人工修改疵点等级后重算（便捷包装） */
export function rebuildHideGrid(hide: Hide, cellMm: number): GradeGridResult {
  return buildGradeGrid(hide, cellMm);
}
