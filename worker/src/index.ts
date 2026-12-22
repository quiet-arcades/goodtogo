import rulesWasm from './rules.wasm';
import problemsJson from '../../web/data/problems.json';
import { RulesEngine, PLAY_OK, coordLabel, tagsToConcepts } from '../../web/src/wasm.js';
import { filterCoachReply } from './filter.js';
import { callGemini } from './gemini.js';
import { selectVerifiedMoments, type ClientSwing, type ServerMoveTag } from './review-moments.js';
export { BudgetDO } from './budget.js';
export { RegistryDO } from './registry.js';
export { RoomDO } from './room.js';

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  BUDGET: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(req: Request): Promise<Response> };
  };
  REGISTRY: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(req: Request): Promise<Response> };
  };
  ROOM: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(req: Request): Promise<Response> };
  };
  GEMINI_API_KEY?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface ReviewRequest {
  size: number;
  komiX2: number;
  handicap: number;
  moves: number[];
  stage: number;
  voice: 'beginner' | 'club';
  eli5: boolean;
  swingMoves?: ClientSwing[];
}

interface ExplainRequest {
  problemId?: string;
  size: number;
  komiX2: number;
  handicap: number;
  moves: number[];
  moveIndex: number;
  voice: 'beginner' | 'club';
  eli5: boolean;
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function initEngine(): Promise<RulesEngine> {
  return RulesEngine.fromModule(rulesWasm as unknown as WebAssembly.Module);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      const ipHash = await sha256Hex(ip);
      const reg = env.REGISTRY.get(env.REGISTRY.idFromName('global-registry'));
      const regRes = await reg.fetch(
        new Request('https://registry/create', { method: 'POST', body: JSON.stringify({ ipHash }) })
      );
      const regData = (await regRes.json()) as { ok: boolean; code?: string; reason?: string };
      if (!regRes.ok || !regData.ok || !regData.code) {
        return Response.json(regData, { status: regRes.status });
      }
      const body = (await request.json()) as { size?: number; handicap?: number; clocksOn?: boolean };
      const creatorToken = crypto.randomUUID();
      const room = env.ROOM.get(env.ROOM.idFromName(regData.code));
      return room.fetch(
        new Request('https://room/init', {
          method: 'POST',
          body: JSON.stringify({
            cfg: {
              code: regData.code,
              size: body.size ?? 9,
              handicap: body.handicap ?? 0,
              clocksOn: Boolean(body.clocksOn),
            },
            creatorToken,
          }),
        })
      );
    }

