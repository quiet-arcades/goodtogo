// Self-contained calm Skill / Motif Mastery calculator for Good to Go.
// No streaks, XP, or timers — only steady progress across concepts and puzzles.

export type MotifStatus = 'new' | 'practicing' | 'solid' | 'mastered';

export interface MotifDefinition {
  id: string;
  label: string;
  description: string;
  lessonIds: string[];
  problemMotifs: string[];
  problemFilter: 'capture' | 'escape' | 'tactics' | 'life_death';
}

export interface MasteryProblemRef {
  id: string;
  category?: string;
  motif?: string;
}

export interface MotifMastery {
  motif: MotifDefinition;
  status: MotifStatus;
  lessonsDone: number;
  lessonsTotal: number;
  solvedCount: number;
  totalCount: number;
  progressPct: number;
  nextLessonId: string | null;
}

export const MOTIFS: MotifDefinition[] = [
  {
    id: 'atari_capture',
    label: 'Capturing & Atari',
    description: 'Spot 1-liberty groups and take stones cleanly.',
    lessonIds: ['s1-capturing', 's1-atari'],
    problemMotifs: ['atari_capture'],
    problemFilter: 'capture',
  },
  {
    id: 'atari_escape',
    label: 'Saving & Connecting',
    description: 'Keep weak stones breathing and join friendly groups.',
    lessonIds: ['s1-atari', 's2-connecting'],
    problemMotifs: ['atari_escape', 'connect_cut'],
    problemFilter: 'escape',
  },
  {
    id: 'false_eye',
    label: 'Eyes & False Eyes',
    description: 'Tell real two-eye life apart from breakable false eyes.',
    lessonIds: ['s2-two-eyes', 's4-false-eye'],
    problemMotifs: ['false_eye'],
    problemFilter: 'tactics',
  },
  {
    id: 'edge_chase',
    label: 'Ladders, Nets & Edge Squeeze',
    description: 'Herd enemy stones toward the edge or close loose nets.',
    lessonIds: ['s4-ladders', 's4-nets'],
    problemMotifs: ['edge_chase', 'net_ladder'],
    problemFilter: 'tactics',
  },
  {
    id: 'snapback',
    label: 'Snapbacks, Throw-ins & Ko',
    description: 'Use calm sacrifices and ko rules to flip a local fight.',
    lessonIds: ['s4-snapback', 's4-ko'],
    problemMotifs: ['snapback', 'throw_in'],
    problemFilter: 'tactics',
  },
  {
    id: 'life_death',
    label: 'Life, Death & Whole-Board',
    description: 'Read local vital points, capture races, and openings.',
    lessonIds: ['s3-habits', 's5-corners', 's5-reading', 's6-opening13'],
    problemMotifs: ['life_death'],
    problemFilter: 'life_death',
  },
];

export function statusLabel(status: MotifStatus): string {
  switch (status) {
    case 'mastered':
      return 'Mastered';
    case 'solid':
      return 'Solid';
    case 'practicing':
      return 'Practicing';
    default:
      return 'New';
  }
}

export function computeMotifMastery(
  problems: MasteryProblemRef[],
  solvedProblemIds: string[],
  completedLessonIds: string[]
): MotifMastery[] {
  const solvedSet = new Set(solvedProblemIds);
  const doneLessonSet = new Set(completedLessonIds);

  return MOTIFS.map((motif) => {
    const matchingProblems = problems.filter((p) => {
      if (p.motif) return motif.problemMotifs.includes(p.motif);
      return p.category === motif.problemFilter;
    });

    const totalCount = matchingProblems.length;
    const solvedCount = matchingProblems.reduce((acc, p) => acc + (solvedSet.has(p.id) ? 1 : 0), 0);

    const lessonsTotal = motif.lessonIds.length;
    const lessonsDone = motif.lessonIds.reduce((acc, id) => acc + (doneLessonSet.has(id) ? 1 : 0), 0);
    const nextLessonId = motif.lessonIds.find((id) => !doneLessonSet.has(id)) ?? motif.lessonIds[0] ?? null;

    let status: MotifStatus = 'new';
    const allLessonsDone = lessonsTotal > 0 && lessonsDone === lessonsTotal;
    if (allLessonsDone && (solvedCount >= 6 || (totalCount > 0 && solvedCount / totalCount >= 0.5))) {
      status = 'mastered';
    } else if (lessonsDone >= 1 && solvedCount >= 3) {
      status = 'solid';
    } else if (lessonsDone >= 1 || solvedCount >= 1) {
      status = 'practicing';
    }

    const lessonFrac = lessonsTotal > 0 ? lessonsDone / lessonsTotal : 0;
    const puzzleTarget = totalCount > 0 ? Math.min(totalCount, 12) : 1;
    const puzzleFrac = Math.min(1, solvedCount / puzzleTarget);
    const progressPct = Math.round(((lessonFrac + puzzleFrac) / 2) * 100);

    return {
      motif,
      status,
      lessonsDone,
      lessonsTotal,
      solvedCount,
      totalCount,
      progressPct,
      nextLessonId,
    };
  });
}
