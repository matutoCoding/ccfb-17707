// 智能排料页：Worker 排料、贪心基线 vs 高级算法、手动拖拽实时校验、版本保存
import { h, clear, toast, fmtMm2, fmtPct } from '../ui/dom';
import { getState, refreshState, selectHide } from '../ui/state';
import { db } from '../core/db';
import { HideView } from '../render/hideView';
import { validateLayout } from '../nest/validator';
import { transformPiece, bbox } from '../core/geometry';
import { makeId, Rng } from '../core/rng';
import type { Hide, NestJob, NestRequest, NestResult, NestWorkerResponse, Pattern, PlacedPiece } from '../core/types';

const CELL_MM = 5;
let view: HideView | null = null;
let currentHide: Hide | null = null;
let currentPattern: Pattern | null = null;
let currentResult: NestResult | null = null;
let worker: Worker | null = null;
let running = false;

export function renderNestPage(el: HTMLElement): void {
  const s = getState();
  currentHide = s.hides.find((x) => x.id === s.selectedHideId) ?? s.hides[0] ?? null;
  currentPattern = s.patterns.find((p) => p.id === s.selectedPatternId) ?? s.patterns[0] ?? null;

  el.append(
    h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, [
      h('span', { class: 'muted', text: '皮料：' }),
      hideSel(),
      h('span', { class: 'muted', text: '款式：' }),
      patternSel(),
      h('span', { style: 'flex:1' }),
    ]),
  );

  if (!currentHide || !currentPattern) {
    el.append(h('div', { class: 'empty', text: '需要至少一张已验皮的皮料和一个款式' }));
    return;
  }

  const split = h('div', { class: 'layout-split' }, [
    h('div', { class: 'canvas-wrap' }, [h('canvas')]),
    sidePanel(),
  ]);
  el.append(split);
  const canvas = split.querySelector('canvas') as HTMLCanvasElement;
  initView(canvas);
}

function hideSel(): HTMLElement {
  const s = getState();
  const sel = h('select', {
    onchange: (e) => {
      selectHide((e.target as HTMLSelectElement).value);
      rerender();
    },
  }) as HTMLSelectElement;
  for (const hide of s.hides) sel.append(h('option', { value: hide.id, text: hide.name }));
  if (currentHide) sel.value = currentHide.id;
  return sel;
}

function patternSel(): HTMLElement {
  const s = getState();
  const sel = h('select', {
    onchange: (e) => {
      const id = (e.target as HTMLSelectElement).value;
      s.selectedPatternId = id;
      rerender();
    },
  }) as HTMLSelectElement;
  for (const p of s.patterns) sel.append(h('option', { value: p.id, text: `${p.name}（${p.pieces.length} 片）` }));
  if (currentPattern) sel.value = currentPattern.id;
  return sel;
}

