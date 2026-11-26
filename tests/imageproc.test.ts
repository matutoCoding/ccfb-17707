import { describe, it, expect } from 'vitest';
import { boxBlur, localStd, threshold, connectedComponents, toGray, type GrayImage } from '../src/inspect/imageproc';

function makeImageData(w: number, h: number, painter: (x: number, y: number) => [number, number, number]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = painter(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data, colorSpace: 'srgb' } as unknown as ImageData;
}

describe('图像处理原语', () => {
  it('盒式模糊保持均匀区域不变、平滑边界', () => {
    const w = 20;
    const h = 20;
    const src = new Float32Array(w * h).fill(100);
    const out = boxBlur(src, w, h, 2);
    expect(out.every((v) => Math.abs(v - 100) < 1e-6)).toBe(true);

    const edge = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) edge[y * w + x] = x < 10 ? 0 : 200;
    const blurred = boxBlur(edge, w, h, 2);
    // 边界处被平滑
    expect(blurred[10 * w + 9]).toBeGreaterThan(0);
    expect(blurred[10 * w + 9]).toBeLessThan(200);
  });

  it('阈值 + 连通域能找出暗块', () => {
    const img = makeImageData(40, 30, (x, y) => {
      const inBlob1 = (x - 10) ** 2 + (y - 10) ** 2 <= 16;
      const inBlob2 = (x - 30) ** 2 + (y - 22) ** 2 <= 9;
      return inBlob1 || inBlob2 ? [30, 25, 20] : [200, 180, 150];
    });
    const gray: GrayImage = toGray(img);
    const mask = threshold(gray.data, 80, 'lt');
    const comps = connectedComponents(mask, 40, 30, { minSize: 3 });
    expect(comps.length).toBe(2);
    const sizes = comps.map((c) => c.pixels.length).sort((a, b) => b - a);
    expect(sizes[0]).toBeGreaterThan(sizes[1]);
  });

  it('局部标准差在纹理区显著高于平滑区', () => {
    const w = 24;
    const h = 24;
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data[y * w + x] = x >= 12 ? 128 + ((x + y) % 2 === 0 ? 40 : -40) : 128;
      }
    }
    const std = localStd({ w, h, data }, 3);
    const smooth = std[5 * w + 5];
    const rough = std[5 * w + 18];
    expect(rough).toBeGreaterThan(smooth * 3);
  });
});
