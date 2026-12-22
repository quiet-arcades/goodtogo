// Self-contained SGF (FF[4]) codec for Good to Go.
// Supports 5, 7, 9, 13, 19 boards, komi, handicap stones (2..9), and main-line moves.

const VALID_SIZES = new Set([5, 7, 9, 13, 19]);
const PASS_POINT = -1;

export interface SgfGame {
  size: number;
  komiX2: number;
  handicap: number;
  blackName?: string;
  whiteName?: string;
  result?: string;
  moves: number[]; // point indices or -1 for pass
}

function escapeSgfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\]/g, '\\]');
}

export function pointToSgf(size: number, idx: number): string {
  if (idx === PASS_POINT || idx < 0 || idx >= size * size) return '';
  const r = Math.floor(idx / size);
  const c = idx % size;
  const col = String.fromCharCode(97 + c);
  const row = String.fromCharCode(97 + r);
  return `${col}${row}`;
}

export function sgfToPoint(size: number, coord: string): number {
  const s = coord.trim().toLowerCase();
  if (s === '') return PASS_POINT;
  if (size === 19 && s === 'tt') return PASS_POINT;
  if (s.length !== 2) {
    throw new Error(`Invalid SGF coordinate: "${coord}"`);
  }
  const c = s.charCodeAt(0) - 97;
  const r = s.charCodeAt(1) - 97;
  if (c < 0 || c >= size || r < 0 || r >= size) {
    throw new Error(`SGF coordinate out of bounds for ${size}x${size}: "${coord}"`);
  }
  return r * size + c;
}

function handicapPoints(size: number, stones: number): number[] {
  const n = Math.max(2, Math.min(9, stones));
  let lo: number, mid: number, hi: number;
  switch (size) {
    case 5:
      lo = 1; mid = 2; hi = 3;
      break;
    case 7:
      lo = 2; mid = 3; hi = 4;
      break;
    case 9:
      lo = 2; mid = 4; hi = 6;
      break;
    case 13:
      lo = 3; mid = 6; hi = 9;
      break;
    case 19:
      lo = 3; mid = 9; hi = 15;
      break;
    default:
      lo = 2; mid = Math.floor(size / 2); hi = size - 3;
  }
  const pt = (r: number, c: number) => r * size + c;
  const tr = pt(lo, hi);
  const bl = pt(hi, lo);
  const br = pt(hi, hi);
  const tl = pt(lo, lo);
  const ce = pt(mid, mid);
  const le = pt(mid, lo);
  const ri = pt(mid, hi);
  const tp = pt(lo, mid);
  const bt = pt(hi, mid);

  switch (n) {
    case 2: return [tr, bl];
    case 3: return [tr, bl, br];
    case 4: return [tr, bl, br, tl];
    case 5: return [tr, bl, br, tl, ce];
    case 6: return [tr, bl, br, tl, le, ri];
    case 7: return [tr, bl, br, tl, le, ri, ce];
    case 8: return [tr, bl, br, tl, le, ri, tp, bt];
    default: return [tr, bl, br, tl, le, ri, tp, bt, ce];
  }
}

export function toSgf(game: SgfGame): string {
  if (!VALID_SIZES.has(game.size)) {
    throw new Error(`Unsupported board size: ${game.size}`);
  }
  const props: string[] = [
    'FF[4]',
    'GM[1]',
    'CA[UTF-8]',
    'AP[GoodToGo]',
    `SZ[${game.size}]`,
    `KM[${game.komiX2 / 2}]`,
  ];
  if (game.handicap >= 2) {
    const ha = Math.min(9, game.handicap);
    const ab = handicapPoints(game.size, ha)
      .map((idx) => `[${pointToSgf(game.size, idx)}]`)
      .join('');
    props.push(`HA[${ha}]AB${ab}`);
  }
  if (game.blackName) props.push(`PB[${escapeSgfText(game.blackName)}]`);
  if (game.whiteName) props.push(`PW[${escapeSgfText(game.whiteName)}]`);
  if (game.result) props.push(`RE[${escapeSgfText(game.result)}]`);

  const nodes: string[] = [`;${props.join('')}`];
  let color: 'B' | 'W' = game.handicap >= 2 ? 'W' : 'B';
  for (const mv of game.moves) {
    nodes.push(`;${color}[${pointToSgf(game.size, mv)}]`);
    color = color === 'B' ? 'W' : 'B';
  }
  return `(${nodes.join('')})`;
}

