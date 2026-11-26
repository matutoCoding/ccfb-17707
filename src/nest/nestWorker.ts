// 排料 Web Worker：接收 NestRequest，跑引擎，回报进度与结果
import { runNesting } from './engine';
import type { NestRequest, NestWorkerResponse, NestResult } from '../core/types';

self.onmessage = (ev: MessageEvent<NestRequest>) => {
  const req = ev.data;
  try {
    const out = runNesting(
      {
        hide: req.hide,
        gradeCells: req.gradeMask,
        pieces: req.pieces,
        counts: req.counts,
      },
      {
        algorithm: req.algorithm,
        cellMm: req.cellMm,
        timeBudgetMs: req.timeBudgetMs,
        onProgress: (iteration, bestUtil, phase) => {
          const msg: NestWorkerResponse = {
            type: 'progress',
            data: { phase, iteration, bestUtilization: bestUtil },
          };
          (self as unknown as Worker).postMessage(msg);
        },
      },
    );

    const result: NestResult = {
      jobId: req.id,
      version: 1,
      placed: out.placed,
      unplaced: out.unplaced,
      hideAreaMm2: out.hideAreaMm2,
      usedAreaMm2: out.usedAreaMm2,
      utilization: out.utilization,
      elapsedMs: out.elapsedMs,
      algorithm: out.algorithm,
      note: `迭代 ${out.iterations} 轮`,
    };
    const msg: NestWorkerResponse = { type: 'done', data: result };
    (self as unknown as Worker).postMessage(msg);
  } catch (err) {
    const msg: NestWorkerResponse = {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(msg);
  }
};
