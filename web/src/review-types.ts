// Self-contained Game Review types and analysis runner.
// Works identically in the browser, Web Worker, and Node.js tests.

export type MoveGrade = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export interface AnalysisInput {
  size: number;
  komiX2: number;
  captureTarget: number;
  handicap: number;
  moves: number[];
}

export interface PlyAnalysis {
  ply: number; // 0-based index into moves
  move: number; // point index or -1 for pass
  color: number; // 1 = Black, 2 = White
  bestMove: number;
  leadBefore: number; // Black - White points
  leadAfter: number; // Black - White points
  winRateBefore: number; // Black winrate 0..100
  winRateAfter: number; // Black winrate 0..100
  swing: number; // points lost by the moving player (>= 0)
  grade: MoveGrade;
  conceptFlags: number; // bitmask from detectCoachTags
}

export interface GameReviewReport {
  size: number;
  komiX2: number;
  captureTarget: number;
  handicap: number;
  moves: number[];
  plies: PlyAnalysis[];
  leadCurve: number[]; // length moves.length + 1 (index 0 = initial position)
  winRateCurve: number[]; // length moves.length + 1 (Black 0..100)
  topSwings: PlyAnalysis[]; // up to 3 largest swings
  accuracyBlack: number; // 0..100
  accuracyWhite: number; // 0..100
  playoutsPerMove: number;
  finalBlack: number;
  finalWhite: number;
  winner: number;
}

export interface AnalyzableEngine {
  newGame(size: number, komiX2: number, captureTarget: number): void;
  setupHandicap(stones: number): void;
  play(idx: number): number;
  readonly turn: number;
  readonly winner: number;
  detectCoachTags(idx: number): number;
  analyzePosition(playouts?: number, seed?: number): { bestMove: number; winRate: number; lead: number };
  areaScore(): { black: number; white: number; territory: Uint8Array };
}

export function gradeFromSwing(playedBest: boolean, swing: number): MoveGrade {
  if (playedBest || swing <= 1) return 'best';
  if (swing <= 3) return 'good';
  if (swing <= 6) return 'inaccuracy';
  if (swing <= 11) return 'mistake';
  return 'blunder';
}

export function computeAccuracy(swings: number[]): number {
  if (swings.length === 0) return 100;
  let sum = 0;
  for (const s of swings) {
    const clamped = Math.max(0, Math.min(20, s));
    sum += clamped;
  }
  const avg = sum / swings.length;
  return Math.round(Math.max(0, Math.min(100, 100 - avg * 4.5)));
}

function deterministicSeed(ply: number, move: number, size: number): number {
  return (((ply + 1) * 2654435761) ^ ((move + 7) * 2246822519) ^ (size * 3266489917)) >>> 0 || 1;
}

export function runGameAnalysis(
  engine: AnalyzableEngine,
  input: AnalysisInput,
  playoutsPerMove = 48,
  onProgress?: (done: number, total: number) => void
): GameReviewReport {
  engine.newGame(input.size, input.komiX2, input.captureTarget);
  if (input.handicap >= 2) {
    engine.setupHandicap(input.handicap);
  }

  const total = input.moves.length;
  const leadCurve: number[] = [];
  const winRateCurve: number[] = [];
  const plies: PlyAnalysis[] = [];
  const blackSwings: number[] = [];
  const whiteSwings: number[] = [];

  let prev = engine.analyzePosition(playoutsPerMove, deterministicSeed(-1, 0, input.size));
  leadCurve.push(prev.lead);
  winRateCurve.push(prev.winRate);

  for (let i = 0; i < total; i++) {
    const mv = input.moves[i];
    const color = engine.turn;
    const conceptFlags = mv >= 0 ? engine.detectCoachTags(mv) : 0;
    const status = engine.play(mv);
    if (status !== 0) {
      // Stop on unexpected illegal move so downstream positions remain valid.
      break;
    }

    const next = engine.analyzePosition(playoutsPerMove, deterministicSeed(i, mv, input.size));
    leadCurve.push(next.lead);
    winRateCurve.push(next.winRate);

    const rawDrop = color === 1 ? prev.lead - next.lead : next.lead - prev.lead;
    const swing = Math.max(0, Number(rawDrop.toFixed(1)));
    const grade = gradeFromSwing(mv === prev.bestMove, swing);

    const plyEntry: PlyAnalysis = {
      ply: i,
      move: mv,
      color,
      bestMove: prev.bestMove,
      leadBefore: prev.lead,
      leadAfter: next.lead,
      winRateBefore: prev.winRate,
      winRateAfter: next.winRate,
      swing,
      grade,
      conceptFlags,
    };
    plies.push(plyEntry);

    if (color === 1) {
      blackSwings.push(swing);
    } else {
      whiteSwings.push(swing);
    }

    prev = next;
    onProgress?.(i + 1, total);
  }

  // Prioritize real swings >= 1.5 points, sorted largest first; fill to 3 if needed.
  const sorted = [...plies].sort((a, b) => b.swing - a.swing || a.ply - b.ply);
  const significant = sorted.filter((p) => p.swing >= 1.5);
  const topSwings = significant.slice(0, 3);
  if (topSwings.length < 3) {
    for (const p of sorted) {
      if (topSwings.length >= 3) break;
      if (!topSwings.some((t) => t.ply === p.ply)) {
        topSwings.push(p);
      }
    }
  }
  topSwings.sort((a, b) => a.ply - b.ply);

  const score = engine.areaScore();

  return {
    size: input.size,
    komiX2: input.komiX2,
    captureTarget: input.captureTarget,
    handicap: input.handicap,
    moves: input.moves.slice(0, plies.length),
    plies,
    leadCurve,
    winRateCurve,
    topSwings,
    accuracyBlack: computeAccuracy(blackSwings),
    accuracyWhite: computeAccuracy(whiteSwings),
    playoutsPerMove,
    finalBlack: score.black,
    finalWhite: score.white,
    winner: engine.winner,
  };
}
