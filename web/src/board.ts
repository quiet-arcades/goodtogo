import { BLACK, EMPTY, WHITE, coordLabel } from './wasm.js';

export interface CapturedStone {
  idx: number;
  color: number;
}

export interface BoardArrow {
  from: number;
  to: number;
  kind?: 'best' | 'hint';
}

export interface BoardRenderOptions {
  size: number;
  grid: Uint8Array;
  liberties?: Uint8Array;
  territory?: Uint8Array | null;
  deadPoints?: Uint8Array | null;
  lastMove: number;
  ghostPoint: number;
  turn?: number;
  pulsePoints?: number[];
  showHelpers: boolean;
  highContrast: boolean;
  showCoords?: boolean;
  showMoveNumbers?: boolean;
  moveNumbers?: Map<number, number> | null;
  capturedPoints?: CapturedStone[];
  arrows?: BoardArrow[];
  disabled?: boolean;
  onSelectPoint: (idx: number) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const COORD_LETTERS = 'ABCDEFGHJKLMNOPQRST';
const CELL = 36;

interface MountedBoard {
  size: number;
  showCoords: boolean;
  pad: number;
  svg: SVGSVGElement;
  layerTerritory: SVGGElement;
  layerCaptures: SVGGElement;
  layerStones: SVGGElement;
  layerMarks: SVGGElement;
  layerHover: SVGGElement;
  layerArrows: SVGGElement;
  layerHits: SVGGElement;
  hoverCircle: SVGCircleElement;
  hits: SVGRectElement[];
  latestOpts: BoardRenderOptions;
  hoveredIdx: number;
}

const mountedBoards = new WeakMap<HTMLElement, MountedBoard>();

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function starPoints(size: number): number[] {
  const pts: number[] = [];
  const add = (r: number, c: number) => pts.push(r * size + c);
  if (size === 5) {
    add(2, 2);
  } else if (size === 7) {
    add(2, 2); add(2, 4); add(4, 2); add(4, 4); add(3, 3);
  } else if (size === 9) {
    add(2, 2); add(2, 6); add(6, 2); add(6, 6); add(4, 4);
  } else if (size === 13) {
    for (const r of [3, 6, 9]) for (const c of [3, 6, 9]) add(r, c);
  } else if (size === 19) {
    for (const r of [3, 9, 15]) for (const c of [3, 9, 15]) add(r, c);
  }
  return pts;
}

function hasAdjacent(grid: Uint8Array, size: number, r: number, c: number, color: number): boolean {
  if (r > 0 && grid[(r - 1) * size + c] === color) return true;
  if (r + 1 < size && grid[(r + 1) * size + c] === color) return true;
  if (c > 0 && grid[r * size + (c - 1)] === color) return true;
  if (c + 1 < size && grid[r * size + (c + 1)] === color) return true;
  return false;
}

function buildDefs(): SVGDefsElement {
  const defs = svgEl('defs');

  // Subtle mineral stone gradients (matching Quiet Goban logo-mark craft)
  const blackGrad = svgEl('radialGradient', { id: 'gtg-stone-black', cx: '34%', cy: '30%', r: '70%' });
  blackGrad.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#3E4452' }),
    svgEl('stop', { offset: '42%', 'stop-color': '#1F232A' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#111317' })
  );

  const whiteGrad = svgEl('radialGradient', { id: 'gtg-stone-white', cx: '34%', cy: '28%', r: '72%' });
  whiteGrad.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#FFFFFF' }),
    svgEl('stop', { offset: '68%', 'stop-color': '#FAF8F2' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#E6DFD0' })
  );

  const kayaSheen = svgEl('linearGradient', { id: 'gtg-board-sheen', x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
  kayaSheen.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#FFFFFF', 'stop-opacity': '0.12' }),
    svgEl('stop', { offset: '50%', 'stop-color': '#FFFFFF', 'stop-opacity': '0' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#1A1208', 'stop-opacity': '0.09' })
  );

  const bestMarker = svgEl('marker', {
    id: 'gtg-arrow-best',
    viewBox: '0 0 10 10',
    refX: '7',
    refY: '5',
    markerWidth: '5.5',
    markerHeight: '5.5',
    orient: 'auto-start-reverse',
  });
  bestMarker.appendChild(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'board-arrow-head-best' }));

  const hintMarker = svgEl('marker', {
    id: 'gtg-arrow-hint',
    viewBox: '0 0 10 10',
    refX: '7',
    refY: '5',
    markerWidth: '5.5',
    markerHeight: '5.5',
    orient: 'auto-start-reverse',
  });
  hintMarker.appendChild(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'board-arrow-head-hint' }));

  defs.append(blackGrad, whiteGrad, kayaSheen, bestMarker, hintMarker);
  return defs;
}

function updateHoverCircle(board: MountedBoard): void {
  const { hoverCircle, latestOpts, pad, size, hoveredIdx } = board;
  if (
    latestOpts.disabled ||
    hoveredIdx < 0 ||
    hoveredIdx >= size * size ||
    latestOpts.grid[hoveredIdx] !== EMPTY
  ) {
    hoverCircle.setAttribute('visibility', 'hidden');
    return;
  }
  const r = Math.floor(hoveredIdx / size);
  const c = hoveredIdx % size;
  const cx = pad + c * CELL;
  const cy = pad + r * CELL;
  hoverCircle.setAttribute('cx', String(cx));
  hoverCircle.setAttribute('cy', String(cy));
  hoverCircle.setAttribute('class', `hover-stone ${latestOpts.turn === WHITE ? 'hover-white' : 'hover-black'}`);
  hoverCircle.setAttribute('visibility', 'visible');
}

function createMountedBoard(container: HTMLElement, opts: BoardRenderOptions): MountedBoard {
  const size = opts.size;
  const showCoords = opts.showCoords !== false;
  const pad = showCoords ? 36 : 28;
  const boardSpan = (size - 1) * CELL;
  const total = boardSpan + pad * 2;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${total} ${total}`,
    class: 'go-board',
    role: 'grid',
    'aria-label': `${size} by ${size} Go board`,
  });

  svg.appendChild(buildDefs());

  const layerBase = svgEl('g', { class: 'layer-base' });
  layerBase.appendChild(svgEl('rect', { x: 0, y: 0, width: total, height: total, rx: 10, class: 'board-bg' }));
  layerBase.appendChild(svgEl('rect', { x: 0, y: 0, width: total, height: total, rx: 10, fill: 'url(#gtg-board-sheen)', 'pointer-events': 'none' }));

  // Grid lines
  for (let i = 0; i < size; i++) {
    const pos = pad + i * CELL;
    layerBase.appendChild(svgEl('line', { x1: pad, y1: pos, x2: pad + boardSpan, y2: pos, class: 'board-line' }));
    layerBase.appendChild(svgEl('line', { x1: pos, y1: pad, x2: pos, y2: pad + boardSpan, class: 'board-line' }));
  }

  // Rim coordinates (A–T skipping I, size..1)
  if (showCoords) {
    const fontSize = size >= 19 ? 10 : 11;
    const topY = pad - 20;
    const botY = pad + boardSpan + 24;
    const leftX = pad - 22;
    const rightX = pad + boardSpan + 22;
    for (let i = 0; i < size; i++) {
      const pos = pad + i * CELL;
      const colLabel = COORD_LETTERS[i] ?? '';
      const rowLabel = String(size - i);

      const t = svgEl('text', { x: pos, y: topY, 'font-size': fontSize, class: 'board-coord' });
      t.textContent = colLabel;
      const b = svgEl('text', { x: pos, y: botY, 'font-size': fontSize, class: 'board-coord' });
      b.textContent = colLabel;
      const l = svgEl('text', { x: leftX, y: pos, 'font-size': fontSize, class: 'board-coord' });
      l.textContent = rowLabel;
      const ri = svgEl('text', { x: rightX, y: pos, 'font-size': fontSize, class: 'board-coord' });
      ri.textContent = rowLabel;
      layerBase.append(t, b, l, ri);
    }
  }

  // Star points (hoshi)
  const starR = size >= 19 ? 2.6 : 3.2;
  for (const sp of starPoints(size)) {
    const r = Math.floor(sp / size);
    const c = sp % size;
    layerBase.appendChild(svgEl('circle', { cx: pad + c * CELL, cy: pad + r * CELL, r: starR, class: 'star-point' }));
  }

  const layerTerritory = svgEl('g', { class: 'layer-territory' });
  const layerCaptures = svgEl('g', { class: 'layer-captures' });
  const layerStones = svgEl('g', { class: 'layer-stones' });
  const layerMarks = svgEl('g', { class: 'layer-marks' });
  const layerHover = svgEl('g', { class: 'layer-hover' });
  const layerArrows = svgEl('g', { class: 'layer-arrows' });
  const layerHits = svgEl('g', { class: 'layer-hits' });

  const hoverCircle = svgEl('circle', {
    r: CELL * 0.43,
    class: 'hover-stone hover-black',
    visibility: 'hidden',
    'pointer-events': 'none',
  });
  layerHover.appendChild(hoverCircle);

  const board: MountedBoard = {
    size,
    showCoords,
    pad,
    svg,
    layerTerritory,
    layerCaptures,
    layerStones,
    layerMarks,
    layerHover,
    layerArrows,
    layerHits,
    hoverCircle,
    hits: [],
    latestOpts: opts,
    hoveredIdx: -1,
  };

  svg.addEventListener('pointerleave', () => {
    board.hoveredIdx = -1;
    updateHoverCircle(board);
  });

  // Persistent hit targets so keyboard focus survives moves
  for (let idx = 0; idx < size * size; idx++) {
    const r = Math.floor(idx / size);
    const c = idx % size;
    const cx = pad + c * CELL;
    const cy = pad + r * CELL;

    const hit = svgEl('rect', {
      x: cx - CELL * 0.48,
      y: cy - CELL * 0.48,
      width: CELL * 0.96,
      height: CELL * 0.96,
      fill: 'transparent',
      class: 'hit-target',
      tabindex: idx === 0 ? 0 : -1,
      role: 'gridcell',
      'data-idx': idx,
    });

    hit.addEventListener('pointerenter', (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      board.hoveredIdx = idx;
      updateHoverCircle(board);
    });

    hit.addEventListener('click', () => {
      if (!board.latestOpts.disabled) {
        board.latestOpts.onSelectPoint(idx);
      }
    });

    hit.addEventListener('keydown', (e: KeyboardEvent) => {
      let next = -1;
      if (e.key === 'ArrowRight' && c + 1 < size) next = idx + 1;
      else if (e.key === 'ArrowLeft' && c > 0) next = idx - 1;
      else if (e.key === 'ArrowDown' && r + 1 < size) next = idx + size;
      else if (e.key === 'ArrowUp' && r > 0) next = idx - size;
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!board.latestOpts.disabled) {
          board.latestOpts.onSelectPoint(idx);
        }
        return;
      }
      if (next >= 0) {
        e.preventDefault();
        const target = board.hits[next];
        if (target) {
          hit.setAttribute('tabindex', '-1');
          target.setAttribute('tabindex', '0');
          target.focus();
        }
      }
    });

    board.hits.push(hit);
    layerHits.appendChild(hit);
  }

  svg.append(layerBase, layerTerritory, layerCaptures, layerStones, layerMarks, layerHover, layerArrows, layerHits);
  container.replaceChildren(svg);
  mountedBoards.set(container, board);
  return board;
}

export function renderBoard(container: HTMLElement, opts: BoardRenderOptions): void {
  const showCoords = opts.showCoords !== false;
  let board = mountedBoards.get(container);

  if (
    !board ||
    board.size !== opts.size ||
    board.showCoords !== showCoords ||
    !container.contains(board.svg)
  ) {
    board = createMountedBoard(container, opts);
  } else {
    board.latestOpts = opts;
  }

  const {
    size,
    grid,
    liberties,
    territory,
    deadPoints,
    lastMove,
    ghostPoint,
    pulsePoints = [],
    showHelpers,
    highContrast,
    showMoveNumbers = false,
    moveNumbers = null,
    capturedPoints = [],
    arrows = [],
  } = opts;
  const { pad } = board;
  const pulseSet = new Set(pulsePoints);

  // Territory wash layer
  const terrNodes: Node[] = [];
  if (territory) {
    for (let idx = 0; idx < size * size; idx++) {
      if (territory[idx] !== EMPTY && grid[idx] === EMPTY) {
        const r = Math.floor(idx / size);
        const c = idx % size;
        const cx = pad + c * CELL;
        const cy = pad + r * CELL;
        terrNodes.push(
          svgEl('rect', {
            x: cx - CELL * 0.31,
            y: cy - CELL * 0.31,
            width: CELL * 0.62,
            height: CELL * 0.62,
            rx: 4,
            class: territory[idx] === BLACK ? 'terr-black' : 'terr-white',
          })
        );
      }
    }
  }
  board.layerTerritory.replaceChildren(...terrNodes);

  // Captured stones fade-out layer
  const capNodes: Node[] = [];
  for (const cap of capturedPoints) {
    if (cap.idx < 0 || cap.idx >= size * size || grid[cap.idx] !== EMPTY) continue;
    const r = Math.floor(cap.idx / size);
    const c = cap.idx % size;
    const cx = pad + c * CELL;
    const cy = pad + r * CELL;
    capNodes.push(
      svgEl('circle', {
        cx,
        cy,
        r: CELL * 0.43,
        class: `captured-ghost ${cap.color === BLACK ? 'captured-black' : 'captured-white'}`,
      })
    );
  }
  board.layerCaptures.replaceChildren(...capNodes);

  // Stones & teaching marks
  const stoneNodes: Node[] = [];
  const markNodes: Node[] = [];
  const stoneR = CELL * 0.44;
  const numFontSize = size >= 19 ? 9.5 : size >= 13 ? 11 : 12.5;

  for (let idx = 0; idx < size * size; idx++) {
    const r = Math.floor(idx / size);
    const c = idx % size;
    const cx = pad + c * CELL;
    const cy = pad + r * CELL;
    const stone = grid[idx];
    const libs = liberties ? liberties[idx] : 0;

    // Update accessible label in place without breaking focus
    const coord = coordLabel(size, idx);
    const desc =
      stone === EMPTY
        ? `${coord}, empty`
        : `${coord}, ${stone === BLACK ? 'black' : 'white'}, ${libs} ${libs === 1 ? 'liberty' : 'liberties'}`;
    board.hits[idx].setAttribute('aria-label', desc);

    if (stone === EMPTY) {
      if (showHelpers && (hasAdjacent(grid, size, r, c, BLACK) || hasAdjacent(grid, size, r, c, WHITE))) {
        markNodes.push(svgEl('circle', { cx, cy, r: 3.6, class: 'liberty-dot' }));
      }
      if (idx === ghostPoint) {
        markNodes.push(svgEl('circle', { cx, cy, r: CELL * 0.42, class: 'ghost-stone' }));
      } else if (pulseSet.has(idx)) {
        markNodes.push(svgEl('circle', { cx, cy, r: CELL * 0.28, class: 'target-pulse gtg-pulse' }));
      }
      continue;
    }

    const isDead = deadPoints ? deadPoints[idx] !== 0 : false;
    const isLast = idx === lastMove;

    if (!isDead) {
      stoneNodes.push(svgEl('circle', { cx: cx + 1.2, cy: cy + 2.0, r: stoneR, class: 'stone-shadow' }));
    }

    const st = svgEl('circle', {
      cx,
      cy,
      r: stoneR,
      fill: stone === BLACK ? 'url(#gtg-stone-black)' : 'url(#gtg-stone-white)',
      class: `${stone === BLACK ? 'stone-black' : 'stone-white'}${isDead ? ' dead-stone' : ''}${isLast ? ' stone-recent' : ''}`,
    });
    stoneNodes.push(st);

    if (isDead) {
      const d = CELL * 0.22;
      markNodes.push(
        svgEl('line', { x1: cx - d, y1: cy - d, x2: cx + d, y2: cy + d, class: 'dead-mark' }),
        svgEl('line', { x1: cx + d, y1: cy - d, x2: cx - d, y2: cy + d, class: 'dead-mark' })
      );
    }

    if (highContrast && !showMoveNumbers) {
      markNodes.push(
        svgEl('circle', { cx, cy, r: CELL * 0.18, class: stone === BLACK ? 'hc-ring-black' : 'hc-dot-white' })
      );
    }

    const moveNum = showMoveNumbers && moveNumbers ? moveNumbers.get(idx) : undefined;
    if (moveNum !== undefined) {
      const txt = svgEl('text', {
        x: cx,
        y: cy,
        'font-size': moveNum >= 100 ? numFontSize - 1.5 : numFontSize,
        class: stone === BLACK ? 'move-num-on-black' : 'move-num-on-white',
      });
      txt.textContent = String(moveNum);
      markNodes.push(txt);
    }

    if (showHelpers && libs === 1) {
      markNodes.push(svgEl('circle', { cx, cy, r: CELL * 0.48, class: 'atari-ring' }));
    }

    if (pulseSet.has(idx)) {
      markNodes.push(svgEl('circle', { cx, cy, r: CELL * 0.5, class: 'target-pulse gtg-pulse' }));
    }

    if (isLast) {
      if (moveNum !== undefined) {
        markNodes.push(svgEl('circle', { cx, cy, r: stoneR - 2.2, class: 'last-move-accent-ring' }));
      } else {
        markNodes.push(
          svgEl('circle', { cx, cy, r: CELL * 0.16, class: stone === BLACK ? 'last-move-on-black' : 'last-move-on-white' })
        );
      }
    }
  }

  board.layerStones.replaceChildren(...stoneNodes);
  board.layerMarks.replaceChildren(...markNodes);

  // Arrow overlay API (for Game Review / tactical hints)
  const arrowNodes: Node[] = [];
  for (const ar of arrows) {
    if (ar.from < 0 || ar.from >= size * size || ar.to < 0 || ar.to >= size * size || ar.from === ar.to) continue;
    const x1 = pad + (ar.from % size) * CELL;
    const y1 = pad + Math.floor(ar.from / size) * CELL;
    const x2 = pad + (ar.to % size) * CELL;
    const y2 = pad + Math.floor(ar.to / size) * CELL;
    const kind = ar.kind ?? 'best';
    arrowNodes.push(
      svgEl('line', {
        x1,
        y1,
        x2,
        y2,
        class: kind === 'hint' ? 'board-arrow-hint' : 'board-arrow-best',
        'marker-end': kind === 'hint' ? 'url(#gtg-arrow-hint)' : 'url(#gtg-arrow-best)',
      })
    );
  }
  board.layerArrows.replaceChildren(...arrowNodes);

  updateHoverCircle(board);
}
