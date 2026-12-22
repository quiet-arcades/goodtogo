import { BoardArrow, CapturedStone, renderBoard } from './board.js';
import { EngineWorkerClient } from './engine-client.js';
import { MOTIFS, computeMotifMastery, statusLabel } from './mastery.js';
import { QUICK_QUESTIONS, answerQuestion } from './qa.js';
import type { GameReviewReport, PlyAnalysis } from './review-types.js';
import { gradeMeta, renderEvalGraph } from './review-ui.js';
import { computeLiveClocks, formatClockMs, roomToArchivedGame } from './room-helpers.js';
import { fromSgf, toSgf } from './sgf.js';
import { playCaptureClick, playIllegalTap, playPassChime, playStoneClick, speakText, stopSpeech } from './sound.js';
import {
  ArchivedGame,
  SavedGame,
  UserState,
  archiveFinishedGame,
  clearActiveRoom,
  clearAllState,
  exportStateJson,
  importStateJson,
  loadState,
  saveState,
  setActiveRoom,
} from './storage.js';
import {
  BLACK,
  EMPTY,
  GOAL_CAPTURE_TARGET,
  GOAL_SAVE_TARGET,
  PASS_POINT,
  PLAY_OK,
  PLAY_SUICIDE,
  PLAY_SUPERKO,
  RulesEngine,
  SOLVE_CONTINUE,
  SOLVE_SOLVED,
  WARN_CAPTURE,
  WARN_FILL_OWN_EYE,
  WARN_PUT_IN_ATARI,
  WARN_SAVED_ATARI,
  WARN_SELF_ATARI,
  WHITE,
  coordLabel,
  tagsToConcepts,
} from './wasm.js';

interface DemoMove {
  idx: number;
  color: number;
}

interface LessonProblem {
  size: number;
  turn: number;
  stones: [number, number][];
  goal: 'play' | 'reduce_to_one' | 'capture_target' | 'save_target' | 'pass';
  targetPoint: number;
  acceptedMoves: number[];
  maxDepth?: number;
  multiMove?: boolean;
  motif?: string;
  prompt: string;
  hint: string;
}

interface Lesson {
  id: string;
  stage: number;
  title: string;
  summary: string;
  demo: {
    size: number;
    stones: [number, number][];
    moves: DemoMove[];
    caption: string;
  };
  problems: LessonProblem[];
}

interface Stage {
  id: number;
  title: string;
  subtitle: string;
  gate: string;
}

interface LessonsPayload {
  stages: Stage[];
  lessons: Lesson[];
}

interface BankProblem extends LessonProblem {
  id: string;
  category: 'capture' | 'escape' | 'tactics' | 'life_death';
  level: number;
  source: string;
}

interface ProblemsPayload {
  problems: BankProblem[];
}

type Tab = 'learn' | 'problems' | 'computer' | 'shared' | 'friend' | 'review' | 'qa';

const DAY_MS = 24 * 60 * 60 * 1000;

let engine: RulesEngine;
let engineWorker: EngineWorkerClient;
let lessonsData: LessonsPayload;
let problemsData: ProblemsPayload;
let state: UserState = loadState();
let activeTab: Tab = 'learn';

// Async Worker guards & board animation state
let aiRequestSeq = 0;
let aiThinking = false;
let lastCaptured: CapturedStone[] = [];
let moveNumbersCache = new Map<number, number>();

// Persistent DOM chrome references (avoids full-DOM teardown on moves)
let chromeMounted = false;
let mainEl: HTMLElement | null = null;
let privacySlot: HTMLElement | null = null;
const tabButtons = new Map<Tab, HTMLButtonElement>();
const pillButtons: {
  eli5?: HTMLButtonElement;
  sound?: HTMLButtonElement;
  speech?: HTMLButtonElement;
  hc?: HTMLButtonElement;
  coords?: HTMLButtonElement;
  moveNums?: HTMLButtonElement;
} = {};
let mountedViewKey = '';
let activeBoardBox: HTMLElement | null = null;
let activeSidePanel: HTMLElement | null = null;

// Learn state
let currentLesson: Lesson | null = null;
let learnPhase: 'list' | 'demo' | 'problem' = 'list';
let problemIndex = 0;
let demoTimer: number | null = null;
let lessonFeedback = '';

// Problems tab state
type ProblemFilter = 'all' | 'capture' | 'escape' | 'tactics' | 'life_death' | 'multi' | 'due';
let problemFilter: ProblemFilter = 'all';
let problemMotifFilter: string | null = null;
let activeBankProblem: BankProblem | null = null;
let bankFeedback = '';

// Interactive multi-move puzzle & refutation state (Sprint 3)
let puzzleReqSeq = 0;
let puzzleBusy = false;
let puzzleRemainingDepth = 3;
let puzzleRefutationMove = -1;
let puzzleWrongMove = -1;
let puzzleInRefutation = false;
let puzzleCaptured: CapturedStone[] = [];

// Play state (computer & shared)
let currentGame: SavedGame | null = null;
let ghostPoint = -1;
let playNote = '';
let territoryOverlay: Uint8Array | null = null;
let deadOverlay: Uint8Array | null = null;
let scoreSummary = '';
let coachNotes = '';
let coachVoice: 'beginner' | 'club' = 'beginner';
let showPrivacy = false;

// Live room ("Play a friend") state
interface RemoteRoomState {
  code: string;
  size: number;
  handicap: number;
  komiX2: number;
  clocksOn: boolean;
  phase: 'waiting' | 'playing' | 'marking' | 'finished' | 'expired';
  moves: number[];
  turn: number;
  winner: number;
  finishReason?: 'score' | 'resign' | 'timeout' | 'disconnect' | null;
  blackMs: number;
  whiteMs: number;
  turnStartedAt?: number;
  serverNowMs?: number;
  disconnectedSeats?: [boolean, boolean];
  deadMarks: number[];
  accept: [boolean, boolean];
  noDeadMarksNextPass: boolean;
  score: { black: number; white: number } | null;
}

let roomJoinCode = '';
let roomSeat: 1 | 2 | 0 = 0;
let roomToken = '';
let roomState: RemoteRoomState | null = null;
let roomSocket: WebSocket | null = null;
let roomStatus = '';
let roomSizeOpt = 9;
let roomHandicapOpt = 0;
let roomClocksOpt = false;
let roomClockAnchorMs = Date.now();
let roomClockTimer: number | null = null;
let roomClockBlackEl: HTMLElement | null = null;
let roomClockWhiteEl: HTMLElement | null = null;
let roomPrevMoveCount = -1;
let roomLastCaptured: CapturedStone[] = [];
let roomMoveNumbers = new Map<number, number>();
let roomReconnectAttempts = 0;
let roomReconnectTimer: number | null = null;
let roomCopiedUntil = 0;
let roomArchivedCode = '';

interface QAMessage {
  q: string;
  title: string;
  answer: string;
  lessonId?: string;
}
let qaHistory: QAMessage[] = [];
let qaInputDraft = '';

// Game Review state (Sprint 2)
let reviewGame: ArchivedGame | null = null;
let reviewReport: GameReviewReport | null = null;
let reviewPly = 0;
let reviewAnalyzing = false;
let reviewProgressDone = 0;
let reviewProgressTotal = 0;
let reviewReqSeq = 0;
let reviewHeatmapReqSeq = 0;
let reviewShowHeatmap = false;
let reviewHeatmapTerritory: Uint8Array | null = null;
let reviewCoachNotes = '';
let reviewStatus = '';
let reviewMoveNumbers = new Map<number, number>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (tag === 'button') {
    (node as HTMLButtonElement).type = 'button';
  }
  if (cls) {
    node.className = cls;
    if (cls.includes('feedback-box')) {
      node.setAttribute('aria-live', 'polite');
    }
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatWarnings(flags: number, eli5: boolean): string {
  if (!eli5 || flags === 0) return '';
  const parts: string[] = [];
  if (flags & WARN_CAPTURE) parts.push('Nice capture!');
  if (flags & WARN_SAVED_ATARI) parts.push('You saved your stone from atari!');
  if (flags & WARN_PUT_IN_ATARI) parts.push('Their stone has 1 liberty left (atari)!');
  if (flags & WARN_SELF_ATARI) parts.push('Careful: that stone only has 1 liberty left.');
  if (flags & WARN_FILL_OWN_EYE) parts.push('Heads up: that fills your own eye.');
  return parts.join(' ');
}

function statusMessage(code: number): string {
  if (code === PLAY_SUICIDE) return 'Not allowed: a stone needs at least one liberty (unless it captures).';
  if (code === PLAY_SUPERKO) return 'This would repeat an earlier position (ko rule).';
  return 'That spot is not legal.';
}

function diffCaptured(before: Uint8Array, after: Uint8Array): CapturedStone[] {
  const out: CapturedStone[] = [];
  const len = Math.min(before.length, after.length);
  for (let i = 0; i < len; i++) {
    if (before[i] !== EMPTY && after[i] === EMPTY) {
      out.push({ idx: i, color: before[i] });
    }
  }
  return out;
}

function updateScoreFromDead(game: SavedGame): void {
  if (!deadOverlay) return;
  const sc = engine.scoreWithDead(deadOverlay);
  territoryOverlay = sc.territory;
  const winnerName = sc.black > sc.white ? 'Black' : sc.white > sc.black ? 'White' : 'Draw';
  scoreSummary = `Area score — Black ${sc.black}, White ${sc.white} (${winnerName} wins). Tap stones to toggle dead/alive.`;
  void game;
}

function computeEndOfGameScore(game: SavedGame): void {
  if (game.captureTarget > 0) {
    const winnerName = engine.winner === BLACK ? 'Black' : 'White';
    scoreSummary = `${winnerName} wins Capture Go!`;
    territoryOverlay = null;
    deadOverlay = null;
    return;
  }

  if (deadOverlay) {
    updateScoreFromDead(game);
    return;
  }

  // Show immediate provisional area score while the Worker estimates dead stones
  const sc = engine.areaScore();
  territoryOverlay = sc.territory;
  scoreSummary = `Estimating dead stones… (provisional: Black ${sc.black}, White ${sc.white})`;

  const reqSeq = ++aiRequestSeq;
  const input = {
    size: game.size,
    komiX2: game.komiX2,
    captureTarget: game.captureTarget,
    handicap: game.handicap,
    moves: [...game.moves],
  };

  void engineWorker
    .estimateOwnership(input, 48)
    .then(({ ownership }) => {
      if (reqSeq !== aiRequestSeq || currentGame !== game || engine.winner === 0) return;
      const grid = engine.getGrid();
      const dead = new Uint8Array(grid.length);
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === BLACK && ownership[i] <= -60) dead[i] = 1;
        else if (grid[i] === WHITE && ownership[i] >= 60) dead[i] = 1;
      }
      deadOverlay = dead;
      updateScoreFromDead(game);
      playNote = scoreSummary;
      render();
    })
    .catch(() => {
      if (reqSeq !== aiRequestSeq || currentGame !== game) return;
      deadOverlay = new Uint8Array(engine.size * engine.size);
      updateScoreFromDead(game);
      playNote = scoreSummary;
      render();
    });
}

function replaySavedGame(game: SavedGame): void {
  engine.newGame(game.size, game.komiX2, game.captureTarget);
  if (game.handicap >= 2) {
    engine.setupHandicap(game.handicap);
  }
  moveNumbersCache = new Map<number, number>();
  let prevGrid = state.showMoveNumbers ? engine.getGrid() : null;
  for (let i = 0; i < game.moves.length; i++) {
    const mv = game.moves[i];
    const ok = engine.play(mv) === PLAY_OK;
    if (ok && prevGrid) {
      const nextGrid = engine.getGrid();
      for (let p = 0; p < nextGrid.length; p++) {
        if (prevGrid[p] !== EMPTY && nextGrid[p] === EMPTY) {
          moveNumbersCache.delete(p);
        }
      }
      if (mv >= 0 && nextGrid[mv] !== EMPTY) {
        moveNumbersCache.set(mv, i + 1);
      }
      prevGrid = nextGrid;
    }
  }
  territoryOverlay = null;
  deadOverlay = null;
  scoreSummary = '';
  if (engine.winner !== 0) {
    computeEndOfGameScore(game);
  }
}

function startNewGame(
  mode: 'computer' | 'shared',
  size: number,
  komiX2: number,
  captureTarget: number,
  level: number,
  handicap = 0
): void {
  aiRequestSeq++;
  aiThinking = false;
  lastCaptured = [];
  const actualKomi = handicap >= 2 ? 1 : komiX2;
  currentGame = {
    mode,
    size,
    komiX2: actualKomi,
    captureTarget,
    level,
    handicap,
    assisted: state.eli5Mode,
    playerColor: BLACK,
    moves: [],
    updatedAt: Date.now(),
  };
  ghostPoint = -1;
  coachNotes = '';
  replaySavedGame(currentGame);
  playNote =
    handicap >= 2
      ? `${handicap}-stone handicap game. Computer (White) to play.`
      : mode === 'computer'
      ? 'Your turn (Black).'
      : 'Black to play.';
  state.savedGame = currentGame;
  saveState(state);
  render();

  if (mode === 'computer' && engine.turn === WHITE) {
    triggerComputerMove();
  }
}

