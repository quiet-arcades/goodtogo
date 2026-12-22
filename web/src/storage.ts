// Device-local persistence for progress, saved games, and preferences.
// No analytics, no accounts, no data leaves the device.

export interface SavedGame {
  mode: 'computer' | 'shared';
  size: number;
  komiX2: number;
  captureTarget: number;
  level: number;
  handicap: number;
  assisted: boolean;
  playerColor: number; // 1 = Black, 2 = White (for vs computer)
  moves: number[]; // point indices or -1 for pass
  updatedAt: number;
}

export interface ArchivedGame {
  id: string;
  mode: 'computer' | 'shared';
  size: number;
  komiX2: number;
  captureTarget: number;
  level: number;
  handicap: number;
  playerColor: number;
  moves: number[];
  winner: number; // 1 = Black, 2 = White, 3 = Draw
  blackScore: number;
  whiteScore: number;
  finishedAt: number;
  blackName?: string;
  whiteName?: string;
}

export interface SavedRoomSession {
  code: string;
  seat: 1 | 2;
  token: string;
  updatedAt: number;
}

export interface ProblemReview {
  dueAt: number;
  intervalDays: number;
}

export interface UserState {
  version: number;
  eli5Mode: boolean;
  soundOn: boolean;
  speechOn: boolean;
  highContrast: boolean;
  showCoords: boolean;
  showMoveNumbers: boolean;
  completedLessons: string[];
  captureWinsStage1: number;
  gtgLevel: number;
  winStreak: number;
  lossStreak: number;
  solvedProblems: string[];
  problemReviews: Record<string, ProblemReview>;
  savedGame: SavedGame | null;
  gameArchive: ArchivedGame[];
  activeRoom: SavedRoomSession | null;
}

const STORAGE_KEY = 'goodtogo.state.v1';
const MAX_ARCHIVE_GAMES = 30;

export function defaultState(): UserState {
  return {
    version: 1,
    eli5Mode: true,
    soundOn: true,
    speechOn: false,
    highContrast: false,
    showCoords: true,
    showMoveNumbers: false,
    completedLessons: [],
    captureWinsStage1: 0,
    gtgLevel: 1,
    winStreak: 0,
    lossStreak: 0,
    solvedProblems: [],
    problemReviews: {},
    savedGame: null,
    gameArchive: [],
    activeRoom: null,
  };
}

export function setActiveRoom(state: UserState, session: SavedRoomSession): UserState {
  state.activeRoom = session;
  return state;
}

export function clearActiveRoom(state: UserState): UserState {
  state.activeRoom = null;
  return state;
}

export function archiveFinishedGame(state: UserState, game: ArchivedGame): UserState {
  const existing = Array.isArray(state.gameArchive) ? state.gameArchive : [];
  const filtered = existing.filter((g) => g.id !== game.id);
  state.gameArchive = [game, ...filtered].slice(0, MAX_ARCHIVE_GAMES);
  return state;
}

export function loadState(): UserState {
  if (typeof localStorage === 'undefined') return defaultState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as Partial<UserState>;
    return { ...defaultState(), ...parsed };
  } catch {
    return defaultState();
  }
}

export function saveState(state: UserState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

export function exportStateJson(state: UserState): string {
  // Never export private online room seat tokens into shareable backup files.
  return JSON.stringify({ ...state, activeRoom: null }, null, 2);
}

export function importStateJson(json: string): UserState {
  const parsed = JSON.parse(json) as Partial<UserState>;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
    throw new Error('Invalid Good to Go backup file.');
  }
  return {
    ...defaultState(),
    ...parsed,
    completedLessons: Array.isArray(parsed.completedLessons)
      ? parsed.completedLessons.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

export function clearAllState(): UserState {
  const fresh = defaultState();
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
  return fresh;
}
