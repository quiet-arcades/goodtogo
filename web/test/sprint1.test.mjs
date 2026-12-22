import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { EngineWorkerClient } from '../src/engine-client.ts';
import { defaultState } from '../src/storage.ts';
import { RulesEngine, PLAY_OK } from '../src/wasm.ts';

const root = resolve(import.meta.dirname, '..', '..');

test('Engine worker bundle is built and cached by the service worker', () => {
  const workerPath = join(root, 'dist', 'engine-worker.js');
  assert.equal(existsSync(workerPath), true, 'dist/engine-worker.js should exist');
  const sw = readFileSync(join(root, 'dist', 'sw.js'), 'utf8');
  assert.match(sw, /\.\/engine-worker\.js/);
});

test('CSP permits same-origin module workers and wasm-unsafe-eval', () => {
  const html = readFileSync(join(root, 'web', 'index.html'), 'utf8');
  assert.match(html, /worker-src 'self'/);
  assert.match(html, /'wasm-unsafe-eval'/);
});

test('Default user state enables board coordinates and hides move numbers', () => {
  const s = defaultState();
  assert.equal(s.showCoords, true);
  assert.equal(s.showMoveNumbers, false);
});

test('EngineWorkerClient fallback runs chooseMoveGTG and estimateOwnership via rules.wasm', async () => {
  const wasmBytes = readFileSync(join(root, 'dist', 'rules.wasm'));
  const eng = await RulesEngine.fromBytes(wasmBytes);
  const client = new EngineWorkerClient(eng);

  const input = {
    size: 7,
    komiX2: 15,
    captureTarget: 0,
    handicap: 0,
    moves: [24, 16],
  };

  const mv = await client.chooseMoveGTG(input, 4, 123);
  eng.newGame(input.size, input.komiX2, input.captureTarget);
  for (const m of input.moves) eng.play(m);
  assert.equal(eng.isLegal(mv), PLAY_OK);

  const est = await client.estimateOwnership(input, 24, 456);
  assert.equal(est.ownership.length, 49);
  assert.equal(typeof est.lead, 'number');

  client.dispose();
});
