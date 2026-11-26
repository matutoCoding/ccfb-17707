// 图像处理原语（纯函数，操作 ImageData / Uint8 数组），验皮自动检测使用
export interface GrayImage {
  w: number;
  h: number;
  data: Float32Array; // 0..255 灰度
}

export function toGray(img: ImageData): GrayImage {
  const { width: w, height: h, data } = img;
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    out[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return { w, h, data: out };
}

/** 盒式模糊（可分离，O(n)），radius 为单边像素数 */
export function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = -radius; x <= radius; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      const xOut = Math.max(0, x - radius);
      const xIn = Math.min(w - 1, x + radius + 1);
      sum += src[row + xIn] - src[row + xOut];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      const yOut = Math.max(0, y - radius);
      const yIn = Math.min(h - 1, y + radius + 1);
      sum += tmp[yIn * w + x] - tmp[yOut * w + x];
    }
  }
  return out;
}

/** 局部标准差图（利用 E[I] 与 E[I²] 的盒式模糊） */
export function localStd(gray: GrayImage, radius: number): Float32Array {
  const { w, h, data } = gray;
  const sq = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) sq[i] = data[i] * data[i];
  const mean = boxBlur(data, w, h, radius);
  const meanSq = boxBlur(sq, w, h, radius);
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const v = meanSq[i] - mean[i] * mean[i];
    out[i] = Math.sqrt(Math.max(0, v));
  }
  return out;
}

export interface Component {
  id: number;
  pixels: number[]; // 像素线性索引
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 4 邻域连通域，mask[i]===1 的像素参与；maxSize 以上的域忽略（0=不限） */
export function connectedComponents(
  mask: Uint8Array,
  w: number,
  h: number,
  opts: { minSize?: number; maxSize?: number } = {},
): Component[] {
  const minSize = opts.minSize ?? 3;
  const maxSize = opts.maxSize ?? 0;
  const labels = new Int32Array(w * h).fill(-1);
  const comps: Component[] = [];

  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1 || labels[start] !== -1) continue;
    const id = comps.length;
    const comp: Component = { id, pixels: [], minX: w, minY: h, maxX: 0, maxY: 0 };
    const stack = [start];
    labels[start] = id;
    while (stack.length) {
      const i = stack.pop()!;
      comp.pixels.push(i);
      const x = i % w;
      const y = (i / w) | 0;
      if (x < comp.minX) comp.minX = x;
      if (x > comp.maxX) comp.maxX = x;
      if (y < comp.minY) comp.minY = y;
      if (y > comp.maxY) comp.maxY = y;
      const nb = [i - 1, i + 1, i - w, i + w];
      if (x === 0) nb[0] = -1;
      if (x === w - 1) nb[1] = -1;
      if (y === 0) nb[2] = -1;
      if (y === h - 1) nb[3] = -1;
      for (const n of nb) {
        if (n >= 0 && mask[n] === 1 && labels[n] === -1) {
          labels[n] = id;
          stack.push(n);
        }
      }
    }
    if (comp.pixels.length >= minSize && (maxSize === 0 || comp.pixels.length <= maxSize)) {
      comps.push(comp);
    }
  }
  return comps;
}

/** 阈值二值化 */
export function threshold(src: Float32Array, t: number, op: 'lt' | 'gt'): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    out[i] = op === 'lt' ? (src[i] < t ? 1 : 0) : src[i] > t ? 1 : 0;
  }
  return out;
}

/** 掩码膨胀（4 邻域，r 次） */
export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  let src = mask;
  for (let k = 0; k < r; k++) {
    const dst = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (src[i]) {
          dst[i] = 1;
          if (x > 0) dst[i - 1] = 1;
          if (x < w - 1) dst[i + 1] = 1;
          if (y > 0) dst[i - w] = 1;
          if (y < h - 1) dst[i + w] = 1;
        }
      }
    }
    src = dst;
  }
  return src;
}

/** RGB 色差（简化 Lab：先做 gamma 校正的近似，再算欧氏距离） */
export function colorDiffMap(img: ImageData, radius: number): Float32Array {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const rCh = new Float32Array(n);
  const gCh = new Float32Array(n);
  const bCh = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rCh[i] = data[i * 4];
    gCh[i] = data[i * 4 + 1];
    bCh[i] = data[i * 4 + 2];
  }
  const br = boxBlur(rCh, w, h, radius);
  const bg = boxBlur(gCh, w, h, radius);
  const bb = boxBlur(bCh, w, h, radius);
  // 大尺度背景色（再模糊一次）代表“本应的颜色”
  const lr = boxBlur(rCh, w, h, radius * 4);
  const lg = boxBlur(gCh, w, h, radius * 4);
  const lb = boxBlur(bCh, w, h, radius * 4);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dr = br[i] - lr[i];
    const dg = bg[i] - lg[i];
    const db = bb[i] - lb[i];
    out[i] = Math.sqrt(dr * dr + dg * dg + db * db);
  }
  return out;
}
