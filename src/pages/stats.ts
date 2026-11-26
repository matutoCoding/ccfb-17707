// 统计页：每张皮利用率、整套沙发用皮数与边角料、任意两版排料对比
import { h, clear, fmtMm2, fmtPct } from '../ui/dom';
import { getState } from '../ui/state';
import type { NestJob, NestResult } from '../core/types';

function keyMatchesJob(resultKey: string, jobId: string): boolean {
  return resultKey === jobId || resultKey.startsWith(`${jobId}#v`);
}

export function renderStatsPage(el: HTMLElement): void {
  const s = getState();
  const pairs = s.jobs
    .map((job) => ({ job, result: s.results.find((r) => keyMatchesJob(r.jobId, job.id)) }))
    .filter((x): x is { job: NestJob; result: NestResult } => !!x.result);

  if (!pairs.length) {
    el.append(h('div', { class: 'empty', text: '暂无排料数据，先到「智能排料」生成方案' }));
    return;
  }

  // ---------- 总览 ----------
  const totalHideArea = s.hides.reduce((sum, h) => sum + h.areaMm2, 0);
  const totalUsed = pairs.reduce((sum, p) => sum + p.result.usedAreaMm2, 0);
  const usedHides = new Set(pairs.map((p) => p.job.hideId)).size;
  const overall = totalHideArea ? totalUsed / totalHideArea : 0;

  el.append(
    h('div', { class: 'grid grid-4', style: 'margin-bottom:16px' }, [
      metric('库存皮料', `${s.hides.length} 张`),
      metric('已参与排料', `${usedHides} 张`),
      metric('总用料 / 总皮面积', `${fmtMm2(totalUsed)} / ${fmtMm2(totalHideArea)}`),
      metric('综合利用率', fmtPct(overall)),
    ]),
  );

  // ---------- 整套沙发消耗 ----------
  el.append(sofaConsumptionCard(pairs));

  // ---------- 每张皮利用率 ----------
  el.append(perHideCard(pairs));

  // ---------- 版本对比 ----------
  el.append(compareCard(pairs));
}

function metric(label: string, value: string): HTMLElement {
  return h('div', { class: 'card metric' }, [
    h('span', { class: 'value', style: 'font-size:20px', text: value }),
    h('span', { class: 'label', text: label }),
  ]);
}

function sofaConsumptionCard(pairs: { job: NestJob; result: NestResult }[]): HTMLElement {
  const s = getState();
  // 选一套最优方案组合：每张皮取最高利用率结果，按时间归为“当前一套”
  const bestByHide = new Map<string, { job: NestJob; result: NestResult }>();
  for (const p of pairs) {
    const cur = bestByHide.get(p.job.hideId);
    if (!cur || p.result.utilization > cur.result.utilization) bestByHide.set(p.job.hideId, p);
  }
  const chosen = [...bestByHide.values()];
  const hideArea = chosen.reduce((sum, p) => sum + p.result.hideAreaMm2, 0);
  const usedArea = chosen.reduce((sum, p) => sum + p.result.usedAreaMm2, 0);
  const waste = hideArea - usedArea;

  const card = h('div', { class: 'card', style: 'margin-bottom:16px' }, [
    h('strong', { text: '一套沙发用料（各皮取最优版）', style: 'display:block;margin-bottom:10px' }),
    h('div', { class: 'grid grid-4' }, [
      metric('用皮张数', `${chosen.length} 张`),
      metric('总皮面积', fmtMm2(hideArea)),
      metric('实际用料', fmtMm2(usedArea)),
      metric('边角料剩余', fmtMm2(waste)),
    ]),
  ]);
  void s;
  return card;
}

function perHideCard(pairs: { job: NestJob; result: NestResult }[]): HTMLElement {
  const s = getState();
  const rows = new Map<string, { hideName: string; best: number; used: number; area: number; jobs: number }>();
  for (const p of pairs) {
    const hide = s.hides.find((h) => h.id === p.job.hideId);
    const name = hide?.name ?? p.job.hideId.slice(0, 8);
    const cur = rows.get(p.job.hideId) ?? { hideName: name, best: 0, used: 0, area: p.result.hideAreaMm2, jobs: 0 };
    cur.best = Math.max(cur.best, p.result.utilization);
    cur.used = Math.max(cur.used, p.result.usedAreaMm2);
    cur.jobs++;
    rows.set(p.job.hideId, cur);
  }

  const table = h('table');
  table.append(
    h('thead', {}, [
      h('tr', {}, [
        h('th', { text: '皮料' }),
        h('th', { text: '排料次数' }),
        h('th', { text: '皮面积' }),
        h('th', { text: '最高用料' }),
        h('th', { text: '边角料' }),
        h('th', { text: '最高利用率' }),
        h('th', { text: '可视化' }),
      ]),
    ]),
  );
  const tb = h('tbody');
  for (const r of [...rows.values()].sort((a, b) => b.best - a.best)) {
    const waste = r.area - r.used;
    tb.append(
      h('tr', {}, [
        h('td', { text: r.hideName }),
        h('td', { text: String(r.jobs) }),
        h('td', { text: fmtMm2(r.area) }),
        h('td', { text: fmtMm2(r.used) }),
        h('td', { text: fmtMm2(waste) }),
        h('td', { class: r.best > 0.7 ? 'diff-pos' : '', text: fmtPct(r.best) }),
        h('td', {}, [utilBar(r.best)]),
      ]),
    );
  }
  table.append(tb);
  return h('div', { class: 'card', style: 'margin-bottom:16px' }, [
    h('strong', { text: '每张皮利用率', style: 'display:block;margin-bottom:10px' }),
    h('div', { class: 'scroll-x' }, [table]),
  ]);
}

