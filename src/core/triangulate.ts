// 耳切法三角化（ear clipping），支持带孔洞多边形
// 输出三角形索引数组，每 3 个索引一组，索引对应输入顶点数组
import type { Polygon, Pt } from './types';
import { signedArea } from './geometry';

interface Ring {
  idx: number[];
  isHole: boolean;
}

/** 带孔洞三角化：outer 逆时针，holes 顺时针；返回 [a,b,c,...] 顶点索引 */
export function triangulate(outer: Polygon, holes: Polygon[] = []): number[] {
  const vertices: Pt[] = [...outer];
  const rings: Ring[] = [{ idx: outer.map((_, i) => i), isHole: false }];
  for (const h of holes) {
    const start = vertices.length;
    vertices.push(...h);
    rings.push({ idx: h.map((_, i) => start + i), isHole: true });
  }

  if (holes.length === 0) {
    return earClip(vertices, rings[0].idx, signedArea(outer) > 0);
  }
  // 有孔洞：把孔洞通过“桥边”合并进外环，形成一个退化单环
  const merged = mergeHoles(vertices, rings);
  return earClip(vertices, merged, true);
}

function mergeHoles(vertices: Pt[], rings: Ring[]): number[] {
  let outer = [...rings[0].idx];
  for (let hi = 1; hi < rings.length; hi++) {
    const hole = rings[hi].idx;
    // 找孔洞最右点
    let hrIdx = 0;
    for (let i = 1; i < hole.length; i++) {
      if (vertices[hole[i]].x > vertices[hole[hrIdx]].x) hrIdx = i;
    }
    const hp = vertices[hole[hrIdx]];
    // 从该点向右找与外环最近的交点
    let bestOuter = -1;
    let bestX = Infinity;
    for (let i = 0; i < outer.length; i++) {
      const a = vertices[outer[i]];
      const b = vertices[outer[(i + 1) % outer.length]];
      if ((a.y > hp.y) !== (b.y > hp.y)) {
        const x = a.x + ((hp.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (x > hp.x && x < bestX) {
          bestX = x;
          bestOuter = i;
        }
      }
    }
    if (bestOuter < 0) {
      // 退化：取外环最近顶点
      let bd = Infinity;
      for (let i = 0; i < outer.length; i++) {
        const d = Math.hypot(vertices[outer[i]].x - hp.x, vertices[outer[i]].y - hp.y);
        if (d < bd) {
          bd = d;
          bestOuter = i;
        }
      }
    }
    const oi = (bestOuter + 1) % outer.length;
    // 桥接：外环断开处插入 孔洞点序列(正向) + 桥点重复
    const newRing: number[] = [];
    for (let i = 0; i <= bestOuter; i++) newRing.push(outer[i]);
    newRing.push(outer[oi]);
    // 孔洞沿桥点开始整圈（保持孔洞顺时针遍历）
    const hStart = hrIdx;
    for (let k = 0; k < hole.length; k++) {
      newRing.push(hole[(hStart + k) % hole.length]);
    }
    newRing.push(hole[hStart]);
    newRing.push(outer[oi]);
    for (let i = oi + 1; i < outer.length; i++) newRing.push(outer[i]);
    outer = newRing;
  }
  return outer;
}

function earClip(vertices: Pt[], ringIdx: number[], ccw: boolean): number[] {
  let ring = ccw ? [...ringIdx] : [...ringIdx].reverse();
  const tris: number[] = [];
  let guard = ring.length * ring.length + 10;

  const isConvex = (i: number): boolean => {
    const a = vertices[ring[(i - 1 + ring.length) % ring.length]];
    const b = vertices[ring[i]];
    const c = vertices[ring[(i + 1) % ring.length]];
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
  };
  const containsPoint = (ai: number, bi: number, ci: number, p: Pt): boolean => {
    const a = vertices[ai];
    const b = vertices[bi];
    const c = vertices[ci];
    const d1 = sign(p, a, b);
    const d2 = sign(p, b, c);
    const d3 = sign(p, c, a);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  };

  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      if (!isConvex(i)) continue;
      const ia = ring[(i - 1 + ring.length) % ring.length];
      const ib = ring[i];
      const ic = ring[(i + 1) % ring.length];
      let ear = true;
      for (let j = 0; j < ring.length; j++) {
        if (j === i || j === (i - 1 + ring.length) % ring.length || j === (i + 1) % ring.length) continue;
        if (containsPoint(ia, ib, ic, vertices[ring[j]])) {
          ear = false;
          break;
        }
      }
      if (ear) {
        tris.push(ia, ib, ic);
        ring.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // 数值退化：强制剪掉当前凸点，避免死循环
      for (let i = 0; i < ring.length; i++) {
        if (isConvex(i)) {
          tris.push(ring[(i - 1 + ring.length) % ring.length], ring[i], ring[(i + 1) % ring.length]);
          ring.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
  }
  if (ring.length === 3) tris.push(ring[0], ring[1], ring[2]);
  return tris;
}

function sign(p: Pt, a: Pt, b: Pt): number {
  return (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
}
