//go:build ignore

package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/quiet-arcades/goodtogo/engine"
)

type Problem struct {
	ID            string   `json:"id"`
	Category      string   `json:"category"`
	Motif         string   `json:"motif"`
	Level         int      `json:"level"`
	Size          int      `json:"size"`
	Turn          int      `json:"turn"`
	Stones        [][2]int `json:"stones"`
	Goal          string   `json:"goal"`
	TargetPoint   int      `json:"targetPoint"`
	AcceptedMoves []int    `json:"acceptedMoves"`
	MaxDepth      int      `json:"maxDepth"`
	MultiMove     bool     `json:"multiMove"`
	Prompt        string   `json:"prompt"`
	Hint          string   `json:"hint"`
	Source        string   `json:"source"`
}

func main() {
	const totalCap = 230

	var problems []Problem
	seen := map[uint64]bool{}
	groupCounts := map[string]int{}
	catCounts := map[string]int{}
	motifCounts := map[string]int{}
	multiCount := 0

	addIfValid := func(group, cat, motif string, groupCap, level, size, turn int, stones [][2]int, goalStr string, goalCode, target, maxDepth int, prompt, hint string) bool {
		if len(problems) >= totalCap || groupCounts[group] >= groupCap {
			return false
		}
		if maxDepth <= 0 {
			maxDepth = 3
		}
		b := engine.NewBoard(size, 15, 0)
		for _, s := range stones {
			if s[0] < 0 || s[0] >= size*size {
				return false
			}
			// Reject overlapping stones
			if b.Grid[s[0]] != engine.Empty {
				return false
			}
			b.SetStone(s[0], uint8(s[1]))
		}
		b.Turn = uint8(turn)
		b.ResetHistory()

		// Target must match goal semantics
		if goalCode == engine.GoalCaptureTarget && b.Grid[target] != engine.Opponent(uint8(turn)) {
			return false
		}
		if goalCode == engine.GoalSaveTarget && b.Grid[target] != uint8(turn) {
			return false
		}

		sig := b.Hash ^ (uint64(size) << 56) ^ (uint64(goalCode) << 48) ^ (uint64(target) << 16) ^ uint64(turn)
		if seen[sig] {
			return false
		}

		var accepted []int
		wrongCount := 0
		anyMulti := false
		nPts := b.NumPoints()
		for mv := 0; mv < nPts; mv++ {
			if b.IsLegal(mv) != engine.PlayOK {
				continue
			}
			st, _ := engine.SolveStep(b, mv, goalCode, target, maxDepth, 2)
			if st != engine.SolveIncorrect {
				accepted = append(accepted, mv)
				if st == engine.SolveContinue {
					anyMulti = true
				}
			} else {
				wrongCount++
			}
		}

		if len(accepted) == 0 || len(accepted) > 3 || wrongCount == 0 {
			return false
		}

		seen[sig] = true
		groupCounts[group]++
		catCounts[cat]++
		motifCounts[motif]++
		if anyMulti {
			multiCount++
		}
		problems = append(problems, Problem{
			ID:            fmt.Sprintf("p-%03d", len(problems)+1),
			Category:      cat,
			Motif:         motif,
			Level:         level,
			Size:          size,
			Turn:          turn,
			Stones:        stones,
			Goal:          goalStr,
			TargetPoint:   target,
			AcceptedMoves: accepted,
			MaxDepth:      maxDepth,
			MultiMove:     anyMulti,
			Prompt:        prompt,
			Hint:          hint,
			Source:        "gtg-original-proved",
		})
		return true
	}

	transform := func(size, r, c, rot int, mirror bool) (int, int) {
		if mirror {
			c = size - 1 - c
		}
		switch rot % 4 {
		case 0:
			return r, c
		case 1:
			return c, size - 1 - r
		case 2:
			return size - 1 - r, size - 1 - c
		default:
			return size - 1 - c, r
		}
	}

	pt := func(size, r, c int) int { return r*size + c }
	mk := func(size, rot int, mirror bool, pts [][3]int) [][2]int {
		out := make([][2]int, len(pts))
		for i, p := range pts {
			r, c := transform(size, p[0], p[1], rot, mirror)
			out[i] = [2]int{pt(size, r, c), p[2]}
		}
		return out
	}
	tp := func(size, rot int, mirror bool, r, c int) int {
		tr, tc := transform(size, r, c, rot, mirror)
		return pt(size, tr, tc)
	}

	// 1. Corner & edge 1-move captures (Level 1-2, cap 24)
	for _, size := range []int{5, 7, 9} {
		for rot := 0; rot < 4; rot++ {
			addIfValid("g1", "capture", "atari_capture", 24, 1, size, int(engine.Black),
				mk(size, rot, false, [][3]int{{0, 0, 2}, {0, 1, 1}}),
				"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 0, 0), 3,
				"Capture the corner White stone!", "Cover the last liberty along the edge.")

			addIfValid("g1", "capture", "atari_capture", 24, 2, size, int(engine.Black),
				mk(size, rot, false, [][3]int{{0, 0, 2}, {0, 1, 2}, {1, 1, 1}, {0, 2, 1}, {1, 0, 1}}),
				"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 0, 0), 3,
				"Capture the two White stones in the corner!", "Find their one remaining liberty.")

			for off := 1; off < size-2; off++ {
				addIfValid("g1", "capture", "atari_capture", 24, 1, size, int(engine.Black),
					mk(size, rot, false, [][3]int{{0, off, 2}, {0, off - 1, 1}, {0, off + 1, 1}}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 0, off), 3,
					"Capture the edge White stone!", "Block its last liberty toward the center.")
			}
		}
	}

	// 2. Center 1-move & 2-stone captures (Level 2-3, cap 20)
	for _, size := range []int{5, 7, 9} {
		for r := 1; r < size-1; r++ {
			for c := 1; c < size-1; c++ {
				addIfValid("g2", "capture", "atari_capture", 20, 2, size, int(engine.Black),
					[][2]int{
						{pt(size, r, c), 2},
						{pt(size, r-1, c), 1},
						{pt(size, r+1, c), 1},
						{pt(size, r, c-1), 1},
					},
					"capture_target", engine.GoalCaptureTarget, pt(size, r, c), 3,
					"Capture the White stone!", "Cover its last remaining liberty.")
			}
		}
		for rot := 0; rot < 4; rot++ {
			addIfValid("g2", "capture", "atari_capture", 20, 3, size, int(engine.Black),
				mk(size, rot, false, [][3]int{
					{1, 2, 2}, {2, 2, 2},
					{0, 2, 1}, {1, 1, 1}, {2, 1, 1}, {3, 2, 1}, {1, 3, 1},
				}),
				"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 1, 2), 3,
				"Capture the two connected White stones!", "Find their one remaining shared liberty.")
		}
	}

	// 3. Atari escapes & connect-to-save (Level 2-4, cap 30)
	for _, size := range []int{5, 7, 9} {
		for r := 1; r < size-1; r++ {
			for c := 1; c < size-1; c++ {
				// Simple atari escape (cap subset at 15)
				if groupCounts["g3a"] < 15 {
					if addIfValid("g3a", "escape", "atari_escape", 15, 2, size, int(engine.Black),
						[][2]int{
							{pt(size, r, c), 1},
							{pt(size, r-1, c), 2},
							{pt(size, r+1, c), 2},
							{pt(size, r, c-1), 2},
						},
						"save_target", engine.GoalSaveTarget, pt(size, r, c), 3,
						"Your Black stone is in atari! Save it.", "Extend to its last liberty to gain breathing room.") {
						groupCounts["g3"]++
					}
				}
			}
		}
		// Connect-to-save shapes (Black stone in atari connects to friendly group to gain 3+ liberties)
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				addIfValid("g3b", "escape", "connect_cut", 15, 3, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{1, 1, 1}, {1, 3, 1}, {2, 3, 1},
						{0, 1, 2}, {1, 0, 2}, {2, 1, 2},
					}),
					"save_target", engine.GoalSaveTarget, tp(size, rot, mirror, 1, 1), 3,
					"Connect your Black stone in atari to your friends!", "Play between the two Black groups to share liberties.")
				addIfValid("g3b", "escape", "connect_cut", 15, 4, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 2, 1}, {1, 1, 1}, {2, 1, 1},
						{0, 1, 2}, {0, 3, 2},
					}),
					"save_target", engine.GoalSaveTarget, tp(size, rot, mirror, 0, 2), 3,
					"White is threatening your edge stone. Connect it home!", "Join with your nearby Black group for more liberties.")
			}
		}
	}

	// 4. Corner & side false eyes (Level 4-6, cap 20; maxDepth 1 so breaking the eye immediately is required)
	for _, size := range []int{5, 7, 9} {
		for rot := 0; rot < 4; rot++ {
			addIfValid("g4", "tactics", "false_eye", 20, 5, size, int(engine.Black),
				mk(size, rot, false, [][3]int{
					{0, 1, 2}, {1, 0, 2},
					{1, 1, 1}, {0, 2, 1}, {2, 0, 1},
				}),
				"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 0, 1), 1,
				"White has a false eye in the corner. Capture White!", "Play right inside the corner to capture.")

			for off := 1; off < size-2; off++ {
				addIfValid("g4", "tactics", "false_eye", 20, 6, size, int(engine.Black),
					mk(size, rot, false, [][3]int{
						{0, off - 1, 2}, {0, off + 1, 2}, {1, off, 2},
						{0, off - 2, 1}, {1, off - 1, 1}, {1, off + 1, 1}, {2, off, 1}, {0, off + 2, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, false, 1, off), 1,
					"Break the false eye on the edge!", "Play inside the empty edge point to capture the stone.")
			}
		}
	}

	// 5. Edge-chase 2-move captures (Level 5-7, multi-move, maxDepth 3, cap 32)
	for _, size := range []int{7, 9} {
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				for off := 2; off < size-2; off++ {
					addIfValid("g5", "tactics", "edge_chase", 32, 6, size, int(engine.Black),
						mk(size, rot, mirror, [][3]int{
							{1, off, 2},
							{2, off, 1},
							{1, off - 1, 1},
							{0, off - 1, 1},
						}),
						"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 1, off), 3,
						"Atari and capture the White stone toward the edge!", "Push White onto the 1st line where it runs out of liberties.")

					// Variant where White is already surrounded on two sides and tries to flee sideways
					addIfValid("g5", "tactics", "edge_chase", 32, 7, size, int(engine.Black),
						mk(size, rot, mirror, [][3]int{
							{1, off, 2},
							{2, off, 1},
							{1, off + 1, 1},
							{0, off + 1, 1},
						}),
						"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 1, off), 3,
						"Drive the White stone onto the 1st line!", "Atari from the open side so White has nowhere to escape.")
				}
			}
		}
	}

	// 6. Corner & side snapbacks (Level 6-8, multi-move, maxDepth 3, cap 28)
	for _, size := range []int{5, 7, 9} {
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				// Classic corner snapback
				addIfValid("g6", "tactics", "snapback", 28, 7, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 2, 2}, {1, 0, 2}, {1, 1, 2}, {1, 2, 2},
						{0, 3, 1}, {1, 3, 1}, {2, 0, 1}, {2, 1, 1}, {2, 2, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, 2), 3,
					"Throw in to set up a snapback!", "Let White capture one stone so you can capture four back.")

				// Classic edge/side snapback
				if size >= 7 {
					for off := 1; off < size-4; off++ {
						addIfValid("g6", "tactics", "snapback", 28, 8, size, int(engine.Black),
							mk(size, rot, mirror, [][3]int{
								{0, off + 2, 2}, {1, off, 2}, {1, off + 1, 2}, {1, off + 2, 2},
								{0, off + 3, 1}, {1, off + 3, 1}, {2, off, 1}, {2, off + 1, 1}, {2, off + 2, 1}, {1, off - 1, 1},
							}),
							"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, off+2), 3,
							"Find the snapback along the edge!", "Sacrifice one stone on the 1st line to capture the whole group.")
					}
				}
			}
		}
	}

	// 7. Throw-in / shortage-of-liberties squeezes (Level 6-8, maxDepth 3, cap 24)
	for _, size := range []int{7, 9} {
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				// Corner throw-in / 2-move squeeze (target at (0,0), White fills liberties)
				addIfValid("g7", "tactics", "throw_in", 24, 6, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 0, 2}, {0, 1, 2}, {1, 0, 2},
						{2, 0, 1}, {2, 1, 1}, {1, 2, 1}, {0, 3, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, 0), 3,
					"Squeeze the corner White group!", "Take away its outside liberty first — if White connects, capture it.")

				// Edge 2-stone throw-in squeeze
				for off := 1; off < size-3; off++ {
					addIfValid("g7", "tactics", "throw_in", 24, 7, size, int(engine.Black),
						mk(size, rot, mirror, [][3]int{
							{0, off, 2}, {0, off + 1, 2},
							{1, off, 1}, {1, off + 1, 1},
							{0, off - 1, 1},
						}),
						"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, off), 3,
						"Capture the two White stones on the edge!", "Atari from the right so White has no escape.")

					// Throw-in removing White's liberty in a 2-move corner/side squeeze
					addIfValid("g7", "tactics", "throw_in", 24, 7, size, int(engine.Black),
						mk(size, rot, mirror, [][3]int{
							{0, off, 2}, {1, off, 2}, {1, off + 1, 2},
							{0, off - 1, 1}, {1, off - 1, 1}, {2, off, 1}, {2, off + 1, 1}, {0, off + 2, 1},
						}),
						"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, off), 3,
						"Throw in or squeeze to capture the White group!", "Watch the liberties carefully — force White into self-atari.")
				}
			}
		}
	}

	// 8. Short ladders & nets (Level 7-9, multi-move, maxDepth 5, cap 24)
	for _, size := range []int{7, 9} {
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				// 2-step ladder hitting the top edge/wall
				addIfValid("g8", "tactics", "net_ladder", 24, 7, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{2, 2, 2},
						{3, 2, 1}, {2, 1, 1}, {1, 1, 1}, {0, 2, 1}, {0, 3, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 2, 2), 5,
					"Start a short ladder to catch White against the edge!", "Keep White down to 1 liberty with each step.")

				// 2-step corner net-ladder
				addIfValid("g8", "tactics", "net_ladder", 24, 8, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{2, 1, 2},
						{3, 1, 1}, {2, 2, 1}, {1, 0, 1}, {0, 1, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 2, 1), 5,
					"Chase White into the corner trap!", "Atari so White is pushed straight into your stone.")

				// 2-move ladder capture on 9x9
				if size == 9 {
					addIfValid("g8", "tactics", "net_ladder", 24, 9, size, int(engine.Black),
						mk(size, rot, mirror, [][3]int{
							{2, 3, 2},
							{3, 3, 1}, {2, 2, 1}, {1, 2, 1}, {0, 3, 1}, {0, 4, 1},
						}),
						"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 2, 3), 5,
						"Read two moves ahead and ladder the White stone!", "Cut off the center and drive White into the edge wall.")
				}
			}
		}
	}

	// 9. Life-and-death & capture races (semeai) (Level 6-9, cap 24)
	for _, size := range []int{7, 9} {
		for rot := 0; rot < 4; rot++ {
			for _, mirror := range []bool{false, true} {
				// Corner capture race (Black 2 libs vs White 2 libs — Black plays first to win!)
				addIfValid("g9", "life_death", "life_death", 24, 6, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 1, 1}, {1, 1, 1},
						{0, 2, 2}, {1, 2, 2},
						{2, 0, 2}, {2, 1, 2},
						{0, 3, 1}, {1, 3, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, 2), 3,
					"Capture race! Beat White by taking its last liberties first.", "Play on White's outside liberty to put them in atari.")

				// Save your group in a capture race by capturing the cutting stone!
				addIfValid("g9", "life_death", "life_death", 24, 7, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 0, 1}, {1, 0, 1},
						{0, 1, 2}, {1, 1, 2},
						{2, 0, 2}, {2, 1, 2},
						{0, 2, 1}, {1, 2, 1}, {2, 2, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, 1), 3,
					"Kill White's cutting stones to save your corner!", "Take away White's remaining liberties before yours run out.")

				// Corner life-and-death vital point (reduce White's liberties in 2 moves)
				addIfValid("g9", "life_death", "life_death", 24, 8, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 0, 2}, {0, 1, 2}, {1, 1, 2},
						{2, 0, 1}, {2, 1, 1}, {2, 2, 1}, {1, 2, 1}, {0, 2, 1},
					}),
					"capture_target", engine.GoalCaptureTarget, tp(size, rot, mirror, 0, 0), 3,
					"Kill White's corner group!", "Fill White's remaining space before it can make two eyes.")

				// Save Black corner group by capturing White's atari stone
				addIfValid("g9", "life_death", "life_death", 24, 7, size, int(engine.Black),
					mk(size, rot, mirror, [][3]int{
						{0, 0, 1}, {1, 1, 1},
						{0, 1, 2}, {1, 0, 2},
						{0, 2, 1}, {2, 0, 1}, {2, 1, 1}, {1, 2, 1},
					}),
					"save_target", engine.GoalSaveTarget, tp(size, rot, mirror, 0, 0), 3,
					"Save your corner stone by capturing!", "One liberty left — look carefully at White's stones.")
			}
		}
	}

	out, err := json.MarshalIndent(map[string]any{"problems": problems}, "", "  ")
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile("web/data/problems.json", out, 0o644); err != nil {
		panic(err)
	}
	fmt.Printf("Generated %d solver-proved problems (%d multi-move) -> web/data/problems.json\n", len(problems), multiCount)
	fmt.Printf("Categories: %v\n", catCounts)
	fmt.Printf("Motifs: %v\n", motifCounts)
	fmt.Printf("Groups: %v\n", groupCounts)
}