    const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|ws))?$/i);
    if (roomMatch) {
      const code = roomMatch[1].toUpperCase();
      const sub = roomMatch[2] ?? '';
      const reg = env.REGISTRY.get(env.REGISTRY.idFromName('global-registry'));
      const lookup = await reg.fetch(new Request(`https://registry/lookup?code=${code}`));
      const { exists } = (await lookup.json()) as { exists: boolean };
      if (!exists) {
        return Response.json({ ok: false, reason: 'room_not_found' }, { status: 404 });
      }
      const room = env.ROOM.get(env.ROOM.idFromName(code));
      if (sub === 'join' && request.method === 'POST') {
        return room.fetch(new Request('https://room/join', { method: 'POST' }));
      }
      if (sub === 'ws') {
        const wsUrl = new URL('https://room/ws');
        wsUrl.search = url.search;
        return room.fetch(new Request(wsUrl.toString(), request));
      }
      return Response.json({ ok: true, code });
    }

    if (!url.pathname.startsWith('/api/coach/')) {
      return env.ASSETS.fetch(request);
    }

    if (request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405 });
    }

    const email = request.headers.get('Cf-Access-Authenticated-User-Email');
    if (!email || !env.GEMINI_API_KEY) {
      return Response.json({ ok: false, fallback: true, reason: 'auth_or_key_missing' }, { status: 403 });
    }

    const userHash = await sha256Hex(email.toLowerCase().trim());
    const budgetStub = env.BUDGET.get(env.BUDGET.idFromName('global-budget'));
    const kind = url.pathname.endsWith('/review') ? 'review' : 'explain';
    const reservedCents = kind === 'review' ? 2 : 1;

    const engine = await initEngine();

    if (kind === 'review') {
      const body = (await request.json()) as ReviewRequest;
      if (!Array.isArray(body.moves) || body.moves.length === 0 || body.moves.length > 400) {
        return Response.json({ ok: false, reason: 'invalid_moves' }, { status: 400 });
      }

      engine.newGame(body.size, body.komiX2, 0);
      if (body.handicap >= 2) engine.setupHandicap(body.handicap);

      const allMoveTags: ServerMoveTag[] = [];
      for (let i = 0; i < body.moves.length; i++) {
        const mv = body.moves[i];
        const colour: 'B' | 'W' = engine.turn === 1 ? 'B' : 'W';
        const tagFlags = mv >= 0 ? engine.detectCoachTags(mv) : 0;
        if (engine.play(mv) !== PLAY_OK) {
          return Response.json({ ok: false, reason: 'illegal_move_in_replay' }, { status: 400 });
        }
        const concepts = tagsToConcepts(tagFlags);
        allMoveTags.push({
          ply: i,
          colour,
          point: coordLabel(body.size, mv),
          tags: concepts.map((c) => c.tag),
        });
      }

      const verifiedMoments = selectVerifiedMoments(allMoveTags, body.swingMoves, 3);
      const allowedTags = Array.from(new Set(verifiedMoments.flatMap((m) => m.tags)));
      if (allowedTags.length === 0) allowedTags.push('general');

      // Strip raw coordinates before sending to Gemini (filter rejects coordinates).
      const keyMoments = verifiedMoments.map((m) => ({
        n: m.ply + 1,
        colour: m.colour,
        tags: m.tags,
        ...(m.leadBefore !== undefined ? { leadBefore: m.leadBefore } : {}),
        ...(m.leadAfter !== undefined ? { leadAfter: m.leadAfter } : {}),
      }));

      const resvRes = await budgetStub.fetch(
        new Request('https://budget/reserve', {
          method: 'POST',
          body: JSON.stringify({ userHash, kind: 'review', reservedCents }),
        })
      );
      if (!resvRes.ok) {
        return Response.json({ ok: false, fallback: true, reason: 'budget_cap' }, { status: 429 });
      }
      const { reservationId } = (await resvRes.json()) as { reservationId: string };

      const voiceDesc =
        body.eli5 || body.voice === 'beginner'
          ? 'Beginner (one simple idea, no Go jargon)'
          : 'Club (concise tactical explanation)';
      const prompt = `You are a Go coach. Voice: ${voiceDesc}. Stage: ${body.stage}.
Allowed concept tags: ${allowedTags.join(', ')}.
Key moments (move numbers and detected tags only): ${JSON.stringify(keyMoments)}.
Rules: NEVER mention board coordinates (like D4 or (3,4)). Use placeholders like {p1} if referring to a point. Only pick a concept from the allowed tags (or "general"). Keep summary and idea under 2 sentences each.`;

      let settled = false;
      const runAndSettle = async () => {
        try {
          const ai = await callGemini(env.GEMINI_API_KEY!, prompt);
          if (!ai.ok) {
            await budgetStub.fetch(
              new Request('https://budget/settle', {
                method: 'POST',
                body: JSON.stringify({ reservationId, actualCents: 0 }),
              })
            );
            settled = true;
            return { ok: false as const, fallback: true, reason: `upstream_${ai.status}` };
          }
          const checked = filterCoachReply(ai.data, allowedTags);
          await budgetStub.fetch(
            new Request('https://budget/settle', {
              method: 'POST',
              body: JSON.stringify({ reservationId, actualCents: reservedCents }),
            })
          );
          settled = true;
          if (!checked.ok) {
            return { ok: false as const, fallback: true, reason: checked.reason };
          }
          return { ok: true as const, source: 'ai', label: 'Written by AI', reply: checked.reply };
        } finally {
          if (!settled) {
            await budgetStub.fetch(
              new Request('https://budget/settle', {
                method: 'POST',
                body: JSON.stringify({ reservationId, actualCents: reservedCents }),
              })
            );
          }
        }
      };

      const p = runAndSettle();
      ctx.waitUntil(p);
      const result = await p;
      return Response.json(result, { status: 200 });
    }

    // Explain this move
    const body = (await request.json()) as ExplainRequest;
    let allowedTags = ['general'];
    if (body.problemId) {
      const found = (problemsJson as { problems: Array<{ id: string; size: number; stones: [number, number][]; turn: number; acceptedMoves: number[] }> }).problems.find(
        (p) => p.id === body.problemId
      );
      if (!found) {
        return Response.json({ ok: false, reason: 'unknown_problem' }, { status: 400 });
      }
      engine.newGame(found.size, 15, 0);
      for (const [idx, color] of found.stones) engine.setStone(idx, color);
      engine.setTurn(found.turn);
      engine.resetHistory();
      const flags = engine.detectCoachTags(found.acceptedMoves[0]);
      const concepts = tagsToConcepts(flags);
      if (concepts.length > 0) allowedTags = concepts.map((c) => c.tag);
    } else if (Array.isArray(body.moves) && body.moves.length > 0 && body.moves.length <= 400) {
      engine.newGame(body.size, body.komiX2, 0);
      if (body.handicap >= 2) engine.setupHandicap(body.handicap);
      const targetIdx = Math.min(Math.max(0, body.moveIndex), body.moves.length - 1);
      for (let i = 0; i <= targetIdx; i++) {
        const mv = body.moves[i];
        if (i === targetIdx && mv >= 0) {
          const concepts = tagsToConcepts(engine.detectCoachTags(mv));
          if (concepts.length > 0) allowedTags = concepts.map((c) => c.tag);
        }
        if (engine.play(mv) !== PLAY_OK) {
          return Response.json({ ok: false, reason: 'illegal_move_in_replay' }, { status: 400 });
        }
      }
    } else {
      return Response.json({ ok: false, reason: 'invalid_explain_request' }, { status: 400 });
    }

    const resvRes = await budgetStub.fetch(
      new Request('https://budget/reserve', {
        method: 'POST',
        body: JSON.stringify({ userHash, kind: 'explain', reservedCents }),
      })
    );
    if (!resvRes.ok) {
      return Response.json({ ok: false, fallback: true, reason: 'budget_cap' }, { status: 429 });
    }
    const { reservationId } = (await resvRes.json()) as { reservationId: string };

    const voiceDesc = body.eli5 || body.voice === 'beginner' ? 'Beginner (simple, no jargon)' : 'Club';
    const prompt = `Explain this Go move in 1-2 short sentences. Voice: ${voiceDesc}. Allowed concept tags: ${allowedTags.join(', ')}. NEVER mention board coordinates; use {p1} if needed.`;
    const p = (async () => {
      const ai = await callGemini(env.GEMINI_API_KEY!, prompt);
      if (!ai.ok) {
        await budgetStub.fetch(
          new Request('https://budget/settle', {
            method: 'POST',
            body: JSON.stringify({ reservationId, actualCents: 0 }),
          })
        );
        return { ok: false, fallback: true, reason: `upstream_${ai.status}` };
      }
      const checked = filterCoachReply(ai.data, allowedTags);
      await budgetStub.fetch(
        new Request('https://budget/settle', {
          method: 'POST',
          body: JSON.stringify({ reservationId, actualCents: reservedCents }),
        })
      );
      if (!checked.ok) return { ok: false, fallback: true, reason: checked.reason };
      return { ok: true, source: 'ai', label: 'Written by AI', reply: checked.reply };
    })();
    ctx.waitUntil(p);
    return Response.json(await p, { status: 200 });
  },
};
