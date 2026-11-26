// 确定性随机数（mulberry32）—— 测试数据生成与排料随机扰动都要可复现

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** [0,1) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min,max) */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  int(min: number, maxExclusive: number): number {
    return Math.floor(this.range(min, maxExclusive));
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(0, arr.length)];
  }

  /** 正态近似（中心极限） */
  gaussian(mean = 0, sd = 1): number {
    const u = (this.next() + this.next() + this.next() + this.next()) / 4;
    return mean + (u - 0.5) * 2 * Math.sqrt(3) * sd;
  }

  get seed(): number {
    return this.state;
  }
}

let counter = 0;
/** 生成 id，前缀 + 时间相关随机串；可传入确定性 rng */
export function makeId(prefix: string, rng?: Rng): string {
  counter = (counter + 1) % 1_000_000;
  const r = rng
    ? Math.floor(rng.next() * 0xffffffff).toString(36)
    : Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${prefix}_${Date.now().toString(36)}_${r}${counter.toString(36)}`;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function deg2rad(d: number): number {
  return (d * Math.PI) / 180;
}

export function rad2deg(r: number): number {
  return (r * 180) / Math.PI;
}

export function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
