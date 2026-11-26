// 排料引擎（纯计算，可在 Worker / 主线程 / 测试中运行）
// 核心技术：
//  1. 皮身轮廓与等级栅格 -> 每个等级需求的“禁放位平面”（Uint32 数组，皮外 + 等级不足）
//  2. 裁片按旋转/翻转策略枚举姿态，姿态栅格化（含安全间距），存 Uint32 位平面
//  3. 碰撞检测 = 姿态位平面与 (禁放|占用) 位平面的逐字 AND，单次判定 O(姿态高×每行字数)
//  4. frontier（已占格邻域 + 顶部种子带）作为候选锚点，行优先 first-fit，断档全量兜底
//  5. greedy = 面积降序 + 仅纹路对齐姿态；advanced = 多排序 × 多锚点策略 + 压缩
import type {
  Hide,
  PatternPiece,
  PlacedPiece,
  Polygon,
  RotationPolicy,
} from '../core/types';
import { GRADE_ORDER, gradeAllows } from '../core/types';
import { Grid2D, makeGrid, gradeRank } from '../core/grid';
import { bbox, transformPiece, translate, polygonArea } from '../core/geometry';
import { Rng } from '../core/rng';
import { buildGradeGrid } from '../inspect/detection';

export interface NestEngineOptions {
  cellMm?: number;
  safetyMm?: number;
  timeBudgetMs?: number;
  maxIterations?: number;
  algorithm: 'greedy' | 'advanced';
  rng?: Rng;
  onProgress?: (iteration: number, bestUtil: number, phase: string) => void;
}

export interface EngineInput {
  hide: Hide;
  gradeCells: Uint8Array;
  pieces: PatternPiece[];
  counts: Record<string, number>;
}

interface Pose {
  rotation: number;
  flipped: boolean;
  canonical: boolean;
  poly: Polygon;
  bMinX: number;
  bMinY: number;
  /** 位平面：H 行，每行 wordsPerRow 个 Uint32 */
  mask: Uint32Array;
  wordsPerRow: number;
  maxX: number;
  maxY: number;
  marginCells: number;
  areaCells: number;
}

interface Instance {
  instanceId: string;
  piece: PatternPiece;
  poses: Pose[];
}

interface PackedPlacement {
  instance: Instance;
  pose: Pose;
  ox: number;
  oy: number;
}

const OUTSIDE_RANK = 255;

