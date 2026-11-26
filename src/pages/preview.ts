// 裁后预览：3D 沙发，按排料结果中各裁片实际所在等级区渲染皮纹/光泽/色差
import { h, clear, toast } from '../ui/dom';
import { getState } from '../ui/state';
import { db } from '../core/db';
import { SofaRenderer, buildSofaParts, GRADE_MATERIAL, type SofaMaterial } from '../render/sofa3D';
import type { Grade, NestResult, PatternPiece, PlacedPiece } from '../core/types';
import { PART_LABEL } from '../core/types';

/** 结果键与 jobId 匹配：相等或为其版本（jobId#vN） */
function resultKeyMatches(resultKey: string, jobId: string): boolean {
  return resultKey === jobId || resultKey.startsWith(`${jobId}#v`);
}

let renderer: SofaRenderer | null = null;
let raf = 0;

const PART_TO_MESH: Record<string, string[]> = {
  'seat-front': ['seat-0', 'seat-1', 'seat-2'],
  'back-front': ['back-0', 'back-1', 'back-2'],
  'arm-top': ['arm-l', 'arm-r'],
  'arm-outside': ['armout-l', 'armout-r'],
  'apron-front': ['apron'],
  'under-cushion': ['base'],
  bottom: ['base'],
  'back-side': ['back-0', 'back-1', 'back-2'],
  'seat-side': ['seat-0', 'seat-1', 'seat-2'],
};

export function renderPreviewPage(el: HTMLElement): void {
  const s = getState();
  const finishedResults = s.results.filter((r) => r.placed.length > 0);

  el.append(
    h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, [
      h('span', { class: 'muted', text: '排料方案：' }),
      resultSel(finishedResults),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn', text: '复位视角', onclick: () => {
        if (renderer) {
          renderer.yaw = 0.5;
          renderer.pitch = 0.25;
          renderer.distance = 3600;
        }
      } }),
    ]),
  );

  if (!finishedResults.length) {
    el.append(h('div', { class: 'empty', text: '暂无排料结果，请先到「智能排料」跑一版' }));
    return;
  }

  const split = h('div', { class: 'layout-split' }, [
    h('div', { class: 'canvas-wrap' }, [h('canvas')]),
    infoPanel(finishedResults[0]),
  ]);
  el.append(split);

  const canvas = split.querySelector('canvas') as HTMLCanvasElement;
  init3D(canvas, finishedResults[0]);
}

function resultSel(results: NestResult[]): HTMLElement {
  const sel = h('select', {
    onchange: (e) => {
      const jobId = (e.target as HTMLSelectElement).value;
      const r = results.find((x) => x.jobId === jobId)!;
      const page = document.getElementById('page')!;
      clear(page);
      renderPreviewPage(page);
      applyResult(r);
    },
  }) as HTMLSelectElement;
  for (const r of results) {
    sel.append(h('option', {
      value: r.jobId,
      text: `${r.jobId.slice(0, 14)}… ${r.algorithm} 利用率 ${(r.utilization * 100).toFixed(1)}%`,
    }));
  }
  return sel;
}

