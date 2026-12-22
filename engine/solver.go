package engine

// SolveGoal defines what the attacker (initial b.Turn) must achieve.
const (
	GoalCaptureAny    = 1 // Capture at least 1 opponent stone
	GoalCaptureTarget = 2 // Capture the stone/group initially at TargetPoint
	GoalSaveTarget    = 3 // Keep the friendly stone/group at TargetPoint alive with >= 2 liberties after defender's best try
)

// SolveStep status codes.
const (
	SolveIncorrect = 0
	SolveContinue  = 1
	SolveSolved    = 2
)

const defaultSolverMaxNodes = 8000

type solverCtx struct {
	nodes    int
	maxNodes int
}

// SolveProblem checks whether playing `firstMove` solves the problem for b.Turn
// against all defender responses within `maxDepth` plies (e.g., 3 or 5).
// Only empty points within Manhattan distance `regionRadius` of existing stones
// (or all empty points on boards <= 5x5) are searched.
func SolveProblem(b *Board, firstMove int, goal int, targetPoint int, maxDepth int, regionRadius int) bool {
	status, _ := SolveStep(b, firstMove, goal, targetPoint, maxDepth, regionRadius)
	return status != SolveIncorrect
}

// SolveStep evaluates `playerMove` for b.Turn and returns:
//   - SolveIncorrect + refutation replyMove (or NoMove) if defender refutes the move
//   - SolveContinue  + instructive defender replyMove if the move works and requires follow-up
//   - SolveSolved    + NoMove if the goal is already achieved or no forcing reply remains
func SolveStep(b *Board, playerMove int, goal int, targetPoint int, maxDepth int, regionRadius int) (status int, replyMove int) {
	if b.IsLegal(playerMove) != PlayOK {
		return SolveIncorrect, NoMove
	}
	if maxDepth < 1 {
		maxDepth = 1
	}

	attacker := b.Turn
	cp := b.Clone()
	prevCaps := cp.Captures[attacker]
	if cp.Play(playerMove) != PlayOK {
		return SolveIncorrect, NoMove
	}

	// Goal-specific immediate checks
	if goal == GoalSaveTarget {
		if targetPoint < 0 || targetPoint >= cp.NumPoints() || cp.Grid[targetPoint] != attacker {
			return SolveIncorrect, NoMove
		}
		libs := cp.GroupLiberties(targetPoint)
		if maxDepth <= 1 {
			if libs >= 2 {
				return SolveSolved, NoMove
			}
			candidates := buildCandidates(cp, regionRadius)
			return SolveIncorrect, pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
		}
		if libs >= 3 {
			// A group with 3+ liberties cannot be captured or put in atari in 1 move.
			return SolveSolved, NoMove
		}
		candidates := buildCandidates(cp, regionRadius)
		ctx := &solverCtx{maxNodes: defaultSolverMaxNodes}
		ok, refMove := defenderSearchRefute(ctx, cp, attacker, prevCaps, goal, targetPoint, maxDepth-1, candidates)
		if !ok {
			if refMove == NoMove {
				refMove = pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
			}
			return SolveIncorrect, refMove
		}
		// Check if defender has a forcing move that reduces targetPoint to 1 liberty (instructive continuation).
		if libs == 1 {
			resist := pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
			if resist != NoMove {
				return SolveContinue, resist
			}
		} else if libs == 2 {
			forcing := findForcingAtariOnTarget(cp, attacker, targetPoint, candidates)
			if forcing != NoMove {
				return SolveContinue, forcing
			}
		}
		return SolveSolved, NoMove
	}

	// GoalCaptureAny / GoalCaptureTarget
	if goalReached(cp, attacker, prevCaps, goal, targetPoint) {
		return SolveSolved, NoMove
	}

	candidates := buildCandidates(cp, regionRadius)
	if maxDepth <= 1 {
		return SolveIncorrect, pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
	}

	ctx := &solverCtx{maxNodes: defaultSolverMaxNodes}
	ok, refMove := defenderSearchRefute(ctx, cp, attacker, prevCaps, goal, targetPoint, maxDepth-1, candidates)
	if !ok {
		if refMove == NoMove {
			refMove = pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
		}
		return SolveIncorrect, refMove
	}

	resist := pickDefenderResistance(cp, attacker, goal, targetPoint, candidates)
	if resist != NoMove {
		return SolveContinue, resist
	}
	return SolveSolved, NoMove
}

func goalReached(b *Board, attacker uint8, initialCaps int, goal int, targetPoint int) bool {
	switch goal {
	case GoalCaptureAny:
		return b.Captures[attacker] > initialCaps
	case GoalCaptureTarget:
		if targetPoint < 0 || targetPoint >= b.NumPoints() {
			return false
		}
		return b.Grid[targetPoint] == Empty
	case GoalSaveTarget:
		if targetPoint < 0 || targetPoint >= b.NumPoints() {
			return false
		}
		return b.Grid[targetPoint] == attacker && b.GroupLiberties(targetPoint) >= 2
	}
	return false
}

