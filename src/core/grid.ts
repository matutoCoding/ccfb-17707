// 二维栅格：等级栅格与排料占用栅格共用
// 单元格按中心点采样，扫描线多边形填充
import type { Polygon, Grade } from './types';
import { GRADE_ORDER } from './types';

export const OUTSIDE = 255;

export class Grid2D {
  readonly cols: number;
  readonly rows: number;
  readonly cellMm: number;
  readonly originX: number;
  readonly originY: number;
  readonly data: Uint8Array;

  constructor(cols: number, rows: number, cellMm: number, originX: number, originY: number, fill = 0) {
    this.cols = cols;
    this.rows = rows;
    this.cellMm = cellMm;
    this.originX = originX;
    this.originY = originY;
    this.data = new Uint8Array(cols * rows).fill(fill);
  }

  idx(cx: number, cy: number): number {
    return cy * this.cols + cx;
  }

  inBounds(cx: number, cy: number): boolean {
    return cx >= 0 && cy >= 0 && cx < this.cols && cy < this.rows;
  }

  cellCenterX(cx: number): number {
    return this.originX + (cx + 0.5) * this.cellMm;
  }

  cellCenterY(cy: number): number {
    return this.originY + (cy + 0.5) * this.cellMm;
  }

  /** 毫米坐标 -> 格坐标 */
  cellAt(x: number, y: number): { cx: number; cy: number } {
    return {
      cx: Math.floor((x - this.originX) / this.cellMm),
      cy: Math.floor((y - this.originY) / this.cellMm),
    };
  }

  get(cx: number, cy: number): number {
    if (!this.inBounds(cx, cy)) return OUTSIDE;
    return this.data[this.idx(cx, cy)];
  }

  set(cx: number, cy: number, v: number): void {
    if (this.inBounds(cx, cy)) this.data[this.idx(cx, cy)] = v;
  }

  /** 扫描线填充多边形，value 写入；merge 可对已有值做合并 */
  rasterize(poly: Polygon, value: number, merge?: (oldV: number, newV: number) => number): void {
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const p of poly) {
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
    }
    const c0 = Math.max(0, Math.floor((minX - this.originX) / this.cellMm));
    const c1 = Math.min(this.cols - 1, Math.floor((maxX - this.originX) / this.cellMm));
    const r0 = Math.max(0, Math.floor((minY - this.originY) / this.cellMm));
    const r1 = Math.min(this.rows - 1, Math.floor((maxY - this.originY) / this.cellMm));

    for (let cy = r0; cy <= r1; cy++) {
      const y = this.cellCenterY(cy);
      const xs: number[] = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        if ((a.y > y) !== (b.y > y)) {
          xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
      xs.sort((m, n) => m - n);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(c0, Math.floor((xs[k] - this.originX) / this.cellMm));
        const xb = Math.min(c1, Math.floor((xs[k + 1] - this.originX) / this.cellMm));
        for (let cx = xa; cx <= xb; cx++) {
          const id = this.idx(cx, cy);
          this.data[id] = merge ? merge(this.data[id], value) : value;
        }
      }
    }
  }

  /** 形态学膨胀（4 邻域，radius 次），返回新栅格 */
  dilate(maskValue: number, radius: number, outOfBoundsAsMask = false): Grid2D {
    let src: Grid2D = this;
    for (let r = 0; r < radius; r++) {
      const dst = new Grid2D(src.cols, src.rows, src.cellMm, src.originX, src.originY, OUTSIDE);
      for (let cy = 0; cy < src.rows; cy++) {
        for (let cx = 0; cx < src.cols; cx++) {
          const i = src.idx(cx, cy);
          if (src.data[i] === maskValue) {
            dst.data[i] = maskValue;
            continue;
          }
          let v = src.data[i];
          const neigh = [
            src.inBounds(cx - 1, cy) ? src.data[src.idx(cx - 1, cy)] : (outOfBoundsAsMask ? maskValue : v),
            src.inBounds(cx + 1, cy) ? src.data[src.idx(cx + 1, cy)] : (outOfBoundsAsMask ? maskValue : v),
            src.inBounds(cx, cy - 1) ? src.data[src.idx(cx, cy - 1)] : (outOfBoundsAsMask ? maskValue : v),
            src.inBounds(cx, cy + 1) ? src.data[src.idx(cx, cy + 1)] : (outOfBoundsAsMask ? maskValue : v),
          ];
          for (const n of neigh) if (n === maskValue) { v = maskValue; break; }
          dst.data[i] = v;
        }
      }
      src = dst;
    }
    return src;
  }

  countCells(value: number): number {
    let n = 0;
    for (const v of this.data) if (v === value) n++;
    return n;
  }

  clone(): Grid2D {
    const g = new Grid2D(this.cols, this.rows, this.cellMm, this.originX, this.originY);
    g.data.set(this.data);
    return g;
  }
}

/** 等级 rank：A=0 B=1 C=2 D=3，栅格里直接存 rank，皮外=255 */
export function gradeRank(g: Grade): number {
  return GRADE_ORDER.indexOf(g);
}

export function rankGrade(rank: number): Grade | null {
  if (rank < 0 || rank > 3) return null;
  return GRADE_ORDER[rank];
}

/** 构造覆盖某 bbox 的栅格 */
export function makeGrid(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  cellMm: number,
  fill = 0,
): Grid2D {
  const cols = Math.max(1, Math.ceil((maxX - minX) / cellMm) + 1);
  const rows = Math.max(1, Math.ceil((maxY - minY) / cellMm) + 1);
  return new Grid2D(cols, rows, cellMm, minX, minY, fill);
}
