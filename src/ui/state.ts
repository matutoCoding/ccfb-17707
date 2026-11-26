// 应用状态：当前选中的批次/皮/款式/任务，简单事件订阅
import { db } from '../core/db';
import type { Batch, Hide, Pattern, NestJob, NestResult } from '../core/types';

export interface AppState {
  batches: Batch[];
  hides: Hide[];
  patterns: Pattern[];
  jobs: NestJob[];
  results: NestResult[];
  selectedHideId: string | null;
  selectedPatternId: string | null;
  selectedJobId: string | null;
}

type Listener = (s: AppState) => void;

const state: AppState = {
  batches: [],
  hides: [],
  patterns: [],
  jobs: [],
  results: [],
  selectedHideId: null,
  selectedPatternId: null,
  selectedJobId: null,
};

const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(): void {
  for (const fn of listeners) fn(state);
}

export async function refreshState(): Promise<void> {
  const [batches, hides, patterns, jobs, results] = await Promise.all([
    db.listBatches(),
    db.listHides(),
    db.listPatterns(),
    db.listJobs(),
    db.listResults(),
  ]);
  state.batches = batches.sort((a, b) => a.createdAt - b.createdAt);
  state.hides = hides.sort((a, b) => a.name.localeCompare(b.name));
  state.patterns = patterns;
  state.jobs = jobs.sort((a, b) => b.createdAt - a.createdAt);
  state.results = results;
  if (!state.selectedHideId && hides.length) state.selectedHideId = hides[0].id;
  if (!state.selectedPatternId && patterns.length) state.selectedPatternId = patterns[0].id;
  notify();
}

export function selectHide(id: string | null): void {
  state.selectedHideId = id;
  notify();
}

export function selectPattern(id: string | null): void {
  state.selectedPatternId = id;
  notify();
}

export function selectJob(id: string | null): void {
  state.selectedJobId = id;
  notify();
}