export function runNesting(input: EngineInput, opts: NestEngineOptions): NestEngineOutput {
  const cellMm = opts.cellMm ?? 5;
  const safetyMm = opts.safetyMm ?? cellMm;
  const marginCells = Math.max(1, Math.round(safetyMm / cellMm));
  const t0 = Date.now();
  const rng = opts.rng ?? new Rng(1234);

  const { hide, gradeCells } = input;
  const hb = bbox(hide.outline);

  // ---------- 基础栅格（与 inspection.buildGradeGrid 几何参数严格一致） ----------
  const gradeGrid = makeGrid(hb.minX, hb.minY, hb.maxX, hb.maxY, cellMm, 255);
  const cols = gradeGrid.cols;
  const rows = gradeGrid.rows;
  const originX = gradeGrid.originX;
  const originY = gradeGrid.originY;
  if (gradeCells.length !== cols * rows) {
    throw new Error(`等级栅格尺寸不匹配：传入 ${gradeCells.length}，期望 ${cols * rows}（${cols}×${rows}）`);
  }
  gradeGrid.data.set(gradeCells);

  const inside = new Grid2D(cols, rows, cellMm, originX, originY, 0);
  inside.rasterize(hide.outline, 1);

  const wordsPerRow = Math.ceil(cols / 32);

  // ---------- 位平面工具 ----------
  const setBit = (plane: Uint32Array, base: number, x: number): void => {
    plane[base + (x >>> 5)] |= 1 << (x & 31);
  };
  const getBit = (plane: Uint32Array, base: number, x: number): number =>
    (plane[base + (x >>> 5)] >>> (x & 31)) & 1;

  // 每个等级需求的禁放位平面
  const forbiddenPlanes: Uint32Array[] = [];
  for (const g of GRADE_ORDER) {
    const need = gradeRank(g);
    const plane = new Uint32Array(rows * wordsPerRow);
    for (let y = 0; y < rows; y++) {
      const base = y * wordsPerRow;
      for (let x = 0; x < cols; x++) {
        const r = gradeGrid.data[y * cols + x];
        if (r === OUTSIDE_RANK || r > need) setBit(plane, base, x);
      }
    }
    forbiddenPlanes[need] = plane;
  }

  const eligible = new Uint8Array(cols * rows);
  const forbD = forbiddenPlanes[gradeRank('D')];
  for (let y = 0; y < rows; y++) {
    const base = y * wordsPerRow;
    for (let x = 0; x < cols; x++) {
      eligible[y * cols + x] = inside.data[y * cols + x] === 1 && getBit(forbD, base, x) === 0 ? 1 : 0;
    }
  }

  // ---------- 裁片实例与姿态 ----------
  const instances: Instance[] = [];
  for (const piece of input.pieces) {
    const n = input.counts[piece.id] ?? 0;
    const poses = buildPoses(piece, hide.grainAngle, cellMm, marginCells);
    for (let k = 0; k < n; k++) {
      instances.push({ instanceId: `${piece.id}#${k + 1}`, piece, poses });
    }
  }
  const hideArea = hide.areaMm2;

  // ---------- 位平面碰撞检测（含任意位移 shift） ----------
  const fitsAt = (
    pose: Pose,
    ax: number,
    ay: number,
    forb: Uint32Array,
    occ: Uint32Array,
  ): boolean => {
    if (ax < 0 || ay < 0 || ax + pose.maxX >= cols || ay + pose.maxY >= rows) return false;
    const wordShift = ax >>> 5;
    const bitShift = ax & 31;
    const wpr = pose.wordsPerRow;
    for (let ly = 0; ly <= pose.maxY; ly++) {
      const pBase = ly * wpr;
      const wBase = (ay + ly) * wordsPerRow;
      if (bitShift === 0) {
        for (let w = 0; w < wpr; w++) {
          const m = pose.mask[pBase + w];
          if (m & (forb[wBase + w + wordShift] | occ[wBase + w + wordShift])) return false;
        }
      } else {
        for (let w = 0; w < wpr; w++) {
          const m = pose.mask[pBase + w];
          if (!m) continue;
          const shiftedLo = m << bitShift;
          const shiftedHi = m >>> (32 - bitShift);
          const gw = wBase + w + wordShift;
          if (shiftedLo & (forb[gw] | occ[gw])) return false;
          if (shiftedHi && gw + 1 < (ay + ly + 1) * wordsPerRow + wordsPerRow) {
            if (shiftedHi & (forb[gw + 1] | occ[gw + 1])) return false;
          }
        }
      }
    }
    return true;
  };

  const writeOcc = (occ: Uint32Array, pose: Pose, ax: number, ay: number, remove = false): void => {
    const wordShift = ax >>> 5;
    const bitShift = ax & 31;
    const wpr = pose.wordsPerRow;
    for (let ly = 0; ly <= pose.maxY; ly++) {
      const pBase = ly * wpr;
      const wBase = (ay + ly) * wordsPerRow;
      if (bitShift === 0) {
        for (let w = 0; w < wpr; w++) {
          const m = pose.mask[pBase + w];
          if (remove) occ[wBase + w + wordShift] &= ~m;
          else occ[wBase + w + wordShift] |= m;
        }
      } else {
        for (let w = 0; w < wpr; w++) {
          const m = pose.mask[pBase + w];
          if (!m) continue;
          const lo = m << bitShift;
          const hi = m >>> (32 - bitShift);
          const gw = wBase + w + wordShift;
          if (remove) {
            occ[gw] &= ~lo;
            if (hi) occ[gw + 1] &= ~hi;
          } else {
            occ[gw] |= lo;
            if (hi) occ[gw + 1] |= hi;
          }
        }
      }
    }
  };

  // ---------- 候选锚点 ----------
  const seedBand = (need: number): number[] => {
    const forb = forbiddenPlanes[need];
    const out: number[] = [];
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        if (eligible[y * cols + x] && getBit(forb, y * wordsPerRow, x) === 0) {
          out.push(y * cols + x);
          break;
        }
      }
    }
    return out;
  };

  const allCandidates = (need: number, occ: Uint32Array): number[] => {
    const forb = forbiddenPlanes[need];
    const out: number[] = [];
    for (let y = 0; y < rows; y++) {
      const base = y * wordsPerRow;
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (eligible[i] && getBit(forb, base, x) === 0 && getBit(occ, base, x) === 0) out.push(i);
      }
    }
    return out;
  };

  /** 摆放后扩张 frontier：姿态占位格的四邻域 */
  const growFrontier = (
    frontier: Set<number>,
    pose: Pose,
    ax: number,
    ay: number,
    need: number,
    occ: Uint32Array,
  ): void => {
    const forb = forbiddenPlanes[need];
    const wpr = pose.wordsPerRow;
    for (let ly = 0; ly <= pose.maxY; ly++) {
      const pBase = ly * wpr;
      const wy = ay + ly;
      for (let lx = 0; lx <= pose.maxX; lx++) {
        if (getBit(pose.mask, pBase, lx) === 0) continue;
        const wx = ax + lx;
        for (const [nx, ny] of [[wx - 1, wy], [wx + 1, wy], [wx, wy - 1], [wx, wy + 1]] as const) {
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const idx = ny * cols + nx;
          if (!eligible[idx]) continue;
          if (getBit(forb, ny * wordsPerRow, nx) || getBit(occ, ny * wordsPerRow, nx)) continue;
          frontier.add(idx);
        }
      }
    }
  };

  // ---------- 锚点排序策略 ----------
  type AnchorStrategy = 'row' | 'col' | 'jitter' | 'reverse';
  const sortAnchors = (arr: number[], strategy: AnchorStrategy): void => {
    if (strategy === 'row') arr.sort((a, b) => a - b);
    else if (strategy === 'reverse') arr.sort((a, b) => b - a);
    else if (strategy === 'col') arr.sort((a, b) => (a % cols) - (b % cols) || (a / cols | 0) - (b / cols | 0));
    else {
      arr.sort((a, b) => a - b);
      const block = Math.max(16, Math.floor(arr.length / 12));
      for (let i = 0; i < arr.length; i += block) {
        const end = Math.min(arr.length, i + block);
        for (let k = end - 1; k > i; k--) {
          const j = i + rng.int(0, k - i + 1);
          [arr[k], arr[j]] = [arr[j], arr[k]];
        }
      }
    }
  };

  // ---------- 单次装填 ----------
  const pack = (order: Instance[], useAllPoses: boolean, strategy: AnchorStrategy = 'row'): PackedPlacement[] => {
    const occ = new Uint32Array(rows * wordsPerRow);
    const placed: PackedPlacement[] = [];
    const frontier = new Set<number>(seedBand(gradeRank('D')));
    const sorted: number[] = [];

    for (const instance of order) {
      const need = gradeRank(instance.piece.needGrade);
      const forb = forbiddenPlanes[need];
      const poses = useAllPoses
        ? instance.poses
        : [instance.poses.find((p) => p.canonical) ?? instance.poses[0]];
      let fit: { ox: number; oy: number; pose: Pose } | null = null;

      const tryFit = (anchors: number[]): boolean => {
        for (const anchor of anchors) {
          const ay = (anchor / cols) | 0;
          const ax = anchor % cols;
          for (const pose of poses) {
            if (fitsAt(pose, ax, ay, forb, occ)) {
              fit = { ox: ax, oy: ay, pose };
              return true;
            }
          }
        }
        return false;
      };

      sorted.length = 0;
      for (const v of frontier) sorted.push(v);
      sortAnchors(sorted, strategy);
      if (!tryFit(sorted)) {
        const list2 = allCandidates(need, occ);
        if (strategy === 'jitter') sortAnchors(list2, 'jitter');
        if (tryFit(list2)) for (const v of list2) frontier.add(v);
      }
      if (!fit) continue;
      const chosen: { ox: number; oy: number; pose: Pose } = fit;

      writeOcc(occ, chosen.pose, chosen.ox, chosen.oy);
      growFrontier(frontier, chosen.pose, chosen.ox, chosen.oy, need, occ);
      placed.push({ instance, pose: chosen.pose, ox: chosen.ox, oy: chosen.oy });
    }
    return placed;
  };

  // ---------- 压缩 ----------
  const compact = (placements: PackedPlacement[]): PackedPlacement[] => {
    const occ = new Uint32Array(rows * wordsPerRow);
    for (const p of placements) writeOcc(occ, p.pose, p.ox, p.oy);
    const out: PackedPlacement[] = [];
    const order = [...placements].sort((a, b) => a.oy * cols + a.ox - (b.oy * cols + b.ox));
    for (const cur of order) {
      writeOcc(occ, cur.pose, cur.ox, cur.oy, true);
      const need = gradeRank(cur.instance.piece.needGrade);
      const forb = forbiddenPlanes[need];
      const list = allCandidates(need, occ);
      let fit: { ox: number; oy: number; pose: Pose } | null = null;
      for (const anchor of list) {
        const ay = (anchor / cols) | 0;
        const ax = anchor % cols;
        for (const pose of cur.instance.poses) {
          if (fitsAt(pose, ax, ay, forb, occ)) {
            fit = { ox: ax, oy: ay, pose };
            break;
          }
        }
        if (fit) break;
      }
      if (!fit) fit = { ox: cur.ox, oy: cur.oy, pose: cur.pose };
      const np = { ...cur, ox: fit.ox, oy: fit.oy, pose: fit.pose };
      writeOcc(occ, np.pose, np.ox, np.oy);
      out.push(np);
    }
    return out;
  };

  const toResult = (placements: PackedPlacement[]) => {
    const placedIds = new Set(placements.map((p) => p.instance.instanceId));
    const placed: PlacedPiece[] = placements.map((p) => {
      const tx = originX + (p.ox + p.pose.marginCells) * cellMm - p.pose.bMinX;
      const ty = originY + (p.oy + p.pose.marginCells) * cellMm - p.pose.bMinY;
      const transformed = translate(p.pose.poly, tx, ty);
      return {
        pieceId: p.instance.piece.id,
        instanceId: p.instance.instanceId,
        x: tx,
        y: ty,
        rotation: p.pose.rotation,
        flipped: p.pose.flipped,
        transformed,
        valid: true,
        invalidReasons: [],
      };
    });
    const unplaced = instances.filter((i) => !placedIds.has(i.instanceId)).map((i) => i.instanceId);
    const usedArea = placements.reduce((s, p) => s + p.instance.piece.areaMm2, 0);
    return { placed, unplaced, usedArea };
  };

  const areaOf = (ps: PackedPlacement[]) => ps.reduce((s, p) => s + p.instance.piece.areaMm2, 0);

  // ---------- 贪心基线 ----------
  const greedyOrder = [...instances].sort((a, b) => b.piece.areaMm2 - a.piece.areaMm2);
  let best = pack(greedyOrder, false);
  let bestArea = areaOf(best);
  let bestCount = best.length;

  if (opts.algorithm === 'greedy') {
    return finalize(toResult(best), hideArea, 'greedy', t0);
  }

  // ---------- advanced：确定性组合矩阵 + 随机扰动 ----------
  const orderings: Instance[][] = [
    greedyOrder,
    [...instances].sort((a, b) => bbox(b.piece.polygon).w - bbox(a.piece.polygon).w),
    [...instances].sort((a, b) => bbox(b.piece.polygon).h - bbox(a.piece.polygon).h),
    [...instances].sort((a, b) => a.piece.areaMm2 - b.piece.areaMm2),
  ];
  // 确定性锚点策略（不含 jitter，jitter 留给随机阶段），保证结果可复现
  const detStrategies: AnchorStrategy[] = ['row', 'col', 'reverse'];
  // 前 N 轮 = 排序 × 锚点策略的完整笛卡尔积，纯确定性、与时间预算无关地产生差异化布局
  const matrix: { order: Instance[]; strategy: AnchorStrategy }[] = [];
  for (const o of orderings) for (const st of detStrategies) matrix.push({ order: o, strategy: st });
  const jitterStrategies: AnchorStrategy[] = ['row', 'col', 'jitter', 'reverse'];

  const budget = opts.timeBudgetMs ?? 12000;
  const maxIter = opts.maxIterations ?? 400;
  let iter = 0;
  let sinceImprove = 0;

  while (Date.now() - t0 < budget && iter < maxIter && sinceImprove < 100) {
    iter++;
    let order: Instance[];
    let strategy: AnchorStrategy;
    if (iter <= matrix.length) {
      ({ order, strategy } = matrix[iter - 1]);
    } else {
      order = shuffleBiased(instances, rng);
      strategy = jitterStrategies[rng.int(0, jitterStrategies.length)];
    }
    let placements = pack(order, true, strategy);
    if (iter > 2) placements = compact(placements);
    const area = areaOf(placements);
    const improved = placements.length > bestCount || (placements.length === bestCount && area > bestArea + 1);
    if (improved) {
      best = placements;
      bestArea = area;
      bestCount = placements.length;
      sinceImprove = 0;
      opts.onProgress?.(iter, bestArea / hideArea, 'improved');
    } else {
      sinceImprove++;
    }
    if (bestCount === instances.length) break;
  }

  best = compact(best);
  opts.onProgress?.(iter, areaOf(best) / hideArea, 'done');
  return finalize(toResult(best), hideArea, 'advanced', t0, iter);
}

