// Typed async client for engine-worker.js, with automatic fallback to an
// in-thread RulesEngine when Web Workers are unavailable (e.g., Node tests).

import type { EngineWorkerRequest, EngineWorkerResponse } from './engine-worker.js';
import type { GameReviewReport } from './review-types.js';
import { runGameAnalysis } from './review-types.ts';
import type { RulesEngine } from './wasm.js';

export interface EngineBoardInput {
  size: number;
  komiX2: number;
  captureTarget: number;
  handicap: number;
  moves: number[];
}

interface PendingCall {
  resolve: (res: EngineWorkerResponse) => void;
  reject: (err: Error) => void;
  onProgress?: (done: number, total: number) => void;
}

export class EngineWorkerClient {
  private worker: Worker | null = null;
  private fallback: RulesEngine;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  constructor(fallback: RulesEngine, workerUrl = './engine-worker.js') {
    this.fallback = fallback;
    if (typeof Worker !== 'undefined') {
      try {
        const w = new Worker(workerUrl, { type: 'module' });
        w.onmessage = (ev: MessageEvent<EngineWorkerResponse>) => {
          const msg = ev.data;
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          if (msg.ok && msg.type === 'progress') {
            entry.onProgress?.(msg.done, msg.total);
            return;
          }
          this.pending.delete(msg.id);
          if (msg.ok) {
            entry.resolve(msg);
          } else {
            entry.reject(new Error(msg.error));
          }
        };
        w.onerror = () => {
          // Reject in-flight calls and drop down to the in-thread fallback
          for (const [, entry] of this.pending) {
            entry.reject(new Error('Engine worker error'));
          }
          this.pending.clear();
          w.terminate();
          this.worker = null;
        };
        this.worker = w;
      } catch {
        this.worker = null;
      }
    }
  }

  get usingWorker(): boolean {
    return this.worker !== null;
  }

  private replayFallback(input: EngineBoardInput): void {
    this.fallback.newGame(input.size, input.komiX2, input.captureTarget);
    if (input.handicap >= 2) {
      this.fallback.setupHandicap(input.handicap);
    }
    for (const mv of input.moves) {
      this.fallback.play(mv);
    }
  }

  private send(
    req: Omit<EngineWorkerRequest, 'id'>,
    onProgress?: (done: number, total: number) => void
  ): Promise<EngineWorkerResponse> {
    if (!this.worker) {
      return Promise.reject(new Error('No worker available'));
    }
    const id = this.nextId++;
    return new Promise<EngineWorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker!.postMessage({ ...req, id });
    });
  }

  async chooseMove(input: EngineBoardInput, level: number, seed?: number): Promise<number> {
    if (this.worker) {
      try {
        const res = await this.send({ ...input, type: 'chooseMove', level, seed });
        if (res.ok && res.type === 'chooseMove') return res.move;
      } catch {
        // Fall through to in-thread fallback
      }
    }
    this.replayFallback(input);
    return this.fallback.chooseMove(level, seed);
  }

  async chooseMoveGTG(input: EngineBoardInput, level: number, seed?: number): Promise<number> {
    if (this.worker) {
      try {
        const res = await this.send({ ...input, type: 'chooseMoveGTG', level, seed });
        if (res.ok && res.type === 'chooseMoveGTG') return res.move;
      } catch {
        // Fall through to in-thread fallback
      }
    }
    this.replayFallback(input);
    return this.fallback.chooseMoveGTG(level, seed);
  }

  async estimateOwnership(
    input: EngineBoardInput,
    playouts = 48,
    seed?: number
  ): Promise<{ lead: number; ownership: Int8Array }> {
    if (this.worker) {
      try {
        const res = await this.send({ ...input, type: 'estimateOwnership', playouts, seed });
        if (res.ok && res.type === 'estimateOwnership') {
          return { lead: res.lead, ownership: res.ownership };
        }
      } catch {
        // Fall through to in-thread fallback
      }
    }
    this.replayFallback(input);
    return this.fallback.estimateOwnership(playouts, seed);
  }

  async analyzeGame(
    input: EngineBoardInput,
    playouts = 48,
    onProgress?: (done: number, total: number) => void
  ): Promise<GameReviewReport> {
    if (this.worker) {
      try {
        const res = await this.send({ ...input, type: 'analyzeGame', playouts }, onProgress);
        if (res.ok && res.type === 'analyzeGame') {
          return res.report;
        }
      } catch {
        // Fall through to in-thread fallback
      }
    }
    return runGameAnalysis(this.fallback, input, playouts, onProgress);
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const [, entry] of this.pending) {
      entry.reject(new Error('Engine worker disposed'));
    }
    this.pending.clear();
  }
}
