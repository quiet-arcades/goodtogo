package engine

import "math"

const (
	maxMCTSNodes      = 2048
	maxNonRootLarge   = 40
	raveEquivK        = 180.0
	ucbExploreConst   = 0.65
	bitsetWords       = 6 // 6 * 64 = 384 >= MaxPoints (361)
	maxPlayoutCap     = 260
)

type mctsNode struct {
	move        int16
	color       uint8 // color that played `move` to reach this node
	expanded    bool
	parent      int16
	firstChild  int16
	nextSibling int16
	visits      int32
	wins        float32
	raveVisits  int32
	raveWins    float32
}

type pointBitset [bitsetWords]uint64

func (bs *pointBitset) set(idx int) {
	if idx >= 0 && idx < MaxPoints {
		bs[idx>>6] |= uint64(1) << uint(idx&63)
	}
}

func (bs *pointBitset) has(idx int) bool {
	if idx < 0 || idx >= MaxPoints {
		return false
	}
	return (bs[idx>>6] & (uint64(1) << uint(idx&63))) != 0
}

func (bs *pointBitset) clear() {
	for i := range bs {
		bs[i] = 0
	}
}

func cloneInto(dst, src *Board, histBuf []uint64) []uint64 {
	*dst = *src
	n := len(src.History)
	if cap(histBuf) < n {
		histBuf = make([]uint64, n, n+maxPlayoutCap)
	} else {
		histBuf = histBuf[:n]
	}
	copy(histBuf, src.History)
	dst.History = histBuf
	return histBuf
}

// ChooseMoveGTG selects a move for GTG levels 1..10.
// Levels 1..3 use tactical heuristics with deliberate blind spots.
// Levels 4..10 use tree MCTS with UCB1-RAVE and tactical playouts.
func ChooseMoveGTG(b *Board, gtgLevel int, seed uint64) int {
	if b.Winner != Empty {
		return PassPoint
	}
	if gtgLevel < 1 {
		gtgLevel = 1
	}
	if gtgLevel > 10 {
		gtgLevel = 10
	}
	if seed == 0 {
		seed = uint64(b.MoveCount+1)*0x9e3779b97f4a7c15 ^ b.Hash ^ 0x517cc1b727220a95
	}

	if gtgLevel <= 3 {
		return ChooseMove(b, gtgLevel, seed)
	}

	playouts := 120
	switch gtgLevel {
	case 4:
		playouts = 120
	case 5:
		playouts = 220
	case 6:
		playouts = 340
	case 7:
		playouts = 520
	case 8:
		playouts = 780
	case 9:
		playouts = 1100
	case 10:
		playouts = 1500
	}

	// Scale playouts down on larger boards to keep move times snappy.
	if b.Size == 13 {
		playouts = playouts / 2
	} else if b.Size >= 19 {
		playouts = playouts / 3
	}
	if playouts < 60 {
		playouts = 60
	}

	bestMove, _, _ := mctsSearch(b, playouts, gtgLevel, seed)
	return bestMove
}

// AnalyzePosition runs tree MCTS from b and returns:
// - bestMove: top-visited move (or PassPoint)
// - winRateBp: Black win probability in basis points (0..10000)
// - scoreLeadX2: estimated average (Black - White) area score * 2
func AnalyzePosition(b *Board, playouts int, seed uint64) (bestMove int, winRateBp int, scoreLeadX2 int) {
	if playouts <= 0 {
		playouts = 64
	}
	if seed == 0 {
		seed = uint64(b.MoveCount+1)*0x9e3779b97f4a7c15 ^ b.Hash ^ 0x2545f4914f6cdd1d
	}
	if b.Winner != Empty {
		bx2, wx2, _ := b.AreaScore()
		leadX2 := bx2 - wx2
		if b.Winner == Black {
			return PassPoint, 10000, leadX2
		}
		if b.Winner == White {
			return PassPoint, 0, leadX2
		}
		return PassPoint, 5000, leadX2
	}
	return mctsSearch(b, playouts, 10, seed)
}

func nextRng(s *uint64) uint64 {
	x := *s
	x ^= x << 13
	x ^= x >> 7
	x ^= x << 17
	*s = x
	return x
}