function archiveCurrentIfFinished(game: SavedGame): ArchivedGame | null {
  if (engine.winner === 0) return null;
  const sc = game.captureTarget === 0 && deadOverlay ? engine.scoreWithDead(deadOverlay) : engine.areaScore();
  const archived: ArchivedGame = {
    id: `${game.mode}-${game.updatedAt}-${game.moves.length}`,
    mode: game.mode,
    size: game.size,
    komiX2: game.komiX2,
    captureTarget: game.captureTarget,
    level: game.level,
    handicap: game.handicap,
    playerColor: game.playerColor,
    moves: [...game.moves],
    winner: engine.winner,
    blackScore: sc.black,
    whiteScore: sc.white,
    finishedAt: Date.now(),
    blackName: game.mode === 'computer' ? 'You' : 'Black',
    whiteName: game.mode === 'computer' ? `Computer (Lv ${game.level})` : 'White',
  };
  archiveFinishedGame(state, archived);
  saveState(state);
  return archived;
}

function recordRankedOutcome(playerWon: boolean): string {
  if (!currentGame || currentGame.assisted || currentGame.captureTarget > 0) {
    return '';
  }
  if (playerWon) {
    state.winStreak += 1;
    state.lossStreak = 0;
    if (state.winStreak >= 2 && state.gtgLevel < 10) {
      state.gtgLevel += 1;
      state.winStreak = 0;
      saveState(state);
      return ` Two wins in a row! Level up to GTG Level ${state.gtgLevel}.`;
    }
  } else {
    state.lossStreak += 1;
    state.winStreak = 0;
    if (state.lossStreak >= 3 && state.gtgLevel > 1) {
      state.gtgLevel -= 1;
      state.lossStreak = 0;
      saveState(state);
      return ` Suggested adjustment: GTG Level ${state.gtgLevel}.`;
    }
  }
  saveState(state);
  return '';
}

function triggerComputerMove(): void {
  if (!currentGame || engine.winner !== 0 || engine.turn !== WHITE) return;
  const game = currentGame;
  const reqSeq = ++aiRequestSeq;
  aiThinking = true;
  render();

  const input = {
    size: game.size,
    komiX2: game.komiX2,
    captureTarget: game.captureTarget,
    handicap: game.handicap,
    moves: [...game.moves],
  };

  const startedAt = Date.now();
  const movePromise =
    game.captureTarget > 0
      ? engineWorker.chooseMove(input, game.level)
      : engineWorker.chooseMoveGTG(input, game.level);

  void movePromise.then((aiMove) => {
    const wait = Math.max(0, 160 - (Date.now() - startedAt));
    window.setTimeout(() => {
      if (reqSeq !== aiRequestSeq || currentGame !== game || engine.winner !== 0 || engine.turn !== WHITE) {
        return;
      }
      aiThinking = false;
      const beforeGrid = engine.getGrid();
      const aiPrevCaps = engine.captures(WHITE);
      engine.play(aiMove);
      const afterGrid = engine.getGrid();
      lastCaptured = diffCaptured(beforeGrid, afterGrid);
      const capturedCount = engine.captures(WHITE) - aiPrevCaps;

      game.moves.push(aiMove);
      game.updatedAt = Date.now();
      replaySavedGame(game);
      state.savedGame = game;
      saveState(state);

      if (aiMove === PASS_POINT) {
        playPassChime(state.soundOn);
      } else if (capturedCount > 0) {
        playCaptureClick(state.soundOn, capturedCount);
      } else {
        playStoneClick(state.soundOn);
      }

      if (engine.winner !== 0) {
        archiveCurrentIfFinished(game);
        const rankMsg = recordRankedOutcome(engine.winner === BLACK);
        playNote = scoreSummary + rankMsg;
        playPassChime(state.soundOn);
      } else {
        playNote =
          aiMove === PASS_POINT
            ? 'Computer passed. Your turn!'
            : `Computer played ${coordLabel(game.size, aiMove)}. Your turn!`;
      }
      render();
    }, wait);
  });
}

function handleBoardSelectInGame(idx: number): void {
  if (!currentGame || aiThinking) return;

  // Allow toggling dead stones after double-pass in real games
  if (engine.winner !== 0) {
    if (currentGame.captureTarget === 0 && deadOverlay) {
      const grid = engine.getGrid();
      if (idx >= 0 && idx < grid.length && grid[idx] !== EMPTY) {
        deadOverlay[idx] = deadOverlay[idx] ? 0 : 1;
        updateScoreFromDead(currentGame);
        playNote = scoreSummary;
        render();
      }
    }
    return;
  }

  if (currentGame.mode === 'computer' && engine.turn !== currentGame.playerColor) return;

  // Two-tap ghost stone on 13x13 and 19x19
  if (currentGame.size >= 13 && idx !== PASS_POINT && ghostPoint !== idx) {
    if (engine.isLegal(idx) === PLAY_OK) {
      ghostPoint = idx;
      playNote = `Tap ${coordLabel(currentGame.size, idx)} again to place stone.`;
      render();
      return;
    }
  }
  ghostPoint = -1;

  if (state.eli5Mode) {
    currentGame.assisted = true;
  }

  const activeColor = engine.turn;
  const beforeGrid = engine.getGrid();
  const prevCaps = engine.captures(activeColor);
  const warnings = idx === PASS_POINT ? 0 : engine.detectWarnings(idx);
  const res = engine.play(idx);
  if (res !== PLAY_OK) {
    playIllegalTap(state.soundOn);
    playNote = statusMessage(res);
    render();
    return;
  }

  const afterGrid = engine.getGrid();
  lastCaptured = diffCaptured(beforeGrid, afterGrid);
  const capturedCount = engine.captures(activeColor) - prevCaps;
  if (idx === PASS_POINT) {
    playPassChime(state.soundOn);
  } else if (capturedCount > 0) {
    playCaptureClick(state.soundOn, capturedCount);
  } else {
    playStoneClick(state.soundOn);
  }

  currentGame.moves.push(idx);
  currentGame.updatedAt = Date.now();
  replaySavedGame(currentGame);
  state.savedGame = currentGame;
  saveState(state);

  const warnText = formatWarnings(warnings, state.eli5Mode);
  if (engine.winner !== 0) {
    archiveCurrentIfFinished(currentGame);
    if (currentGame.mode === 'computer' && engine.winner === BLACK && currentGame.captureTarget === 1) {
      state.captureWinsStage1 += 1;
      saveState(state);
    }
    const rankMsg = currentGame.mode === 'computer' ? recordRankedOutcome(engine.winner === BLACK) : '';
    playNote = scoreSummary + rankMsg;
    playPassChime(state.soundOn);
    render();
    return;
  }

  if (currentGame.mode === 'computer' && engine.turn === WHITE) {
    playNote = warnText || 'Computer is thinking…';
    triggerComputerMove();
    return;
  }

  const nextPlayer = engine.turn === BLACK ? 'Black' : 'White';
  playNote = warnText ? `${warnText} — ${nextPlayer} to play.` : `${nextPlayer} to play.`;
  render();
}

function undoLastMove(): void {
  if (!currentGame || currentGame.moves.length === 0) return;
  aiRequestSeq++;
  aiThinking = false;
  lastCaptured = [];
  currentGame.assisted = true;
  if (currentGame.mode === 'computer') {
    currentGame.moves.pop();
    if (currentGame.moves.length > 0 && engine.turn === WHITE) {
      currentGame.moves.pop();
    }
  } else {
    currentGame.moves.pop();
  }
  ghostPoint = -1;
  replaySavedGame(currentGame);
  state.savedGame = currentGame;
  saveState(state);
  playNote = 'Move undone (unranked).';
  render();
}

// --- Learn mode ---

function clearDemoTimer(): void {
  if (demoTimer !== null) {
    window.clearTimeout(demoTimer);
    demoTimer = null;
  }
}

function startLesson(lesson: Lesson): void {
  clearDemoTimer();
  currentLesson = lesson;
  learnPhase = 'demo';
  problemIndex = 0;
  lessonFeedback = lesson.demo.caption;
  setupLessonDemo(lesson);
  speakText(`${lesson.title}. ${lesson.summary}`, state.speechOn);
  render();
}

function setupLessonDemo(lesson: Lesson): void {
  clearDemoTimer();
  engine.newGame(lesson.demo.size, 0, 0);
  for (const [idx, color] of lesson.demo.stones) {
    engine.setStone(idx, color);
  }
  engine.resetHistory();

  let step = 0;
  const playNext = () => {
    if (learnPhase !== 'demo' || currentLesson?.id !== lesson.id) return;
    if (step >= lesson.demo.moves.length) return;
    const mv = lesson.demo.moves[step];
    engine.setTurn(mv.color);
    engine.play(mv.idx);
    playStoneClick(state.soundOn);
    step++;
    render();
    if (step < lesson.demo.moves.length) {
      demoTimer = window.setTimeout(playNext, 850);
    }
  };
  if (lesson.demo.moves.length > 0) {
    demoTimer = window.setTimeout(playNext, 650);
  }
}

function resetPuzzleInteraction(prob: LessonProblem | null): void {
  puzzleReqSeq++;
  puzzleBusy = false;
  puzzleRemainingDepth = prob?.maxDepth ?? 3;
  puzzleRefutationMove = -1;
  puzzleWrongMove = -1;
  puzzleInRefutation = false;
  puzzleCaptured = [];
}

function playPuzzleStone(idx: number): number {
  const activeColor = engine.turn;
  const beforeGrid = engine.getGrid();
  const prevCaps = engine.captures(activeColor);
  const res = engine.play(idx);
  if (res === PLAY_OK) {
    const afterGrid = engine.getGrid();
    puzzleCaptured = diffCaptured(beforeGrid, afterGrid);
    const capturedCount = engine.captures(activeColor) - prevCaps;
    if (idx === PASS_POINT) {
      playPassChime(state.soundOn);
    } else if (capturedCount > 0) {
      playCaptureClick(state.soundOn, capturedCount);
    } else {
      playStoneClick(state.soundOn);
    }
  }
  return res;
}

function setupProblem(prob: LessonProblem): void {
  resetPuzzleInteraction(prob);
  engine.newGame(prob.size, 15, 0);
  for (const [idx, color] of prob.stones) {
    engine.setStone(idx, color);
  }
  engine.setTurn(prob.turn);
  engine.resetHistory();
  lessonFeedback = prob.prompt;
  speakText(prob.prompt, state.speechOn);
}

function finishLessonProblem(): void {
  if (!currentLesson) return;
  if (problemIndex + 1 < currentLesson.problems.length) {
    lessonFeedback = 'Great job! Next problem...';
    const seq = ++puzzleReqSeq;
    puzzleBusy = true;
    render();
    window.setTimeout(() => {
      if (seq !== puzzleReqSeq || learnPhase !== 'problem' || !currentLesson) return;
      problemIndex++;
      setupProblem(currentLesson.problems[problemIndex]);
      render();
    }, 850);
  } else {
    if (!state.completedLessons.includes(currentLesson.id)) {
      state.completedLessons.push(currentLesson.id);
      saveState(state);
    }
    lessonFeedback = `Lesson complete! You finished "${currentLesson.title}".`;
    speakText(lessonFeedback, state.speechOn);
    render();
  }
}

function handleProblemMove(idx: number): void {
  if (!currentLesson || learnPhase !== 'problem' || puzzleBusy || puzzleInRefutation) return;
  const prob = currentLesson.problems[problemIndex];
  if (!prob) return;

  if (idx !== PASS_POINT && engine.isLegal(idx) !== PLAY_OK) {
    playIllegalTap(state.soundOn);
    lessonFeedback = statusMessage(engine.isLegal(idx));
    render();
    return;
  }

  // Solver-backed multi-move check for capture_target / save_target
  if (prob.goal === 'capture_target' || prob.goal === 'save_target') {
    const goalCode = prob.goal === 'capture_target' ? GOAL_CAPTURE_TARGET : GOAL_SAVE_TARGET;
    const { status, replyMove } = engine.solveStep(idx, goalCode, prob.targetPoint, puzzleRemainingDepth, 2);

    if (status === SOLVE_SOLVED) {
      playPuzzleStone(idx);
      playPassChime(state.soundOn);
      finishLessonProblem();
      return;
    }

    if (status === SOLVE_CONTINUE && replyMove >= 0) {
      playPuzzleStone(idx);
      const seq = ++puzzleReqSeq;
      puzzleBusy = true;
      lessonFeedback = 'Good move! Opponent responds...';
      render();
      window.setTimeout(() => {
        if (seq !== puzzleReqSeq || learnPhase !== 'problem' || !currentLesson) return;
        playPuzzleStone(replyMove);
        puzzleRemainingDepth = Math.max(1, puzzleRemainingDepth - 2);
        puzzleBusy = false;
        lessonFeedback = `Opponent played ${coordLabel(prob.size, replyMove)}. Finish the sequence!`;
        render();
      }, 320);
      return;
    }

    // Wrong move: play opponent refutation if available
    if (replyMove >= 0 && engine.isLegal(idx) === PLAY_OK) {
      playPuzzleStone(idx);
      const seq = ++puzzleReqSeq;
      puzzleBusy = true;
      puzzleWrongMove = idx;
      lessonFeedback = 'Wait - watch how the opponent answers...';
      render();
      window.setTimeout(() => {
        if (seq !== puzzleReqSeq || learnPhase !== 'problem' || !currentLesson) return;
        if (engine.isLegal(replyMove) === PLAY_OK) {
          playPuzzleStone(replyMove);
          puzzleRefutationMove = replyMove;
        }
        puzzleInRefutation = true;
        puzzleBusy = false;
        lessonFeedback = `Not quite - opponent answered at ${coordLabel(prob.size, replyMove)}. ${prob.hint}`;
        speakText(lessonFeedback, state.speechOn);
        render();
      }, 320);
      return;
    }

    lessonFeedback = `Not quite — ${prob.hint}`;
    speakText(lessonFeedback, state.speechOn);
    render();
    return;
  }

  // Non-solver goals (play, reduce_to_one, pass)
  if (prob.acceptedMoves.includes(idx)) {
    playPuzzleStone(idx);
    playPassChime(state.soundOn);
    finishLessonProblem();
  } else {
    lessonFeedback = `Not quite — ${prob.hint}`;
    speakText(lessonFeedback, state.speechOn);
    render();
  }
}