function utilBar(v: number): HTMLElement {
  return h('div', { class: 'progress-bar', style: 'width:140px' }, [
    h('div', { style: `width:${Math.round(v * 100)}%` }),
  ]);
}

function compareCard(pairs: { job: NestJob; result: NestResult }[]): HTMLElement {
  const card = h('div', { class: 'card' }, [
    h('strong', { text: '两版排料对比', style: 'display:block;margin-bottom:12px' }),
  ]);
  const mkSel = (): HTMLSelectElement => {
    const sel = h('select') as HTMLSelectElement;
    for (const p of pairs) {
      sel.append(
        h('option', {
          value: p.job.id,
          text: `${p.job.algorithm === 'greedy' ? '贪心' : '高级'} · ${(p.result.utilization * 100).toFixed(1)}% · ${new Date(p.job.createdAt).toLocaleString()}`,
        }),
      );
    }
    return sel;
  };
  const a = mkSel();
  const b = mkSel();
  if (pairs.length > 1) b.selectedIndex = 1;
  const out = h('div');

  const refresh = () => {
    clear(out);
    const pa = pairs.find((p) => p.job.id === a.value)!;
    const pb = pairs.find((p) => p.job.id === b.value)!;
    out.append(compareTable(pa, pb));
  };
  a.addEventListener('change', refresh);
  b.addEventListener('change', refresh);

  card.append(
    h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, [
      h('span', { class: 'muted', text: '版本 A' }),
      a,
      h('span', { class: 'muted', text: '版本 B' }),
      b,
    ]),
    out,
  );
  setTimeout(refresh, 0);
  return card;
}

function compareTable(pa: { job: NestJob; result: NestResult }, pb: { job: NestJob; result: NestResult }): HTMLElement {
  const rows: [string, string, string, (a: number, b: number) => string][] = [
    ['算法', pa.job.algorithm, pb.job.algorithm, () => ''],
    ['摆下裁片', String(pa.result.placed.length), String(pb.result.placed.length), (x, y) => diffText(y - x, ' 片')],
    ['未摆裁片', String(pa.result.unplaced.length), String(pb.result.unplaced.length), (x, y) => diffText(x - y, ' 片', true)],
    ['利用率', fmtPct(pa.result.utilization), fmtPct(pb.result.utilization), (x, y) => diffPct(y - x)],
    ['用料面积', fmtMm2(pa.result.usedAreaMm2), fmtMm2(pb.result.usedAreaMm2), (x, y) => diffText(y - x, ' m²', false, 1e6)],
    ['边角料', fmtMm2(pa.result.hideAreaMm2 - pa.result.usedAreaMm2), fmtMm2(pb.result.hideAreaMm2 - pb.result.usedAreaMm2), (x, y) => diffText(x - y, ' m²', true, 1e6)],
    ['耗时', `${pa.result.elapsedMs} ms`, `${pb.result.elapsedMs} ms`, () => ''],
  ];
  const table = h('table');
  table.append(
    h('thead', {}, [
      h('tr', {}, [h('th', { text: '指标' }), h('th', { text: '版本 A' }), h('th', { text: '版本 B' }), h('th', { text: 'B − A' })]),
    ]),
  );
  const tb = h('tbody');
  for (const [label, va, vb, fn] of rows) {
    const nums = [pa.result, pb.result];
    void nums;
    let diffCell: string | HTMLElement = '';
    if (label === '利用率') {
      diffCell = h('span', {}, [document.createTextNode(fn(pa.result.utilization, pb.result.utilization))]);
    } else if (label === '摆下裁片') {
      diffCell = fn(pa.result.placed.length, pb.result.placed.length);
    } else if (label === '未摆裁片') {
      diffCell = fn(pa.result.unplaced.length, pb.result.unplaced.length);
    } else if (label === '用料面积') {
      diffCell = fn(pa.result.usedAreaMm2, pb.result.usedAreaMm2);
    } else if (label === '边角料') {
      diffCell = fn(
        pa.result.hideAreaMm2 - pa.result.usedAreaMm2,
        pb.result.hideAreaMm2 - pb.result.usedAreaMm2,
      );
    }
    tb.append(
      h('tr', {}, [
        h('td', { text: label }),
        h('td', { text: va }),
        h('td', { text: vb }),
        h('td', {}, [diffCell instanceof HTMLElement ? diffCell : document.createTextNode(diffCell)]),
      ]),
    );
  }
  table.append(tb);
  return table;
}

function diffText(delta: number, unit: string, lowerBetter = false, scale = 1): string {
  const v = delta / scale;
  if (Math.abs(v) < 1e-9) return '持平';
  const good = lowerBetter ? v < 0 : v > 0;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}${unit}` + (good ? ' ✓' : '');
}

function diffPct(delta: number): string {
  const pts = delta * 100;
  if (Math.abs(pts) < 0.05) return '持平';
  return `${pts > 0 ? '+' : ''}${pts.toFixed(1)} 个百分点`;
}
