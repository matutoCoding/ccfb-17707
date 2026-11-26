// 款式裁片页：裁片清单、部位/等级/纹路/旋转翻转约束、DXF 导入导出
import { h, clear, toast, gradeTag, uploadText, download, fmtMm2 } from '../ui/dom';
import { getState, refreshState, selectPattern } from '../ui/state';
import { db } from '../core/db';
import { parseDxf, writeDxf } from '../patterns/dxf';
import { PART_LABEL, PART_NEED_GRADE } from '../core/types';
import type { Pattern, PatternPiece, Polygon, RotationPolicy, SofaPart, Grade } from '../core/types';
import { polygonArea, centerOnCentroid, ensureCCW, bbox } from '../core/geometry';
import { makeId, Rng } from '../core/rng';

export function renderPatternPage(el: HTMLElement): void {
  const s = getState();
  const pattern = s.patterns.find((p) => p.id === s.selectedPatternId) ?? s.patterns[0] ?? null;

  el.append(
    h('div', { class: 'toolbar', style: 'margin-bottom:14px' }, [
      h('span', { class: 'muted', text: '款式：' }),
      patternSelector(),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn', onclick: importDxf, text: '导入 DXF' }),
      h('button', { class: 'btn', onclick: () => exportDxf(pattern), text: '导出 DXF' }),
      h('button', { class: 'btn btn-danger', onclick: () => deletePattern(pattern), text: '删除款式' }),
    ]),
  );

  if (!pattern) {
    el.append(h('div', { class: 'empty', text: '暂无款式，请先载入演示数据或导入 DXF' }));
    return;
  }

  const totalArea = pattern.pieces.reduce((sum, p) => sum + p.areaMm2, 0);
  el.append(
    h('div', { class: 'grid grid-4', style: 'margin-bottom:16px' }, [
      metric('裁片总数', String(pattern.pieces.length)),
      metric('总用料面积', fmtMm2(totalArea)),
      metric('A 级片数', String(pattern.pieces.filter((p) => p.needGrade === 'A').length)),
      metric('允许翻转', String(pattern.pieces.filter((p) => p.allowFlip).length)),
    ]),
  );

  const table = h('table');
  table.append(
    h('thead', {}, [
      h('tr', {}, [
        h('th', { text: '裁片' }),
        h('th', { text: '沙发部位' }),
        h('th', { text: '等级' }),
        h('th', { text: '尺寸 (mm)' }),
        h('th', { text: '面积' }),
        h('th', { text: '旋转约束' }),
        h('th', { text: '翻转' }),
        h('th', { text: '纹路角' }),
      ]),
    ]),
  );
  const tb = h('tbody');
  for (const p of pattern.pieces) tb.append(pieceRow(p, pattern));
  table.append(tb);
  el.append(h('div', { class: 'card scroll-x' }, [table]));
}

function metric(label: string, value: string): HTMLElement {
  return h('div', { class: 'card metric' }, [h('span', { class: 'value', style: 'font-size:22px', text: value }), h('span', { class: 'label', text: label })]);
}

function patternSelector(): HTMLElement {
  const s = getState();
  const sel = h('select', {
    onchange: (e) => {
      selectPattern((e.target as HTMLSelectElement).value);
      const page = document.getElementById('page')!;
      clear(page);
      renderPatternPage(page);
    },
  }) as HTMLSelectElement;
  for (const p of s.patterns) sel.append(h('option', { value: p.id, text: p.name }));
  if (s.selectedPatternId) sel.value = s.selectedPatternId;
  return sel;
}

function rotationText(r: RotationPolicy): string {
  if (r.kind === 'locked') return '锁死（仅纹路对齐）';
  if (r.kind === 'range') return `${r.angleMinDeg}°~${r.angleMaxDeg}°（步长 ${r.stepDeg}°）`;
  return `任意（步长 ${r.stepDeg}°）`;
}

function pieceRow(p: PatternPiece, pattern: Pattern): HTMLElement {
  const b = bbox(p.polygon);
  const row = h('tr', {}, [
    h('td', { text: p.name }),
    h('td', { text: PART_LABEL[p.part] }),
    h('td', {}, [gradeTag(p.needGrade)]),
    h('td', { text: `${Math.round(b.w)} × ${Math.round(b.h)}` }),
    h('td', { text: fmtMm2(p.areaMm2) }),
    h('td', { text: rotationText(p.rotation) }),
    h('td', { text: p.allowFlip ? '允许' : '禁止' }),
    h('td', { text: `${Math.round((p.grainRefAngle * 180) / Math.PI)}°` }),
  ]);

  row.addEventListener('click', () => openEditor(p, pattern));
  row.style.cursor = 'pointer';
  return row;
}