// --- Problems tab (Daily + Spaced Repetition) ---

function getDailyProblem(): BankProblem {
  const today = new Date().toISOString().slice(0, 10);
  let hash = 0;
  for (let i = 0; i < today.length; i++) {
    hash = (hash * 31 + today.charCodeAt(i)) >>> 0;
  }
  const matched = problemsData.problems.filter((p) => Math.abs(p.level - state.gtgLevel) <= 2);
  const pool = matched.length > 0 ? matched : problemsData.problems;
  return pool[hash % pool.length];
}

function getDueProblemIds(now = Date.now()): string[] {
  return Object.entries(state.problemReviews)
    .filter(([, rev]) => rev.dueAt <= now)
    .map(([id]) => id);
}

function openBankProblem(prob: BankProblem): void {
  resetPuzzleInteraction(prob);
  activeBankProblem = prob;
  engine.newGame(prob.size, 15, 0);
  for (const [idx, color] of prob.stones) {
    engine.setStone(idx, color);
  }
  engine.setTurn(prob.turn);
  engine.resetHistory();
  bankFeedback = prob.prompt;
  speakText(prob.prompt, state.speechOn);
  render();
}

function getFilteredProblems(): BankProblem[] {
  const dueIds = getDueProblemIds();
  if (problemMotifFilter) {
    const def = MOTIFS.find((m) => m.id === problemMotifFilter);
    if (def) {
      const matched = problemsData.problems.filter((p) =>
        p.motif ? def.problemMotifs.includes(p.motif) : p.category === def.problemFilter
      );
      if (matched.length > 0) return matched;
    }
  }
  if (problemFilter === 'due') {
    return problemsData.problems.filter((p) => dueIds.includes(p.id));
  }
  if (problemFilter === 'multi') {
    return problemsData.problems.filter((p) => Boolean(p.multiMove));
  }
  if (problemFilter === 'all') {
    return problemsData.problems;
  }
  return problemsData.problems.filter((p) => p.category === problemFilter);
}

function scheduleBankReview(probId: string): number {
  const prev = state.problemReviews[probId]?.intervalDays ?? 0;
  const nextDays = prev === 0 ? 1 : prev === 1 ? 3 : 7;
  state.problemReviews[probId] = {
    intervalDays: nextDays,
    dueAt: Date.now() + nextDays * DAY_MS,
  };
  saveState(state);
  return nextDays;
}

function handleBankProblemMove(idx: number): void {
  if (!activeBankProblem || puzzleBusy || puzzleInRefutation) return;
  const prob = activeBankProblem;
  if (engine.isLegal(idx) !== PLAY_OK) {
    playIllegalTap(state.soundOn);
    bankFeedback = statusMessage(engine.isLegal(idx));
    render();
    return;
  }

  const goalCode = prob.goal === 'capture_target' ? GOAL_CAPTURE_TARGET : GOAL_SAVE_TARGET;
  const { status, replyMove } = engine.solveStep(idx, goalCode, prob.targetPoint, puzzleRemainingDepth, 2);

  if (status === SOLVE_SOLVED) {
    playPuzzleStone(idx);
    playPassChime(state.soundOn);
    if (!state.solvedProblems.includes(prob.id)) {
      state.solvedProblems.push(prob.id);
    }
    delete state.problemReviews[prob.id];
    saveState(state);
    bankFeedback = 'Solved! Pick another problem or tap Next.';
    speakText('Solved!', state.speechOn);
    render();
    return;
  }

  if (status === SOLVE_CONTINUE && replyMove >= 0) {
    playPuzzleStone(idx);
    const seq = ++puzzleReqSeq;
    puzzleBusy = true;
    bankFeedback = 'Good move! Opponent responds...';
    render();
    window.setTimeout(() => {
      if (seq !== puzzleReqSeq || activeBankProblem?.id !== prob.id) return;
      playPuzzleStone(replyMove);
      puzzleRemainingDepth = Math.max(1, puzzleRemainingDepth - 2);
      puzzleBusy = false;
      bankFeedback = `Opponent played ${coordLabel(prob.size, replyMove)}. Finish the sequence!`;
      render();
    }, 320);
    return;
  }

  const nextDays = scheduleBankReview(prob.id);
  if (replyMove >= 0) {
    playPuzzleStone(idx);
    const seq = ++puzzleReqSeq;
    puzzleBusy = true;
    puzzleWrongMove = idx;
    bankFeedback = 'Wait - watch how the opponent answers...';
    render();
    window.setTimeout(() => {
      if (seq !== puzzleReqSeq || activeBankProblem?.id !== prob.id) return;
      if (engine.isLegal(replyMove) === PLAY_OK) {
        playPuzzleStone(replyMove);
        puzzleRefutationMove = replyMove;
      }
      puzzleInRefutation = true;
      puzzleBusy = false;
      bankFeedback = `Not quite - opponent answered at ${coordLabel(prob.size, replyMove)} (review in ${nextDays}d). ${prob.hint}`;
      speakText(prob.hint, state.speechOn);
      render();
    }, 320);
    return;
  }

  bankFeedback = `Not quite (scheduled to review in ${nextDays} day${nextDays === 1 ? '' : 's'}) — ${prob.hint}`;
  speakText(prob.hint, state.speechOn);
  render();
}

// --- Rendering ---

