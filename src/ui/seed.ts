// 演示数据一键入库：10 张合成皮扫描图 + 三人位沙发裁片
import { db, canvasToBlob } from '../core/db';
import { generateBatch } from '../data/hideGenerator';
import { generateSofaPattern } from '../data/sofaPattern';
import { buildGradeGrid } from '../inspect/detection';
import { toast } from './dom';

export async function seedDemoData(force = false): Promise<void> {
  const existing = await db.listHides();
  if (existing.length >= 10 && !force) {
    toast('演示数据已存在，无需重复载入');
    return;
  }
  if (force) {
    for (const h of existing) await db.deleteHide(h.id);
    const ps = await db.listPatterns();
    for (const p of ps) await db.deletePattern(p.id);
  }

  const { batch, hides } = generateBatch('2026 第 47 批黄牛皮', '华东皮革厂');
  await db.putBatch(batch);

  for (const { hide, canvas } of hides) {
    const blob = await canvasToBlob(canvas);
    await db.putBlob(hide.imageName, blob);
    // 预构建等级栅格（5mm 格）
    const { grid } = buildGradeGrid(hide, 5);
    hide.gradeGrid = {
      cellMm: 5,
      cols: grid.cols,
      rows: grid.rows,
      originX: grid.originX,
      originY: grid.originY,
      blobName: `grid-${hide.id}.bin`,
    };
    await db.putGrid(hide.gradeGrid, grid.data);
    hide.inspected = true; // 合成数据自带疵点真值，视为已验皮
    await db.putHide(hide);
  }

  const pattern = generateSofaPattern();
  await db.putPattern(pattern);
  toast(`已入库 ${hides.length} 张皮和「${pattern.name}」裁片（${pattern.pieces.length} 片）`);
}