func mctsSearch(b *Board, totalPlayouts int, gtgLevel int, seed uint64) (bestMove int, winRateBp int, scoreLeadX2 int) {
	var pool [maxMCTSNodes]mctsNode
	poolLen := 1
	pool[0] = mctsNode{
		move:        NoMove,
		color:       Opponent(b.Turn),
		parent:      -1,
		firstChild:  -1,
		nextSibling: -1,
	}

	// Expand root immediately
	rootChildren := expandNode(&pool, &poolLen, 0, b, true, &seed)
	if rootChildren == 0 {
		bx2, wx2, _ := b.AreaScore()
		lead := bx2 - wx2
		bp := 5000
		if lead > 0 {
			bp = 9500
		} else if lead < 0 {
			bp = 500
		}
		return PassPoint, bp, lead
	}

	var sim Board
	simHistBuf := make([]uint64, 0, len(b.History)+maxPlayoutCap+8)
	var blackPlayed, whitePlayed pointBitset
	var path [64]int16

	var rootBlackWins float64
	var rootLeadSumX2 int64

	for p := 0; p < totalPlayouts; p++ {
		simHistBuf = cloneInto(&sim, b, simHistBuf)
		blackPlayed.clear()
		whitePlayed.clear()

		cur := int16(0)
		pathLen := 1
		path[0] = 0

		// Selection
		for pool[cur].expanded && pool[cur].firstChild >= 0 && sim.Winner == Empty {
			next := selectChildRAVE(&pool, cur, &seed)
			if next < 0 {
				break
			}
			mv := int(pool[next].move)
			mvColor := pool[next].color
			if sim.Play(mv) != PlayOK {
				// Shouldn't happen since children are legal at expansion time
				break
			}
			if mv >= 0 {
				if mvColor == Black {
					blackPlayed.set(mv)
				} else {
					whitePlayed.set(mv)
				}
			}
			cur = next
			if pathLen < len(path) {
				path[pathLen] = cur
				pathLen++
			}
		}

		// Expansion (leaves expand once visited >= 2)
		if !pool[cur].expanded && pool[cur].visits >= 1 && sim.Winner == Empty && poolLen < maxMCTSNodes-16 {
			capChildren := sim.Size >= 13
			if expandNode(&pool, &poolLen, cur, &sim, !capChildren, &seed) > 0 {
				next := selectChildRAVE(&pool, cur, &seed)
				if next >= 0 {
					mv := int(pool[next].move)
					mvColor := pool[next].color
					if sim.Play(mv) == PlayOK {
						if mv >= 0 {
							if mvColor == Black {
								blackPlayed.set(mv)
							} else {
								whitePlayed.set(mv)
							}
						}
						cur = next
						if pathLen < len(path) {
							path[pathLen] = cur
							pathLen++
						}
					}
				}
			}
		}

		// Playout
		if sim.Winner == Empty {
			maxPlies := sim.NumPoints() * 2
			if maxPlies > maxPlayoutCap {
				maxPlies = maxPlayoutCap
			}
			for ply := 0; ply < maxPlies && sim.Winner == Empty; ply++ {
				turnColor := sim.Turn
				mv := playoutPolicyMove(&sim, &seed)
				if sim.Play(mv) == PlayOK && mv >= 0 {
					if turnColor == Black {
						blackPlayed.set(mv)
					} else {
						whitePlayed.set(mv)
					}
				}
			}
		}

		// Terminal scoring
		var winner uint8
		var leadX2 int
		bx2, wx2, _ := sim.AreaScore()
		leadX2 = bx2 - wx2
		if sim.Winner == Black || sim.Winner == White {
			winner = sim.Winner
			// Keep capture-go sign consistent with winner
			if sim.CaptureTarget > 0 {
				if winner == Black && leadX2 <= 0 {
					leadX2 = 20
				} else if winner == White && leadX2 >= 0 {
					leadX2 = -20
				}
			}
		} else if leadX2 > 0 {
			winner = Black
		} else if leadX2 < 0 {
			winner = White
		} else {
			winner = Draw
		}

		if winner == Black {
			rootBlackWins += 1.0
		} else if winner == Draw {
			rootBlackWins += 0.5
		}
		rootLeadSumX2 += int64(leadX2)

		// Backpropagation + AMAF/RAVE update (blend tiny score-lead term so MCTS
		// prefers clean captures and larger leads instead of slackening when ahead).
		leadTerm := math.Tanh(float64(leadX2) / 16.0) // -1..+1 from Black perspective
		blackEval := 0.5 * (leadTerm + 1.0)           // 0..1
		var blackBase float64
		if winner == Black {
			blackBase = 1.0
		} else if winner == Draw {
			blackBase = 0.5
		}
		blackVal := float32(0.88*blackBase + 0.12*blackEval)
		whiteVal := 1.0 - blackVal

		for i := 0; i < pathLen; i++ {
			ni := path[i]
			n := &pool[ni]
			n.visits++
			if n.color == Black {
				n.wins += blackVal
			} else {
				n.wins += whiteVal
			}
			if n.expanded && n.firstChild >= 0 {
				childColor := Opponent(n.color)
				var bs *pointBitset
				var childWin float32
				if childColor == Black {
					bs = &blackPlayed
					childWin = blackVal
				} else {
					bs = &whitePlayed
					childWin = whiteVal
				}
				for ch := n.firstChild; ch >= 0; ch = pool[ch].nextSibling {
					cmv := int(pool[ch].move)
					if cmv >= 0 && bs.has(cmv) {
						pool[ch].raveVisits++
						pool[ch].raveWins += childWin
					}
				}
			}
		}
		// Keep simHistBuf capacity reusable across iterations
		simHistBuf = sim.History
	}

	// Pick best root child by visit count (tie-break by winrate)
	var top1, top2 int16 = -1, -1
	var top1Score, top2Score float64 = -1, -1
	for ch := pool[0].firstChild; ch >= 0; ch = pool[ch].nextSibling {
		v := float64(pool[ch].visits)
		wr := 0.0
		if v > 0 {
			wr = float64(pool[ch].wins) / v
		}
		sc := v + wr*0.5
		if sc > top1Score {
			top2 = top1
			top2Score = top1Score
			top1 = ch
			top1Score = sc
		} else if sc > top2Score {
			top2 = ch
			top2Score = sc
		}
	}

	chosen := top1
	if gtgLevel <= 5 && top2 >= 0 {
		// Slight top-2 jitter at GTG levels 4-5
		margin := top1Score - top2Score
		if margin < 4.0 && (nextRng(&seed)%100) < 30 {
			chosen = top2
		}
	}

	bestMove = PassPoint
	if chosen >= 0 {
		bestMove = int(pool[chosen].move)
		v := float64(pool[chosen].visits)
		wr := 0.0
		if v > 0 {
			wr = float64(pool[chosen].wins) / v
		}
		if b.CaptureTarget == 0 && b.MoveCount >= b.NumPoints()*2/3 && wr < 0.05 {
			bestMove = PassPoint
		}
	}

	winRateBp = int(math.Round((rootBlackWins / float64(totalPlayouts)) * 10000.0))
	if winRateBp < 0 {
		winRateBp = 0
	} else if winRateBp > 10000 {
		winRateBp = 10000
	}
	scoreLeadX2 = int(math.Round(float64(rootLeadSumX2) / float64(totalPlayouts)))
	return bestMove, winRateBp, scoreLeadX2
}