function mountChrome(root: HTMLElement): void {
  const shell = el('div', 'shell');

  const header = el('header', 'topbar');
  const brand = el('div', 'brand');
  const mark = document.createElement('img');
  mark.src = './icons/logo-mark.svg';
  mark.alt = '';
  mark.className = 'brand-mark';
  const brandText = el('div', 'brand-text');
  brandText.append(el('span', 'brand-title', 'Good to Go'), el('span', 'brand-sub', 'go.prignano.ai'));
  brand.append(mark, brandText);

  const nav = el('nav', 'tabs');
  (['learn', 'problems', 'computer', 'shared', 'friend', 'review', 'qa'] as Tab[]).forEach((t) => {
    const label =
      t === 'learn'
        ? 'Learn'
        : t === 'problems'
        ? 'Problems'
        : t === 'computer'
        ? 'Play Computer'
        : t === 'shared'
        ? 'Two on One Device'
        : t === 'friend'
        ? 'Play a Friend'
        : t === 'review'
        ? 'Review'
        : 'Rules Q&A';
    const btn = el('button', 'tab', label);
    btn.addEventListener('click', () => {
      clearDemoTimer();
      stopSpeech();
      resetPuzzleInteraction(null);
      stopRoomTimers();
      aiRequestSeq++;
      aiThinking = false;
      lastCaptured = [];
      activeTab = t;
      if (t === 'learn' && currentLesson) {
        if (learnPhase === 'problem') {
          setupProblem(currentLesson.problems[problemIndex]);
        } else if (learnPhase === 'demo') {
          setupLessonDemo(currentLesson);
        }
      }
      if (t === 'problems') {
        openBankProblem(activeBankProblem ?? getDailyProblem());
        return;
      }
      if (t === 'computer') {
        if (currentGame && currentGame.mode === 'computer') {
          replaySavedGame(currentGame);
        } else if (state.savedGame && state.savedGame.mode === 'computer') {
          currentGame = state.savedGame;
          replaySavedGame(currentGame);
          playNote = 'Resumed your saved game.';
        } else {
          startNewGame('computer', 7, 15, 0, state.gtgLevel, 0);
          return;
        }
      }
      if (t === 'shared') {
        if (currentGame && currentGame.mode === 'shared') {
          replaySavedGame(currentGame);
        } else if (state.savedGame && state.savedGame.mode === 'shared') {
          currentGame = state.savedGame;
          replaySavedGame(currentGame);
          playNote = 'Resumed shared board.';
        } else {
          startNewGame('shared', 7, 15, 0, 1, 0);
          return;
        }
      }
      if (t === 'friend' && roomState) {
        engine.newGame(roomState.size, roomState.komiX2, 0);
        if (roomState.handicap >= 2) engine.setupHandicap(roomState.handicap);
        for (const mv of roomState.moves) engine.play(mv);
      }
      if (t === 'review') {
        if (!reviewGame && state.gameArchive.length > 0) {
          openReviewForGame(state.gameArchive[0], false);
          return;
        }
        if (reviewGame) {
          replayReviewBoard();
        }
      }
      render();
    });
    tabButtons.set(t, btn);
    nav.appendChild(btn);
  });

  const controls = el('div', 'toggles');

  const eli5Btn = el('button', 'pill');
  eli5Btn.title = 'Show liberty dots, atari rings, and simple warnings';
  eli5Btn.addEventListener('click', () => {
    state.eli5Mode = !state.eli5Mode;
    saveState(state);
    render();
  });

  const coordsBtn = el('button', 'pill');
  coordsBtn.title = 'Show board coordinates (A–T, 1–19)';
  coordsBtn.addEventListener('click', () => {
    state.showCoords = !state.showCoords;
    saveState(state);
    render();
  });

  const moveNumsBtn = el('button', 'pill');
  moveNumsBtn.title = 'Show move numbers on stones';
  moveNumsBtn.addEventListener('click', () => {
    state.showMoveNumbers = !state.showMoveNumbers;
    saveState(state);
    if (currentGame) replaySavedGame(currentGame);
    render();
  });

  const soundBtn = el('button', 'pill');
  soundBtn.addEventListener('click', () => {
    state.soundOn = !state.soundOn;
    saveState(state);
    render();
  });

  const speechBtn = el('button', 'pill');
  speechBtn.addEventListener('click', () => {
    state.speechOn = !state.speechOn;
    if (!state.speechOn) stopSpeech();
    saveState(state);
    render();
  });

  const hcBtn = el('button', 'pill');
  hcBtn.addEventListener('click', () => {
    state.highContrast = !state.highContrast;
    saveState(state);
    render();
  });

  pillButtons.eli5 = eli5Btn;
  pillButtons.coords = coordsBtn;
  pillButtons.moveNums = moveNumsBtn;
  pillButtons.sound = soundBtn;
  pillButtons.speech = speechBtn;
  pillButtons.hc = hcBtn;

  controls.append(eli5Btn, coordsBtn, moveNumsBtn, soundBtn, speechBtn, hcBtn);
  header.append(brand, nav, controls);
  shell.appendChild(header);

  mainEl = el('main', 'main');
  shell.appendChild(mainEl);

  const footer = el('footer', 'footer');
  const credit = el('span', 'muted');
  const studioLink = document.createElement('a');
  studioLink.href = 'https://quietarcades.com';
  studioLink.target = '_blank';
  studioLink.rel = 'noopener noreferrer';
  studioLink.className = 'link-btn';
  studioLink.textContent = 'Quiet Arcades';
  credit.append('A ', studioLink, ' game · Progress stays on this device. No analytics or accounts.');
  footer.appendChild(credit);
  const dataBtns = el('div', 'data-btns');

  const exportBtn = el('button', 'link-btn', 'Export');
  exportBtn.addEventListener('click', () => {
    const blob = new Blob([exportStateJson(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'goodtogo-backup.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  const importBtn = el('button', 'link-btn', 'Import');
  importBtn.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        state = importStateJson(await file.text());
        saveState(state);
        render();
      } catch {
        alert('Could not read that backup file.');
      }
    };
    input.click();
  });

  const delBtn = el('button', 'link-btn danger', 'Delete my data');
  delBtn.addEventListener('click', () => {
    if (confirm('Delete all saved lessons, problems, and games on this device?')) {
      aiRequestSeq++;
      aiThinking = false;
      lastCaptured = [];
      reviewReqSeq++;
      reviewHeatmapReqSeq++;
      reviewGame = null;
      reviewReport = null;
      reviewAnalyzing = false;
      reviewShowHeatmap = false;
      reviewHeatmapTerritory = null;
      reviewCoachNotes = '';
      reviewStatus = '';
      resetPuzzleInteraction(null);
      stopRoomTimers();
      roomSocket?.close();
      roomSocket = null;
      roomState = null;
      roomSeat = 0;
      roomToken = '';
      state = clearAllState();
      currentGame = null;
      currentLesson = null;
      activeBankProblem = null;
      learnPhase = 'list';
      render();
    }
  });

  const privBtn = el('button', 'link-btn', 'Privacy');
  privBtn.addEventListener('click', () => {
    showPrivacy = !showPrivacy;
    syncPrivacy();
  });

  dataBtns.append(privBtn, exportBtn, importBtn, delBtn);
  footer.appendChild(dataBtns);
  shell.appendChild(footer);

  privacySlot = el('div', 'privacy-slot');
  shell.appendChild(privacySlot);

  root.replaceChildren(shell);
  chromeMounted = true;
}

function syncChrome(): void {
  for (const [tab, btn] of tabButtons) {
    btn.classList.toggle('active', activeTab === tab);
  }
  const setPill = (btn: HTMLButtonElement | undefined, on: boolean, label: string) => {
    if (!btn) return;
    btn.classList.toggle('on', on);
    btn.textContent = label;
  };
  setPill(pillButtons.eli5, state.eli5Mode, state.eli5Mode ? 'ELI5 Helper: ON' : 'ELI5 Helper: OFF');
  setPill(pillButtons.coords, state.showCoords, state.showCoords ? 'Coords: ON' : 'Coords: OFF');
  setPill(pillButtons.moveNums, state.showMoveNumbers, state.showMoveNumbers ? 'Move #s: ON' : 'Move #s: OFF');
  setPill(pillButtons.sound, state.soundOn, state.soundOn ? 'Sound: ON' : 'Sound: OFF');
  setPill(pillButtons.speech, state.speechOn, state.speechOn ? 'Voice: ON' : 'Voice: OFF');
  setPill(pillButtons.hc, state.highContrast, state.highContrast ? 'Contrast+' : 'Contrast');
  syncPrivacy();
}

function syncPrivacy(): void {
  if (!privacySlot) return;
  if (!showPrivacy) {
    privacySlot.replaceChildren();
    return;
  }
  const privCard = el('div', 'card');
  privCard.append(
    el('h2', '', 'Privacy'),
    el('p', 'muted', 'All lessons, problem history, and games stay on your device. There are no ads, trackers, or analytics.'),
    el('p', 'muted', 'Outside requests: Cloudflare (static hosting and Access sign-in logs), Google (sign-in for allowlisted adults on the Coach), and Google Gemini API (short-term API retention when a signed-in adult taps AI Coach Review or Explain this move).')
  );
  privacySlot.replaceChildren(privCard);
}

function ensureBoardLayout(viewKey: string): { boardBox: HTMLElement; sidePanel: HTMLElement } {
  if (mountedViewKey === viewKey && activeBoardBox && activeSidePanel && mainEl?.contains(activeBoardBox)) {
    return { boardBox: activeBoardBox, sidePanel: activeSidePanel };
  }
  const layout = el('div', 'play-layout');
  const boardBox = el('div', 'board-box');
  const sidePanel = el('div', 'side-panel card');
  layout.append(boardBox, sidePanel);
  mainEl?.replaceChildren(layout);
  mountedViewKey = viewKey;
  activeBoardBox = boardBox;
  activeSidePanel = sidePanel;
  return { boardBox, sidePanel };
}

function buildPlayerHud(
  blackName: string,
  whiteName: string,
  blackCaps: number,
  whiteCaps: number,
  turn: number,
  gameOver: boolean,
  whiteThinking: boolean
): HTMLElement {
  const row = el('div', 'hud-row');

  const makeCard = (color: number, name: string, caps: number, active: boolean, thinking: boolean) => {
    const card = el('div', `hud-card${active && !gameOver ? ' active' : ''}`);
    const stone = el('span', `hud-stone ${color === BLACK ? 'is-black' : 'is-white'}`);
    const meta = el('div', 'hud-meta');
    const title = el('div', 'hud-name', name);
    const sub = el('div', 'hud-caps', `${caps} ${caps === 1 ? 'capture' : 'captures'}`);
    meta.append(title, sub);
    card.append(stone, meta);
    if (thinking) {
      const badge = el('span', 'thinking-badge');
      badge.append(el('span', 'thinking-dot'), 'Thinking…');
      card.appendChild(badge);
    } else if (active && !gameOver) {
      card.appendChild(el('span', 'turn-badge', 'To play'));
    }
    return card;
  };

  row.append(
    makeCard(BLACK, blackName, blackCaps, turn === BLACK, false),
    makeCard(WHITE, whiteName, whiteCaps, turn === WHITE, whiteThinking)
  );
  return row;
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  if (!chromeMounted) {
    mountChrome(root);
  }
  syncChrome();
  if (!mainEl) return;

  if (activeTab === 'learn') {
    if (learnPhase === 'list' || !currentLesson) {
      mountedViewKey = 'learn-list';
      activeBoardBox = null;
      activeSidePanel = null;
      mainEl.replaceChildren(renderLearnList());
    } else {
      updateLearnBoard();
    }
  } else if (activeTab === 'problems') {
    updateProblemsView();
  } else if (activeTab === 'computer') {
    updatePlayView('computer');
  } else if (activeTab === 'shared') {
    updatePlayView('shared');
  } else if (activeTab === 'friend') {
    if (!roomState) {
      mountedViewKey = 'friend-lobby';
      activeBoardBox = null;
      activeSidePanel = null;
      mainEl.replaceChildren(renderFriendLobby());
    } else {
      updateFriendBoard();
    }
  } else if (activeTab === 'review') {
    updateReviewView();
  } else {
    mountedViewKey = 'qa';
    activeBoardBox = null;
    activeSidePanel = null;
    mainEl.replaceChildren(renderQA());
  }
}

function renderLearnList(): HTMLElement {
  const wrap = el('div', 'learn-wrap');
  const intro = el('div', 'card');
    const nextLesson =
      lessonsData.lessons.find((l) => !state.completedLessons.includes(l.id)) ?? lessonsData.lessons[0];

    const historyP = el(
      'p',
      'intro-copy',
      'Go (Weiqi in China, Baduk in Korea, Igo in Japan) is the world’s oldest continuously played board game—born in ancient China more than 2,500 years ago. On a simple grid of crossing lines, two players take turns placing black and white stones to surround space and outlast each other.'
    );

    const basics = el('ul', 'basics-list');
    [
      'Play on the line crossings: Black goes first, White goes second, and stones never move once placed.',
      'Breathe through liberties: every stone needs open neighboring dots along the lines. Cover an enemy group’s last liberty to capture it.',
      'Start small, grow naturally: begin on a 5×5 board where the first capture wins, then step up to full territory games on 7×7, 9×9, 13×13, and 19×19.',
    ].forEach((line) => basics.appendChild(el('li', '', line)));

    const startRow = el('div', 'actions');
    const startBtn = el(
      'button',
      'btn primary',
      state.completedLessons.length === 0
        ? `Start Lesson 1: ${nextLesson.title} →`
        : `Continue: ${nextLesson.title} →`
    );
    startBtn.addEventListener('click', () => startLesson(nextLesson));
    startRow.appendChild(startBtn);

    intro.append(
      el('h1', '', 'Learn Go, step by step'),
      historyP,
      basics,
      startRow,
      el(
        'p',
        'muted',
        `Completed ${state.completedLessons.length} of ${lessonsData.lessons.length} lessons · GTG Level ${state.gtgLevel} · Stage 1 Capture Go wins: ${state.captureWinsStage1}/3`
      )
    );
    wrap.appendChild(intro);

    // Calm Skill / Motif Mastery overview (Sprint 3)
    const masteryCard = el('section', 'stage-card');
    masteryCard.append(
      el('h2', '', 'Skill & Motif Mastery'),
      el('p', 'muted', 'Quietly track which Go ideas feel familiar. No streaks or timers.')
    );
    const masteryGrid = el('div', 'mastery-grid');
    const items = computeMotifMastery(problemsData.problems, state.solvedProblems, state.completedLessons);
    for (const m of items) {
      const tile = el('div', `mastery-tile status-${m.status}`);
      const head = el('div', 'mastery-head');
      head.append(
        el('div', 'lesson-title', m.motif.label),
        el('span', `mastery-status status-${m.status}`, statusLabel(m.status))
      );
      const bar = el('div', 'mastery-bar');
      const fill = el('div', `mastery-bar-fill status-${m.status}`);
      fill.style.width = `${m.progressPct}%`;
      bar.appendChild(fill);
      const counts = el(
        'div',
        'muted',
        `Lessons ${m.lessonsDone}/${m.lessonsTotal} · Puzzles ${m.solvedCount}/${m.totalCount}`
      );
      const links = el('div', 'actions');
      if (m.nextLessonId) {
        const lObj = lessonsData.lessons.find((l) => l.id === m.nextLessonId);
        if (lObj) {
          const lBtn = el('button', 'link-btn', lObj.title);
          lBtn.addEventListener('click', () => startLesson(lObj));
          links.appendChild(lBtn);
        }
      }
      const pBtn = el('button', 'link-btn', 'Practice puzzles');
      pBtn.addEventListener('click', () => {
        problemFilter = m.motif.problemFilter;
        problemMotifFilter = m.motif.id;
        activeTab = 'problems';
        const pool = getFilteredProblems();
        const first = pool.find((p) => !state.solvedProblems.includes(p.id)) ?? pool[0] ?? getDailyProblem();
        openBankProblem(first);
      });
      links.appendChild(pBtn);
      tile.append(head, el('div', 'lesson-summary', m.motif.description), bar, counts, links);
      masteryGrid.appendChild(tile);
    }
    masteryCard.appendChild(masteryGrid);
    wrap.appendChild(masteryCard);

    for (const stage of lessonsData.stages) {
      const sec = el('section', 'stage-card');
      sec.append(el('h2', '', stage.title), el('p', 'muted', `${stage.subtitle} — ${stage.gate}`));
      const grid = el('div', 'lesson-grid');
      for (const lesson of lessonsData.lessons.filter((l) => l.stage === stage.id)) {
        const done = state.completedLessons.includes(lesson.id);
        const card = el('button', `lesson-tile ${done ? 'done' : ''}`);
        card.append(
          el('div', 'lesson-title', `${done ? '✓ ' : ''}${lesson.title}`),
          el('div', 'lesson-summary', lesson.summary)
        );
        card.addEventListener('click', () => startLesson(lesson));
        grid.appendChild(card);
      }
      sec.appendChild(grid);
    wrap.appendChild(sec);
  }
  return wrap;
}

function updateLearnBoard(): void {
  if (!currentLesson) return;
  const { boardBox, sidePanel } = ensureBoardLayout('learn-board');
  const prob = learnPhase === 'problem' ? currentLesson.problems[problemIndex] : null;
  const pulse =
    puzzleInRefutation && puzzleRefutationMove >= 0
      ? [puzzleRefutationMove]
      : prob && prob.targetPoint >= 0
      ? [prob.targetPoint]
      : [];
  const arrows: BoardArrow[] =
    puzzleInRefutation && puzzleRefutationMove >= 0 && puzzleWrongMove >= 0 && puzzleWrongMove !== puzzleRefutationMove
      ? [{ from: puzzleWrongMove, to: puzzleRefutationMove, kind: 'hint' }]
      : [];

  renderBoard(boardBox, {
    size: engine.size,
    grid: engine.getGrid(),
    liberties: engine.getLiberties(),
    lastMove: engine.lastMove,
    ghostPoint: -1,
    turn: engine.turn,
    pulsePoints: pulse,
    arrows,
    capturedPoints: puzzleCaptured,
    showHelpers: state.eli5Mode || currentLesson.stage === 1,
    highContrast: state.highContrast,
    showCoords: state.showCoords,
    disabled: learnPhase === 'demo' || puzzleBusy || puzzleInRefutation,
    onSelectPoint: handleProblemMove,
  });

  const nodes: Node[] = [];
  const backBtn = el('button', 'btn secondary', '← All lessons');
  backBtn.addEventListener('click', () => {
    clearDemoTimer();
    stopSpeech();
    resetPuzzleInteraction(null);
    learnPhase = 'list';
    render();
  });

  nodes.push(
    backBtn,
    el('h2', '', currentLesson.title),
    el('p', 'muted', currentLesson.summary),
    el('div', 'feedback-box', lessonFeedback)
  );

  const actions = el('div', 'actions');
  if (learnPhase === 'demo') {
    const replayBtn = el('button', 'btn secondary', 'Replay demo');
    replayBtn.addEventListener('click', () => setupLessonDemo(currentLesson!));

    const tryBtn = el('button', 'btn primary', 'Try it →');
    tryBtn.addEventListener('click', () => {
      clearDemoTimer();
      learnPhase = 'problem';
      problemIndex = 0;
      setupProblem(currentLesson!.problems[0]);
      render();
    });
    actions.append(replayBtn, tryBtn);
  } else if (prob) {
    const metaRow = el('div', 'muted', `Problem ${problemIndex + 1} of ${currentLesson.problems.length}`);
    if (prob.multiMove) {
      metaRow.append(' ', el('span', 'puzzle-badge', 'Multi-move'));
    }
    nodes.push(metaRow);

    if (puzzleInRefutation) {
      const retryBtn = el('button', 'btn primary', 'Retry');
      retryBtn.addEventListener('click', () => {
        setupProblem(prob);
        render();
      });
      actions.appendChild(retryBtn);
    } else if (prob.goal === 'pass') {
      const passBtn = el('button', 'btn primary', 'Pass');
      passBtn.addEventListener('click', () => handleProblemMove(PASS_POINT));
      actions.appendChild(passBtn);
    }

    const hintBtn = el('button', 'btn secondary', 'Hint');
    hintBtn.addEventListener('click', () => {
      lessonFeedback = prob.hint;
      speakText(prob.hint, state.speechOn);
      render();
    });

    const resetBtn = el('button', 'btn secondary', 'Reset board');
    resetBtn.addEventListener('click', () => {
      setupProblem(prob);
      render();
    });
    actions.append(hintBtn, resetBtn);
  }

  nodes.push(actions);
  sidePanel.replaceChildren(...nodes);
}

function updateProblemsView(): void {
  const { boardBox, sidePanel } = ensureBoardLayout('problems');
  const prob = activeBankProblem ?? getDailyProblem();
  const pulse =
    puzzleInRefutation && puzzleRefutationMove >= 0
      ? [puzzleRefutationMove]
      : prob.targetPoint >= 0
      ? [prob.targetPoint]
      : [];
  const arrows: BoardArrow[] =
    puzzleInRefutation && puzzleRefutationMove >= 0 && puzzleWrongMove >= 0 && puzzleWrongMove !== puzzleRefutationMove
      ? [{ from: puzzleWrongMove, to: puzzleRefutationMove, kind: 'hint' }]
      : [];

  renderBoard(boardBox, {
    size: engine.size,
    grid: engine.getGrid(),
    liberties: engine.getLiberties(),
    lastMove: engine.lastMove,
    ghostPoint: -1,
    turn: engine.turn,
    pulsePoints: pulse,
    arrows,
    capturedPoints: puzzleCaptured,
    showHelpers: state.eli5Mode,
    highContrast: state.highContrast,
    showCoords: state.showCoords,
    disabled: puzzleBusy || puzzleInRefutation,
    onSelectPoint: handleBankProblemMove,
  });

  const nodes: Node[] = [];
  const dueIds = getDueProblemIds();
  const daily = getDailyProblem();

  const heading = el('h2', '', `Problem ${prob.id.toUpperCase()} (${prob.category.replace('_', ' ')}, Level ${prob.level})`);
  if (prob.multiMove) {
    heading.append(' ', el('span', 'puzzle-badge', 'Multi-move'));
  }

  nodes.push(
    heading,
    el('div', 'muted', `Solved ${state.solvedProblems.length}/${problemsData.problems.length} · Due for review: ${dueIds.length}`),
    el('div', 'feedback-box', bankFeedback || prob.prompt)
  );

  const actions = el('div', 'actions');
  if (puzzleInRefutation) {
    const retryBtn = el('button', 'btn primary', 'Retry');
    retryBtn.addEventListener('click', () => openBankProblem(prob));
    actions.appendChild(retryBtn);
  }

  const dailyBtn = el('button', 'btn secondary small', `Daily (${daily.id})`);
  dailyBtn.addEventListener('click', () => openBankProblem(daily));

  const nextBtn = el('button', puzzleInRefutation ? 'btn secondary' : 'btn primary', 'Next problem →');
  nextBtn.addEventListener('click', () => {
    const pool = getFilteredProblems();
    const list = pool.length > 0 ? pool : problemsData.problems;
    const curIdx = list.findIndex((p) => p.id === prob.id);
    openBankProblem(list[(curIdx + 1) % list.length]);
  });

  const hintBtn = el('button', 'btn secondary', 'Hint');
  hintBtn.addEventListener('click', () => {
    bankFeedback = prob.hint;
    speakText(prob.hint, state.speechOn);
    render();
  });

  const resetBtn = el('button', 'btn secondary', 'Reset');
  resetBtn.addEventListener('click', () => openBankProblem(prob));

  const explainBtn = el('button', 'btn secondary', 'Explain this move');
  explainBtn.addEventListener('click', async () => {
    bankFeedback = 'Asking coach…';
    render();
    try {
      const res = await fetch('./api/coach/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          problemId: prob.id,
          size: prob.size,
          komiX2: 15,
          handicap: 0,
          moves: [],
          moveIndex: 0,
          voice: state.eli5Mode ? 'beginner' : coachVoice,
          eli5: state.eli5Mode,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; label?: string; reply?: { summary: string; idea: string } };
      if (data.ok && data.reply) {
        bankFeedback = `${data.label ?? 'Written by AI'}: ${data.reply.summary} ${data.reply.idea}`;
      } else {
        bankFeedback = `Free note: ${prob.hint}`;
      }
    } catch {
      bankFeedback = `Free note: ${prob.hint}`;
    }
    render();
  });

  actions.append(dailyBtn, hintBtn, resetBtn, explainBtn, nextBtn);
  nodes.push(actions);

  if (problemMotifFilter) {
    const mDef = MOTIFS.find((m) => m.id === problemMotifFilter);
    if (mDef) {
      const chip = el('button', 'pill on', `Motif: ${mDef.label} ×`);
      chip.addEventListener('click', () => {
        problemMotifFilter = null;
        render();
      });
      nodes.push(chip);
    }
  }

  const filters = el('div', 'presets');
  const filterItems: [ProblemFilter, string][] = [
    ['all', 'All'],
    ['capture', 'Capture'],
    ['escape', 'Escape'],
    ['tactics', 'Tactics'],
    ['life_death', 'Life & Death'],
    ['multi', 'Multi-move'],
    ['due', `Due (${dueIds.length})`],
  ];
  for (const [f, label] of filterItems) {
    const b = el('button', `btn secondary small ${problemFilter === f && !problemMotifFilter ? 'primary' : ''}`, label);
    b.addEventListener('click', () => {
      problemFilter = f;
      problemMotifFilter = null;
      const pool = getFilteredProblems();
      if (pool.length > 0 && !pool.some((p) => p.id === prob.id)) {
        openBankProblem(pool[0]);
        return;
      }
      render();
    });
    filters.appendChild(b);
  }
  nodes.push(filters);

  sidePanel.replaceChildren(...nodes);
}

function updatePlayView(mode: 'computer' | 'shared'): void {
  const { boardBox, sidePanel } = ensureBoardLayout(`play-${mode}`);

  if (currentGame) {
    renderBoard(boardBox, {
      size: engine.size,
      grid: engine.getGrid(),
      liberties: engine.getLiberties(),
      territory: territoryOverlay,
      deadPoints: deadOverlay,
      lastMove: engine.lastMove,
      ghostPoint,
      turn: engine.turn,
      showHelpers: state.eli5Mode,
      highContrast: state.highContrast,
      showCoords: state.showCoords,
      showMoveNumbers: state.showMoveNumbers,
      moveNumbers: state.showMoveNumbers ? moveNumbersCache : null,
      capturedPoints: lastCaptured,
      disabled: aiThinking,
      onSelectPoint: handleBoardSelectInGame,
    });
  }

  const nodes: Node[] = [];
  nodes.push(el('h2', '', mode === 'computer' ? `Play Computer · Lv ${state.gtgLevel}` : 'Two on one device'));

  if (currentGame) {
    const blackName = mode === 'computer' ? 'You (Black)' : 'Black';
    const whiteName = mode === 'computer' ? `Computer (Lv ${currentGame.level})` : 'White';
    nodes.push(
      buildPlayerHud(
        blackName,
        whiteName,
        engine.captures(BLACK),
        engine.captures(WHITE),
        engine.turn,
        engine.winner !== 0,
        aiThinking
      )
    );
  }

  const presets = el('div', 'presets');
  if (mode === 'computer') {
    const configs: [string, number, number, number, number, number][] = [
      ['5x5 Capture (1)', 5, 0, 1, 0, 0],
      ['7x7 Capture (5)', 7, 0, 5, 1, 0],
      [`7x7 Level ${state.gtgLevel}`, 7, 15, 0, state.gtgLevel, 0],
      [`9x9 Level ${state.gtgLevel}`, 9, 15, 0, state.gtgLevel, 0],
      ['9x9 +2 Handicap', 9, 1, 0, state.gtgLevel, 2],
      ['13x13 Real Go', 13, 15, 0, state.gtgLevel, 0],
    ];
    for (const [label, sz, komi, cap, lvl, hc] of configs) {
      const b = el('button', 'btn secondary small', label);
      b.addEventListener('click', () => startNewGame('computer', sz, komi, cap, lvl, hc));
      presets.appendChild(b);
    }
  } else {
    for (const sz of [7, 9, 13, 19]) {
      const b = el('button', 'btn secondary small', `${sz}x${sz}`);
      b.addEventListener('click', () => startNewGame('shared', sz, 15, 0, 1, 0));
      presets.appendChild(b);
    }
  }
  nodes.push(presets);

  if (currentGame) {
    const capTarget =
      currentGame.captureTarget > 0
        ? ` (first to ${currentGame.captureTarget})`
        : currentGame.handicap >= 2
        ? ` (${currentGame.handicap}-stone handicap, 0.5 komi)`
        : ' (Area scoring, 7.5 komi)';
    nodes.push(
      el('div', 'muted', `${currentGame.size}x${currentGame.size}${capTarget}${currentGame.assisted ? ' · Unranked' : ''}`),
      el('div', 'feedback-box', playNote || scoreSummary || 'Make a move.')
    );

    const actions = el('div', 'actions');
    const undoBtn = el('button', 'btn secondary', 'Undo');
    undoBtn.disabled = currentGame.moves.length === 0 || engine.winner !== 0;
    undoBtn.addEventListener('click', undoLastMove);

    const passBtn = el('button', 'btn secondary', 'Pass');
    passBtn.disabled = engine.winner !== 0 || currentGame.captureTarget > 0 || aiThinking;
    passBtn.addEventListener('click', () => handleBoardSelectInGame(PASS_POINT));

    const newBtn = el('button', 'btn primary', 'New game');
    newBtn.addEventListener('click', () =>
      startNewGame(
        mode,
        currentGame!.size,
        currentGame!.komiX2,
        currentGame!.captureTarget,
        mode === 'computer' ? state.gtgLevel : currentGame!.level,
        currentGame!.handicap
      )
    );

    actions.append(undoBtn, passBtn, newBtn);
    nodes.push(actions);

    if (engine.winner !== 0 && currentGame.captureTarget === 0) {
      const coachRow = el('div', 'actions');
      const openRevBtn = el('button', 'btn primary', 'Review Game');
      openRevBtn.addEventListener('click', () => {
        const archived = archiveCurrentIfFinished(currentGame!) ?? {
          id: `${currentGame!.mode}-${currentGame!.updatedAt}-${currentGame!.moves.length}`,
          mode: currentGame!.mode,
          size: currentGame!.size,
          komiX2: currentGame!.komiX2,
          captureTarget: currentGame!.captureTarget,
          level: currentGame!.level,
          handicap: currentGame!.handicap,
          playerColor: currentGame!.playerColor,
          moves: [...currentGame!.moves],
          winner: engine.winner,
          blackScore: engine.areaScore().black,
          whiteScore: engine.areaScore().white,
          finishedAt: Date.now(),
        };
        openReviewForGame(archived, true);
      });

      const voiceBtn = el('button', 'btn secondary small', `Coach: ${coachVoice}`);
      voiceBtn.addEventListener('click', () => {
        coachVoice = coachVoice === 'beginner' ? 'club' : 'beginner';
        render();
      });

      const reviewBtn = el('button', 'btn secondary', 'AI Coach Review');
      reviewBtn.addEventListener('click', async () => {
        coachNotes = 'Analyzing key moments…';
        render();

        const freeNotes: string[] = [];
        engine.newGame(currentGame!.size, currentGame!.komiX2, 0);
        if (currentGame!.handicap >= 2) engine.setupHandicap(currentGame!.handicap);
        for (let i = 0; i < currentGame!.moves.length; i++) {
          const mv = currentGame!.moves[i];
          if (mv >= 0) {
            const concepts = tagsToConcepts(engine.detectCoachTags(mv));
            if (concepts.length > 0) {
              freeNotes.push(`Move ${i + 1}: ${concepts[0].note}`);
            }
          }
          engine.play(mv);
        }
        const freeFallback =
          freeNotes.slice(-3).join(' ') || 'Good game! Review your corner openings and group liberties.';

        try {
          const res = await fetch('./api/coach/review', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              size: currentGame!.size,
              komiX2: currentGame!.komiX2,
              handicap: currentGame!.handicap,
              moves: currentGame!.moves,
              stage: 3,
              voice: state.eli5Mode ? 'beginner' : coachVoice,
              eli5: state.eli5Mode,
            }),
          });
          const data = (await res.json()) as { ok?: boolean; label?: string; reply?: { summary: string; idea: string } };
          if (data.ok && data.reply) {
            coachNotes = `${data.label ?? 'Written by AI'}: ${data.reply.summary} ${data.reply.idea}`;
          } else {
            coachNotes = `Free notes: ${freeFallback}`;
          }
        } catch {
          coachNotes = `Free notes: ${freeFallback}`;
        }
        replaySavedGame(currentGame!);
        render();
      });

      coachRow.append(openRevBtn, voiceBtn, reviewBtn);
      nodes.push(coachRow);
      if (coachNotes) {
        nodes.push(el('div', 'feedback-box', coachNotes));
      }
    }
  }

  sidePanel.replaceChildren(...nodes);
}

