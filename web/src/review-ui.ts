// Evaluation graph SVG and grade presentation helpers for Sprint 2 Game Review.

import type { MoveGrade, PlyAnalysis } from './review-types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

export interface GradeMeta {
  label: string;
  short: string;
  cls: string;
}

export function gradeMeta(grade: MoveGrade): GradeMeta {
  switch (grade) {
    case 'best':
      return { label: 'Best', short: '!', cls: 'grade-best' };
    case 'good':
      return { label: 'Good', short: 'ok', cls: 'grade-good' };
    case 'inaccuracy':
      return { label: 'Inaccuracy', short: '?!', cls: 'grade-inaccuracy' };
    case 'mistake':
      return { label: 'Mistake', short: '?', cls: 'grade-mistake' };
    case 'blunder':
      return { label: 'Blunder', short: '??', cls: 'grade-blunder' };
  }
}

export function renderEvalGraph(
  leadCurve: number[],
  currentPly: number, // 0..leadCurve.length-1 (0 = start, i = after move i-1)
  topSwings: PlyAnalysis[],
  onSelectPly: (curveIdx: number) => void
): SVGSVGElement {
  const W = 360;
  const H = 110;
  const padX = 12;
  const padY = 12;
  const plotW = W - padX * 2;
  const plotH = H - padY * 2;
  const midY = padY + plotH / 2;
  const CLAMP = 25;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'eval-graph',
    role: 'img',
    'aria-label': 'Evaluation graph showing estimated score lead across moves',
  });

  const n = Math.max(1, leadCurve.length);
  const xAt = (idx: number) => (n <= 1 ? padX + plotW / 2 : padX + (idx / (n - 1)) * plotW);
  const yAt = (lead: number) => {
    const c = Math.max(-CLAMP, Math.min(CLAMP, lead));
    return midY - (c / CLAMP) * (plotH / 2);
  };

  // Background bands (Black top, White bottom)
  svg.appendChild(
    svgEl('rect', { x: padX, y: padY, width: plotW, height: plotH / 2, class: 'eval-bg-black' })
  );
  svg.appendChild(
    svgEl('rect', { x: padX, y: midY, width: plotW, height: plotH / 2, class: 'eval-bg-white' })
  );

  // Midline (even)
  svg.appendChild(
    svgEl('line', { x1: padX, y1: midY, x2: padX + plotW, y2: midY, class: 'eval-midline' })
  );

  if (leadCurve.length > 0) {
    const pts: string[] = [];
    for (let i = 0; i < leadCurve.length; i++) {
      pts.push(`${xAt(i).toFixed(1)},${yAt(leadCurve[i]).toFixed(1)}`);
    }

    // Filled area to midline
    const firstX = xAt(0).toFixed(1);
    const lastX = xAt(leadCurve.length - 1).toFixed(1);
    const areaD = `M ${firstX},${midY} L ${pts.join(' L ')} L ${lastX},${midY} Z`;
    svg.appendChild(svgEl('path', { d: areaD, class: 'eval-area' }));

    // Lead line
    svg.appendChild(svgEl('polyline', { points: pts.join(' '), class: 'eval-line' }));

    // Top-3 swing markers
    for (const sw of topSwings) {
      const curveIdx = Math.min(leadCurve.length - 1, sw.ply + 1);
      const cx = xAt(curveIdx);
      const cy = yAt(leadCurve[curveIdx]);
      const meta = gradeMeta(sw.grade);
      const marker = svgEl('circle', {
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: 4.5,
        class: `eval-swing-dot ${meta.cls}`,
      });
      const title = svgEl('title');
      title.textContent = `Move ${sw.ply + 1}: ${meta.label} (-${sw.swing.toFixed(1)} pts)`;
      marker.appendChild(title);
      svg.appendChild(marker);
    }

    // Current position cursor
    const safeIdx = Math.max(0, Math.min(leadCurve.length - 1, currentPly));
    const curX = xAt(safeIdx);
    const curY = yAt(leadCurve[safeIdx]);
    svg.appendChild(
      svgEl('line', {
        x1: curX.toFixed(1),
        y1: padY,
        x2: curX.toFixed(1),
        y2: padY + plotH,
        class: 'eval-cursor-line',
      })
    );
    svg.appendChild(
      svgEl('circle', { cx: curX.toFixed(1), cy: curY.toFixed(1), r: 4, class: 'eval-cursor-dot' })
    );
  }

  // Clickable hit bands per curve index
  if (leadCurve.length > 0) {
    const bandW = plotW / leadCurve.length;
    for (let i = 0; i < leadCurve.length; i++) {
      const hit = svgEl('rect', {
        x: (padX + i * bandW).toFixed(1),
        y: 0,
        width: Math.max(1, bandW).toFixed(1),
        height: H,
        fill: 'transparent',
        class: 'eval-hit-band',
      });
      hit.addEventListener('click', () => onSelectPly(i));
      svg.appendChild(hit);
    }
  }

  // Tiny B/W labels
  const lblB = svgEl('text', { x: padX + 4, y: padY + 9, class: 'eval-label' });
  lblB.textContent = 'B+';
  const lblW = svgEl('text', { x: padX + 4, y: padY + plotH - 3, class: 'eval-label' });
  lblW.textContent = 'W+';
  svg.append(lblB, lblW);

  return svg;
}
