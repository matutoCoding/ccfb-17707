// 验皮标注页：扫描图 + 等级栅格 + 疵点列表，自动检测 / 手工补画 / 改等级
import { h, clear, toast, gradeTag } from '../ui/dom';
import { getState, refreshState, selectHide } from '../ui/state';
import { db } from '../core/db';
import { HideView, GRADE_COLOR } from '../render/hideView';
import { detectDefects, buildGradeGrid } from '../inspect/detection';
import { DEFECT_LABEL, DEFECT_DEFAULT_GRADE } from '../core/types';
import type { Defect, DefectType, Grade, Hide, Polygon, Pt } from '../core/types';
import { ellipsePolygon, bbox } from '../core/geometry';
import { makeId, Rng } from '../core/rng';

const CELL_MM = 5;
let view: HideView | null = null;
let drawMode: DefectType | 'belly' | null = null;
let drawPoints: Pt[] = [];
let currentHide: Hide | null = null;
let gradeCells: Uint8Array | null = null;

export function renderInspectPage(el: HTMLElement): void {
  const s = getState();
  currentHide = s.hides.find((x) => x.id === s.selectedHideId) ?? s.hides[0] ?? null;

  const root = h('div', {}, [
    h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, [
      h('span', { class: 'muted', text: '选择皮料：' }),
      hideSelector(),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn btn-primary', onclick: runAutoDetect, text: '自动检测疵点' }),
      h('button', { class: 'btn', onclick: () => saveGrid(true), text: '重建等级分区' }),
    ]),
  ]);

  if (!currentHide) {
    root.append(h('div', { class: 'empty', text: '暂无皮料，请先入库或载入演示数据' }));
    el.append(root);
    return;
  }

  const split = h('div', { class: 'layout-split' }, [
    h('div', { class: 'canvas-wrap' }, [h('canvas')]),
    sidePanel(),
  ]);
  root.append(split);
  el.append(root);

  const canvas = split.querySelector('canvas') as HTMLCanvasElement;
  initView(canvas);
}

function hideSelector(): HTMLElement {
  const s = getState();
  const sel = h('select', {
    onchange: (e) => {
      selectHide((e.target as HTMLSelectElement).value);
      const page = document.getElementById('page')!;
      clear(page);
      renderInspectPage(page);
    },
  }) as HTMLSelectElement;
  for (const hide of s.hides) {
    sel.append(h('option', { value: hide.id, text: `${hide.name}（${hide.defects.length} 疵点）` }));
  }
  if (currentHide) sel.value = currentHide.id;
  return sel;
}

function sidePanel(): HTMLElement {
  const panel = h('div', { class: 'side-panel' });
  const hide = currentHide!;

  // 图例与开关
  panel.append(
    h('div', { class: 'legend', style: 'margin-bottom:12px' }, [
      legendItem('A', GRADE_COLOR.A),
      legendItem('B', GRADE_COLOR.B),
      legendItem('C', GRADE_COLOR.C),
      legendItem('D', GRADE_COLOR.D),
    ]),
    h('div', { class: 'pill-group', style: 'margin-bottom:14px' }, [
      togglePill('显示等级分区', true, (v) => view?.toggleGrades(v)),
      togglePill('显示扫描图', true, (v) => view?.toggleImage(v)),
    ]),
  );

  // 手工工具
  panel.append(h('strong', { text: '人工补画 / 修正', style: 'display:block;margin-bottom:8px' }));
  const tools = h('div', { class: 'pill-group', style: 'margin-bottom:14px' });
  const toolDefs: { key: DefectType | 'belly'; label: string }[] = [
    { key: 'scar', label: '补画疤痕' },
    { key: 'hole', label: '补画虫眼' },
    { key: 'wrinkle', label: '补画褶皱' },
    { key: 'colordiff', label: '补画色差' },
    { key: 'belly', label: '圈肚皮松' },
  ];
  for (const t of toolDefs) {
    tools.append(
      h('button', {
        class: 'pill',
        text: t.label,
        onclick: (e) => {
          drawMode = drawMode === t.key ? null : t.key;
          drawPoints = [];
          tools.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
          if (drawMode) (e.target as HTMLElement).classList.add('active');
          toast(drawMode ? '在图上点击描点，双击闭合' : '已取消描点');
        },
      }),
    );
  }

  // 皮纹方向
  const grainRow = h('div', { class: 'form-row' }, [
    h('label', { text: `皮纹主方向：${Math.round((hide.grainAngle * 180) / Math.PI)}°` }),
    (() => {
      const input = h('input', { type: 'range', min: '-90', max: '90', value: String(Math.round((hide.grainAngle * 180) / Math.PI)) }) as HTMLInputElement;
      input.addEventListener('change', async () => {
        hide.grainAngle = (Number(input.value) * Math.PI) / 180;
        await db.putHide(hide);
        toast('皮纹方向已保存');
      });
      return input;
    })(),
  ]);
  panel.append(grainRow);

  // 疵点列表
  panel.append(h('strong', { text: `疵点清单（${hide.defects.length}）`, style: 'display:block;margin:10px 0 8px' }));
  const list = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  for (const d of hide.defects) list.append(defectRow(d));
  panel.append(list);

  return panel;
}