func goalFailed(b *Board, attacker uint8, goal int, targetPoint int) bool {
	if goal == GoalSaveTarget {
		if targetPoint < 0 || targetPoint >= b.NumPoints() {
			return true
		}
		return b.Grid[targetPoint] != attacker
	}
	return false
}

func defenderSearchRefute(ctx *solverCtx, b *Board, attacker uint8, initialCaps int, goal int, targetPoint int, depth int, candidates []int) (bool, int) {
	ctx.nodes++
	if ctx.nodes > ctx.maxNodes {
		return false, NoMove
	}
	if depth <= 0 {
		if goal == GoalSaveTarget {
			if b.Grid[targetPoint] == attacker && b.GroupLiberties(targetPoint) >= 2 {
				return true, NoMove
			}
			return false, NoMove
		}
		return false, NoMove
	}

	ordered := orderMoves(b, candidates, goal, targetPoint)
	triedAny := false
	for _, p := range ordered {
		if b.IsLegal(p) != PlayOK {
			continue
		}
		triedAny = true
		cp := b.Clone()
		cp.Play(p)
		if goalFailed(cp, attacker, goal, targetPoint) {
			return false, p
		}
		if !attackerSearch(ctx, cp, attacker, initialCaps, goal, targetPoint, depth-1, candidates) {
			return false, p
		}
		if ctx.nodes > ctx.maxNodes {
			return false, p
		}
	}

	if !triedAny {
		cp := b.Clone()
		cp.Play(PassPoint)
		if !attackerSearch(ctx, cp, attacker, initialCaps, goal, targetPoint, depth-1, candidates) {
			return false, PassPoint
		}
	}
	return true, NoMove
}

func attackerSearch(ctx *solverCtx, b *Board, attacker uint8, initialCaps int, goal int, targetPoint int, depth int, candidates []int) bool {
	ctx.nodes++
	if ctx.nodes > ctx.maxNodes {
		return false
	}
	if goalReached(b, attacker, initialCaps, goal, targetPoint) {
		return true
	}
	if depth <= 0 {
		return false
	}
	ordered := orderMoves(b, candidates, goal, targetPoint)
	for _, p := range ordered {
		if b.IsLegal(p) != PlayOK {
			continue
		}
		cp := b.Clone()
		cp.Play(p)
		if goalReached(cp, attacker, initialCaps, goal, targetPoint) {
			return true
		}
		if depth > 1 {
			ok, _ := defenderSearchRefute(ctx, cp, attacker, initialCaps, goal, targetPoint, depth-1, candidates)
			if ok {
				return true
			}
		}
		if ctx.nodes > ctx.maxNodes {
			return false
		}
	}
	return false
}

// findForcingAtariOnTarget returns a legal defender move that puts targetPoint
// into atari (1 liberty) without immediately capturing it, or NoMove.
func findForcingAtariOnTarget(b *Board, attacker uint8, targetPoint int, candidates []int) int {
	if targetPoint < 0 || targetPoint >= b.NumPoints() || b.Grid[targetPoint] != attacker {
		return NoMove
	}
	var stones, libs [MaxPoints]int
	var visited [MaxPoints]uint8
	_, lc := b.collectGroup(targetPoint, &stones, &libs, &visited)
	if lc != 2 {
		return NoMove
	}
	best := NoMove
	bestLibs := -1
	for i := 0; i < lc; i++ {
		p := libs[i]
		if b.IsLegal(p) != PlayOK {
			continue
		}
		cp := b.Clone()
		cp.Play(p)
		if cp.Grid[targetPoint] == attacker && cp.GroupLiberties(targetPoint) == 1 {
			myLibs := cp.GroupLiberties(p)
			if myLibs > bestLibs {
				bestLibs = myLibs
				best = p
			}
		}
	}
	_ = candidates
	return best
}