func expandNode(pool *[maxMCTSNodes]mctsNode, poolLen *int, parentIdx int16, b *Board, allowAll bool, seed *uint64) int {
	nPts := b.NumPoints()
	color := b.Turn
	childLimit := maxMCTSNodes - *poolLen
	if childLimit <= 0 {
		return 0
	}
	if !allowAll && childLimit > maxNonRootLarge {
		childLimit = maxNonRootLarge
	}

	var cands [MaxPoints]int
	candCount := 0

	if !allowAll && nPts > maxNonRootLarge {
		// Prioritize local moves around LastMove and tactical moves before random fill.
		var seen pointBitset
		if b.LastMove >= 0 {
			lr := b.LastMove / b.Size
			lc := b.LastMove % b.Size
			for dr := -2; dr <= 2; dr++ {
				for dc := -2; dc <= 2; dc++ {
					nr, nc := lr+dr, lc+dc
					if nr >= 0 && nr < b.Size && nc >= 0 && nc < b.Size {
						idx := nr*b.Size + nc
						if !seen.has(idx) && b.Grid[idx] == Empty && b.IsLegal(idx) == PlayOK && !b.IsOwnEye(idx, color) {
							seen.set(idx)
							cands[candCount] = idx
							candCount++
							if candCount >= childLimit {
								break
							}
						}
					}
				}
				if candCount >= childLimit {
					break
				}
			}
		}
		if candCount < childLimit {
			start := int(nextRng(seed) % uint64(nPts))
			for off := 0; off < nPts && candCount < childLimit; off++ {
				idx := (start + off) % nPts
				if !seen.has(idx) && b.Grid[idx] == Empty && b.IsLegal(idx) == PlayOK && !b.IsOwnEye(idx, color) {
					seen.set(idx)
					cands[candCount] = idx
					candCount++
				}
			}
		}
	} else {
		for i := 0; i < nPts && candCount < childLimit; i++ {
			if b.Grid[i] == Empty && b.IsLegal(i) == PlayOK && !b.IsOwnEye(i, color) {
				cands[candCount] = i
				candCount++
			}
		}
	}

	pool[parentIdx].expanded = true
	if candCount == 0 {
		return 0
	}

	var prev int16 = -1
	for i := 0; i < candCount; i++ {
		mv := cands[i]
		ni := int16(*poolLen)
		*poolLen++
		var rv int32
		var rw float32
		// Lightweight tactical prior (easily overridden by real search playouts)
		// so the engine spots immediate captures and doesn't overlook simple atari.
		if parentIdx == 0 {
			if ok, caps, myLibs := inspectPlayoutMove(b, mv, color); ok {
				if caps > 0 {
					rv = 6
					rw = 5.4
				} else if myLibs == 1 {
					rv = 4
					rw = 0.8
				}
			}
		}
		pool[ni] = mctsNode{
			move:        int16(mv),
			color:       color,
			parent:      parentIdx,
			firstChild:  -1,
			nextSibling: -1,
			raveVisits:  rv,
			raveWins:    rw,
		}
		if prev < 0 {
			pool[parentIdx].firstChild = ni
		} else {
			pool[prev].nextSibling = ni
		}
		prev = ni
	}
	return candCount
}

