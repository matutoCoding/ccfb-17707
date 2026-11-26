// 手写 WebGL2 3D 沙发渲染：圆角软包网格 + 程序化皮纹（法线噪声）+ Blinn-Phong
// 每个软包部件可指定皮面颜色/光泽，模拟不同等级区域的轻微色差
import { createProgram, u, type Program } from './gl';
import {
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  mat4RotateX,
  mat4RotateY,
  mat4Translate,
  type Mat4,
  type Vec3,
} from './mat4';

const VS = `#version 300 es
in vec3 aPos;
in vec3 aNormal;
in vec2 aUv;
uniform mat4 uModel;
uniform mat4 uViewProj;
out vec3 vNormal;
out vec3 vWorld;
out vec2 vUv;
void main(){
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  vUv = aUv;
  gl_Position = uViewProj * world;
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
in vec2 vUv;
uniform vec3 uBaseColor;
uniform float uGloss;      // 光泽系数 0.2..1.2
uniform float uGrainScale; // 皮纹密度
uniform float uGrainDepth; // 皮纹凹凸强度
uniform vec3 uLightDir;
uniform vec3 uEye;
uniform vec3 uTint;        // 色差微调
out vec4 outColor;

// 程序化皮纹：两层正弦 + 哈希噪点，同时扰动法线与颜色
float hash(vec2 p){
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float grainHeight(vec2 p){
  float n1 = sin(p.x * 6.2831 + noise(p * 3.0) * 2.0) * 0.5;
  float n2 = noise(p * 18.0) - 0.5;
  float n3 = noise(p * 55.0) - 0.5;
  return (n1 * 0.5 + n2 * 0.35 + n3 * 0.15);
}

void main(){
  vec2 gp = vUv * uGrainScale;
  float h = grainHeight(gp);
  // 用高度场差分扰动法线
  float e = 0.035;
  float hx = grainHeight(gp + vec2(e, 0.0)) - grainHeight(gp - vec2(e, 0.0));
  float hy = grainHeight(gp + vec2(0.0, e)) - grainHeight(gp - vec2(0.0, e));
  vec3 n = normalize(vNormal + uGrainDepth * vec3(-hx, -hy, 0.0));
  vec3 l = normalize(uLightDir);
  vec3 v = normalize(uEye - vWorld);
  vec3 h2 = normalize(l + v);
  float diff = max(dot(n, l), 0.0);
  float spec = pow(max(dot(n, h2), 0.0), mix(8.0, 64.0, uGloss)) * uGloss * 0.6;
  float amb = 0.32;
  vec3 base = uBaseColor * uTint;
  // 皮纹造成的细微明暗
  float shade = 0.92 + h * 0.12;
  vec3 color = base * shade * (amb + diff * 0.75) + vec3(spec) * (0.5 + base * 0.5);
  // 距离雾，统一色调
  float fog = smoothstep(2600.0, 5200.0, length(uEye - vWorld));
  color = mix(color, vec3(0.13, 0.14, 0.16), fog * 0.6);
  outColor = vec4(color, 1.0);
}`;

// 纯数据（材质表/部件布局）抽到 sofaParts，避免测试引入 WebGL 依赖；这里重导出保持外部引用路径不变
import { GRADE_MATERIAL, buildSofaParts } from './sofaParts';
import type { SofaMaterial, SofaPartSpec } from './sofaParts';
export { GRADE_MATERIAL, buildSofaParts };
export type { SofaMaterial, SofaPartSpec };

interface SofaPartMesh {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  count: number;
  model: Mat4;
  material: SofaMaterial;
}