function stopRoomTimers(): void {
  if (roomClockTimer !== null) {
    window.clearInterval(roomClockTimer);
    roomClockTimer = null;
  }
  if (roomReconnectTimer !== null) {
    window.clearTimeout(roomReconnectTimer);
    roomReconnectTimer = null;
  }
}

function updateLiveClockDom(): void {
  if (!roomState || !roomClockBlackEl || !roomClockWhiteEl) return;
  const live = computeLiveClocks(roomState, roomClockAnchorMs, Date.now());
  roomClockBlackEl.textContent = `Black ${formatClockMs(live.blackMs)}`;
  roomClockWhiteEl.textContent = `White ${formatClockMs(live.whiteMs)}`;
  roomClockBlackEl.classList.toggle('active', roomState.phase === 'playing' && roomState.turn === BLACK);
  roomClockWhiteEl.classList.toggle('active', roomState.phase === 'playing' && roomState.turn === WHITE);
  roomClockBlackEl.classList.toggle('clock-low', roomState.clocksOn && live.lowBlack);
  roomClockWhiteEl.classList.toggle('clock-low', roomState.clocksOn && live.lowWhite);
}

function syncRoomClockTicker(): void {
  if (activeTab === 'friend' && roomState?.phase === 'playing' && roomState.clocksOn) {
    updateLiveClockDom();
    if (roomClockTimer === null) {
      roomClockTimer = window.setInterval(updateLiveClockDom, 250);
    }
  } else if (roomClockTimer !== null) {
    window.clearInterval(roomClockTimer);
    roomClockTimer = null;
  }
}