func selectChildRAVE(pool *[maxMCTSNodes]mctsNode, parentIdx int16, seed *uint64) int16 {
	parentVisits := float64(pool[parentIdx].visits)
	if parentVisits < 1 {
		parentVisits = 1
	}
	logParent := math.Log(parentVisits + 1.0)
	beta := math.Sqrt(raveEquivK / (3.0*parentVisits + raveEquivK))

	var best int16 = -1
	bestScore := -1e9
	unvisitedCount := 0
	var chosenUnvisited int16 = -1

	for ch := pool[parentIdx].firstChild; ch >= 0; ch = pool[ch].nextSibling {
		v := pool[ch].visits
		if v == 0 {
			// Reservoir sample unvisited children so initial visits are spread evenly.
			unvisitedCount++
			if nextRng(seed)%uint64(unvisitedCount) == 0 {
				chosenUnvisited = ch
			}
			continue
		}
		vf := float64(v)
		winRate := float64(pool[ch].wins) / vf
		q := winRate
		if pool[ch].raveVisits > 0 {
			raveRate := float64(pool[ch].raveWins) / float64(pool[ch].raveVisits)
			q = (1.0-beta)*winRate + beta*raveRate
		}
		ucb := q + ucbExploreConst*math.Sqrt(logParent/vf)
		if ucb > bestScore {
			bestScore = ucb
			best = ch
		}
	}

	if chosenUnvisited >= 0 {
		return chosenUnvisited
	}
	return best
}

// inspectPlayoutMove checks legality without mutating b permanently and reports
// whether playing idx captures enemy stones and how many liberties the placed group has.
func inspectPlayoutMove(b *Board, idx int, color uint8) (legal bool, capCount int, myLibs int) {
	if idx < 0 || idx >= b.NumPoints() || b.Grid[idx] != Empty {
		return false, 0, 0
	}
	opp := Opponent(color)
	b.Grid[idx] = color
	newHash := b.Hash ^ zobristKeys[idx][color]

	var nb [4]int
	nbCount := b.neighbors(idx, &nb)
	var stones, libs [MaxPoints]int
	var visited [MaxPoints]uint8
	var captured [MaxPoints]int

	for i := 0; i < nbCount; i++ {
		np := nb[i]
		if b.Grid[np] == opp {
			sCount, lCount := b.collectGroup(np, &stones, &libs, &visited)
			if lCount == 0 {
				for j := 0; j < sCount; j++ {
					sp := stones[j]
					captured[capCount] = sp
					capCount++
					b.Grid[sp] = Empty
					newHash ^= zobristKeys[sp][opp]
				}
			}
		}
	}

	_, myLibs = b.collectGroup(idx, &stones, &libs, &visited)

	for i := 0; i < capCount; i++ {
		b.Grid[captured[i]] = opp
	}
	b.Grid[idx] = Empty

	if myLibs == 0 {
		return false, 0, 0
	}
	if b.hasHash(newHash) {
		return false, 0, 0
	}
	return true, capCount, myLibs
}

