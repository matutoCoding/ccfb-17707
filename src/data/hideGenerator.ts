// 合成测试数据：10 张皮扫描图（含标定板、疤痕/虫眼/褶皱/色差、肚皮松）
// 浏览器端用 Canvas2D 生成，确定性 Rng 保证可复现
import type { Batch, Calibration, Defect, DefectType, Hide, Polygon, Pt } from '../core/types';
import { DEFECT_DEFAULT_GRADE } from '../core/types';
import { Rng, makeId } from '../core/rng';
import {
  ellipsePolygon,
  circlePolygon,
  bbox,
  centroid,
  scalePolygon,
  polygonArea,
  ensureCCW,
} from '../core/geometry';

export const CANVAS_W = 900;
export const CANVAS_H = 760;
export const BOARD_PX = 90; // 标定板边长像素
export const BOARD_MM = 100; // 标定板物理边长 100mm
export const MM_PER_PX = BOARD_MM / BOARD_PX;

interface HideSpec {
  seed: number;
  belly: boolean;
  defectDensity: number; // 0.6 ~ 1.6
}

const HIDE_SPECS: HideSpec[] = [
  { seed: 101, belly: true, defectDensity: 1.4 },
  { seed: 202, belly: true, defectDensity: 1.1 },
  { seed: 303, belly: false, defectDensity: 0.7 },
  { seed: 404, belly: true, defectDensity: 1.5 },
  { seed: 505, belly: false, defectDensity: 0.9 },
  { seed: 606, belly: true, defectDensity: 1.2 },
  { seed: 707, belly: false, defectDensity: 0.6 },
  { seed: 808, belly: true, defectDensity: 1.6 },
  { seed: 909, belly: false, defectDensity: 1.0 },
  { seed: 1010, belly: true, defectDensity: 1.3 },
];

interface GeneratedHide {
  hide: Hide;
  canvas: HTMLCanvasElement;
}

/** 生成不规则牛侧面轮廓（带颈肩部凸起与腹部波浪），像素坐标 */
function hideOutlinePx(rng: Rng): Polygon {
  const cx = CANVAS_W / 2 + rng.range(-30, 30);
  const cy = CANVAS_H / 2 + rng.range(-20, 20);
  const rx = rng.range(300, 340);
  const ry = rng.range(235, 265);
  const pts: Pt[] = [];
  const n = 64;
  // 固定几个方向的谐波，让每张皮轮廓不同但自然
  const ph1 = rng.range(0, Math.PI * 2);
  const ph2 = rng.range(0, Math.PI * 2);
  const ph3 = rng.range(0, Math.PI * 2);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    let k =
      1 +
      0.09 * Math.sin(3 * a + ph1) +
      0.06 * Math.cos(5 * a + ph2) +
      0.04 * Math.sin(8 * a + ph3);
    // 颈部（左上）略鼓，尾部（右侧）略收
    k += 0.08 * Math.exp(-Math.pow(angleDist(a, Math.PI * 1.15), 2) / 0.25);
    k -= 0.1 * Math.exp(-Math.pow(angleDist(a, 0), 2) / 0.18);
    pts.push({ x: cx + Math.cos(a) * rx * k, y: cy + Math.sin(a) * ry * k });
  }
  return ensureCCW(pts);
}

function angleDist(a: number, b: number): number {
  let d = Math.abs(a - b) % (Math.PI * 2);
  if (d > Math.PI) d = Math.PI * 2 - d;
  return d;
}

/** 在轮廓内随机取点 */
function randomPointInside(rng: Rng, outline: Polygon, margin = 40): Pt {
  const b = bbox(outline);
  for (let tries = 0; tries < 200; tries++) {
    const p = { x: rng.range(b.minX + margin, b.maxX - margin), y: rng.range(b.minY + margin, b.maxY - margin) };
    if (pointInPoly(p, outline)) return p;
  }
  return centroid(outline);
}

function pointInPoly(p: Pt, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    if (pi.y > p.y !== pj.y > p.y && p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside;
    }
  }
  return inside;
}

function pxToMmPoly(poly: Polygon, origin: Pt): Polygon {
  return poly.map((p) => ({ x: (p.x - origin.x) * MM_PER_PX, y: (p.y - origin.y) * MM_PER_PX }));
}

