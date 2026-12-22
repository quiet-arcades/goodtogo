import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { computeMotifMastery } from '../src/mastery.ts';
import {
  BLACK,
  GOAL_CAPTURE_TARGET,
  GOAL_SAVE_TARGET,
  NO_MOVE,
  RulesEngine,
  SOLVE_CONTINUE,
  SOLVE_INCORRECT,
  SOLVE_SOLVED,
} from '../src/wasm.ts';

const root = resolve(import.meta.dirname, '..', '..');

test('RulesEngine.solveStep handles multi-move snapback, edge chase, and wrong-move refutations', async () => {
  const wasmBytes = readFileSync(join(root, 'dist', 'rules.wasm'));
  const eng = await RulesEngine.fromBytes(wasmBytes);

  // 1) Multi-move snapback (s4-snapback 5x5)
  const setupSnapback = () => {
    eng.newGame(5, 15, 0);
    for (const [idx, color] of [
      [2, 2], [5, 2], [6, 2], [7, 2],
      [3, 1], [8, 1], [10, 1], [11, 1], [12, 1],
    ]) {
      eng.setStone(idx, color);
    }
    eng.setTurn(BLACK);
    eng.resetHistory();
  };

  setupSnapback();
  const s1 = eng.solveStep(1, GOAL_CAPTURE_TARGET, 2, 3, 2);
  assert.equal(s1.status, SOLVE_CONTINUE);
  assert.equal(s1.replyMove, 0);
  eng.play(1);
  eng.play(0);
  const s2 = eng.solveStep(1, GOAL_CAPTURE_TARGET, 2, 1, 2);
  assert.equal(s2.status, SOLVE_SOLVED);
  assert.equal(s2.replyMove, NO_MOVE);

  // Wrong move returns SOLVE_INCORRECT with a legal refutation move
  setupSnapback();
  const bad = eng.solveStep(20, GOAL_CAPTURE_TARGET, 2, 3, 2);
  assert.equal(bad.status, SOLVE_INCORRECT);
  assert.ok(bad.replyMove >= 0);

  // 2) Multi-move 7x7 edge chase
  eng.newGame(7, 15, 0);
  eng.setStone(9, 2);
  eng.setStone(16, 1);
  eng.setStone(8, 1);
  eng.setStone(1, 1);
  eng.setTurn(BLACK);
  eng.resetHistory();
  const ec1 = eng.solveStep(10, GOAL_CAPTURE_TARGET, 9, 3, 2);
  assert.equal(ec1.status, SOLVE_CONTINUE);
  assert.equal(ec1.replyMove, 2);
  eng.play(10);
  eng.play(2);
  const ec2 = eng.solveStep(3, GOAL_CAPTURE_TARGET, 9, 1, 2);
  assert.equal(ec2.status, SOLVE_SOLVED);

  // 3) Wrong move on atari save returns SOLVE_INCORRECT with White capturing target
  eng.newGame(5, 15, 0);
  eng.setStone(12, 1);
  eng.setStone(7, 2);
  eng.setStone(17, 2);
  eng.setStone(11, 2);
  eng.setTurn(BLACK);
  eng.resetHistory();
  const badSave = eng.solveStep(0, GOAL_SAVE_TARGET, 12, 3, 2);
  assert.equal(badSave.status, SOLVE_INCORRECT);
  assert.equal(badSave.replyMove, 13);
});

test('Problem bank has 200+ unique problems, 50+ multi-move, and all 4 categories', () => {
  const data = JSON.parse(readFileSync(join(root, 'web', 'data', 'problems.json'), 'utf8'));
  assert.ok(data.problems.length >= 200, `expected >= 200 problems, got ${data.problems.length}`);

  const ids = new Set();
  const cats = new Set();
  let multi = 0;
  for (const p of data.problems) {
    assert.equal(ids.has(p.id), false, `duplicate problem id ${p.id}`);
    ids.add(p.id);
    cats.add(p.category);
    if (p.multiMove) multi++;
    assert.ok(typeof p.motif === 'string' && p.motif.length > 0);
    assert.ok(p.maxDepth === 1 || p.maxDepth === 3 || p.maxDepth === 5);
  }
  assert.ok(multi >= 50, `expected >= 50 multi-move problems, got ${multi}`);
  for (const cat of ['capture', 'escape', 'tactics', 'life_death']) {
    assert.equal(cats.has(cat), true, `missing category ${cat}`);
  }
});

test('Stages 3-6 lessons each have at least 3 problem checks', () => {
  const data = JSON.parse(readFileSync(join(root, 'web', 'data', 'lessons.json'), 'utf8'));
  const stage3to6 = data.lessons.filter((l) => l.stage >= 3 && l.stage <= 6);
  assert.ok(stage3to6.length >= 10);
  for (const lesson of stage3to6) {
    assert.ok(
      lesson.problems.length >= 3,
      `Lesson ${lesson.id} (stage ${lesson.stage}) only has ${lesson.problems.length} problems`
    );
  }
});

test('computeMotifMastery computes new, practicing, solid, and mastered states', () => {
  const probs = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `cap-${i}`, category: 'capture', motif: 'atari_capture' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `esc-${i}`, category: 'escape', motif: 'atari_escape' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `eye-${i}`, category: 'tactics', motif: 'false_eye' })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `sn-${i}`, category: 'tactics', motif: 'snapback' })),
  ];

  const solved = [
    'cap-0', 'cap-1', 'cap-2', 'cap-3', 'cap-4', 'cap-5', // 6 solved + both lessons -> mastered
    'esc-0', 'esc-1', 'esc-2', // 3 solved + 1 lesson -> solid
    'eye-0', // 1 solved -> practicing
  ];
  const lessons = ['s1-capturing', 's1-atari'];

  const results = computeMotifMastery(probs, solved, lessons);
  const byId = Object.fromEntries(results.map((r) => [r.motif.id, r]));

  assert.equal(byId.atari_capture.status, 'mastered');
  assert.equal(byId.atari_escape.status, 'solid');
  assert.equal(byId.false_eye.status, 'practicing');
  assert.equal(byId.snapback.status, 'new');
});
