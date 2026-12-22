// Web Worker hosting the compiled TinyGo rules.wasm module so heavy AI and
// ownership playouts never block the main UI thread.

import { RulesEngine } from './wasm.js';

export interface EngineWorkerRequest {
  id: number;
  type: 'chooseMove' | 'chooseMoveGTG' | 'estimateOwnership';
  size: number;
  komiX2: number;
  captureTarget: number;
  handicap: number;
  moves: number[];
  level?: number;
  seed?: number;
  playouts?: number;
}

export type EngineWorkerResponse =
  | { id: number; ok: true; type: 'chooseMove' | 'chooseMoveGTG'; move: number }
  | { id: number; ok: true; type: 'estimateOwnership'; lead: number; ownership: Int8Array }
  | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((ev: { data: EngineWorkerRequest }) => void) | null;
  postMessage(message: EngineWorkerResponse, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;

let enginePromise: Promise<RulesEngine> | null = null;

function getEngine(): Promise<RulesEngine> {
  if (!enginePromise) {
    const wasmUrl = new URL('./rules.wasm', import.meta.url).href;
    enginePromise = RulesEngine.fromUrl(wasmUrl);
  }
  return enginePromise;
}

function replayBoard(engine: RulesEngine, req: EngineWorkerRequest): void {
  engine.newGame(req.size, req.komiX2, req.captureTarget);
  if (req.handicap >= 2) {
    engine.setupHandicap(req.handicap);
  }
  for (const mv of req.moves) {
    engine.play(mv);
  }
}

scope.onmessage = async (ev) => {
  const req = ev.data;
  try {
    const engine = await getEngine();
    replayBoard(engine, req);

    if (req.type === 'chooseMove') {
      const move = engine.chooseMove(req.level ?? 0, req.seed);
      scope.postMessage({ id: req.id, ok: true, type: 'chooseMove', move });
      return;
    }

    if (req.type === 'chooseMoveGTG') {
      const move = engine.chooseMoveGTG(req.level ?? 1, req.seed);
      scope.postMessage({ id: req.id, ok: true, type: 'chooseMoveGTG', move });
      return;
    }

    if (req.type === 'estimateOwnership') {
      const { lead, ownership } = engine.estimateOwnership(req.playouts ?? 48, req.seed);
      scope.postMessage(
        { id: req.id, ok: true, type: 'estimateOwnership', lead, ownership },
        [ownership.buffer]
      );
      return;
    }

    scope.postMessage({ id: req.id, ok: false, error: `Unknown request type` });
  } catch (err) {
    scope.postMessage({ id: req.id, ok: false, error: String(err) });
  }
};