function sidePanel(): HTMLElement {
  const panel = h('div', { class: 'side-panel' });

  const progressWrap = h('div', { style: 'margin-bottom:14px' });
  const bar = h('div', { class: 'progress-bar' }, [h('div', { style: 'width:0%' })]);
  const progressText = h('div', { class: 'muted', style: 'font-size:12px;margin-top:6px', text: '等待开始' });
  progressWrap.append(bar, progressText);

  const resultBox = h('div', { id: 'result-box' });

  panel.append(
    h('strong', { text: '排料引擎', style: 'display:block;margin-bottom:10px' }),
    h('div', { class: 'grid', style: 'gap:8px;margin-bottom:12px' }, [
      h('button', {
        class: 'btn',
        text: '① 顺序贪心（基线）',
        onclick: () => startJob('greedy'),
      }),
      h('button', {
        class: 'btn btn-primary',
        text: '② 高级排料（≤15s，提利用率）',
        onclick: () => startJob('advanced'),
      }),
    ]),
    progressWrap,
    h('p', { class: 'muted', style: 'font-size:12px;margin:0 0 12px', text: '硬约束：等级不足/越界/重叠一律禁放；角度与翻转限制逐姿态枚举' }),
    resultBox,
    h('hr', { style: 'border-color:var(--border);margin:14px 0' }),
    h('strong', { text: '历史版本', style: 'display:block;margin-bottom:8px' }),
    historyList(),
  );
  return panel;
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
  if (hide.gradeGrid) {
    const cells = await db.getGrid(hide.gradeGrid.blobName);
    if (cells) view.setGradeGrid(cells, hide.gradeGrid.cols, hide.gradeGrid.rows, hide.gradeGrid.cellMm, hide.gradeGrid.originX, hide.gradeGrid.originY);
  }
  view.toggleGrades(true);

  // 拖拽：把裁片中心移到鼠标位置，实时校验（异步取等级栅格）
  view.onDragPiece = (instanceId, mmX, mmY) => {
    if (!currentResult) return;
    const placed = currentResult.placed.find((p) => p.instanceId === instanceId);
    if (!placed) return;
    const piece = currentPattern!.pieces.find((p) => p.id === placed.pieceId)!;
    const pb = bbox(placed.transformed);
    const cx = (pb.minX + pb.maxX) / 2;
    const cy = (pb.minY + pb.maxY) / 2;
    placed.x += mmX - cx;
    placed.y += mmY - cy;
    placed.transformed = transformPiece(piece.polygon, placed.x, placed.y, placed.rotation, placed.flipped);
    view?.setPieces(currentResult.placed);
    void validateAsync();
  };
  view.onDragEnd = async () => {
    if (currentResult) {
      await persistResult(currentResult);
      updateResultBox();
    }
  };

  // 载入该皮最近一次结果
  const s = getState();
  const latest = s.results
    .filter((r) => {
      const job = s.jobs.find((j) => jobIdMatches(r.jobId, j.id));
      return job?.hideId === hide.id;
    })
    .sort((a, b) => Number(b.utilization) - Number(a.utilization))[0];
  if (latest) loadResult(latest);

  const loop = () => {
    if (!view) return;
    view.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

async function validateAsync(): Promise<void> {
  if (!view || !currentResult || !currentHide?.gradeGrid) return;
  const cells = (await db.getGrid(currentHide.gradeGrid.blobName))!;
  const piecesById = new Map(currentPattern!.pieces.map((p) => [p.id, p]));
  const res = validateLayout(currentResult.placed, {
    hide: currentHide,
    gradeCells: cells,
    cellMm: currentHide.gradeGrid.cellMm,
    piecesById,
  });
  const invalid = new Set(res.issues.map((i) => i.instanceId));
  view.setInvalid(invalid);
  currentResult.placed.forEach((p) => {
    const issue = res.issues.find((i) => i.instanceId === p.instanceId);
    p.valid = !issue;
    p.invalidReasons = issue?.reasons ?? [];
  });
  const box = document.getElementById('result-box');
  const warn = document.getElementById('valid-warn');
  if (warn) warn.remove();
  if (invalid.size && box) {
    box.prepend(
      h('div', {
        id: 'valid-warn',
        style: 'background:rgba(239,83,80,.15);border:1px solid rgba(239,83,80,.5);border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:12px',
        text: `⚠ ${invalid.size} 片违规（压疵点/越界/重叠），已标红`,
      }),
    );
  }
}

function startJob(algorithm: 'greedy' | 'advanced'): void {
  if (running || !currentHide || !currentPattern) return;
  const hide = currentHide;
  const pattern = currentPattern;
  running = true;
  currentResult = null;

  const job: NestJob = {
    id: makeId('job'),
    name: `${hide.name} - ${pattern.name} - ${algorithm}`,
    hideId: hide.id,
    patternId: pattern.id,
    createdAt: Date.now(),
    algorithm,
    cellMm: CELL_MM,
    timeBudgetMs: algorithm === 'advanced' ? 8000 : 4000,
    status: 'running',
  };

  const counts: Record<string, number> = {};
  for (const p of pattern.pieces) counts[p.id] = 1;

  worker?.terminate();
  worker = new Worker(new URL('../nest/nestWorker.ts', import.meta.url), { type: 'module' });
  const req: NestRequest = {
    id: job.id,
    hide,
    gradeMask: new Uint8Array(0), // worker 内无法访问 IDB，由主线程填充
    pieces: pattern.pieces,
    counts,
    algorithm,
    cellMm: CELL_MM,
    timeBudgetMs: job.timeBudgetMs,
  };

  const progressText = document.querySelector('.side-panel .muted') as HTMLElement;
  const barFill = document.querySelector('.progress-bar > div') as HTMLElement;

  worker.onmessage = async (ev: MessageEvent<NestWorkerResponse>) => {
    const msg = ev.data;
    if (msg.type === 'progress') {
      if (progressText) progressText.textContent = `迭代第 ${msg.data.iteration} 轮，当前最佳利用率 ${fmtPct(msg.data.bestUtilization)}`;
      if (barFill) barFill.style.width = `${Math.min(95, msg.data.iteration * 6)}%`;
    } else if (msg.type === 'done') {
      running = false;
      if (barFill) barFill.style.width = '100%';
      job.status = 'done';
      const result = msg.data;
      await db.putJob(job);
      await persistResult(result);
      await refreshState();
      loadResult(result);
      toast(`${algorithm === 'greedy' ? '贪心基线' : '高级排料'}完成：利用率 ${fmtPct(result.utilization)}，耗时 ${result.elapsedMs}ms`);
      worker?.terminate();
      worker = null;
    } else {
      running = false;
      job.status = 'error';
      toast('排料失败：' + msg.message);
      worker?.terminate();
      worker = null;
    }
  };
  worker.onerror = (e) => {
    running = false;
    toast('Worker 错误：' + e.message);
  };

  (async () => {
    if (!hide.gradeGrid) return toast('该皮尚未生成等级分区');
    const grid = await db.getGrid(hide.gradeGrid.blobName);
    if (!grid) return toast('等级栅格丢失');
    req.gradeMask = grid;
    if (progressText) progressText.textContent = algorithm === 'greedy' ? '贪心摆片中…' : '高级引擎多轮迭代中…';
    worker!.postMessage(req);
  })();
}

function loadResult(result: NestResult): void {
  currentResult = structuredClone(result);
  view?.setPieces(currentResult.placed);
  void validateAsync().then(() => updateResultBox());
  updateResultBox();
}

function updateResultBox(): void {
  const box = document.getElementById('result-box');
  if (!box || !currentResult) return;
  clear(box);
  const r = currentResult;
  const s = getState();
  // 找同皮同款式的贪心基线做对比
  const baseline = findGreedyBaseline(s.jobs, s.results, r.jobId);
  const diff = baseline ? r.utilization - baseline.utilization : null;

  box.append(
    h('div', { class: 'card', style: 'padding:12px;display:flex;flex-direction:column;gap:8px' }, [
      h('div', { class: 'metric' }, [
        h('span', { class: 'value', style: 'font-size:24px', text: fmtPct(r.utilization) }),
        h('span', { class: 'label', text: '本张皮利用率' }),
      ]),
      h('div', { class: 'muted', style: 'font-size:12px' }, [
        document.createTextNode(
          `摆下 ${r.placed.length} 片 · 未摆 ${r.unplaced.length} 片 · 用料 ${fmtMm2(r.usedAreaMm2)} / ${fmtMm2(r.hideAreaMm2)} · 耗时 ${r.elapsedMs}ms`,
        ),
      ]),
      diff !== null
        ? h('div', { style: 'font-size:13px' }, [
            document.createTextNode('相对贪心基线：'),
            h('span', { class: diff >= 0 ? 'diff-pos' : 'diff-neg', text: `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)} 个百分点` }),
          ])
        : h('div', { class: 'muted', style: 'font-size:12px', text: '先跑一次「顺序贪心」即可得到对比基线' }),
      h('div', { class: 'toolbar' }, [
        h('button', { class: 'btn btn-primary', text: '保存为新版本', onclick: saveVersion }),
      ]),
    ]),
  );
}

/** 结果键与 jobId 匹配：相等，或结果键为 jobId 的版本（jobId#vN） */
function jobIdMatches(resultKey: string, jobId: string): boolean {
  return resultKey === jobId || resultKey.startsWith(`${jobId}#v`);
}

function findGreedyBaseline(jobs: NestJob[], results: NestResult[], currentJobId: string): NestResult | null {
  const curJob = jobs.find((j) => jobIdMatches(currentJobId, j.id));
  if (!curJob) return null;
  const greedyJobs = new Set(jobs.filter((j) => j.hideId === curJob.hideId && j.patternId === curJob.patternId && j.algorithm === 'greedy').map((j) => j.id));
  const candidates = results.filter((r) => [...greedyJobs].some((jid) => jobIdMatches(r.jobId, jid)));
  return candidates.sort((a, b) => a.utilization - b.utilization)[0] ?? null;
}

async function persistResult(result: NestResult): Promise<void> {
  await db.putResult(result);
}

async function saveVersion(): Promise<void> {
  if (!currentResult) return;
  const s = getState();
  const baseId = currentResult.jobId.split('#')[0];
  const versions = s.results.filter((r) => jobIdMatches(r.jobId, baseId));
  const version = versions.length + 1;
  await db.putResultVersion(currentResult, version);
  await refreshState();
  toast(`已保存为 v${version}`);
  rerender();
}

function historyList(): HTMLElement {
  const s = getState();
  const wrap = h('div', { style: 'display:flex;flex-direction:column;gap:6px;max-height:240px;overflow:auto' });
  const hide = currentHide;
  const items = s.jobs
    .filter((j) => j.hideId === hide?.id)
    .map((job) => {
      const result = s.results.find((r) => jobIdMatches(r.jobId, job.id));
      return { job, result };
    })
    .filter((x) => x.result);
  if (!items.length) {
    wrap.append(h('div', { class: 'muted', style: 'font-size:12px', text: '暂无排料历史' }));
    return wrap;
  }
  for (const { job, result } of items) {
    wrap.append(
      h('div', {
        class: 'card',
        style: 'padding:8px 10px;cursor:pointer;font-size:12px',
        onclick: () => loadResult(result!),
      }, [
        h('div', { style: 'display:flex;justify-content:space-between' }, [
          h('strong', { text: job.algorithm === 'greedy' ? '贪心基线' : '高级排料' }),
          h('span', { class: result!.utilization > 0.7 ? 'diff-pos' : '', text: fmtPct(result!.utilization) }),
        ]),
        h('div', { class: 'muted', text: `${new Date(job.createdAt).toLocaleTimeString()} · ${result!.placed.length} 片 · v${result!.version}` }),
      ]),
    );
  }
  return wrap;
}

function rerender(): void {
  const page = document.getElementById('page')!;
  clear(page);
  renderNestPage(page);
}

export { Rng };
