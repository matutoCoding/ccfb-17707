// 皮料入库：批次列表、皮扫描图缩略、标定板面积、手工导入
import { h, clear, toast, fmtMm2, uploadImage, download } from '../ui/dom';
import { getState, refreshState, selectHide } from '../ui/state';
import { db } from '../core/db';
import { detectCalibrationBoard } from '../inspect/detection';
import { polygonArea, bbox } from '../core/geometry';
import { makeId } from '../core/rng';
import type { Hide } from '../core/types';
import { BOARD_MM, MM_PER_PX, CANVAS_W, CANVAS_H } from '../data/hideGenerator';

export async function renderInboundPage(el: HTMLElement): Promise<void> {
  const s = getState();

  el.append(
    h('div', { class: 'grid grid-4' }, [
      metricCard('批次数', String(s.batches.length)),
      metricCard('皮料总数', String(s.hides.length)),
      metricCard('总皮面积', fmtMm2(s.hides.reduce((sum, x) => sum + x.areaMm2, 0))),
      metricCard('已验皮', String(s.hides.filter((x) => x.inspected).length)),
    ]),
  );

  // 批次表
  const batchCard = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('div', { class: 'toolbar', style: 'justify-content:space-between;margin-bottom:10px' }, [
      h('strong', { text: '批次' }),
      h('button', {
        class: 'btn btn-primary',
        onclick: createBatch,
        text: '新建批次',
      }),
    ]),
  ]);
  const batchTable = h('table');
  batchCard.append(wrapTable(batchTable));
  el.append(batchCard);
  fillBatchTable(batchTable);

  // 皮料卡片
  const hideCard = h('div', { class: 'card', style: 'margin-top:16px' }, [
    h('div', { class: 'toolbar', style: 'justify-content:space-between;margin-bottom:12px' }, [
      h('strong', { text: '皮料扫描图' }),
      h('div', { class: 'toolbar' }, [
        h('button', { class: 'btn', onclick: importScan, text: '导入扫描图（自动找标定板）' }),
      ]),
    ]),
    h('p', { class: 'muted', style: 'margin:0 0 12px', text: `标定板为 ${BOARD_MM}mm 见方棋盘格；面积 = 轮廓内面积（由标定板换算的 mm/px 计算）` }),
  ]);
  const hideGrid = h('div', { class: 'grid grid-3' });
  hideCard.append(hideGrid);
  el.append(hideCard);
  await fillHideGrid(hideGrid);
}

function metricCard(label: string, value: string): HTMLElement {
  return h('div', { class: 'card metric' }, [h('span', { class: 'value', text: value }), h('span', { class: 'label', text: label })]);
}

function wrapTable(table: HTMLTableElement): HTMLElement {
  return h('div', { class: 'scroll-x' }, [table]);
}

function fillBatchTable(table: HTMLTableElement): void {
  const s = getState();
  clear(table);
  table.append(
    h('thead', {}, [
      h('tr', {}, [
        h('th', { text: '批次名' }),
        h('th', { text: '供应商' }),
        h('th', { text: '皮数' }),
        h('th', { text: '入库时间' }),
        h('th', { text: '备注' }),
      ]),
    ]),
  );
  const tb = h('tbody');
  for (const b of s.batches) {
    const count = s.hides.filter((x) => x.batchId === b.id).length;
    tb.append(
      h('tr', {}, [
        h('td', { text: b.name }),
        h('td', { text: b.supplier }),
        h('td', { text: String(count) }),
        h('td', { text: new Date(b.createdAt).toLocaleString() }),
        h('td', { class: 'muted', text: b.note ?? '—' }),
      ]),
    );
  }
  table.append(tb);
}

async function createBatch(): Promise<void> {
  const name = prompt('批次名称', `批次-${new Date().toISOString().slice(0, 10)}`);
  if (!name) return;
  const supplier = prompt('供应商', '—') ?? '—';
  await db.putBatch({ id: makeId('batch'), name, supplier, createdAt: Date.now() });
  await refreshState();
  toast('批次已创建');
  const page = document.getElementById('page')!;
  clear(page);
  renderInboundPage(page);
}