function formatRoomFinishMessage(snap: RemoteRoomState): string {
  const winName = snap.winner === BLACK ? 'Black' : snap.winner === WHITE ? 'White' : 'Draw';
  if (snap.finishReason === 'resign') {
    return `Game over — ${winName} wins by resignation.`;
  }
  if (snap.finishReason === 'timeout') {
    return `Game over — ${winName} wins on time.`;
  }
  if (snap.finishReason === 'disconnect') {
    return `Game over — ${winName} wins (friend disconnected).`;
  }
  if (snap.score) {
    return `Game over — Black ${snap.score.black}, White ${snap.score.white} (${winName} wins)`;
  }
  return `Game over — ${winName} wins`;
}

function connectRoomSocket(code: string, token: string, isReconnect = false): void {
  stopRoomTimers();
  if (roomSocket) {
    roomSocket.onclose = null;
    roomSocket.close();
    roomSocket = null;
  }
  if (!isReconnect) {
    roomReconnectAttempts = 0;
  }
  roomPrevMoveCount = -1;
  roomLastCaptured = [];
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/api/rooms/${code}/ws?token=${encodeURIComponent(token)}`);
  roomSocket = ws;
  ws.onopen = () => {
    roomReconnectAttempts = 0;
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as { type: string; seat?: 1 | 2; state?: RemoteRoomState; reason?: string };
      if (msg.type === 'state' && msg.state) {
        if (msg.seat) roomSeat = msg.seat;
        const prevCount = roomPrevMoveCount;
        const prevPhase = roomState?.phase;
        roomState = msg.state;
        const serverNow = msg.state.serverNowMs ?? Date.now();
        const turnStart = msg.state.turnStartedAt ?? serverNow;
        roomClockAnchorMs = Date.now() - Math.max(0, serverNow - turnStart);

        if (roomSeat === 1 || roomSeat === 2) {
          setActiveRoom(state, { code: msg.state.code, seat: roomSeat, token, updatedAt: Date.now() });
          saveState(state);
        }

        engine.newGame(roomState.size, roomState.komiX2, 0);
        if (roomState.handicap >= 2) engine.setupHandicap(roomState.handicap);
        roomMoveNumbers = new Map<number, number>();
        let beforeLastGrid: Uint8Array | null = null;
        let lastPlayedCaps = 0;
        for (let i = 0; i < roomState.moves.length; i++) {
          const mv = roomState.moves[i];
          const isLast = i === roomState.moves.length - 1;
          const prevGrid = engine.getGrid();
          const activeColor = engine.turn;
          const prevCaps = engine.captures(activeColor);
          if (isLast) beforeLastGrid = prevGrid;
          const ok = engine.play(mv) === PLAY_OK;
          if (ok) {
            const nextGrid = engine.getGrid();
            for (let p = 0; p < nextGrid.length; p++) {
              if (prevGrid[p] !== EMPTY && nextGrid[p] === EMPTY) {
                roomMoveNumbers.delete(p);
              }
            }
            if (mv >= 0 && nextGrid[mv] !== EMPTY) {
              roomMoveNumbers.set(mv, i + 1);
            }
            if (isLast) {
              lastPlayedCaps = engine.captures(activeColor) - prevCaps;
            }
          }
        }

        if (prevCount >= 0 && roomState.moves.length > prevCount) {
          const lastMv = roomState.moves[roomState.moves.length - 1];
          if (beforeLastGrid) {
            roomLastCaptured = diffCaptured(beforeLastGrid, engine.getGrid());
          }
          if (lastMv === PASS_POINT) {
            playPassChime(state.soundOn);
          } else if (lastPlayedCaps > 0) {
            playCaptureClick(state.soundOn, lastPlayedCaps);
          } else {
            playStoneClick(state.soundOn);
          }
        }
        roomPrevMoveCount = roomState.moves.length;

        if (roomState.phase === 'expired') {
          clearActiveRoom(state);
          saveState(state);
          stopRoomTimers();
          roomStatus = 'This room has expired.';
        } else if (roomState.phase === 'finished') {
          stopRoomTimers();
          if (prevPhase && prevPhase !== 'finished') {
            playPassChime(state.soundOn);
          }
          if (roomState.moves.length > 0 && roomArchivedCode !== roomState.code) {
            archiveFinishedGame(state, roomToArchivedGame(roomState, roomSeat));
            saveState(state);
            roomArchivedCode = roomState.code;
          }
          roomStatus = formatRoomFinishMessage(roomState);
        } else if (roomState.phase === 'waiting') {
          roomStatus = `Waiting for friend… Share code ${roomState.code}`;
        } else if (roomState.phase === 'marking') {
          roomStatus = 'Double pass! Tap dead stones to mark, then both press Accept.';
        } else {
          const oppIdx = roomSeat === 1 ? 1 : 0;
          const oppDisc = Boolean(roomState.disconnectedSeats?.[oppIdx]);
          roomStatus = oppDisc
            ? 'Friend disconnected — waiting for reconnect (claimable after 3m).'
            : roomState.turn === roomSeat
            ? 'Your turn.'
            : "Friend's turn.";
        }
        syncRoomClockTicker();
        render();
      } else if (msg.type === 'error' && msg.reason) {
        roomStatus = msg.reason;
        render();
      }
    } catch {
      // Ignore malformed message
    }
  };
  ws.onclose = () => {
    if (roomSocket === ws) roomSocket = null;
    if (roomState && roomState.phase !== 'finished' && roomState.phase !== 'expired' && roomToken) {
      if (roomReconnectAttempts < 3) {
        const delayMs = [1000, 2000, 4000][roomReconnectAttempts];
        roomReconnectAttempts += 1;
        roomStatus = `Disconnected — reconnecting (attempt ${roomReconnectAttempts}/3)...`;
        render();
        const targetCode = roomState.code;
        const targetToken = roomToken;
        roomReconnectTimer = window.setTimeout(() => {
          roomReconnectTimer = null;
          if (roomToken === targetToken && roomState?.code === targetCode) {
            connectRoomSocket(targetCode, targetToken, true);
          }
        }, delayMs);
      } else {
        roomStatus = 'Disconnected — tap Reconnect to rejoin.';
        render();
      }
    }
  };
}

function renderFriendLobby(): HTMLElement {
  const layout = el('div', 'play-layout');

  const createCard = el('div', 'card side-panel');
  const savedRoom = state.activeRoom && Date.now() - state.activeRoom.updatedAt < 24 * 60 * 60 * 1000 ? state.activeRoom : null;
  if (savedRoom) {
    const resume = el('div', 'resume-room-card');
    const colorLabel = savedRoom.seat === 1 ? 'Black' : 'White';
    resume.append(
      el('div', 'lesson-title', `Resume Room ${savedRoom.code} (${colorLabel})`),
      el('div', 'muted', 'You have an active game saved on this device.')
    );
    const rActions = el('div', 'actions');
    const recBtn = el('button', 'btn primary small', 'Reconnect');
    recBtn.addEventListener('click', () => {
      roomSeat = savedRoom.seat;
      roomToken = savedRoom.token;
      roomJoinCode = savedRoom.code;
      roomStatus = 'Reconnecting...';
      connectRoomSocket(savedRoom.code, savedRoom.token, true);
      render();
    });
    const disBtn = el('button', 'btn secondary small', 'Dismiss');
    disBtn.addEventListener('click', () => {
      clearActiveRoom(state);
      saveState(state);
      render();
    });
    rActions.append(recBtn, disBtn);
    resume.appendChild(rActions);
    createCard.appendChild(resume);
  }
  createCard.append(
    el('h2', '', 'Create a room'),
    el('p', 'muted', 'No names, no chat, no sign-in. Hints and the coach are off in rooms (honour-based).')
  );

  const sizeRow = el('div', 'presets');
  for (const sz of [9, 13, 19]) {
    const b = el('button', `btn secondary small ${roomSizeOpt === sz ? 'primary' : ''}`, `${sz}x${sz}`);
    b.addEventListener('click', () => {
      roomSizeOpt = sz;
      render();
    });
    sizeRow.appendChild(b);
  }

  const hcRow = el('div', 'presets');
  for (const hc of [0, 2, 3, 4, 5, 9]) {
    const b = el('button', `btn secondary small ${roomHandicapOpt === hc ? 'primary' : ''}`, hc === 0 ? 'Even (7.5)' : `${hc}H (0.5)`);
    b.addEventListener('click', () => {
      roomHandicapOpt = hc;
      render();
    });
    hcRow.appendChild(b);
  }

  const clockBtn = el('button', `pill ${roomClocksOpt ? 'on' : ''}`, roomClocksOpt ? 'Clocks: 10m + 20s' : 'Clocks: OFF (5m/move)');
  clockBtn.addEventListener('click', () => {
    roomClocksOpt = !roomClocksOpt;
    render();
  });

  const createBtn = el('button', 'btn primary', 'Create room');
  createBtn.addEventListener('click', async () => {
    roomStatus = 'Creating room…';
    render();
    try {
      const res = await fetch('./api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size: roomSizeOpt, handicap: roomHandicapOpt, clocksOn: roomClocksOpt }),
      });
      const data = (await res.json()) as { ok: boolean; seat?: 1; token?: string; state?: RemoteRoomState; reason?: string };
      if (data.ok && data.token && data.state) {
        roomSeat = 1;
        roomToken = data.token;
        roomState = data.state;
        roomArchivedCode = '';
        setActiveRoom(state, { code: data.state.code, seat: 1, token: data.token, updatedAt: Date.now() });
        saveState(state);
        connectRoomSocket(roomState.code, roomToken);
      } else {
        roomStatus = data.reason ?? 'Could not create room.';
        render();
      }
    } catch {
      roomStatus = 'Rooms require the Cloudflare Worker.';
      render();
    }
  });

  createCard.append(sizeRow, hcRow, clockBtn, createBtn);

  const joinCard = el('div', 'card side-panel');
  joinCard.append(el('h2', '', 'Join a room'));
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 6;
  input.placeholder = '6-char code';
  input.value = roomJoinCode;
  input.addEventListener('input', () => {
    roomJoinCode = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    input.value = roomJoinCode;
  });

  const joinBtn = el('button', 'btn primary', 'Join');
  joinBtn.addEventListener('click', async () => {
    if (roomJoinCode.length !== 6) {
      roomStatus = 'Enter a 6-character room code.';
      render();
      return;
    }
    roomStatus = 'Joining…';
    render();
    try {
      const res = await fetch(`./api/rooms/${roomJoinCode}/join`, { method: 'POST' });
      const data = (await res.json()) as { ok: boolean; seat?: 2; token?: string; state?: RemoteRoomState; reason?: string };
      if (data.ok && data.token && data.state) {
        roomSeat = 2;
        roomToken = data.token;
        roomState = data.state;
        roomArchivedCode = '';
        setActiveRoom(state, { code: data.state.code, seat: 2, token: data.token, updatedAt: Date.now() });
        saveState(state);
        connectRoomSocket(roomState.code, roomToken);
      } else {
        roomStatus = data.reason ?? 'Could not join room.';
        render();
      }
    } catch {
      roomStatus = 'Could not reach room.';
      render();
    }
  });

  joinCard.append(input, joinBtn, el('div', 'muted', roomStatus));
  layout.append(createCard, joinCard);
  return layout;
}

function updateFriendBoard(): void {
  if (!roomState) return;
  const { boardBox, sidePanel } = ensureBoardLayout(`friend-room-${roomState.code}`);
  const deadArr = new Uint8Array(roomState.size * roomState.size);
  for (const idx of roomState.deadMarks) deadArr[idx] = 1;

  renderBoard(boardBox, {
    size: roomState.size,
    grid: engine.getGrid(),
    deadPoints: roomState.phase === 'marking' ? deadArr : null,
    lastMove: engine.lastMove,
    ghostPoint,
    turn: roomState.turn,
    showHelpers: false,
    highContrast: state.highContrast,
    showCoords: state.showCoords,
    showMoveNumbers: state.showMoveNumbers,
    moveNumbers: state.showMoveNumbers ? roomMoveNumbers : null,
    capturedPoints: roomLastCaptured,
    disabled: roomState.phase === 'finished' || roomState.phase === 'waiting' || roomState.phase === 'expired',
    onSelectPoint: (idx) => {
      if (!roomSocket || !roomState) return;
      if (roomState.phase === 'marking') {
        roomSocket.send(JSON.stringify({ type: 'toggle_mark', idx }));
        return;
      }
      if (roomState.phase === 'playing') {
        if (roomState.size >= 13 && ghostPoint !== idx) {
          if (engine.isLegal(idx) === PLAY_OK) {
            ghostPoint = idx;
            render();
            return;
          }
        }
        ghostPoint = -1;
        roomSocket.send(JSON.stringify({ type: 'play', idx }));
      }
    },
  });

  const nodes: Node[] = [];
  const shareUrl = `${location.origin}/#room=${roomState.code}`;
  const inviteRow = el('div', 'invite-row');
  inviteRow.appendChild(el('span', 'muted', shareUrl));
  const copyBtn = el('button', 'btn secondary small', Date.now() < roomCopiedUntil ? 'Copied!' : 'Copy Invite Link');
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      roomCopiedUntil = Date.now() + 2000;
    } catch {
      prompt('Copy invite link:', shareUrl);
    }
    render();
    window.setTimeout(() => {
      if (activeTab === 'friend' && roomState) render();
    }, 2050);
  });
  inviteRow.appendChild(copyBtn);

  nodes.push(
    el('h2', '', `Room ${roomState.code} (You are ${roomSeat === 1 ? 'Black' : 'White'})`),
    buildPlayerHud(
      roomSeat === 1 ? 'You (Black)' : 'Friend (Black)',
      roomSeat === 2 ? 'You (White)' : 'Friend (White)',
      engine.captures(BLACK),
      engine.captures(WHITE),
      roomState.turn,
      roomState.phase === 'finished' || roomState.phase === 'expired',
      false
    ),
    inviteRow,
    el('div', 'feedback-box', roomStatus)
  );

  if (roomState.clocksOn) {
    const live = computeLiveClocks(roomState, roomClockAnchorMs, Date.now());
    const clockRow = el('div', 'clock-row');
    const bPill = el('span', `clock-pill${roomState.phase === 'playing' && roomState.turn === BLACK ? ' active' : ''}${live.lowBlack ? ' clock-low' : ''}`, `Black ${formatClockMs(live.blackMs)}`);
    const wPill = el('span', `clock-pill${roomState.phase === 'playing' && roomState.turn === WHITE ? ' active' : ''}${live.lowWhite ? ' clock-low' : ''}`, `White ${formatClockMs(live.whiteMs)}`);
    roomClockBlackEl = bPill;
    roomClockWhiteEl = wPill;
    clockRow.append(bPill, wPill);
    nodes.push(clockRow);
  } else {
    roomClockBlackEl = null;
    roomClockWhiteEl = null;
  }

  const actions = el('div', 'actions');
  if (roomState.phase === 'playing') {
    const passBtn = el('button', 'btn secondary', 'Pass');
    passBtn.disabled = roomState.turn !== roomSeat;
    passBtn.addEventListener('click', () => roomSocket?.send(JSON.stringify({ type: 'play', idx: PASS_POINT })));
    const resignBtn = el('button', 'btn secondary', 'Resign');
    resignBtn.addEventListener('click', () => {
      if (confirm('Resign this game?')) {
        roomSocket?.send(JSON.stringify({ type: 'resign' }));
      }
    });
    actions.append(passBtn, resignBtn);
  } else if (roomState.phase === 'marking') {
    const marksHash = [...roomState.deadMarks].sort((a, b) => a - b).join(',');
    const accBtn = el('button', 'btn primary', roomState.accept[roomSeat - 1] ? 'Accepted ✓' : 'Accept dead stones');
    accBtn.addEventListener('click', () => roomSocket?.send(JSON.stringify({ type: 'accept_marks', hash: marksHash })));
    const disBtn = el('button', 'btn secondary', 'Disagree (resume)');
    disBtn.addEventListener('click', () => roomSocket?.send(JSON.stringify({ type: 'disagree_marks' })));
    const resignBtn = el('button', 'btn secondary', 'Resign');
    resignBtn.addEventListener('click', () => {
      if (confirm('Resign this game?')) {
        roomSocket?.send(JSON.stringify({ type: 'resign' }));
      }
    });
    actions.append(accBtn, disBtn, resignBtn);
  } else if (roomState.phase === 'finished' && roomState.moves.length > 0) {
    const reviewBtn = el('button', 'btn primary', 'Review Game');
    reviewBtn.addEventListener('click', () => {
      stopRoomTimers();
      openReviewForGame(roomToArchivedGame(roomState!, roomSeat), true);
    });
    actions.appendChild(reviewBtn);
  }

  if (
    (!roomSocket || roomSocket.readyState !== WebSocket.OPEN) &&
    roomToken &&
    roomState.phase !== 'finished' &&
    roomState.phase !== 'expired'
  ) {
    const recBtn = el('button', 'btn primary', 'Reconnect');
    recBtn.addEventListener('click', () => connectRoomSocket(roomState!.code, roomToken, true));
    actions.appendChild(recBtn);
  }

  const leaveBtn = el('button', 'btn secondary', 'Leave room');
  leaveBtn.addEventListener('click', () => {
    stopRoomTimers();
    if (roomSocket) {
      roomSocket.onclose = null;
      roomSocket.close();
      roomSocket = null;
    }
    roomState = null;
    roomSeat = 0;
    roomToken = '';
    roomLastCaptured = [];
    clearActiveRoom(state);
    saveState(state);
    render();
  });
  actions.appendChild(leaveBtn);
  nodes.push(actions);
  sidePanel.replaceChildren(...nodes);
  syncRoomClockTicker();
}