export interface NestEngineOutput {
  placed: PlacedPiece[];
  unplaced: string[];
  usedAreaMm2: number;
  hideAreaMm2: number;
  utilization: number;
  elapsedMs: number;
  algorithm: 'greedy' | 'advanced';
  iterations: number;
}

function finalize(
  r: { placed: PlacedPiece[]; unplaced: string[]; usedArea: number },
  hideArea: number,
  algorithm: 'greedy' | 'advanced',
  t0: number,
  iterations = 0,
): NestEngineOutput {
  return {
    placed: r.placed,
    unplaced: r.unplaced,
    usedAreaMm2: r.usedArea,
    hideAreaMm2: hideArea,
    utilization: r.usedArea / hideArea,
    elapsedMs: Date.now() - t0,
    algorithm,
    iterations,
  };
}

// ---------- 姿态枚举 ----------
function buildPoses(piece: PatternPiece, hideGrain: number, cellMm: number, marginCells: number): Pose[] {
  const offsets = enumerateOffsets(piece.rotation);
  const variants: { flipped: boolean; base: number }[] = [{ flipped: false, base: hideGrain - piece.grainRefAngle }];
  if (piece.allowFlip) variants.push({ flipped: true, base: hideGrain + piece.grainRefAngle });

  const poses: Pose[] = [];
  const seen = new Set<string>();
  for (const v of variants) {
    let offIndex = 0;
    for (const off of offsets) {
      const rotation = v.base + off;
      const key = `${v.flipped}|${normalizeAngle(rotation).toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const poly = transformPiece(piece.polygon, 0, 0, rotation, v.flipped);
      poses.push(makePose(poly, rotation, v.flipped, cellMm, marginCells, !v.flipped && offIndex === 0));
      offIndex++;
    }
  }
  poses.sort((a, b) => Number(b.canonical) - Number(a.canonical) || a.maxX * a.maxY - b.maxX * b.maxY);
  return poses;
}

function enumerateOffsets(policy: RotationPolicy): number[] {
  if (policy.kind === 'locked') return [0];
  if (policy.kind === 'range') {
    const out: number[] = [];
    for (let a = policy.angleMinDeg; a <= policy.angleMaxDeg + 1e-9; a += policy.stepDeg) out.push((a * Math.PI) / 180);
    return out;
  }
  const out: number[] = [];
  for (let a = 0; a < 360; a += policy.stepDeg) out.push((a * Math.PI) / 180);
  return out;
}

function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

function makePose(
  poly: Polygon,
  rotation: number,
  flipped: boolean,
  cellMm: number,
  marginCells: number,
  canonical: boolean,
): Pose {
  const b = bbox(poly);
  const m = marginCells;
  const w = Math.ceil(b.w / cellMm) + 1;
  const h = Math.ceil(b.h / cellMm) + 1;
  const W = w + m * 2;
  const H = h + m * 2;
  const wordsPerRow = Math.ceil(W / 32);
  const local = new Grid2D(W, H, cellMm, b.minX - m * cellMm, b.minY - m * cellMm, 0);
  local.rasterize(poly, 1);
  const core: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (local.data[y * W + x] === 1) core.push(y * W + x);

  const dilated = new Set<number>(core);
  let frontier = [...core];
  for (let step = 0; step < m; step++) {
    const next: number[] = [];
    for (const idx of frontier) {
      const x = idx % W;
      const y = (idx / W) | 0;
      const nb = [idx - 1, idx + 1, idx - W, idx + W];
      if (x === 0) nb[0] = -1;
      if (x === W - 1) nb[1] = -1;
      if (y === 0) nb[2] = -1;
      if (y === H - 1) nb[3] = -1;
      for (const n of nb) if (n >= 0 && !dilated.has(n)) {
        dilated.add(n);
        next.push(n);
      }
    }
    frontier = next;
  }

  const mask = new Uint32Array(H * wordsPerRow);
  let maxX = 0;
  let maxY = 0;
  for (const idx of dilated) {
    const x = idx % W;
    const y = (idx / W) | 0;
    mask[y * wordsPerRow + (x >>> 5)] |= 1 << (x & 31);
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    rotation,
    flipped,
    canonical,
    poly,
    bMinX: b.minX,
    bMinY: b.minY,
    mask,
    wordsPerRow,
    maxX,
    maxY,
    marginCells: m,
    areaCells: core.length,
  };
}

function shuffleBiased(instances: Instance[], rng: Rng): Instance[] {
  const buckets = new Map<number, Instance[]>();
  for (const ins of instances) {
    const bucket = Math.floor(ins.piece.areaMm2 / 20000);
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket)!.push(ins);
  }
  const out: Instance[] = [];
  for (const k of [...buckets.keys()].sort((a, b) => b - a)) {
    const arr = buckets.get(k)!;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = rng.int(0, i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    out.push(...arr);
  }
  return out;
}

export function buildGradeGridFromHide(hide: Hide, cellMm: number): { grid: Grid2D } {
  return buildGradeGrid(hide, cellMm);
}

export function pieceGradeAllowedCell(need: import('../core/types').Grade, cell: import('../core/types').Grade): boolean {
  return gradeAllows(need, cell);
}

export function placementArea(pieces: PatternPiece[]): number {
  return pieces.reduce((s, p) => s + polygonArea(p.polygon), 0);
}
