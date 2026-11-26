// 排料结果校验：几何级 + 栅格级双重检查，UI 拖拽实时反馈与测试共用
import type { Hide, PlacedPiece, PatternPiece, Grade } from '../core/types';
import { gradeAllows } from '../core/types';
import { polygonsIntersect, pointInPolygon, bbox } from '../core/geometry';
import { Grid2D, makeGrid, gradeRank } from '../core/grid';

export interface ValidationIssue {
  instanceId: string;
  reasons: string[];
  /** 违规格（栅格坐标），供 UI 高亮 */
  badCells: { cx: number; cy: number; kind: 'outside' | 'grade' | 'overlap' }[];
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

export interface ValidateContext {
  hide: Hide;
  gradeCells: Uint8Array;
  cellMm: number;
  piecesById: Map<string, PatternPiece>;
}

/** 对单张排料方案做完整校验 */
export function validateLayout(placed: PlacedPiece[], ctx: ValidateContext): ValidationResult {
  const { hide, gradeCells, cellMm, piecesById } = ctx;
  const hb = bbox(hide.outline);
  const grid = makeGrid(hb.minX, hb.minY, hb.maxX, hb.maxY, cellMm, 255);
  grid.data.set(gradeCells.subarray(0, grid.cols * grid.rows));

  const issues: ValidationIssue[] = [];
  const cellOwners = new Map<number, string>();

  placed.forEach((p, idx) => {
    const piece = piecesById.get(p.pieceId);
    const reasons: string[] = [];
    const badCells: ValidationIssue['badCells'] = [];

    // 1) 几何级：越出皮轮廓
    for (const v of p.transformed) {
      if (!pointInPolygon(v, hide.outline)) {
        reasons.push('裁片越出皮料边界');
        break;
      }
    }

    // 2) 栅格级：越界 / 等级不足
    if (piece) {
      const pb = bbox(p.transformed);
      const c0 = Math.max(0, Math.floor((pb.minX - grid.originX) / cellMm));
      const c1 = Math.min(grid.cols - 1, Math.floor((pb.maxX - grid.originX) / cellMm));
      const r0 = Math.max(0, Math.floor((pb.minY - grid.originY) / cellMm));
      const r1 = Math.min(grid.rows - 1, Math.floor((pb.maxY - grid.originY) / cellMm));
      for (let cy = r0; cy <= r1; cy++) {
        for (let cx = c0; cx <= c1; cx++) {
          const x = grid.cellCenterX(cx);
          const y = grid.cellCenterY(cy);
          if (!pointInPolygon({ x, y }, p.transformed)) continue;
          const rank = grid.data[grid.idx(cx, cy)];
          if (rank === 255) {
            reasons.push('裁片越出皮料边界');
            badCells.push({ cx, cy, kind: 'outside' });
          } else {
            const cellGrade = (['A', 'B', 'C', 'D'] as Grade[])[rank];
            if (!gradeAllows(piece.needGrade, cellGrade)) {
              reasons.push(`压到 ${piece.needGrade} 级裁片不可用的 ${cellGrade} 级区`);
              badCells.push({ cx, cy, kind: 'grade' });
            }
          }
        }
      }
    }

    // 3) 重叠（几何级，成对检查）
    for (let j = 0; j < idx; j++) {
      const other = placed[j];
      if (polygonsIntersect(p.transformed, other.transformed)) {
        reasons.push(`与裁片 ${labelOf(other, piecesById)} 重叠`);
      }
    }

    // 4) 栅格级重叠（快速补充，覆盖几何接触判定的数值缝隙）
    if (piece) {
      const pb = bbox(p.transformed);
      const c0 = Math.max(0, Math.floor((pb.minX - grid.originX) / cellMm));
      const c1 = Math.min(grid.cols - 1, Math.floor((pb.maxX - grid.originX) / cellMm));
      const r0 = Math.max(0, Math.floor((pb.minY - grid.originY) / cellMm));
      const r1 = Math.min(grid.rows - 1, Math.floor((pb.maxY - grid.originY) / cellMm));
      for (let cy = r0; cy <= r1; cy++) {
        for (let cx = c0; cx <= c1; cx++) {
          const x = grid.cellCenterX(cx);
          const y = grid.cellCenterY(cy);
          if (!pointInPolygon({ x, y }, p.transformed)) continue;
          const gi = grid.idx(cx, cy);
          const owner = cellOwners.get(gi);
          if (owner && owner !== p.instanceId) {
            if (!reasons.some((r) => r.includes('重叠'))) reasons.push('与其他裁片重叠');
            badCells.push({ cx, cy, kind: 'overlap' });
          } else {
            cellOwners.set(gi, p.instanceId);
          }
        }
      }
    }

    if (reasons.length) {
      issues.push({ instanceId: p.instanceId, reasons: [...new Set(reasons)], badCells });
    }
  });

  return { valid: issues.length === 0, issues };
}

/** 拖拽时只校验单个裁片（其余裁片视为已占用），开销更小 */
export function validateSingle(
  candidate: PlacedPiece,
  others: PlacedPiece[],
  ctx: ValidateContext,
): ValidationIssue | null {
  const res = validateLayout([candidate, ...others], ctx);
  return res.issues.find((i) => i.instanceId === candidate.instanceId) ?? null;
}

function labelOf(p: PlacedPiece, map: Map<string, PatternPiece>): string {
  return map.get(p.pieceId)?.name ?? p.instanceId;
}