function replayReviewBoard(): void {
  if (!reviewGame) return;
  const maxPly = reviewGame.moves.length;
  reviewPly = Math.max(0, Math.min(maxPly, reviewPly));

  engine.newGame(reviewGame.size, reviewGame.komiX2, reviewGame.captureTarget);
  if (reviewGame.handicap >= 2) {
    engine.setupHandicap(reviewGame.handicap);
  }
  reviewMoveNumbers = new Map<number, number>();
  let prevGrid = engine.getGrid();
  for (let i = 0; i < reviewPly; i++) {
    const mv = reviewGame.moves[i];
    const ok = engine.play(mv) === PLAY_OK;
    if (ok) {
      const nextGrid = engine.getGrid();
      for (let p = 0; p < nextGrid.length; p++) {
        if (prevGrid[p] !== EMPTY && nextGrid[p] === EMPTY) {
          reviewMoveNumbers.delete(p);
        }
      }
      if (mv >= 0 && nextGrid[mv] !== EMPTY) {
        reviewMoveNumbers.set(mv, i + 1);
      }
      prevGrid = nextGrid;
    }
  }
}

function requestReviewHeatmap(): void {
  if (!reviewGame) return;
  const reqId = ++reviewHeatmapReqSeq;
  const targetPly = reviewPly;
  const input = {
    size: reviewGame.size,
    komiX2: reviewGame.komiX2,
    captureTarget: reviewGame.captureTarget,
    handicap: reviewGame.handicap,
    moves: reviewGame.moves.slice(0, targetPly),
  };
  void engineWorker.estimateOwnership(input, 32).then(({ ownership }) => {
    if (reqId !== reviewHeatmapReqSeq || targetPly !== reviewPly || !reviewShowHeatmap) return;
    const terr = new Uint8Array(ownership.length);
    for (let i = 0; i < ownership.length; i++) {
      if (ownership[i] >= 35) terr[i] = BLACK;
      else if (ownership[i] <= -35) terr[i] = WHITE;
    }
    reviewHeatmapTerritory = terr;
    if (activeTab === 'review') render();
  });
}

function setReviewPly(nextPly: number): void {
  if (!reviewGame) return;
  const clamped = Math.max(0, Math.min(reviewGame.moves.length, nextPly));
  if (clamped === reviewPly) return;
  reviewPly = clamped;
  replayReviewBoard();
  if (reviewShowHeatmap) {
    reviewHeatmapTerritory = null;
    requestReviewHeatmap();
  }
  render();
}

function openReviewForGame(game: ArchivedGame, autoAnalyze = true): void {
  reviewReqSeq++;
  reviewHeatmapReqSeq++;
  activeTab = 'review';
  reviewGame = game;
  reviewReport = null;
  reviewAnalyzing = false;
  reviewProgressDone = 0;
  reviewProgressTotal = game.moves.length;
  reviewPly = game.moves.length;
  reviewShowHeatmap = false;
  reviewHeatmapTerritory = null;
  reviewCoachNotes = '';
  reviewStatus = '';
  replayReviewBoard();
  render();
  if (autoAnalyze && game.moves.length > 0) {
    startReviewAnalysis();
  }
}

function startReviewAnalysis(): void {
  if (!reviewGame || reviewGame.moves.length === 0) return;
  const game = reviewGame;
  const seq = ++reviewReqSeq;
  reviewAnalyzing = true;
  reviewProgressDone = 0;
  reviewProgressTotal = game.moves.length;
  reviewStatus = 'Analyzing moves on this device...';
  render();

  void engineWorker
    .analyzeGame(
      {
        size: game.size,
        komiX2: game.komiX2,
        captureTarget: game.captureTarget,
        handicap: game.handicap,
        moves: [...game.moves],
      },
      32,
      (done, total) => {
        if (seq !== reviewReqSeq || reviewGame !== game) return;
        reviewProgressDone = done;
        reviewProgressTotal = total;
        if (activeTab === 'review') render();
      }
    )
    .then((report) => {
      if (seq !== reviewReqSeq || reviewGame !== game) return;
      reviewReport = report;
      reviewAnalyzing = false;
      reviewStatus = '';
      if (activeTab === 'review') render();
    })
    .catch((err) => {
      if (seq !== reviewReqSeq || reviewGame !== game) return;
      reviewAnalyzing = false;
      reviewStatus = `Analysis failed: ${String(err)}`;
      if (activeTab === 'review') render();
    });
}