function infoPanel(result: NestResult): HTMLElement {
  const s = getState();
  const pattern = s.patterns.find((p) => p.id === s.selectedPatternId) ?? s.patterns[0];
  const panel = h('div', { class: 'side-panel' });
  panel.append(
    h('strong', { text: '材质渲染说明', style: 'display:block;margin-bottom:8px' }),
    h('p', { class: 'muted', style: 'font-size:12px;line-height:1.7', text: '每个软包按实际裁片落点的等级栅格决定材质：A 级高光泽细皮纹，D 级低光泽粗纹。不同等级间保留轻微色相差，可在旋转视角时观察高光差异。' }),
    h('hr', { style: 'border-color:var(--border)' }),
  );

  const grades: Grade[] = ['A', 'B', 'C', 'D'];
  for (const g of grades) {
    const m = GRADE_MATERIAL[g];
    panel.append(
      h('div', { style: 'display:flex;align-items:center;gap:10px;margin:8px 0' }, [
        h('span', {
          style: `width:28px;height:28px;border-radius:6px;background:rgb(${m.baseColor.map((c) => Math.round(c * 255)).join(',')});box-shadow:inset 0 0 8px rgba(0,0,0,.4)`,
        }),
        h('div', {}, [
          h('div', { text: `${g} 级皮质` }),
          h('div', { class: 'muted', style: 'font-size:11px', text: `光泽 ${m.gloss.toFixed(2)} · 皮纹密度 ${m.grainScale} · 凹凸 ${m.grainDepth.toFixed(2)}` }),
        ]),
      ]),
    );
  }

  if (pattern) {
    panel.append(h('hr', { style: 'border-color:var(--border)' }), h('strong', { text: '裁片落点等级', style: 'display:block;margin:8px 0' }));
    const list = h('div', { style: 'display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto' });
    for (const p of result.placed.slice(0, 40)) {
      const piece = pattern.pieces.find((x) => x.id === p.pieceId);
      if (!piece) continue;
      list.append(
        h('div', { style: 'display:flex;justify-content:space-between;font-size:12px' }, [
          h('span', { text: `${piece.name}（${PART_LABEL[piece.part]}）` }),
          h('span', { class: 'muted', text: piece.needGrade + ' 级约束' }),
        ]),
      );
    }
    panel.append(list);
  }
  void result;
  return panel;
}

function init3D(canvas: HTMLCanvasElement, result: NestResult): void {
  if (renderer) {
    cancelAnimationFrame(raf);
    renderer.dispose();
  }
  renderer = new SofaRenderer(canvas);
  applyResult(result);
  const loop = () => {
    renderer?.render();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}

/** 根据排料结果：每个 mesh 取对应部位裁片落点处的等级，映射材质 */
async function applyResult(result: NestResult): Promise<void> {
  if (!renderer) return;
  const s = getState();
  const job = s.jobs.find((j) => resultKeyMatches(result.jobId, j.id));
  const hide = s.hides.find((h) => h.id === job?.hideId);
  const pattern = s.patterns.find((p) => p.id === job?.patternId);
  if (!hide?.gradeGrid || !pattern) {
    toast('缺少等级栅格或款式，使用默认材质');
    renderer.setParts(buildSofaParts());
    return;
  }
  const grid = await db.getGrid(hide.gradeGrid.blobName);
  if (!grid || !hide.gradeGrid) return;

  const meta = hide.gradeGrid;
  const gradeAt = (p: PlacedPiece): Grade => {
    const cx = p.transformed.reduce((sum, v) => sum + v.x, 0) / p.transformed.length;
    const cy = p.transformed.reduce((sum, v) => sum + v.y, 0) / p.transformed.length;
    const gx = Math.floor((cx - meta.originX) / meta.cellMm);
    const gy = Math.floor((cy - meta.originY) / meta.cellMm);
    const rank = grid[gy * meta.cols + gx];
    return ((['A', 'B', 'C', 'D'] as Grade[])[rank] ?? 'B');
  };

  // mesh key -> 该部位实际等级
  const meshGrade = new Map<string, Grade>();
  for (const placed of result.placed) {
    const piece: PatternPiece | undefined = pattern.pieces.find((p) => p.id === placed.pieceId);
    if (!piece) continue;
    const g = gradeAt(placed);
    const keys = PART_TO_MESH[piece.part] ?? [];
    for (const k of keys) {
      const old = meshGrade.get(k);
      if (!old || (['A', 'B', 'C', 'D'] as Grade[]).indexOf(g) > (['A', 'B', 'C', 'D'] as Grade[]).indexOf(old)) {
        meshGrade.set(k, g);
      }
    }
  }

  // 每张皮天然色差：按 hide 序号给 tint 抖动
  const hideIdx = s.hides.findIndex((h) => h.id === hide.id);
  const tintBase = 1 + Math.sin(hideIdx * 1.7) * 0.03;
  const overrides: Record<string, SofaMaterial> = {};
  for (const [key, g] of meshGrade) {
    overrides[key] = {
      ...GRADE_MATERIAL[g],
      tint: [tintBase, 1 + Math.cos(hideIdx * 1.3) * 0.02, 1 + Math.sin(hideIdx * 0.9) * 0.025],
    };
  }
  renderer.setParts(buildSofaParts(overrides));
}