async function fillHideGrid(container: HTMLElement): Promise<void> {
  clear(container);
  const s = getState();
  if (!s.hides.length) {
    container.append(h('div', { class: 'empty grid-3', text: '暂无皮料，点击左下角「载入演示数据」或上方「导入扫描图」' }));
    return;
  }
  for (const hide of s.hides) {
    const blob = await db.getBlob(hide.imageName);
    const url = blob ? URL.createObjectURL(blob) : '';
    const card = h('div', { class: 'card' }, [
      h('div', { style: 'position:relative' }, [
        h('img', {
          src: url,
          style: 'width:100%;border-radius:8px;display:block;aspect-ratio:900/760;object-fit:cover;background:#0e1013',
        }),
        h('span', {
          class: 'tag',
          style: `position:absolute;top:8px;right:8px;background:${hide.inspected ? 'rgba(53,196,107,.9)' : 'rgba(154,163,178,.9)'};color:#101216`,
          text: hide.inspected ? '已验皮' : '待验皮',
        }),
      ]),
      h('div', { style: 'margin:10px 0 4px;display:flex;justify-content:space-between;align-items:center' }, [
        h('strong', { text: hide.name }),
        h('span', { class: 'muted', style: 'font-size:12px', text: `${(hide.areaMm2 / 1e6).toFixed(2)} m²` }),
      ]),
      h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' }, [
        document.createTextNode(
          `轮廓 ${Math.round(bbox(hide.outline).w)}×${Math.round(bbox(hide.outline).h)}mm · 疵点 ${hide.defects.length} 处 · mm/px ${hide.calibration.mmPerPx.toFixed(3)}`,
        ),
      ]),
      h('div', { class: 'toolbar' }, [
        h('button', {
          class: 'btn',
          text: '去验皮',
          onclick: () => {
            selectHide(hide.id);
            location.hash = 'inspect';
          },
        }),
        h('button', {
          class: 'btn btn-danger',
          text: '删除',
          onclick: async () => {
            if (!confirm(`删除皮料 ${hide.name}？`)) return;
            await db.deleteHide(hide.id);
            URL.revokeObjectURL(url);
            await refreshState();
            const page = document.getElementById('page')!;
            clear(page);
            renderInboundPage(page);
          },
        }),
      ]),
    ]);
    container.append(card);
  }
}

async function importScan(): Promise<void> {
  const s = getState();
  if (!s.batches.length) {
    toast('请先创建批次');
    return;
  }
  const picked = await uploadImage();
  if (!picked) return;
  const { bitmap } = picked;
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  const imgData = canvas.getContext('2d')!.getImageData(0, 0, bitmap.width, bitmap.height);
  const calib = detectCalibrationBoard(imgData, BOARD_MM);

  const batchId = s.batches[s.batches.length - 1].id;
  const name = prompt('皮料编号', `H-${String(s.hides.length + 1).padStart(2, '0')}`);
  if (!name) return;

  let hide: Hide;
  if (calib) {
    // 手工导入时没有毫米轮廓真值，用图像边界矩形近似（演示流程），面积按标定板换算
    const wMm = bitmap.width * calib.mmPerPx;
    const hMm = bitmap.height * calib.mmPerPx;
    const outline = [
      { x: 0, y: 0 },
      { x: wMm, y: 0 },
      { x: wMm, y: hMm },
      { x: 0, y: hMm },
    ];
    hide = {
      id: makeId('hide'),
      batchId,
      name,
      createdAt: Date.now(),
      imageName: `${name}.png`,
      imageWidthPx: bitmap.width,
      imageHeightPx: bitmap.height,
      calibration: calib,
      outline,
      areaMm2: polygonArea(outline),
      belly: null,
      grainAngle: 0,
      defects: [],
      inspected: false,
    };
    toast(`标定板识别成功，mm/px=${calib.mmPerPx.toFixed(3)}`);
  } else {
    toast('未识别到标定板，使用默认比例，请在验皮页手动画轮廓');
    const wMm = CANVAS_W * MM_PER_PX;
    const hMm = CANVAS_H * MM_PER_PX;
    const outline = [
      { x: 0, y: 0 },
      { x: wMm, y: 0 },
      { x: wMm, y: hMm },
      { x: 0, y: hMm },
    ];
    hide = {
      id: makeId('hide'),
      batchId,
      name,
      createdAt: Date.now(),
      imageName: `${name}.png`,
      imageWidthPx: bitmap.width,
      imageHeightPx: bitmap.height,
      calibration: { boardPx: [], boardSizeMm: BOARD_MM, mmPerPx: MM_PER_PX },
      outline,
      areaMm2: polygonArea(outline),
      belly: null,
      grainAngle: 0,
      defects: [],
      inspected: false,
    };
  }

  canvas.toBlob(async (blob) => {
    if (!blob) return toast('图片编码失败');
    await db.putBlob(hide.imageName, blob);
    await db.putHide(hide);
    await refreshState();
    const page = document.getElementById('page')!;
    clear(page);
    renderInboundPage(page);
  }, 'image/png');
}

export { download };
