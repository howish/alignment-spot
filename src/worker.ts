// Web Worker: owns the DEM tile cache and runs the day solver off the main
// thread. Protocol: {type:'solve', req} in; {type:'progress'|'result'} out.

import { solveWindow, type WindowRequest } from './core';
import { createTileSampler } from './dem';
import type { InstantSolution } from './solver';

export interface SolveRequest extends WindowRequest {
  id: number;
  /** 'base' (default) or 'refine' — echoed back so the UI can route results */
  tag?: 'base' | 'refine';
}

export interface SolveResult {
  id: number;
  solutions: InstantSolution[];
}

const dem = createTileSampler();
let currentId = 0;

self.onmessage = async (ev: MessageEvent<{ type: 'solve'; req: SolveRequest }>) => {
  if (ev.data.type !== 'solve') return;
  const req = ev.data.req;
  currentId = req.id;

  const aborted = () => currentId !== req.id; // bail as soon as a newer request lands
  const solutions = await solveWindow(
    req,
    dem,
    (frac) => {
      if (!aborted()) self.postMessage({ type: 'progress', id: req.id, tag: req.tag ?? 'base', frac });
    },
    aborted,
  );
  // A newer request may have started while this one was solving; stale
  // results are dropped here rather than flickering the UI.
  if (!aborted()) {
    self.postMessage({
      type: 'result',
      id: req.id,
      tag: req.tag ?? 'base',
      solutions,
    } satisfies SolveResult & { type: string; tag: string });
  }
};