function handleSgfExport(): void {
  if (!reviewGame) return;
  const winnerLabel =
    reviewGame.winner === BLACK ? 'B+' : reviewGame.winner === WHITE ? 'W+' : reviewGame.winner === 3 ? '0' : undefined;
  const diff = Math.abs(reviewGame.blackScore - reviewGame.whiteScore);
  const result =
    winnerLabel && winnerLabel !== '0'
      ? `${winnerLabel}${diff.toFixed(1).replace(/\.0$/, '')}`
      : winnerLabel;
  const sgf = toSgf({
    size: reviewGame.size,
    komiX2: reviewGame.komiX2,
    handicap: reviewGame.handicap,
    blackName: reviewGame.blackName ?? 'Black',
    whiteName: reviewGame.whiteName ?? 'White',
    result,
    moves: reviewGame.moves,
  });
  const blob = new Blob([sgf], { type: 'application/x-go-sgf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `goodtogo-${reviewGame.size}x${reviewGame.size}.sgf`;
  a.click();
  URL.revokeObjectURL(url);
}

function handleSgfImport(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.sgf,text/plain';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = fromSgf(await file.text());
      // Validate legality by replaying every move through rules.wasm.
      engine.newGame(parsed.size, parsed.komiX2, 0);
      if (parsed.handicap >= 2) engine.setupHandicap(parsed.handicap);
      for (let i = 0; i < parsed.moves.length; i++) {
        if (engine.play(parsed.moves[i]) !== PLAY_OK) {
          throw new Error(`Illegal move at move ${i + 1}`);
        }
      }
      const sc = engine.areaScore();
      const imported: ArchivedGame = {
        id: `sgf-${Date.now()}-${parsed.moves.length}`,
        mode: 'shared',
        size: parsed.size,
        komiX2: parsed.komiX2,
        captureTarget: 0,
        level: 0,
        handicap: parsed.handicap,
        playerColor: BLACK,
        moves: parsed.moves,
        winner: engine.winner || (sc.black > sc.white ? BLACK : sc.white > sc.black ? WHITE : 3),
        blackScore: sc.black,
        whiteScore: sc.white,
        finishedAt: Date.now(),
        blackName: parsed.blackName ?? 'Black',
        whiteName: parsed.whiteName ?? 'White',
      };
      archiveFinishedGame(state, imported);
      saveState(state);
      openReviewForGame(imported, true);
    } catch (err) {
      reviewStatus = `Could not import SGF: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  };
  input.click();
}

function buildArchiveSection(): HTMLElement {
  const box = el('div', 'archive-list');
  box.appendChild(el('div', 'muted', `Recent Games (${state.gameArchive.length})`));
  if (state.gameArchive.length === 0) {
    box.appendChild(el('div', 'muted', 'Finish a game or import an SGF to review it here.'));
    return box;
  }
  for (const g of state.gameArchive.slice(0, 10)) {
    const winLabel = g.winner === BLACK ? 'B wins' : g.winner === WHITE ? 'W wins' : 'Draw';
    const item = el(
      'button',
      `archive-item${reviewGame?.id === g.id ? ' active' : ''}`,
      `${g.size}x${g.size} · ${g.moves.length} moves · ${winLabel} (${g.blackScore}-${g.whiteScore})`
    );
    item.addEventListener('click', () => openReviewForGame(g, false));
    box.appendChild(item);
  }
  return box;
}

function updateReviewView(): void {
  const { boardBox, sidePanel } = ensureBoardLayout('review');

  if (!reviewGame) {
    engine.newGame(9, 15, 0);
    renderBoard(boardBox, {
      size: 9,
      grid: engine.getGrid(),
      lastMove: -1,
      ghostPoint: -1,
      showHelpers: false,
      highContrast: state.highContrast,
      showCoords: state.showCoords,
      disabled: true,
      onSelectPoint: () => {},
    });
    const impBtn = el('button', 'btn primary', 'Import SGF');
    impBtn.addEventListener('click', handleSgfImport);
    sidePanel.replaceChildren(
      el('h2', '', 'Game Review'),
      el('p', 'muted', 'Replay finished games, inspect an evaluation graph, check accuracy, and spot key swings on device.'),
      impBtn,
      ...(reviewStatus ? [el('div', 'feedback-box', reviewStatus)] : []),
      buildArchiveSection()
    );
    return;
  }

  replayReviewBoard();

  const currentInfo: PlyAnalysis | null =
    reviewReport && reviewPly > 0 ? reviewReport.plies[reviewPly - 1] ?? null : null;
  const arrows: BoardArrow[] = [];
  const pulsePoints: number[] = [];
  if (
    currentInfo &&
    (currentInfo.grade === 'inaccuracy' || currentInfo.grade === 'mistake' || currentInfo.grade === 'blunder') &&
    currentInfo.bestMove >= 0
  ) {
    if (currentInfo.move >= 0 && currentInfo.move !== currentInfo.bestMove) {
      arrows.push({ from: currentInfo.move, to: currentInfo.bestMove, kind: 'best' });
    }
    pulsePoints.push(currentInfo.bestMove);
  }

  renderBoard(boardBox, {
    size: engine.size,
    grid: engine.getGrid(),
    liberties: engine.getLiberties(),
    territory: reviewShowHeatmap ? reviewHeatmapTerritory : null,
    lastMove: engine.lastMove,
    ghostPoint: -1,
    pulsePoints,
    arrows,
    showHelpers: false,
    highContrast: state.highContrast,
    showCoords: state.showCoords,
    showMoveNumbers: state.showMoveNumbers,
    moveNumbers: state.showMoveNumbers ? reviewMoveNumbers : null,
    disabled: true,
    onSelectPoint: () => {},
  });

  const nodes: Node[] = [];
  nodes.push(el('h2', '', `Game Review (${reviewGame.size}x${reviewGame.size})`));

  // Top action buttons
  const topActions = el('div', 'actions');
  const analyzeBtn = el('button', 'btn primary small', reviewAnalyzing ? 'Analyzing...' : reviewReport ? 'Re-analyze' : 'Analyze Game');
  analyzeBtn.disabled = reviewAnalyzing || reviewGame.moves.length === 0;
  analyzeBtn.addEventListener('click', startReviewAnalysis);

  const heatBtn = el('button', `pill${reviewShowHeatmap ? ' on' : ''}`, reviewShowHeatmap ? 'Territory: ON' : 'Territory');
  heatBtn.addEventListener('click', () => {
    reviewShowHeatmap = !reviewShowHeatmap;
    if (reviewShowHeatmap) {
      requestReviewHeatmap();
    } else {
      reviewHeatmapReqSeq++;
      reviewHeatmapTerritory = null;
    }
    render();
  });

  const expSgfBtn = el('button', 'btn secondary small', 'Export SGF');
  expSgfBtn.addEventListener('click', handleSgfExport);

  const impSgfBtn = el('button', 'btn secondary small', 'Import SGF');
  impSgfBtn.addEventListener('click', handleSgfImport);

  topActions.append(analyzeBtn, heatBtn, expSgfBtn, impSgfBtn);
  nodes.push(topActions);

  if (reviewAnalyzing) {
    const pct = reviewProgressTotal > 0 ? Math.round((reviewProgressDone / reviewProgressTotal) * 100) : 0;
    const bar = el('div', 'progress-bar');
    const fill = el('div', 'progress-fill');
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    nodes.push(el('div', 'muted', `Analyzing move ${reviewProgressDone} of ${reviewProgressTotal}...`), bar);
  }

  if (reviewStatus) {
    nodes.push(el('div', 'feedback-box', reviewStatus));
  }

  if (reviewReport) {
    const accRow = el('div', 'accuracy-row');
    const accB = el('div', 'hud-card');
    accB.append(
      el('span', 'hud-stone is-black'),
      el('div', 'hud-meta', `Black: ${reviewReport.accuracyBlack}% accuracy`)
    );
    const accW = el('div', 'hud-card');
    accW.append(
      el('span', 'hud-stone is-white'),
      el('div', 'hud-meta', `White: ${reviewReport.accuracyWhite}% accuracy`)
    );
    accRow.append(accB, accW);
    nodes.push(accRow);

    nodes.push(
      renderEvalGraph(reviewReport.leadCurve, reviewPly, reviewReport.topSwings, (curveIdx) => {
        setReviewPly(curveIdx);
      })
    );
  }

  // Scrubber controls
  const scrub = el('div', 'scrubber-row');
  const firstBtn = el('button', 'btn secondary small', '|<');
  firstBtn.disabled = reviewPly <= 0;
  firstBtn.addEventListener('click', () => setReviewPly(0));

  const prevBtn = el('button', 'btn secondary small', '<');
  prevBtn.disabled = reviewPly <= 0;
  prevBtn.addEventListener('click', () => setReviewPly(reviewPly - 1));

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(reviewGame.moves.length);
  slider.value = String(reviewPly);
  slider.className = 'scrubber-slider';
  slider.setAttribute('aria-label', 'Move number');
  slider.addEventListener('input', () => setReviewPly(Number(slider.value)));

  const nextBtn = el('button', 'btn secondary small', '>');
  nextBtn.disabled = reviewPly >= reviewGame.moves.length;
  nextBtn.addEventListener('click', () => setReviewPly(reviewPly + 1));

  const lastBtn = el('button', 'btn secondary small', '>|');
  lastBtn.disabled = reviewPly >= reviewGame.moves.length;
  lastBtn.addEventListener('click', () => setReviewPly(reviewGame!.moves.length));

  scrub.append(firstBtn, prevBtn, slider, nextBtn, lastBtn);
  nodes.push(scrub);

  // Move info + grade pill
  const moveBar = el('div', 'feedback-box');
  if (reviewPly === 0) {
    moveBar.textContent = `Start position (0 / ${reviewGame.moves.length})`;
  } else {
    const mv = reviewGame.moves[reviewPly - 1];
    const who =
      currentInfo?.color === BLACK || (!currentInfo && (reviewGame.handicap >= 2 ? reviewPly % 2 === 0 : reviewPly % 2 === 1))
        ? 'Black'
        : 'White';
    const labelSpan = el('span', '', `Move ${reviewPly}/${reviewGame.moves.length}: ${who} ${coordLabel(reviewGame.size, mv)}`);
    moveBar.appendChild(labelSpan);
    if (currentInfo) {
      const meta = gradeMeta(currentInfo.grade);
      moveBar.append(' ', el('span', `grade-pill ${meta.cls}`, meta.label));
      if (currentInfo.swing > 0) {
        moveBar.append(` (-${currentInfo.swing.toFixed(1)} pts)`);
      }
      if (
        (currentInfo.grade === 'inaccuracy' || currentInfo.grade === 'mistake' || currentInfo.grade === 'blunder') &&
        currentInfo.bestMove >= 0
      ) {
        moveBar.append(`. Best: ${coordLabel(reviewGame.size, currentInfo.bestMove)}`);
      }
    }
  }
  nodes.push(moveBar);

  // Top 3 key moments
  if (reviewReport && reviewReport.topSwings.length > 0) {
    const swingList = el('div', 'swing-list');
    swingList.appendChild(el('div', 'muted', 'Key Moments'));
    for (const sw of reviewReport.topSwings) {
      const meta = gradeMeta(sw.grade);
      const card = el('div', 'swing-card');
      const head = el('button', 'swing-jump');
      const colorName = sw.color === BLACK ? 'Black' : 'White';
      head.append(
        el('span', `grade-pill ${meta.cls}`, meta.short),
        ` Move ${sw.ply + 1} (${colorName} ${coordLabel(reviewReport.size, sw.move)}) · -${sw.swing.toFixed(1)} pts`
      );
      head.addEventListener('click', () => setReviewPly(sw.ply + 1));
      card.appendChild(head);

      const concepts = tagsToConcepts(sw.conceptFlags);
      if (concepts.length > 0) {
        const lesson = lessonsData.lessons.find((l) => l.id === concepts[0].lessonId);
        if (lesson) {
          const link = el('button', 'link-btn', `Study: ${lesson.title} ->`);
          link.addEventListener('click', () => {
            activeTab = 'learn';
            startLesson(lesson);
          });
          card.appendChild(link);
        }
      }
      swingList.appendChild(card);
    }
    nodes.push(swingList);
  }

  // AI Coach Review button sending real swing moments
  if (reviewGame.captureTarget === 0 && reviewGame.moves.length > 0) {
    const coachRow = el('div', 'actions');
    const coachBtn = el('button', 'btn secondary small', 'AI Coach Review');
    coachBtn.addEventListener('click', async () => {
      reviewCoachNotes = 'Asking coach about key swings...';
      render();
      try {
        const swingMoves = reviewReport?.topSwings.map((s) => ({
          ply: s.ply,
          leadBefore: s.leadBefore,
          leadAfter: s.leadAfter,
        }));
        const res = await fetch('./api/coach/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            size: reviewGame!.size,
            komiX2: reviewGame!.komiX2,
            handicap: reviewGame!.handicap,
            moves: reviewGame!.moves,
            stage: 3,
            voice: state.eli5Mode ? 'beginner' : coachVoice,
            eli5: state.eli5Mode,
            ...(swingMoves && swingMoves.length > 0 ? { swingMoves } : {}),
          }),
        });
        const data = (await res.json()) as { ok?: boolean; label?: string; reply?: { summary: string; idea: string } };
        if (data.ok && data.reply) {
          reviewCoachNotes = `${data.label ?? 'Written by AI'}: ${data.reply.summary} ${data.reply.idea}`;
        } else {
          reviewCoachNotes = 'Coach unavailable (adults allowlist required). Use the key moments and lessons above.';
        }
      } catch {
        reviewCoachNotes = 'Coach offline. Use the key moments and lessons above.';
      }
      render();
    });
    coachRow.appendChild(coachBtn);
    nodes.push(coachRow);
    if (reviewCoachNotes) {
      nodes.push(el('div', 'feedback-box', reviewCoachNotes));
    }
  }

  nodes.push(buildArchiveSection());
  sidePanel.replaceChildren(...nodes);
}

function submitQA(questionText: string): void {
  const q = questionText.trim();
  if (!q) return;
  const res = answerQuestion(q, state.eli5Mode);
  qaHistory.push({ q, title: res.title, answer: res.answer, lessonId: res.lessonId });
  qaInputDraft = '';
  speakText(res.answer, state.speechOn);
  render();
}

function renderQA(): HTMLElement {
  const card = el('div', 'card qa-wrap');
  card.append(
    el('h1', '', 'Ask about Go'),
    el(
      'p',
      'muted',
      'Instant on-device rules guide—no AI, no internet needed, and nothing you type leaves your device.'
    )
  );

  const chips = el('div', 'presets');
  for (const q of QUICK_QUESTIONS) {
    const b = el('button', 'btn secondary small', q);
    b.addEventListener('click', () => submitQA(q));
    chips.appendChild(b);
  }
  card.appendChild(chips);

  const form = document.createElement('form');
  form.className = 'qa-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'qa-input';
  input.placeholder = 'Ask a question (e.g. "what is atari?", "why can\'t I play there?", "how do we count?")';
  input.value = qaInputDraft;
  input.addEventListener('input', () => {
    qaInputDraft = input.value;
  });

  const askBtn = el('button', 'btn primary', 'Ask');
  askBtn.type = 'submit';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitQA(input.value);
  });
  form.append(input, askBtn);
  card.appendChild(form);

  if (qaHistory.length > 0) {
    const thread = el('div', 'qa-thread');
    for (const item of [...qaHistory].reverse()) {
      const msg = el('div', 'qa-item');
      msg.append(
        el('div', 'qa-q', item.q),
        el('div', 'qa-title', item.title),
        el('p', 'qa-a', item.answer)
      );
      if (item.lessonId) {
        const lesson = lessonsData.lessons.find((l) => l.id === item.lessonId);
        if (lesson) {
          const jump = el('button', 'link-btn', `Open lesson: ${lesson.title} →`);
          jump.addEventListener('click', () => {
            activeTab = 'learn';
            startLesson(lesson);
          });
          msg.appendChild(jump);
        }
      }
      thread.appendChild(msg);
    }
    const clearBtn = el('button', 'btn secondary small', 'Clear questions');
    clearBtn.addEventListener('click', () => {
      qaHistory = [];
      render();
    });
    card.append(thread, clearBtn);
  }

  return card;
}

async function boot(): Promise<void> {
  const [eng, lRes, pRes] = await Promise.all([
    RulesEngine.fromUrl('./rules.wasm'),
    fetch('./data/lessons.json'),
    fetch('./data/problems.json'),
  ]);
  engine = eng;
  engineWorker = new EngineWorkerClient(eng, './engine-worker.js');
  lessonsData = (await lRes.json()) as LessonsPayload;
  problemsData = (await pRes.json()) as ProblemsPayload;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const hashMatch = location.hash.match(/room=([A-Z0-9]{6})/i);
  if (hashMatch) {
    roomJoinCode = hashMatch[1].toUpperCase();
    activeTab = 'friend';
    if (
      state.activeRoom &&
      state.activeRoom.code === roomJoinCode &&
      Date.now() - state.activeRoom.updatedAt < 24 * 60 * 60 * 1000
    ) {
      roomSeat = state.activeRoom.seat;
      roomToken = state.activeRoom.token;
      roomStatus = 'Reconnecting...';
      connectRoomSocket(state.activeRoom.code, state.activeRoom.token, true);
    }
  }

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (activeTab !== 'review' || !reviewGame) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setReviewPly(reviewPly - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setReviewPly(reviewPly + 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setReviewPly(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setReviewPly(reviewGame.moves.length);
    }
  });

  render();
}

boot().catch((err) => {
  const root = document.getElementById('app');
  if (root) {
    root.textContent = `Could not start Good to Go: ${String(err)}`;
  }
});