/** 生成圆角盒（软包）：6 面细分网格 + 倒角，返回交错 [pos(3) normal(3) uv(2)] */
function roundedBox(w: number, h: number, d: number, r: number, seg = 10): Float32Array {
  const verts: number[] = [];
  const hw = w / 2;
  const hh = h / 2;
  const hd = d / 2;
  r = Math.min(r, hw - 1, hh - 1, hd - 1);

  const push = (p: [number, number, number], n: [number, number, number], uv: [number, number]) => {
    verts.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1]);
  };
  const quad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    n: [number, number, number],
    uvScale: [number, number],
  ) => {
    push(p0, n, [0, 0]);
    push(p1, n, [uvScale[0], 0]);
    push(p2, n, [uvScale[0], uvScale[1]]);
    push(p0, n, [0, 0]);
    push(p2, n, [uvScale[0], uvScale[1]]);
    push(p3, n, [0, uvScale[1]]);
  };

  // 前面（z+），带微鼓
  const bulge = r * 0.35;
  const frontZ = hd;
  for (let iy = 0; iy < seg; iy++) {
    for (let ix = 0; ix < seg; ix++) {
      const u0 = ix / seg;
      const u1 = (ix + 1) / seg;
      const v0 = iy / seg;
      const v1 = (iy + 1) / seg;
      const P = (u: number, v: number): [number, number, number] => {
        const x = -hw + u * w;
        const y = -hh + v * h;
        const k = bulge * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
        return [x, y, frontZ + k];
      };
      const p00 = P(u0, v0);
      const p10 = P(u1, v0);
      const p11 = P(u1, v1);
      const p01 = P(u0, v1);
      push(p00, [0, 0, 1], [u0 * w / 100, v0 * h / 100]);
      push(p10, [0, 0, 1], [u1 * w / 100, v0 * h / 100]);
      push(p11, [0, 0, 1], [u1 * w / 100, v1 * h / 100]);
      push(p00, [0, 0, 1], [u0 * w / 100, v0 * h / 100]);
      push(p11, [0, 0, 1], [u1 * w / 100, v1 * h / 100]);
      push(p01, [0, 0, 1], [u0 * w / 100, v1 * h / 100]);
    }
  }
  // 其余 5 面（平面即可，内侧不可见也照建）
  quad([-hw, -hh, -hd], [hw, -hh, -hd], [hw, hh, -hd], [-hw, hh, -hd], [0, 0, -1], [w / 100, h / 100]); // 后
  quad([-hw, -hh, -hd], [0, -hh, frontZ - r], [0, -hh, frontZ - r], [-hw, -hh, -hd], [0, -1, 0], [w / 100, d / 100]); // 底(简化)
  quad([-hw, hh, -hd], [hw, hh, -hd], [hw, hh, frontZ - r], [-hw, hh, frontZ - r], [0, 1, 0], [w / 100, d / 100]); // 顶
  quad([-hw, -hh, -hd], [-hw, hh, -hd], [-hw, hh, frontZ - r], [-hw, -hh, frontZ - r], [-1, 0, 0], [d / 100, h / 100]); // 左
  quad([hw, -hh, -hd], [hw, -hh, frontZ - r], [hw, hh, frontZ - r], [hw, hh, -hd], [1, 0, 0], [d / 100, h / 100]); // 右

  // 前边缘圆角（4 条，用环带扇形近似）
  const edge = (axis: 'x' | 'y', sign: 1 | -1) => {
    const fixed = sign * (axis === 'x' ? hw : hh);
    for (let i = 0; i < seg; i++) {
      const t0 = i / seg;
      const t1 = (i + 1) / seg;
      const a0 = -Math.PI / 2 + t0 * (Math.PI / 2);
      const a1 = -Math.PI / 2 + t1 * (Math.PI / 2);
      const z0 = frontZ - r + Math.sin(a0) * r;
      const z1 = frontZ - r + Math.sin(a1) * r;
      const off0 = Math.cos(a0) * r;
      const off1 = Math.cos(a1) * r;
      const n0: [number, number, number] = axis === 'x' ? [sign * Math.cos(a0), 0, Math.sin(a0)] : [0, sign * Math.cos(a0), Math.sin(a0)];
      const n1: [number, number, number] = axis === 'x' ? [sign * Math.cos(a1), 0, Math.sin(a1)] : [0, sign * Math.cos(a1), Math.sin(a1)];
      const range: [number, number] = axis === 'x' ? [-hh + r, hh - r] : [-hw + r, hw - r];
      for (let k = 0; k < seg; k++) {
        const s0 = range[0] + (k / seg) * (range[1] - range[0]);
        const s1 = range[0] + ((k + 1) / seg) * (range[1] - range[0]);
        const A: [number, number, number] = axis === 'x' ? [fixed - sign * off0, s0, z0] : [s0, fixed - sign * off0, z0];
        const B: [number, number, number] = axis === 'x' ? [fixed - sign * off1, s0, z1] : [s0, fixed - sign * off1, z1];
        const C: [number, number, number] = axis === 'x' ? [fixed - sign * off1, s1, z1] : [s1, fixed - sign * off1, z1];
        const D: [number, number, number] = axis === 'x' ? [fixed - sign * off0, s1, z0] : [s1, fixed - sign * off0, z0];
        push(A, n0, [0, 0]);
        push(B, n1, [0, 1]);
        push(C, n1, [1, 1]);
        push(A, n0, [0, 0]);
        push(C, n1, [1, 1]);
        push(D, n0, [1, 0]);
      }
    }
  };
  edge('x', 1);
  edge('x', -1);
  edge('y', 1);
  edge('y', -1);

  return new Float32Array(verts);
}

