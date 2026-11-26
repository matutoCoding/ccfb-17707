import { describe, it, expect } from 'vitest';
import { runNesting } from '../src/nest/engine';
import { validateLayout } from '../src/nest/validator';
import { Rng } from '../src/core/rng';
import { pointInPolygon } from '../src/core/geometry';
import { makeRectHide, makePiece, countsFor } from './helpers';
import type { Hide, PatternPiece } from '../src/core/types';

const CELL = 5;

type HideFixture = ReturnType<typeof makeRectHide>;

/** 对引擎结果做独立校验（不依赖引擎内部数据结构） */
function assertNoViolation(
  placed: ReturnType<typeof runNesting>['placed'],
  pieces: PatternPiece[],
  fixture: HideFixture,
): void {
  const res = validateLayout(placed, {
    hide: fixture.hide,
    gradeCells: fixture.grid,
    cellMm: CELL,
    piecesById: new Map(pieces.map((p) => [p.id, p])),
  });
  expect(res.issues, res.issues.map((i) => i.reasons.join(';')).join(' | ')).toEqual([]);
  expect(res.valid).toBe(true);
}

function norm(a: number): number {
  const twoPi = Math.PI * 2;
  return ((a % twoPi) + twoPi) % twoPi;
}

/** 归一化到 (-180,180] 度，便于和允许角度集合比较 */
function normDeg(rad: number): number {
  let d = (norm(rad) * 180) / Math.PI;
  if (d > 180) d -= 360;
  return d;
}

describe('排料硬约束（最高优先级）', () => {
  it('任何裁片都不压 D 级疵点、不越界、不重叠', () => {
    const fixture = makeRectHide(1500, 1000, [
      { x: 400, y: 400, rx: 120, ry: 90, grade: 'D' },
      { x: 1050, y: 700, rx: 80, ry: 80, grade: 'D' },
      { x: 800, y: 150, rx: 160, ry: 70, grade: 'B' },
    ]);
    const pieces = [
      makePiece('大片1', 300, 240, { needGrade: 'A' }),
      makePiece('大片2', 280, 220, { needGrade: 'A' }),
      makePiece('中片1', 200, 160, { needGrade: 'B' }),
      makePiece('中片2', 180, 150, { needGrade: 'C' }),
      makePiece('小片', 120, 100, { needGrade: 'D' }),
    ];
    const out = runNesting(
      { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts: countsFor(pieces, 4) },
      { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 4000 },
    );
    assertNoViolation(out.placed, pieces, fixture);

    // 几何级再验：每个裁片顶点必须落在皮内
    for (const p of out.placed) {
      for (const v of p.transformed) {
        expect(pointInPolygon(v, fixture.hide.outline), `裁片 ${p.instanceId} 顶点越界 (${v.x},${v.y})`).toBe(true);
      }
    }
  });

  it('A 级裁片绝不落在 B/C/D 格（显眼部位约束）', () => {
    const fixture = makeRectHide(1200, 900, [
      { x: 300, y: 300, rx: 200, ry: 150, grade: 'B', type: 'colordiff' },
      { x: 900, y: 650, rx: 120, ry: 120, grade: 'D' },
    ]);
    const pieces = [
      makePiece('坐垫面', 260, 220, {
        needGrade: 'A',
        rotation: { kind: 'range', angleMinDeg: -10, angleMaxDeg: 10, stepDeg: 10 },
      }),
    ];
    const out = runNesting(
      { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts: countsFor(pieces, 8) },
      { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 3000 },
    );
    assertNoViolation(out.placed, pieces, fixture);
    expect(out.placed.length).toBeGreaterThan(0);
  });

  it('locked 裁片只能沿皮纹，range 裁片角度落在允许离散集合', () => {
    const fixture = makeRectHide(1000, 800, [{ x: 500, y: 400, rx: 100, ry: 100, grade: 'D' }]);
    const locked = makePiece('锁死片', 300, 120, { rotation: { kind: 'locked' }, allowFlip: false });
    const ranged = makePiece('范围片', 240, 160, {
      rotation: { kind: 'range', angleMinDeg: -15, angleMaxDeg: 15, stepDeg: 15 },
      allowFlip: false,
    });
    const pieces = [locked, ranged];
    const out = runNesting(
      { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts: countsFor(pieces, 3) },
      { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 3000 },
    );
    for (const p of out.placed) {
      const piece = pieces.find((x) => x.id === p.pieceId)!;
      if (piece.rotation.kind === 'locked') {
        expect(Math.abs(norm(p.rotation)), `locked 裁片被旋转了 ${p.rotation}`).toBeLessThan(1e-6);
      } else {
        const deg = normDeg(p.rotation);
        expect([-15, 0, 15].some((a) => Math.abs(a - deg) < 1e-6), `角度 ${deg} 不在允许集合`).toBe(true);
      }
      expect(p.flipped).toBe(false);
    }
  });
});