// pickDefenderResistance selects the most instructive legal defender move
// from `b` (where it is the defender's turn). Priority:
//  1. Captures attacker's LastMove (handles snapbacks cleanly)
//  2. Extends/saves targetPoint by playing one of its liberties (handles edge chases / ladders)
//  3. Any move adjacent to targetPoint or LastMove that gains liberties
//  4. Any other legal candidate move
func pickDefenderResistance(b *Board, attacker uint8, goal int, targetPoint int, candidates []int) int {
	defender := Opponent(attacker)
	prevCaps := b.Captures[defender]

	// 1. Capture attacker's LastMove (snapback throw-in capture!)
	if b.LastMove >= 0 && b.Grid[b.LastMove] == attacker {
		var stones, libs [MaxPoints]int
		var visited [MaxPoints]uint8
		_, lc := b.collectGroup(b.LastMove, &stones, &libs, &visited)
		if lc == 1 {
			capPt := libs[0]
			if b.IsLegal(capPt) == PlayOK {
				cp := b.Clone()
				cp.Play(capPt)
				if cp.Captures[defender] > prevCaps {
					return capPt
				}
			}
		}
	}

	// 2. Liberties of targetPoint's group
	if targetPoint >= 0 && targetPoint < b.NumPoints() && b.Grid[targetPoint] != Empty {
		var stones, libs [MaxPoints]int
		var visited [MaxPoints]uint8
		_, lc := b.collectGroup(targetPoint, &stones, &libs, &visited)
		best := NoMove
		bestScore := -1000
		for i := 0; i < lc; i++ {
			p := libs[i]
			if b.IsLegal(p) != PlayOK {
				continue
			}
			cp := b.Clone()
			cp.Play(p)
			if goal == GoalSaveTarget && cp.Grid[targetPoint] != attacker {
				return p
			}
			sc := cp.Captures[defender]*10 + cp.GroupLiberties(p)*2
			if sc > bestScore {
				bestScore = sc
				best = p
			}
		}
		if best != NoMove {
			return best
		}
	}

	// 3. Any legal capture or move adjacent to targetPoint / LastMove
	ordered := orderMoves(b, candidates, goal, targetPoint)
	fallback := NoMove
	for _, p := range ordered {
		if b.IsLegal(p) != PlayOK {
			continue
		}
		cp := b.Clone()
		cp.Play(p)
		if cp.Captures[defender] > prevCaps {
			return p
		}
		if fallback == NoMove {
			fallback = p
		}
	}
	return fallback
}

// orderMoves prioritizes tactically relevant points in `candidates`:
// liberties of targetPoint, liberties of adjacent 1-liberty groups, neighbors of
// LastMove and targetPoint, then the rest.
func orderMoves(b *Board, candidates []int, goal int, targetPoint int) []int {
	_ = goal
	nPts := b.NumPoints()
	var prio [MaxPoints]uint8

	var stones, libs [MaxPoints]int
	var visited [MaxPoints]uint8

	if targetPoint >= 0 && targetPoint < nPts {
		if b.Grid[targetPoint] != Empty {
			_, lc := b.collectGroup(targetPoint, &stones, &libs, &visited)
			for i := 0; i < lc; i++ {
				prio[libs[i]] = 3
			}
		}
		var nb [4]int
		nbCount := b.neighbors(targetPoint, &nb)
		for i := 0; i < nbCount; i++ {
			np := nb[i]
			if b.Grid[np] == Empty && prio[np] < 2 {
				prio[np] = 2
			} else if b.Grid[np] != Empty {
				_, lc := b.collectGroup(np, &stones, &libs, &visited)
				if lc == 1 && prio[libs[0]] < 3 {
					prio[libs[0]] = 3
				}
			}
		}
	}

	if b.LastMove >= 0 && b.LastMove < nPts {
		if b.Grid[b.LastMove] != Empty {
			_, lc := b.collectGroup(b.LastMove, &stones, &libs, &visited)
			if lc == 1 {
				prio[libs[0]] = 3
			}
		}
		var nb [4]int
		nbCount := b.neighbors(b.LastMove, &nb)
		for i := 0; i < nbCount; i++ {
			np := nb[i]
			if b.Grid[np] == Empty && prio[np] < 2 {
				prio[np] = 2
			} else if b.Grid[np] != Empty {
				_, lc := b.collectGroup(np, &stones, &libs, &visited)
				if lc == 1 && prio[libs[0]] < 3 {
					prio[libs[0]] = 3
				}
			}
		}
	}

	out := make([]int, 0, len(candidates))
	for level := uint8(3); level >= 1; level-- {
		for _, p := range candidates {
			if p >= 0 && p < nPts && prio[p] == level {
				out = append(out, p)
			}
		}
	}
	for _, p := range candidates {
		if p >= 0 && p < nPts && prio[p] == 0 {
			out = append(out, p)
		}
	}
	return out
}

func buildCandidates(b *Board, radius int) []int {
	nPts := b.NumPoints()
	if b.Size <= 5 || radius <= 0 {
		out := make([]int, nPts)
		for i := 0; i < nPts; i++ {
			out[i] = i
		}
		return out
	}
	var out []int
	for i := 0; i < nPts; i++ {
		r, c := i/b.Size, i%b.Size
		near := false
		for j := 0; j < nPts; j++ {
			if b.Grid[j] != Empty {
				jr, jc := j/b.Size, j%b.Size
				dr := r - jr
				if dr < 0 {
					dr = -dr
				}
				dc := c - jc
				if dc < 0 {
					dc = -dc
				}
				if dr+dc <= radius {
					near = true
					break
				}
			}
		}
		if near {
			out = append(out, i)
		}
	}
	return out
}