export class SofaRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private prog: Program;
  private meshes: SofaPartMesh[] = [];
  private dpr = 1;
  yaw = 0.5;
  pitch = 0.25;
  distance = 3600;
  lightDir: Vec3 = [0.5, 0.9, 0.7];
  onPickPart?: (key: string | null) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.prog = createProgram(gl, VS, FS);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.13, 0.14, 0.16, 1);
    this.bindControls();
    this.setParts(buildSofaParts());
  }

  setParts(specs: SofaPartSpec[]): void {
    const gl = this.gl;
    for (const m of this.meshes) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
    }
    this.meshes = specs.map((s) => {
      const data = roundedBox(s.size.w, s.size.h, s.size.d, s.radius, 10);
      const vao = gl.createVertexArray()!;
      const vbo = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const stride = 8 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 6 * 4);
      let model = mat4Translate(s.pos[0], s.pos[1], s.pos[2]);
      if (s.rotY) model = mat4Multiply(model, mat4RotateY(s.rotY));
      return { vao, vbo, count: data.length / 8, model, material: s.material };
    });
  }

  private bindControls(): void {
    let dragging = false;
    let last = { x: 0, y: 0 };
    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      last = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw += (e.clientX - last.x) * 0.008;
      this.pitch = Math.max(-0.4, Math.min(1.1, this.pitch + (e.clientY - last.y) * 0.006));
      last = { x: e.clientX, y: e.clientY };
    });
    this.canvas.addEventListener('pointerup', () => (dragging = false));
    this.canvas.addEventListener('pointercancel', () => (dragging = false));
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.distance = Math.max(1800, Math.min(6500, this.distance + e.deltaY * 2.2));
      },
      { passive: false },
    );
  }

  resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * this.dpr));
    const h = Math.max(1, Math.round(rect.height * this.dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  render(): void {
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const aspect = this.canvas.width / this.canvas.height;
    const proj = mat4Perspective((45 * Math.PI) / 180, aspect, 100, 9000);
    const eye: Vec3 = [
      Math.sin(this.yaw) * Math.cos(this.pitch) * this.distance,
      600 + Math.sin(this.pitch) * this.distance,
      Math.cos(this.yaw) * Math.cos(this.pitch) * this.distance,
    ];
    const view = mat4LookAt(eye, [0, 650, 0], [0, 1, 0]);
    const viewProj = mat4Multiply(proj, view);

    gl.useProgram(this.prog.program);
    gl.uniformMatrix4fv(u(this.prog, 'uViewProj'), false, viewProj);
    gl.uniform3fv(u(this.prog, 'uLightDir'), new Float32Array(this.lightDir));
    gl.uniform3fv(u(this.prog, 'uEye'), new Float32Array(eye));

    for (const m of this.meshes) {
      gl.uniformMatrix4fv(u(this.prog, 'uModel'), false, m.model);
      gl.uniform3fv(u(this.prog, 'uBaseColor'), new Float32Array(m.material.baseColor));
      gl.uniform3fv(u(this.prog, 'uTint'), new Float32Array(m.material.tint));
      gl.uniform1f(u(this.prog, 'uGloss'), m.material.gloss);
      gl.uniform1f(u(this.prog, 'uGrainScale'), m.material.grainScale);
      gl.uniform1f(u(this.prog, 'uGrainDepth'), m.material.grainDepth);
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
    }
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const m of this.meshes) {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
    }
    gl.deleteProgram(this.prog.program);
  }
}