interface ParsedNode {
  props: Record<string, string[]>;
}

function parseMainLineNodes(sgf: string): ParsedNode[] {
  const src = sgf.trim();
  if (!src.startsWith('(')) {
    throw new Error('Invalid SGF: must start with "("');
  }
  let pos = 1;
  const nodes: ParsedNode[] = [];

  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };

  while (pos < src.length) {
    skipWs();
    const ch = src[pos];
    if (ch === ')' || ch === '(') {
      // Stop at end of main line or first variation branch.
      break;
    }
    if (ch !== ';') {
      throw new Error(`Invalid SGF syntax near character ${pos}`);
    }
    pos++;
    const props: Record<string, string[]> = {};

    while (pos < src.length) {
      skipWs();
      if (pos >= src.length || src[pos] === ';' || src[pos] === ')' || src[pos] === '(') {
        break;
      }
      // Read property identifier (letters)
      let ident = '';
      while (pos < src.length && /[A-Za-z]/.test(src[pos])) {
        ident += src[pos++];
      }
      if (!ident) {
        throw new Error(`Invalid SGF property near character ${pos}`);
      }
      ident = ident.toUpperCase();
      const values: string[] = [];
      skipWs();
      if (src[pos] !== '[') {
        throw new Error(`SGF property ${ident} missing "["`);
      }
      while (pos < src.length) {
        skipWs();
        if (src[pos] !== '[') break;
        pos++; // consume '['
        let val = '';
        while (pos < src.length) {
          const c = src[pos++];
          if (c === '\\' && pos < src.length) {
            val += src[pos++];
          } else if (c === ']') {
            break;
          } else {
            val += c;
          }
        }
        values.push(val);
      }
      props[ident] = (props[ident] ?? []).concat(values);
    }

    nodes.push({ props });
  }

  if (nodes.length === 0) {
    throw new Error('Invalid SGF: contains no game nodes');
  }
  return nodes;
}

export function fromSgf(sgf: string): SgfGame {
  const nodes = parseMainLineNodes(sgf);
  const root = nodes[0].props;

  const szRaw = root.SZ?.[0];
  const size = szRaw ? Number.parseInt(szRaw, 10) : 19;
  if (!Number.isInteger(size) || !VALID_SIZES.has(size)) {
    throw new Error(`Unsupported SGF board size: ${szRaw ?? 'missing'}`);
  }

  const haRaw = root.HA?.[0];
  const handicap = haRaw ? Number.parseInt(haRaw, 10) : 0;
  if (!Number.isInteger(handicap) || handicap < 0 || handicap > 9 || handicap === 1) {
    throw new Error(`Invalid SGF handicap: ${haRaw}`);
  }

  const kmRaw = root.KM?.[0];
  let komiX2 = handicap >= 2 ? 1 : 15;
  if (kmRaw !== undefined) {
    const km = Number.parseFloat(kmRaw);
    if (!Number.isFinite(km) || km < -50 || km > 100) {
      throw new Error(`Invalid SGF komi: ${kmRaw}`);
    }
    komiX2 = Math.round(km * 2);
  }

  const moves: number[] = [];
  for (let i = 1; i < nodes.length; i++) {
    const p = nodes[i].props;
    if (p.B !== undefined) {
      moves.push(sgfToPoint(size, p.B[0] ?? ''));
    } else if (p.W !== undefined) {
      moves.push(sgfToPoint(size, p.W[0] ?? ''));
    }
  }

  return {
    size,
    komiX2,
    handicap,
    blackName: root.PB?.[0],
    whiteName: root.PW?.[0],
    result: root.RE?.[0],
    moves,
  };
}
