import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { computeLiveClocks, formatClockMs, roomToArchivedGame } from '../src/room-helpers.ts';
import { clearActiveRoom, defaultState, exportStateJson, setActiveRoom } from '../src/storage.ts';

const root = resolve(import.meta.dirname, '..', '..');

test('computeLiveClocks ticks active side only, clamps at 0, and respects low-time threshold', () => {
  const base = { phase: 'playing', clocksOn: true, turn: 1, blackMs: 70_000, whiteMs: 120_000 };
  const c1 = computeLiveClocks(base, 1000, 16_000);
  assert.equal(c1.blackMs, 55_000);
  assert.equal(c1.whiteMs, 120_000);
  assert.equal(c1.lowBlack, true);
  assert.equal(c1.lowWhite, false);

  // Clamps at 0
  const c2 = computeLiveClocks(base, 1000, 999_000);
  assert.equal(c2.blackMs, 0);
  assert.equal(c2.lowBlack, true);

  // Pauses when not playing or clocks off
  const c3 = computeLiveClocks({ ...base, phase: 'marking' }, 1000, 20_000);
  assert.equal(c3.blackMs, 70_000);
  const c4 = computeLiveClocks({ ...base, clocksOn: false }, 1000, 20_000);
  assert.equal(c4.blackMs, 70_000);
});

test('formatClockMs formats M:SS cleanly', () => {
  assert.equal(formatClockMs(600_000), '10:00');
  assert.equal(formatClockMs(65_400), '1:05');
  assert.equal(formatClockMs(-500), '0:00');
});

test('roomToArchivedGame converts finished room snapshots into ArchivedGame entries', () => {
  const archived = roomToArchivedGame(
    {
      code: 'ABC234',
      size: 9,
      komiX2: 15,
      handicap: 0,
      moves: [20, 60, -1, -1],
      winner: 1,
      score: { black: 44, white: 36.5 },
    },
    1
  );
  assert.equal(archived.id, 'room-ABC234-4');
  assert.equal(archived.mode, 'shared');
  assert.equal(archived.size, 9);
  assert.equal(archived.blackName, 'You (Black)');
  assert.equal(archived.whiteName, 'Friend (White)');
  assert.equal(archived.blackScore, 44);
  assert.equal(archived.whiteScore, 36.5);
  assert.deepEqual(archived.moves, [20, 60, -1, -1]);
});

test('setActiveRoom, clearActiveRoom, and exportStateJson strip private seat tokens', () => {
  const s = defaultState();
  assert.equal(s.activeRoom, null);
  setActiveRoom(s, { code: 'QWE456', seat: 2, token: 'secret-seat-token', updatedAt: 1234 });
  assert.equal(s.activeRoom?.code, 'QWE456');

  const exported = JSON.parse(exportStateJson(s));
  assert.equal(exported.activeRoom, null);

  clearActiveRoom(s);
  assert.equal(s.activeRoom, null);
});

test('web/index.html enforces no-referrer, strict CSP, manifest, and no external scripts', () => {
  const html = readFileSync(join(root, 'web', 'index.html'), 'utf8');
  assert.match(html, /name="referrer"\s+content="no-referrer"/);
  assert.match(html, /worker-src 'self'/);
  assert.match(html, /'wasm-unsafe-eval'/);
  assert.match(html, /rel="manifest"\s+href="\.\/manifest\.webmanifest"/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/i);
});
