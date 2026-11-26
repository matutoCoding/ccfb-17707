// DXF（R12/R2000 子集）导入解析与导出
// 支持实体：LWPOLYLINE / POLYLINE(VERTEX) / LINE / CIRCLE / ARC / ELLIPSE
// 单位约定：文件单位按毫米处理
import type { Polygon, Pt } from '../core/types';

export interface DxfEntity {
  type: string;
  polygon?: Polygon;
  layer?: string;
}

export interface DxfParseResult {
  entities: DxfEntity[];
  /** 所有 LWPOLYLINE/POLYLINE 闭合轮廓，按面积降序（最大的通常是主裁片） */
  closedPolylines: Polygon[];
}

/** 把 DXF 文本切成 [code, value] 配对 */
function pairTokens(text: string): [number, string][] {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (Number.isNaN(code)) {
      i--;
      continue;
    }
    pairs.push([code, lines[i + 1].trim()]);
  }
  return pairs;
}

export function parseDxf(text: string): DxfParseResult {
  const pairs = pairTokens(text);
  const entities: DxfEntity[] = [];
  const closedPolylines: Polygon[] = [];
  let i = 0;

  const readEntity = (): DxfEntity | null => {
    let type = '';
    let layer = '';
    const pts: Pt[] = [];
    let closed = false;
    let cx = 0;
    let cy = 0;
    let x2 = 0;
    let y2 = 0;
    let radius = 0;
    let ellipseMajorX = 1;
    let ellipseMajorY = 0;
    let ellipseRatio = 1;
    let ellipseStart = 0;
    let ellipseEnd = Math.PI * 2;

    for (; i < pairs.length; i++) {
      const [code, val] = pairs[i];
      if (code === 0) {
        if (type) break; // 下一个实体开始
        type = val;
        if (type === 'ENDSEC' || type === 'EOF') return null;
        continue;
      }
      switch (code) {
        case 8:
          layer = val;
          break;
        case 10:
          cx = Number(val);
          break;
        case 20:
          cy = Number(val);
          if (type === 'LWPOLYLINE') pts.push({ x: cx, y: cy });
          break;
        case 70:
          closed = (Number(val) & 1) === 1;
          break;
        case 40:
          if (type === 'CIRCLE' || type === 'ARC') radius = Number(val);
          else if (type === 'ELLIPSE') ellipseRatio = Number(val);
          break;
        case 11:
          if (type === 'LINE') x2 = Number(val);
          else ellipseMajorX = Number(val);
          break;
        case 21:
          if (type === 'LINE') y2 = Number(val);
          else ellipseMajorY = Number(val);
          break;
        case 41:
          if (type === 'LWPOLYLINE') break;
          break;
        case 50:
          ellipseStart = (Number(val) * Math.PI) / 180;
          break;
        case 51:
          ellipseEnd = (Number(val) * Math.PI) / 180;
          break;
      }
      // POLYLINE 的 VERTEX 子实体在 consumePolyline 中单独处理
    }

    let polygon: Polygon | undefined;
    if (type === 'LWPOLYLINE' && pts.length >= 3) {
      polygon = closed || dist2(pts[0], pts[pts.length - 1]) < 1e-6 ? pts : pts;
      if (closed && dist2(pts[0], pts[pts.length - 1]) < 1e-6) polygon = pts.slice(0, -1);
    } else if (type === 'CIRCLE' && radius > 0) {
      polygon = [];
      for (let k = 0; k < 36; k++) {
        const a = (k / 36) * Math.PI * 2;
        polygon.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
      }
    } else if (type === 'ELLIPSE') {
      const major = Math.hypot(ellipseMajorX, ellipseMajorY);
      const rot = Math.atan2(ellipseMajorY, ellipseMajorX);
      const rMinor = major * ellipseRatio;
      polygon = [];
      const seg = 40;
      for (let k = 0; k <= seg; k++) {
        const t = ellipseStart + ((ellipseEnd - ellipseStart) * k) / seg;
        const ex = Math.cos(t) * major;
        const ey = Math.sin(t) * rMinor;
        polygon.push({
          x: cx + ex * Math.cos(rot) - ey * Math.sin(rot),
          y: cy + ex * Math.sin(rot) + ey * Math.cos(rot),
        });
      }
    } else if (type === 'LINE') {
      polygon = [
        { x: cx, y: cy },
        { x: x2, y: y2 },
      ];
    }

    if (polygon && polygon.length >= 3) {
      if (closed) closedPolylines.push(polygon);
      return { type, polygon, layer };
    }
    return { type, layer };
  };

  // 处理旧式 POLYLINE/VERTEX
  const consumePolyline = (): Polygon => {
    const poly: Pt[] = [];
    let closed = false;
    while (i < pairs.length) {
      const [code, val] = pairs[i];
      if (code === 0 && val === 'VERTEX') {
        i++;
        let vx = 0;
        let vy = 0;
        while (i < pairs.length && !(pairs[i][0] === 0)) {
          const [c, v] = pairs[i];
          if (c === 10) vx = Number(v);
          if (c === 20) vy = Number(v);
          if (c === 70) closed = (Number(v) & 1) === 1;
          i++;
        }
        poly.push({ x: vx, y: vy });
        continue;
      }
      if (code === 0 && val === 'SEQEND') {
        i++;
        break;
      }
      i++;
    }
    if (closed && poly.length && dist2(poly[0], poly[poly.length - 1]) < 1e-6) poly.pop();
    if (poly.length >= 3) closedPolylines.push(poly);
    return poly;
  };

  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 0 && val === 'POLYLINE') {
      i++;
      const poly = consumePolyline();
      entities.push({ type: 'POLYLINE', polygon: poly });
      continue;
    }
    if (code === 0 && ['LWPOLYLINE', 'CIRCLE', 'ARC', 'ELLIPSE', 'LINE'].includes(val)) {
      const e = readEntity();
      if (e) entities.push(e);
      continue;
    }
    i++;
  }

  closedPolylines.sort((a, b) => Math.abs(signedAreaOf(b)) - Math.abs(signedAreaOf(a)));
  return { entities, closedPolylines };
}