function openEditor(p: PatternPiece, pattern: Pattern): void {
  const overlay = h('div', {
    style: 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:grid;place-items:center;z-index:50',
  });
  const dialog = h('div', { class: 'card', style: 'width:440px;max-width:92vw' }, [
    h('h3', { style: 'margin-top:0', text: `编辑裁片：${p.name}` }),
  ]);

  const partSel = h('select') as HTMLSelectElement;
  for (const part of Object.keys(PART_LABEL) as SofaPart[]) {
    const opt = h('option', { value: part, text: PART_LABEL[part] }) as HTMLOptionElement;
    if (part === p.part) opt.selected = true;
    partSel.append(opt);
  }
  partSel.addEventListener('change', () => {
    p.part = partSel.value as SofaPart;
    p.needGrade = PART_NEED_GRADE[p.part];
  });

  const gradeSel = h('select') as HTMLSelectElement;
  for (const g of ['A', 'B', 'C', 'D'] as Grade[]) {
    const opt = h('option', { value: g, text: `${g} 级` }) as HTMLOptionElement;
    if (g === p.needGrade) opt.selected = true;
    gradeSel.append(opt);
  }
  gradeSel.addEventListener('change', () => (p.needGrade = gradeSel.value as Grade));

  const flipChk = h('input', { type: 'checkbox' }) as HTMLInputElement;
  flipChk.checked = p.allowFlip;
  flipChk.addEventListener('change', () => (p.allowFlip = flipChk.checked));

  dialog.append(
    field('沙发部位', partSel),
    field('需要等级（显眼部位强制 A）', gradeSel),
    field('允许翻转', flipChk),
    h('div', { class: 'toolbar', style: 'justify-content:flex-end;margin-top:14px' }, [
      h('button', { class: 'btn', text: '取消', onclick: () => overlay.remove() }),
      h('button', {
        class: 'btn btn-primary',
        text: '保存',
        onclick: async () => {
          await db.putPattern(pattern);
          overlay.remove();
          toast('裁片约束已保存');
          const page = document.getElementById('page')!;
          clear(page);
          renderPatternPage(page);
        },
      }),
    ]),
  );
  overlay.append(dialog);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  document.body.append(overlay);
}

function field(label: string, control: HTMLElement): HTMLElement {
  return h('div', { class: 'form-row' }, [h('label', { text: label }), control]);
}

async function importDxf(): Promise<void> {
  const file = await uploadText('.dxf');
  if (!file) return;
  let parsed;
  try {
    parsed = parseDxf(file.text);
  } catch (err) {
    return toast('DXF 解析失败：' + (err instanceof Error ? err.message : String(err)));
  }
  if (!parsed.closedPolylines.length) return toast('DXF 中未找到闭合多段线');
  const name = file.name.replace(/\.dxf$/i, '');
  const rng = new Rng(Date.now() & 0xffffffff);
  const pieces: PatternPiece[] = parsed.closedPolylines.map((poly, i) => makePieceFromPoly(poly, i, rng));
  const pattern: Pattern = {
    id: makeId('pattern', rng),
    name: `DXF 导入 - ${name}`,
    createdAt: Date.now(),
    pieces,
    setName: '导入款式',
  };
  await db.putPattern(pattern);
  selectPattern(pattern.id);
  await refreshState();
  const page = document.getElementById('page')!;
  clear(page);
  renderPatternPage(page);
  toast(`导入成功：${pieces.length} 个闭合裁片，默认部位「底部封底」，请逐个指定部位`);
}

function makePieceFromPoly(poly: Polygon, index: number, rng: Rng): PatternPiece {
  const ccw = centerOnCentroid(ensureCCW(poly));
  const part: SofaPart = 'bottom';
  return {
    id: makeId('piece', rng),
    name: `裁片-${index + 1}`,
    part,
    needGrade: PART_NEED_GRADE[part],
    polygon: ccw,
    allowFlip: true,
    rotation: { kind: 'free', stepDeg: 15 },
    grainRefAngle: 0,
    areaMm2: polygonArea(ccw),
  };
}

function exportDxf(pattern: Pattern | null): void {
  if (!pattern) return toast('没有可导出的款式');
  const dxf = writeDxf(pattern.pieces.map((p) => ({ name: p.name, polygon: p.polygon })));
  download(`${pattern.name}.dxf`, dxf, 'application/dxf');
  toast(`已导出 ${pattern.pieces.length} 个裁片`);
}

async function deletePattern(pattern: Pattern | null): Promise<void> {
  if (!pattern) return;
  if (!confirm(`删除款式「${pattern.name}」？`)) return;
  await db.deletePattern(pattern.id);
  selectPattern(null);
  await refreshState();
  const page = document.getElementById('page')!;
  clear(page);
  renderPatternPage(page);
  toast('款式已删除');
}