func playoutPolicyMove(b *Board, seed *uint64) int {
	nPts := b.NumPoints()
	color := b.Turn
	opp := Opponent(color)

	// 1. Tactical local response around LastMove:
	//    - capture 1-liberty enemy (~85%)
	//    - save 1-liberty friendly if resulting liberties > 1
	//    - contact move in 3x3 (~60%)
	if b.LastMove >= 0 {
		var nb [4]int
		nbCount := b.neighbors(b.LastMove, &nb)
		var stones, libs [MaxPoints]int
		var visited [MaxPoints]uint8

		// Capture enemy group in atari adjacent to LastMove (or LastMove itself)
		if b.Grid[b.LastMove] == opp {
			_, lc := b.collectGroup(b.LastMove, &stones, &libs, &visited)
			if lc == 1 {
				capPt := libs[0]
				if ok, caps, _ := inspectPlayoutMove(b, capPt, color); ok && caps > 0 && (nextRng(seed)%100) < 85 {
					return capPt
				}
			}
		}
		for i := 0; i < nbCount; i++ {
			np := nb[i]
			c := b.Grid[np]
			if c == opp {
				_, lc := b.collectGroup(np, &stones, &libs, &visited)
				if lc == 1 {
					capPt := libs[0]
					if ok, caps, _ := inspectPlayoutMove(b, capPt, color); ok && caps > 0 && (nextRng(seed)%100) < 85 {
						return capPt
					}
				}
			} else if c == color {
				_, lc := b.collectGroup(np, &stones, &libs, &visited)
				if lc == 1 {
					savePt := libs[0]
					if ok, _, newLibs := inspectPlayoutMove(b, savePt, color); ok && newLibs > 1 {
						return savePt
					}
				}
			}
		}

		// 3x3 contact moves around LastMove (~60%)
		if (nextRng(seed) % 100) < 60 {
			lr := b.LastMove / b.Size
			lc := b.LastMove % b.Size
			var localCands [8]int
			localLen := 0
			for dr := -1; dr <= 1; dr++ {
				for dc := -1; dc <= 1; dc++ {
					if dr == 0 && dc == 0 {
						continue
					}
					nr, nc := lr+dr, lc+dc
					if nr >= 0 && nr < b.Size && nc >= 0 && nc < b.Size {
						p := nr*b.Size + nc
						if b.Grid[p] == Empty && !b.IsOwnEye(p, color) {
							localCands[localLen] = p
							localLen++
						}
					}
				}
			}
			if localLen > 0 {
				startL := int(nextRng(seed) % uint64(localLen))
				for off := 0; off < localLen; off++ {
					p := localCands[(startL+off)%localLen]
					if ok, caps, newLibs := inspectPlayoutMove(b, p, color); ok && (caps > 0 || newLibs > 1) {
						return p
					}
				}
			}
		}
	}

	// 2. Fallback random scan: avoid own eyes and self-atari when possible.
	start := int(nextRng(seed) % uint64(nPts))
	fallback := PassPoint
	for off := 0; off < nPts; off++ {
		p := (start + off) % nPts
		if b.Grid[p] != Empty || b.IsOwnEye(p, color) {
			continue
		}
		ok, caps, newLibs := inspectPlayoutMove(b, p, color)
		if !ok {
			continue
		}
		if caps > 0 || newLibs > 1 {
			return p
		}
		if fallback == PassPoint {
			fallback = p
		}
	}
	return fallback
}

// EstimateOwnership runs `playouts` fast playouts from `b` to estimate
// per-point ownership (-100 = White, +100 = Black) and returns estimated
// score lead * 2 (positive = Black ahead).
func EstimateOwnership(b *Board, playouts int, seed uint64) (scoreLeadX2 int, ownership [MaxPoints]int8) {
	if playouts <= 0 {
		playouts = 48
	}
	if seed == 0 {
		seed = uint64(b.MoveCount+1)*0x9e3779b97f4a7c15 ^ b.Hash ^ 0x123456789abcdef
	}

	nPts := b.NumPoints()
	var ownerSum [MaxPoints]int
	var leadSum int

	maxPlies := nPts * 2
	if maxPlies > 240 {
		maxPlies = 240
	}

	var sim Board
	simHistBuf := make([]uint64, 0, len(b.History)+maxPlies+8)

	for p := 0; p < playouts; p++ {
		simHistBuf = cloneInto(&sim, b, simHistBuf)
		for ply := 0; ply < maxPlies && sim.Winner == Empty; ply++ {
			mv := playoutPolicyMove(&sim, &seed)
			sim.Play(mv)
		}
		bx2, wx2, terr := sim.AreaScore()
		leadSum += bx2 - wx2
		for i := 0; i < nPts; i++ {
			if terr[i] == Black {
				ownerSum[i] += 100
			} else if terr[i] == White {
				ownerSum[i] -= 100
			}
		}
		simHistBuf = sim.History
	}

	for i := 0; i < nPts; i++ {
		ownership[i] = int8(ownerSum[i] / playouts)
	}
	return leadSum / playouts, ownership
}