describe('性能验收', () => {
  it('benchmark: 单张皮 <15 秒，高级比贪心利用率高 ≥5 个百分点', () => {
    const fixture = makeRectHide(2200, 1500, [
      { x: 450, y: 350, rx: 130, ry: 100, grade: 'D' },
      { x: 1200, y: 500, rx: 100, ry: 160, grade: 'D' },
      { x: 1750, y: 1050, rx: 150, ry: 110, grade: 'D' },
      { x: 700, y: 1150, rx: 180, ry: 90, grade: 'B' },
      { x: 1600, y: 300, rx: 120, ry: 120, grade: 'C' },
    ]);
    const pieces = [
      makePiece('P560x420', 560, 420, { needGrade: 'B' }),
      makePiece('P400x300', 400, 300, { needGrade: 'B' }),
      makePiece('P300x240', 300, 240, { needGrade: 'C' }),
      makePiece('P220x180', 220, 180, { needGrade: 'C' }),
      makePiece('P160x140', 160, 140, { needGrade: 'D' }),
      makePiece('P120x100', 120, 100, { needGrade: 'D' }),
    ];
    const counts = countsFor(pieces, 6);
    const input = { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts };

    const greedy = runNesting(input, { algorithm: 'greedy', cellMm: CELL, timeBudgetMs: 4000 });
    const t0 = Date.now();
    const advanced = runNesting(input, { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 10000 });
    const wall = Date.now() - t0;

    assertNoViolation(greedy.placed, pieces, fixture);
    assertNoViolation(advanced.placed, pieces, fixture);

    expect(wall).toBeLessThan(15000);
    expect(advanced.elapsedMs).toBeLessThan(15000);

    const gain = advanced.utilization - greedy.utilization;
    console.log(
      `贪心 ${(greedy.utilization * 100).toFixed(2)}% (${greedy.placed.length}片) → ` +
        `高级 ${(advanced.utilization * 100).toFixed(2)}% (${advanced.placed.length}片)，` +
        `提升 ${(gain * 100).toFixed(2)} 点，高级耗时 ${advanced.elapsedMs}ms / 墙钟 ${wall}ms`,
    );
    expect(gain).toBeGreaterThanOrEqual(0.05);
    expect(advanced.placed.length).toBeGreaterThanOrEqual(greedy.placed.length);
  });

  it('空间充足时全部裁片摆下且零违规', () => {
    const fixture = makeRectHide(2000, 1500, []);
    const pieces = [makePiece('片', 200, 150, { needGrade: 'A' })];
    const out = runNesting(
      { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts: countsFor(pieces, 20) },
      { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 3000 },
    );
    expect(out.unplaced.length).toBe(0);
    expect(out.placed.length).toBe(20);
    assertNoViolation(out.placed, pieces, fixture);
  });
});

describe('确定性', () => {
  it('同种子两次运行结果一致', () => {
    const fixture = makeRectHide(1200, 900, [{ x: 500, y: 400, rx: 120, ry: 120, grade: 'D' }]);
    const pieces = [makePiece('a', 240, 180), makePiece('b', 160, 130)];
    const input = { hide: fixture.hide, gradeCells: fixture.grid, pieces, counts: countsFor(pieces, 5) };
    const o1 = runNesting(input, { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 1500, rng: new Rng(77) });
    const o2 = runNesting(input, { algorithm: 'advanced', cellMm: CELL, timeBudgetMs: 1500, rng: new Rng(77) });
    const sig = (p: (typeof o1.placed)[number]) => `${p.instanceId}@${p.x.toFixed(1)},${p.y.toFixed(1)},${p.rotation.toFixed(3)}`;
    expect(o1.placed.map(sig)).toEqual(o2.placed.map(sig));
  });
});
