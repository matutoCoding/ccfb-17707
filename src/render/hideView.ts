// 皮料 2D WebGL2 视图：扫描纹理 + 等级栅格着色 + 多边形（疵点/肚皮/裁片）叠加
// 验皮标注页与排料页共用，支持缩放平移、拾取、拖拽
import type { Polygon, PlacedPiece, Defect, Grade } from '../core/types';
import { GRADE_ORDER } from '../core/types';
import { triangulate } from '../core/triangulate';
import { pointInPolygon, bbox } from '../core/geometry';
import { createProgram, createMesh, createTextureFromImage, u, type Program, type Mesh } from './gl';

const TEX_VS = `#version 300 es
in vec2 aPos;
in vec2 aUv;
uniform vec4 uCam; // x,y 平移(mm), zoom, 像素比补偿
uniform vec2 uCanvas;
out vec2 vUv;
void main(){
  vec2 p = (aPos - uCam.xy) * uCam.z;
  vec2 ndc = vec2(p.x / uCanvas.x * 2.0, -(p.y / uCanvas.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv;
}`;

const TEX_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAlpha;
out vec4 outColor;
void main(){
  vec4 c = texture(uTex, vUv);
  outColor = vec4(c.rgb, c.a * uAlpha);
}`;

const FLAT_VS = `#version 300 es
in vec2 aPos;
uniform vec4 uCam;
uniform vec2 uCanvas;
void main(){
  vec2 p = (aPos - uCam.xy) * uCam.z;
  vec2 ndc = vec2(p.x / uCanvas.x * 2.0, -(p.y / uCanvas.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}`;

const FLAT_FS = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 outColor;
void main(){ outColor = uColor; }`;

export const GRADE_COLOR: Record<Grade, [number, number, number]> = {
  A: [0.2, 0.85, 0.35],
  B: [0.95, 0.8, 0.25],
  C: [0.95, 0.55, 0.2],
  D: [0.9, 0.25, 0.25],
};

export interface Camera {
  x: number; // 视图中心对应的毫米坐标
  y: number;
  zoom: number; // 屏幕像素 / mm
}

export class HideView {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private texProg: Program;
  private flatProg: Program;
  private imageMesh: Mesh;
  private imageSize = { w: 1, h: 1, mmPerPx: 1 };
  private flatMesh: Mesh;
  private texture: WebGLTexture | null = null;

  camera: Camera = { x: 0, y: 0, zoom: 1 };
  private dpr = 1;

  // 场景数据
  private gradeQuads: { x: number; y: number; s: number; color: [number, number, number]; a: number }[] = [];
  private outlinePoly: Polygon | null = null;
  private bellyPoly: Polygon | null = null;
  private defects: Defect[] = [];
  private pieces: PlacedPiece[] = [];
  private selectedDefectId: string | null = null;
  private selectedInstanceId: string | null = null;
  private invalidIds = new Set<string>();
  private showGrades = true;
  private showImage = true;

  // 交互
  onPick?: (kind: 'defect' | 'piece' | null, id: string | null) => void;
  onDragPiece?: (instanceId: string, mmX: number, mmY: number) => void;
  onDragEnd?: () => void;
  onCanvasClick?: (mm: { x: number; y: number }) => void;
  private dragging = false;
  private panning = false;
  private dragId: string | null = null;
  private lastPointer = { x: 0, y: 0 };
  private moved = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.texProg = createProgram(gl, TEX_VS, TEX_FS);
    this.flatProg = createProgram(gl, FLAT_VS, FLAT_FS);
    this.imageMesh = createMesh(gl, new Float32Array([0, 0, 0, 0]), 16, [
      { loc: 0, size: 2, offset: 0 },
      { loc: 1, size: 2, offset: 8 },
    ]);
    this.flatMesh = createMesh(gl, new Float32Array([0, 0]), 8, [{ loc: 0, size: 2, offset: 0 }]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0.12, 0.13, 0.15, 1);
    this.bindEvents();
  }

  // ---------- 数据装载 ----------
  setImage(bitmap: ImageBitmap, mmPerPx: number): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = createTextureFromImage(gl, bitmap);
    this.imageSize = { w: bitmap.width, h: bitmap.height, mmPerPx };
    const w = bitmap.width * mmPerPx;
    const h = bitmap.height * mmPerPx;
    // 三角形带：位置(mm) + uv
    const verts = new Float32Array([
      0, 0, 0, 0,
      w, 0, 1, 0,
      0, h, 0, 1,
      w, h, 1, 1,
    ]);
    gl.bindVertexArray(this.imageMesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.imageMesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    this.imageMesh.count = 4;
    this.fitView(w, h);
  }

  setOutline(poly: Polygon): void {
    this.outlinePoly = poly;
  }

  setBelly(poly: Polygon | null): void {
    this.bellyPoly = poly;
  }

  setDefects(defects: Defect[]): void {
    this.defects = defects;
  }

  setPieces(pieces: PlacedPiece[]): void {
    this.pieces = pieces;
  }

  setGradeGrid(cells: Uint8Array, cols: number, rows: number, cellMm: number, originX: number, originY: number): void {
    this.gradeQuads = [];
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        const v = cells[cy * cols + cx];
        if (v > 3) continue;
        const grade = GRADE_ORDER[v];
        this.gradeQuads.push({
          x: originX + cx * cellMm,
          y: originY + cy * cellMm,
          s: cellMm,
          color: GRADE_COLOR[grade],
          a: 0.28,
        });
      }
    }
  }

  setSelected(defectId: string | null, instanceId: string | null): void {
    this.selectedDefectId = defectId;
    this.selectedInstanceId = instanceId;
  }

  setInvalid(ids: Set<string>): void {
    this.invalidIds = ids;
  }

  toggleGrades(v: boolean): void {
    this.showGrades = v;
  }

  toggleImage(v: boolean): void {
    this.showImage = v;
  }

  fitView(wMm?: number, hMm?: number): void {
    const w = wMm ?? this.imageSize.w * this.imageSize.mmPerPx;
    const h = hMm ?? this.imageSize.h * this.imageSize.mmPerPx;
    this.resize();
    this.camera.zoom = Math.min(this.canvas.width / this.dpr / w, this.canvas.height / this.dpr / h) * 0.92;
    this.camera.x = w / 2;
    this.camera.y = h / 2;
  }

  resize(): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * this.dpr));
    const h = Math.max(1, Math.round(rect.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  screenToMm(sx: number, sy: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const px = (sx - rect.left) * this.dpr;
    const py = (sy - rect.top) * this.dpr;
    // ndc -> mm，注意 y 翻转
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const x = this.camera.x + (px - cw / 2) / this.camera.zoom;
    const y = this.camera.y - (py - ch / 2) / this.camera.zoom;
    return { x, y };
  }

  // ---------- 交互 ----------
  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.canvas.setPointerCapture(e.pointerId);
      this.lastPointer = { x: e.clientX, y: e.clientY };
      this.moved = false;
      const mm = this.screenToMm(e.clientX, e.clientY);
      // 优先拾取裁片（排料页）
      const hitPiece = [...this.pieces].reverse().find((p) => pointInPolygon(mm, p.transformed));
      if (hitPiece) {
        this.dragging = true;
        this.dragId = hitPiece.instanceId;
        this.selectedInstanceId = hitPiece.instanceId;
        this.onPick?.('piece', hitPiece.instanceId);
        return;
      }
      const hitDefect = [...this.defects].reverse().find((d) => pointInPolygon(mm, d.polygon));
      if (hitDefect) {
        this.onPick?.('defect', hitDefect.id);
        return;
      }
      this.panning = true;
      this.onPick?.(null, null);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const dx = e.clientX - this.lastPointer.x;
      const dy = e.clientY - this.lastPointer.y;
      if (e.buttons === 0 && !this.dragging) {
        this.canvas.style.cursor = 'default';
        return;
      }
      if (Math.abs(dx) + Math.abs(dy) > 2) this.moved = true;

      if (this.dragging && this.dragId) {
        const mm = this.screenToMm(e.clientX, e.clientY);
        this.onDragPiece?.(this.dragId, mm.x, mm.y);
        this.canvas.style.cursor = 'grabbing';
      } else if (this.panning) {
        this.camera.x -= (dx * this.dpr) / this.camera.zoom;
        this.camera.y += (dy * this.dpr) / this.camera.zoom;
      }
      this.lastPointer = { x: e.clientX, y: e.clientY };
    });

    const end = (e: PointerEvent) => {
      if (this.dragging) {
        this.dragging = false;
        this.dragId = null;
        this.onDragEnd?.();
      }
      if (this.panning && !this.moved) {
        this.onCanvasClick?.(this.screenToMm(e.clientX, e.clientY));
      }
      this.panning = false;
      this.canvas.style.cursor = 'default';
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const before = this.screenToMm(e.clientX, e.clientY);
        const factor = Math.exp(-e.deltaY * 0.0012);
        this.camera.zoom = Math.max(0.05, Math.min(40, this.camera.zoom * factor));
        const after = this.screenToMm(e.clientX, e.clientY);
        this.camera.x += before.x - after.x;
        this.camera.y += before.y - after.y;
      },
      { passive: false },
    );
  }

  // ---------- 渲染 ----------
  render(): void {
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const cam = new Float32Array([this.camera.x, this.camera.y, this.camera.zoom, 0]);
    const canvasSize = new Float32Array([this.canvas.width / 2, this.canvas.height / 2]);

    // 扫描纹理
    if (this.showImage && this.texture) {
      gl.useProgram(this.texProg.program);
      gl.uniform4fv(u(this.texProg, 'uCam'), cam);
      gl.uniform2fv(u(this.texProg, 'uCanvas'), canvasSize);
      gl.uniform1f(u(this.texProg, 'uAlpha'), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform1i(u(this.texProg, 'uTex'), 0);
      gl.bindVertexArray(this.imageMesh.vao);
      // 位置 loc0 + uv loc1
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.useProgram(this.flatProg.program);
    gl.uniform4fv(u(this.flatProg, 'uCam'), cam);
    gl.uniform2fv(u(this.flatProg, 'uCanvas'), canvasSize);

    // 等级栅格：按颜色分组合批
    if (this.showGrades && this.gradeQuads.length) {
      type Quad = { x: number; y: number; s: number; color: [number, number, number]; a: number };
      const groups = new Map<string, { color: [number, number, number, number]; quads: Quad[] }>();
      for (const q of this.gradeQuads) {
        const key = q.color.join(',');
        if (!groups.has(key)) groups.set(key, { color: [q.color[0], q.color[1], q.color[2], 0.26], quads: [] });
        groups.get(key)!.quads.push(q);
      }
      for (const [, grp] of groups) {
        const verts: number[] = [];
        for (const q of grp.quads) {
          const x0 = q.x;
          const y0 = q.y;
          const x1 = q.x + q.s;
          const y1 = q.y + q.s;
          verts.push(x0, y0, x1, y0, x0, y1, x1, y0, x1, y1, x0, y1);
        }
        this.drawFlat(new Float32Array(verts), grp.color);
      }
    }

    // 肚皮松
    if (this.bellyPoly) this.drawPolygon(this.bellyPoly, [0.45, 0.35, 0.7, 0.18], [0.5, 0.4, 0.8, 0.9], 2);

    // 疵点
    for (const d of this.defects) {
      const selected = d.id === this.selectedDefectId;
      const c = GRADE_COLOR[d.grade];
      this.drawPolygon(d.polygon, [c[0], c[1], c[2], selected ? 0.55 : 0.32], selected ? [1, 1, 1, 1] : [c[0], c[1], c[2], 0.95], selected ? 3 : 1.5);
    }

    // 皮轮廓
    if (this.outlinePoly) this.drawLineLoop(this.outlinePoly, [0.15, 0.12, 0.08, 1], 2.5);

    // 裁片
    for (const p of this.pieces) {
      const invalid = this.invalidIds.has(p.instanceId);
      const selected = p.instanceId === this.selectedInstanceId;
      if (invalid) {
        this.drawPolygon(p.transformed, [1, 0.2, 0.2, 0.4], [1, 0.1, 0.1, 1], selected ? 3.5 : 2.5);
      } else {
        this.drawPolygon(p.transformed, [0.25, 0.55, 1, 0.22], selected ? [1, 1, 1, 1] : [0.2, 0.45, 0.95, 0.95], selected ? 3 : 1.8);
      }
    }
  }

  private drawFlat(verts: Float32Array, color: [number, number, number, number]): void {
    const gl = this.gl;
    gl.bindVertexArray(this.flatMesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.flatMesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.enableVertexAttribArray(0);
    gl.uniform4fv(u(this.flatProg, 'uColor'), new Float32Array(color));
    gl.drawArrays(gl.TRIANGLES, 0, verts.length / 2);
  }

  private drawPolygon(poly: Polygon, fill: [number, number, number, number], line: [number, number, number, number], lineWidth: number): void {
    const tris = triangulate(poly, []);
    const verts = new Float32Array(tris.length * 2);
    for (let i = 0; i < tris.length; i++) {
      verts[i * 2] = poly[tris[i]].x;
      verts[i * 2 + 1] = poly[tris[i]].y;
    }
    this.drawFlat(verts, fill);
    this.drawLineLoop(poly, line, lineWidth);
  }

  private drawLineLoop(poly: Polygon, color: [number, number, number, number], widthMm: number): void {
    const gl = this.gl;
    // GL line width 多数驱动只支持 1px，用三角条带模拟粗线
    const verts: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 0.8;
      const ny = (dx / len) * 0.8;
      verts.push(a.x + nx, a.y + ny, a.x - nx, a.y - ny, b.x + nx, b.y + ny, b.x - nx, b.y - ny);
    }
    const gl2 = gl;
    gl2.bindVertexArray(this.flatMesh.vao);
    gl2.bindBuffer(gl2.ARRAY_BUFFER, this.flatMesh.vbo);
    gl2.bufferData(gl2.ARRAY_BUFFER, new Float32Array(verts), gl2.DYNAMIC_DRAW);
    gl2.vertexAttribPointer(0, 2, gl2.FLOAT, false, 8, 0);
    gl2.enableVertexAttribArray(0);
    gl2.uniform4fv(u(this.flatProg, 'uColor'), new Float32Array(color));
    gl2.drawArrays(gl2.TRIANGLE_STRIP, 0, verts.length / 2);
  }

  destroy(): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    gl.deleteProgram(this.texProg.program);
    gl.deleteProgram(this.flatProg.program);
  }

  /** 当前视图范围（mm） */
  getViewBounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    const w = this.canvas.width / this.dpr / this.camera.zoom;
    const h = this.canvas.height / this.dpr / this.camera.zoom;
    return bbox([
      { x: this.camera.x - w / 2, y: this.camera.y - h / 2 },
      { x: this.camera.x + w / 2, y: this.camera.y + h / 2 },
    ]);
  }
}