function legendItem(grade: Grade, color: [number, number, number]): HTMLElement {
  const rgb = `rgb(${color.map((c) => Math.round(c * 255)).join(',')})`;
  return h('span', {}, [h('i', { style: `background:${rgb}` }), document.createTextNode(`${grade} 级`)]);
}

function togglePill(label: string, initial: boolean, onChange: (v: boolean) => void): HTMLElement {
  let on = initial;
  const btn = h('button', { class: 'pill active', text: label });
  btn.addEventListener('click', () => {
    on = !on;
    btn.classList.toggle('active', on);
    onChange(on);
  });
  return btn;
}

function defectRow(d: Defect): HTMLElement {
  const row = h('div', { class: 'card', style: 'padding:10px' }, [
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
      h('strong', { text: DEFECT_LABEL[d.type] }),
      gradeTag(d.grade),
    ]),
    h('div', { class: 'muted', style: 'font-size:11px;margin:4px 0' }, [
      document.createTextNode(
        `置信度 ${Math.round(d.confidence * 100)}% · ${Math.round(bbox(d.polygon).w)}×${Math.round(bbox(d.polygon).h)}mm`,
      ),
    ]),
  ]);
  const gradeSel = h('select', {
    onchange: async (e) => {
      d.grade = (e.target as HTMLSelectElement).value as Grade;
      await persistDefects();
      await saveGrid(false);
      toast('等级已更新，分区已重建');
    },
  }) as HTMLSelectElement;
  for (const g of ['A', 'B', 'C', 'D'] as Grade[]) {
    const opt = h('option', { value: g, text: `${g} 级` }) as HTMLOptionElement;
    if (g === d.grade) opt.selected = true;
    gradeSel.append(opt);
  }
  row.append(
    h('div', { class: 'toolbar', style: 'margin-top:6px' }, [
      gradeSel,
      h('button', {
        class: 'btn btn-danger',
        text: '删除',
        onclick: async () => {
          currentHide!.defects = currentHide!.defects.filter((x) => x.id !== d.id);
          await persistDefects();
          await saveGrid(false);
          rerender();
        },
      }),
    ]),
  );
  row.addEventListener('click', () => {
    view?.setSelected(d.id, null);
  });
  return row;
}

async function persistDefects(): Promise<void> {
  if (!currentHide) return;
  currentHide.inspected = true;
  await db.putHide(currentHide);
}

