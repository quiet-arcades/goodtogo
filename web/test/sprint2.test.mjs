import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { EngineWorkerClient } from '../src/engine-client.ts';
import { computeAccuracy, gradeFromSwing } from '../src/review-types.ts';
import { fromSgf, pointToSgf, sgfToPoint, toSgf } from '../src/sgf.ts';
import { archiveFinishedGame, defaultState } from '../src/storage.ts';
import { RulesEngine, PASS_POINT } from '../src/wasm.ts';
import { selectVerifiedMoments } from '../../worker/src/review-moments.ts';

const root = resolve(import.meta.dirname, '..', '..');

test('SGF round-trip: even 9x9, 2H 9x9, pass, and invalid input rejection', () => {
  // Even 9x9 with a pass move
  const even = {
    size: 9,
    komiX2: 15,
    handicap: 0,
    blackName: 'Alice',
    whiteName: 'Bot',
    result: 'B+2.5',
    moves: [20, 60, 40, PASS_POINT, 24],
  };
  const sgfEven = toSgf(even);
  assert.match(sgfEven, /FF\[4\]/);
  assert.match(sgfEven, /SZ\[9\]/);
  assert.match(sgfEven, /KM\[7\.5\]/);
  assert.match(sgfEven, /;B\[cc\]/);
  assert.match(sgfEven, /;W\[\]/);
  const parsedEven = fromSgf(sgfEven);
  assert.deepEqual(parsedEven.moves, even.moves);
  assert.equal(parsedEven.size, 9);
  assert.equal(parsedEven.komiX2, 15);
  assert.equal(parsedEven.handicap, 0);
  assert.equal(parsedEven.blackName, 'Alice');
  assert.equal(parsedEven.whiteName, 'Bot');
  assert.equal(parsedEven.result, 'B+2.5');

  // 2-stone handicap 9x9 (White plays first)
  const hc = {
    size: 9,
    komiX2: 1,
    handicap: 2,
    moves: [40, 20, 60],
  };
  const sgfHc = toSgf(hc);
  assert.match(sgfHc, /HA\[2\]AB\[gc\]\[cg\]/);
  assert.match(sgfHc, /;W\[ee\];B\[cc\];W\[gg\]/);
  const parsedHc = fromSgf(sgfHc);
  assert.equal(parsedHc.handicap, 2);
  assert.equal(parsedHc.komiX2, 1);
  assert.deepEqual(parsedHc.moves, hc.moves);

  // 19x19 'tt' pass support
  assert.equal(sgfToPoint(19, 'tt'), PASS_POINT);
  assert.equal(pointToSgf(9, PASS_POINT), '');

  // Reject invalid sizes / syntax / out-of-bounds
  assert.throws(() => fromSgf('not sgf'));
  assert.throws(() => fromSgf('(;SZ[11];B[aa])'));
  assert.throws(() => fromSgf('(;SZ[9];B[zz])'));
});

test('EngineWorkerClient.analyzeGame runs end-to-end on rules.wasm with progress', async () => {
  const wasmBytes = readFileSync(join(root, 'dist', 'rules.wasm'));
  const eng = await RulesEngine.fromBytes(wasmBytes);
  const client = new EngineWorkerClient(eng);

  const moves = [24, 16, 22, 26, 18, 30, 32, 10];
  const progressCalls = [];
  const report = await client.analyzeGame(
    { size: 7, komiX2: 15, captureTarget: 0, handicap: 0, moves },
    24,
    (done, total) => progressCalls.push([done, total])
  );

  assert.equal(report.plies.length, moves.length);
  assert.equal(report.leadCurve.length, moves.length + 1);
  assert.equal(report.winRateCurve.length, moves.length + 1);
  assert.ok(report.topSwings.length <= 3 && report.topSwings.length > 0);
  assert.ok(report.accuracyBlack >= 0 && report.accuracyBlack <= 100);
  assert.ok(report.accuracyWhite >= 0 && report.accuracyWhite <= 100);
  assert.equal(progressCalls.length, moves.length);
  assert.deepEqual(progressCalls[progressCalls.length - 1], [moves.length, moves.length]);

  assert.equal(gradeFromSwing(true, 5), 'best');
  assert.equal(gradeFromSwing(false, 0.5), 'best');
  assert.equal(gradeFromSwing(false, 2.5), 'good');
  assert.equal(gradeFromSwing(false, 5), 'inaccuracy');
  assert.equal(gradeFromSwing(false, 8), 'mistake');
  assert.equal(gradeFromSwing(false, 15), 'blunder');
  assert.equal(computeAccuracy([0, 0, 0]), 100);

  client.dispose();
});

test('archiveFinishedGame caps at 30 games, deduplicates, and keeps newest first', () => {
  const state = defaultState();
  for (let i = 0; i < 35; i++) {
    archiveFinishedGame(state, {
      id: `g-${i}`,
      mode: 'computer',
      size: 9,
      komiX2: 15,
      captureTarget: 0,
      level: 3,
      handicap: 0,
      playerColor: 1,
      moves: [20, 40],
      winner: 1,
      blackScore: 45,
      whiteScore: 36.5,
      finishedAt: 1000 + i,
    });
  }
  assert.equal(state.gameArchive.length, 30);
  assert.equal(state.gameArchive[0].id, 'g-34');
  assert.equal(state.gameArchive[29].id, 'g-5');

  // Re-archiving an existing id moves it to the front without increasing length
  archiveFinishedGame(state, {
    ...state.gameArchive[5],
    id: 'g-10',
    finishedAt: 9999,
  });
  assert.equal(state.gameArchive.length, 30);
  assert.equal(state.gameArchive[0].id, 'g-10');
});

test('selectVerifiedMoments enforces server tags, clamps leads, and falls back cleanly', () => {
  const serverTags = [
    { ply: 0, colour: 'B', point: 'C7', tags: ['corner_opening'] },
    { ply: 1, colour: 'W', point: 'G3', tags: [] },
    { ply: 2, colour: 'B', point: 'E5', tags: ['atari'] },
    { ply: 3, colour: 'W', point: 'E4', tags: ['saved_atari'] },
    { ply: 4, colour: 'B', point: 'D4', tags: ['capture'] },
  ];

  // Uses client swings to choose plies, keeps server colour/point/tags, clamps extreme leads
  const picked = selectVerifiedMoments(serverTags, [
    { ply: 2, leadBefore: -9999, leadAfter: 1200 },
    { ply: 99, leadBefore: 1, leadAfter: -5 }, // invalid ply ignored
    { ply: 0, leadBefore: 1.24, leadAfter: -2.76 },
  ]);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].ply, 2);
  assert.equal(picked[0].colour, 'B');
  assert.equal(picked[0].point, 'E5');
  assert.deepEqual(picked[0].tags, ['atari']);
  assert.equal(picked[0].leadBefore, -400);
  assert.equal(picked[0].leadAfter, 400);
  assert.equal(picked[1].ply, 0);
  assert.equal(picked[1].leadBefore, 1);
  assert.equal(picked[1].leadAfter, -3);

  // Fallback when no client swings provided: last 3 tagged moves
  const fallback = selectVerifiedMoments(serverTags);
  assert.deepEqual(
    fallback.map((m) => m.ply),
    [2, 3, 4]
  );
});