function dist2(a: Pt, b: Pt): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

function signedAreaOf(poly: Polygon): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** 导出 R12 ASCII DXF（LWPOLYLINE 用 POLYLINE/VERTEX 兼容老规范） */
export function writeDxf(polygons: { name: string; polygon: Polygon }[]): string {
  const lines: string[] = [];
  const add = (code: number | string, value: number | string) => {
    lines.push(String(code));
    lines.push(String(value));
  };

  add(0, 'SECTION');
  add(2, 'HEADER');
  add(9, '$ACADVER');
  add(1, 'AC1009');
  add(9, '$INSUNITS');
  add(70, 4); // 毫米
  add(0, 'ENDSEC');

  add(0, 'SECTION');
  add(2, 'TABLES');
  add(0, 'TABLE');
  add(2, 'LAYER');
  add(70, Math.max(1, polygons.length));
  const layers = [...new Set(polygons.map((p, i) => p.name || `PIECE${i + 1}`))];
  for (const name of layers) {
    add(0, 'LAYER');
    add(2, name);
    add(70, 0);
    add(62, 7);
    add(6, 'CONTINUOUS');
  }
  add(0, 'ENDTAB');
  add(0, 'ENDSEC');

  add(0, 'SECTION');
  add(2, 'ENTITIES');
  polygons.forEach(({ name, polygon }, idx) => {
    const layer = name || `PIECE${idx + 1}`;
    add(0, 'POLYLINE');
    add(8, layer);
    add(66, 1);
    add(70, 1); // 闭合
    add(10, 0);
    add(20, 0);
    add(30, 0);
    for (const p of polygon) {
      add(0, 'VERTEX');
      add(8, layer);
      add(10, p.x.toFixed(3));
      add(20, p.y.toFixed(3));
      add(30, 0);
    }
    add(0, 'SEQEND');
    add(8, layer);
  });
  add(0, 'ENDSEC');
  add(0, 'EOF');
  return lines.join('\r\n');
}