async function initView(canvas: HTMLCanvasElement): Promise<void> {
  if (view) {
    view.destroy();
    view = null;
  }
  const hide = currentHide!;
  view = new HideView(canvas);
  const blob = await db.getBlob(hide.imageName);
  if (blob) {
    const bitmap = await createImageBitmap(blob);
    view.setImage(bitmap, hide.calibration.mmPerPx);
  }
  view.setOutline(hide.outline);
  view.setBelly(hide.belly);
  view.setDefects(hide.defects);
  await loadGridIntoView();

  view.onCanvasClick = (mm) => {
    if (!drawMode) return;
    drawPoints.push(mm);
    toast(`已描 ${drawPoints.length} 点，双击闭合`);
  };
  canvas.addEventListener('dblclick', onDblClick);
  view.onPick = () => undefined;

  const loop = () => {
    if (!view) return;
    view.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

async function onDblClick(): Promise<void> {
  if (!drawMode || drawPoints.length < 3) {
    drawPoints = [];
    return;
  }
  const hide = currentHide!;
  let poly: Polygon;
  if (drawMode === 'hole') {
    // 虫眼用小圆
    const c = centroidOf(drawPoints);
    const r = Math.max(4, bbox(drawPoints).w / 2);
    poly = ellipsePolygon(c.x, c.y, r, r, 16);
  } else {
    poly = convexHullOf(drawPoints);
  }
  if (drawMode === 'belly') {
    hide.belly = poly;
    toast('肚皮松区域已圈定');
  } else {
    const type = drawMode as DefectType;
    const defect: Defect = {
      id: makeId('def', new Rng(Date.now() & 0xffffffff)),
      type,
      grade: DEFECT_DEFAULT_GRADE[type],
      polygon: poly,
      confidence: 1,
      note: '人工补画',
    };
    hide.defects.push(defect);
    toast(`已补画${DEFECT_LABEL[type]}`);
  }
  drawMode = null;
  drawPoints = [];
  await persistDefects();
  await saveGrid(false);
  rerender();
}

async function loadGridIntoView(): Promise<void> {
  const hide = currentHide!;
  if (hide.gradeGrid) {
    gradeCells = (await db.getGrid(hide.gradeGrid.blobName)) ?? null;
    if (gradeCells && view) {
      view.setGradeGrid(gradeCells, hide.gradeGrid.cols, hide.gradeGrid.rows, hide.gradeGrid.cellMm, hide.gradeGrid.originX, hide.gradeGrid.originY);
    }
  } else {
    await saveGrid(false);
  }
}

async function saveGrid(refreshOnly: boolean): Promise<void> {
  const hide = currentHide!;
  const { grid } = buildGradeGrid(hide, CELL_MM);
  gradeCells = grid.data;
  const meta = hide.gradeGrid ?? {
    cellMm: CELL_MM,
    cols: grid.cols,
    rows: grid.rows,
    originX: grid.originX,
    originY: grid.originY,
    blobName: `grid-${hide.id}.bin`,
  };
  hide.gradeGrid = meta;
  await db.putGrid(meta, grid.data);
  await db.putHide(hide);
  view?.setGradeGrid(grid.data, grid.cols, grid.rows, grid.cellMm, grid.originX, grid.originY);
  if (refreshOnly) toast('等级分区已重建并保存');
}

async function runAutoDetect(): Promise<void> {
  const hide = currentHide!;
  const blob = await db.getBlob(hide.imageName);
  if (!blob) return toast('找不到扫描图');
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  toast('正在检测疤痕/虫眼/褶皱/色差…');
  await new Promise((r) => setTimeout(r, 30));
  const { defects, stats } = detectDefects(imgData, {
    mmPerPx: hide.calibration.mmPerPx,
    originMm: { x: 0, y: 0 },
  });
  // 自动检测结果与人工结果合并（替换旧的自动检测项，保留人工项）
  const manual = hide.defects.filter((d) => d.note === '人工补画');
  hide.defects = [...manual, ...defects];
  await persistDefects();
  await saveGrid(false);
  toast(`检测完成：疤痕${stats.scar} 虫眼${stats.hole} 褶皱${stats.wrinkle} 色差${stats.colordiff}`);
  rerender();
}

function rerender(): void {
  const page = document.getElementById('page')!;
  clear(page);
  renderInspectPage(page);
}

function centroidOf(pts: Pt[]): Pt {
  return {
    x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
    y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
  };
}

function convexHullOf(pts: Pt[]): Pt[] {
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export { GRADE_COLOR };
