// Self-contained helper for selecting verified key-moment swings for the AI coach.
// Server-recomputed colour, point, and concept tags always win; client-provided
// lead swings are strictly clamped and used only to pick which plies to discuss.

export interface ServerMoveTag {
  ply: number;
  colour: 'B' | 'W';
  point: string;
  tags: string[];
}

export interface ClientSwing {
  ply: number;
  leadBefore: number;
  leadAfter: number;
}

export interface VerifiedMoment {
  ply: number;
  colour: 'B' | 'W';
  point: string;
  tags: string[];
  leadBefore?: number;
  leadAfter?: number;
}

function clampLead(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const clamped = Math.max(-400, Math.min(400, v));
  return Math.round(clamped * 2) / 2;
}

export function selectVerifiedMoments(
  allMoveTags: ServerMoveTag[],
  clientSwings?: ClientSwing[],
  maxCount = 3
): VerifiedMoment[] {
  const byPly = new Map<number, ServerMoveTag>();
  for (const t of allMoveTags) {
    byPly.set(t.ply, t);
  }

  if (Array.isArray(clientSwings) && clientSwings.length > 0) {
    const picked: VerifiedMoment[] = [];
    const seen = new Set<number>();
    for (const sw of clientSwings) {
      if (!sw || !Number.isInteger(sw.ply) || seen.has(sw.ply)) continue;
      const serverTag = byPly.get(sw.ply);
      if (!serverTag) continue;
      seen.add(sw.ply);
      picked.push({
        ply: serverTag.ply,
        colour: serverTag.colour,
        point: serverTag.point,
        tags: [...serverTag.tags],
        leadBefore: clampLead(sw.leadBefore),
        leadAfter: clampLead(sw.leadAfter),
      });
      if (picked.length >= maxCount) break;
    }
    if (picked.length > 0) {
      return picked;
    }
  }

  // Fallback: last `maxCount` tagged moves from server replay.
  const tagged = allMoveTags.filter((m) => m.tags.length > 0);
  const source = tagged.length > 0 ? tagged : allMoveTags;
  return source.slice(-maxCount).map((m) => ({
    ply: m.ply,
    colour: m.colour,
    point: m.point,
    tags: [...m.tags],
  }));
}