/** 生成单张皮 */
export function generateHide(index: number, batchId: string): GeneratedHide {
  const spec = HIDE_SPECS[index % HIDE_SPECS.length];
  const rng = new Rng(spec.seed);
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d')!;

  // 背景（扫描台，深灰）
  ctx.fillStyle = '#3a3d40';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  const outlinePx = hideOutlinePx(rng);
  const ob = bbox(outlinePx);

  // 皮面基色（每张略有差异，模拟天然色差）
  const baseR = 196 + rng.int(-12, 14);
  const baseG = 148 + rng.int(-10, 12);
  const baseB = 96 + rng.int(-8, 10);

  // 绘制皮身
  ctx.save();
  pathFromPoly(ctx, outlinePx);
  ctx.clip();
  const grad = ctx.createRadialGradient(
    (ob.minX + ob.maxX) / 2,
    (ob.minY + ob.maxY) / 2,
    40,
    (ob.minX + ob.maxX) / 2,
    (ob.minY + ob.maxY) / 2,
    ob.w * 0.7,
  );
  grad.addColorStop(0, `rgb(${baseR + 14},${baseG + 10},${baseB + 8})`);
  grad.addColorStop(1, `rgb(${baseR - 18},${baseG - 14},${baseB - 10})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // 皮纹：细密方向纹理（沿 x 方向的短纹）
  const grainAngle = rng.range(-0.25, 0.25);
  ctx.strokeStyle = 'rgba(90,60,35,0.10)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 2600; i++) {
    const p = randomPointInside(rng, outlinePx, 8);
    const len = rng.range(3, 10);
    const a = grainAngle + rng.gaussian(0, 0.18);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + Math.cos(a) * len, p.y + Math.sin(a) * len);
    ctx.stroke();
  }
  // 毛孔噪点
  const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = rng.gaussian(0, 7);
    img.data[i] = clampByte(img.data[i] + n);
    img.data[i + 1] = clampByte(img.data[i + 1] + n);
    img.data[i + 2] = clampByte(img.data[i + 2] + n);
  }
  ctx.putImageData(img, 0, 0);

  // 肚皮松：下半部大块轻微褶皱 + 色浅
  let bellyPx: Polygon | null = null;
  if (spec.belly) {
    const bc = { x: (ob.minX + ob.maxX) / 2 + rng.range(-30, 30), y: ob.maxY - rng.range(70, 110) };
    bellyPx = ellipsePolygon(bc.x, bc.y, rng.range(150, 190), rng.range(70, 95), 40, rng.range(-0.2, 0.2));
    pathFromPoly(ctx, bellyPx);
    ctx.fillStyle = 'rgba(235,205,160,0.18)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,85,50,0.18)';
    ctx.lineWidth = 1.2;
    for (let k = 0; k < 26; k++) {
      const y = bc.y + rng.range(-55, 55);
      const x0 = bc.x - rng.range(90, 150);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      for (let t = 0; t <= 8; t++) {
        const x = x0 + (t / 8) * 260;
        ctx.lineTo(x, y + Math.sin(t * 1.3 + k) * rng.range(2, 5));
      }
      ctx.stroke();
    }
  }

  // 疵点（像素坐标绘制，同时生成毫米多边形）
  const defects: Defect[] = [];
  const d = spec.defectDensity;
  const holeN = Math.round(rng.range(3, 7) * d);
  const scarN = Math.round(rng.range(2, 5) * d);
  const wrinkleN = Math.round(rng.range(2, 4) * d);
  const colorN = Math.round(rng.range(1, 3) * d);

  for (let k = 0; k < holeN; k++) {
    const p = randomPointInside(rng, outlinePx, 60);
    const r = rng.range(2.5, 5.5);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#241a12';
    ctx.fill();
    defects.push(mkDefect(rng, 'hole', circlePolygon(p.x, p.y, r * 1.6, 14)));
  }
  for (let k = 0; k < scarN; k++) {
    const p = randomPointInside(rng, outlinePx, 70);
    const rx = rng.range(12, 26);
    const ry = rng.range(8, 16);
    const rot = rng.range(0, Math.PI);
    const poly = ellipsePolygon(p.x, p.y, rx, ry, 22, rot);
    pathFromPoly(ctx, poly);
    ctx.fillStyle = 'rgba(94,58,36,0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(60,36,20,0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    defects.push(mkDefect(rng, 'scar', poly));
  }
  for (let k = 0; k < wrinkleN; k++) {
    const p = randomPointInside(rng, outlinePx, 80);
    const len = rng.range(60, 130);
    const ang = rng.range(-0.5, 0.5);
    ctx.strokeStyle = 'rgba(80,52,30,0.55)';
    ctx.lineWidth = rng.range(1.5, 2.6);
    const pts: Pt[] = [];
    ctx.beginPath();
    for (let t = 0; t <= 10; t++) {
      const tt = t / 10;
      const x = p.x - len / 2 + tt * len;
      const y = p.y + Math.sin(tt * Math.PI * 2 + k) * rng.range(4, 9) + (tt - 0.5) * len * Math.sin(ang) * 0.3;
      pts.push({ x, y });
      t === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
    // 包一条宽松多边形
    const hull = ellipsePolygon(p.x, p.y, len / 2, 12, 24, ang);
    defects.push(mkDefect(rng, 'wrinkle', hull));
  }
  for (let k = 0; k < colorN; k++) {
    const p = randomPointInside(rng, outlinePx, 100);
    const rx = rng.range(40, 75);
    const ry = rng.range(30, 55);
    const poly = ellipsePolygon(p.x, p.y, rx, ry, 28, rng.range(0, Math.PI));
    pathFromPoly(ctx, poly);
    const tint = rng.pick([
      'rgba(150,110,70,0.22)',
      'rgba(225,190,140,0.22)',
      'rgba(120,90,60,0.20)',
    ]);
    ctx.fillStyle = tint;
    ctx.fill();
    defects.push(mkDefect(rng, 'colordiff', poly));
  }
  ctx.restore();

  // 皮身边缘描边
  pathFromPoly(ctx, outlinePx);
  ctx.strokeStyle = 'rgba(60,40,25,0.8)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 标定板（放在皮外左上扫描台上，深色板 + 白色棋盘格）
  const bx = 26;
  const by = 26;
  ctx.fillStyle = '#2b2d30';
  ctx.fillRect(bx, by, BOARD_PX, BOARD_PX);
  const cells = 6;
  const cs = BOARD_PX / cells;
  for (let yy = 0; yy < cells; yy++) {
    for (let xx = 0; xx < cells; xx++) {
      if ((xx + yy) % 2 === 0) {
        ctx.fillStyle = '#e8e8e8';
        ctx.fillRect(bx + xx * cs, by + yy * cs, cs, cs);
      }
    }
  }
  ctx.strokeStyle = '#101214';
  ctx.lineWidth = 2;
  ctx.strokeRect(bx, by, BOARD_PX, BOARD_PX);

  // ---------- 毫米坐标换算 ----------
  const origin: Pt = { x: 0, y: 0 };
  const outlineMm = pxToMmPoly(outlinePx, origin);
  const bellyMm = bellyPx ? pxToMmPoly(bellyPx, origin) : null;
  const defectsMm = defects.map((df) => ({ ...df, polygon: pxToMmPoly(df.polygon, origin) }));

  const calibration: Calibration = {
    boardPx: [
      { x: bx, y: by },
      { x: bx + BOARD_PX, y: by },
      { x: bx + BOARD_PX, y: by + BOARD_PX },
      { x: bx, y: by + BOARD_PX },
    ],
    boardSizeMm: BOARD_MM,
    mmPerPx: MM_PER_PX,
  };

  const hide: Hide = {
    id: makeId('hide', rng),
    batchId,
    name: `H-${String(index + 1).padStart(2, '0')}`,
    createdAt: Date.now() + index,
    imageName: `hide-${index + 1}.png`,
    imageWidthPx: CANVAS_W,
    imageHeightPx: CANVAS_H,
    calibration,
    outline: outlineMm,
    areaMm2: polygonArea(outlineMm),
    belly: bellyMm,
    grainAngle,
    defects: defectsMm,
    inspected: false,
  };
  return { hide, canvas };
}

function mkDefect(rng: Rng, type: DefectType, polyPx: Polygon): Defect {
  return {
    id: makeId('def', rng),
    type,
    grade: DEFECT_DEFAULT_GRADE[type],
    polygon: polyPx, // 像素坐标，稍后统一转毫米
    confidence: 1,
  };
}

function pathFromPoly(ctx: CanvasRenderingContext2D, poly: Polygon): void {
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
  ctx.closePath();
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, v));
}

/** 生成整批 10 张皮 */
export function generateBatch(batchName: string, supplier: string): {
  batch: Batch;
  hides: GeneratedHide[];
} {
  const rng = new Rng(42);
  const batch: Batch = {
    id: makeId('batch', rng),
    name: batchName,
    supplier,
    createdAt: Date.now(),
    note: '合成测试批次，10 张整张牛皮',
  };
  const hides = HIDE_SPECS.map((_, i) => generateHide(i, batch.id));
  return { batch, hides };
}

export { scalePolygon };
