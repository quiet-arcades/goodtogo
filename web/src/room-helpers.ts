// Self-contained room helpers for live clocks and post-room Game Review archiving.

export interface SavedRoomSession {
  code: string;
  seat: 1 | 2;
  token: string;
  updatedAt: number;
}

export interface ClockSnapshot {
  phase: string;
  clocksOn: boolean;
  turn: number; // 1 = Black, 2 = White
  blackMs: number;
  whiteMs: number;
}

export interface LiveClockState {
  blackMs: number;
  whiteMs: number;
  lowBlack: boolean;
  lowWhite: boolean;
}

export function computeLiveClocks(
  snap: ClockSnapshot,
  turnAnchorLocalMs: number,
  nowMs: number
): LiveClockState {
  let blackMs = Math.max(0, snap.blackMs);
  let whiteMs = Math.max(0, snap.whiteMs);

  if (snap.clocksOn && snap.phase === 'playing') {
    const elapsed = Math.max(0, nowMs - turnAnchorLocalMs);
    if (snap.turn === 1) {
      blackMs = Math.max(0, blackMs - elapsed);
    } else if (snap.turn === 2) {
      whiteMs = Math.max(0, whiteMs - elapsed);
    }
  }

  return {
    blackMs,
    whiteMs,
    lowBlack: blackMs < 60_000,
    lowWhite: whiteMs < 60_000,
  };
}

export function formatClockMs(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function roomToArchivedGame(
  snap: {
    code: string;
    size: number;
    komiX2: number;
    handicap: number;
    moves: number[];
    winner: number;
    score: { black: number; white: number } | null;
  },
  seat: 1 | 2 | 0
) {
  return {
    id: `room-${snap.code}-${snap.moves.length}`,
    mode: 'shared' as const,
    size: snap.size,
    komiX2: snap.komiX2,
    captureTarget: 0,
    level: 0,
    handicap: snap.handicap,
    playerColor: seat || 1,
    moves: [...snap.moves],
    winner: snap.winner,
    blackScore: snap.score?.black ?? 0,
    whiteScore: snap.score?.white ?? 0,
    finishedAt: Date.now(),
    blackName: seat === 1 ? 'You (Black)' : 'Friend (Black)',
    whiteName: seat === 2 ? 'You (White)' : 'Friend (White)',
  };
}
