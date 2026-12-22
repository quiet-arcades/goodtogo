# Instructions for AI assistants

Good to Go is an original app for learning and playing Go at `go.prignano.ai`. The game logic
(rules, counting, problem solver, computer players) is Go compiled with TinyGo to WebAssembly; the
board, app and Cloudflare Worker are TypeScript and SVG. Static files plus one Worker for rooms
and the coach. The plan is in
[docs/SPEC.md](docs/SPEC.md); read it first.

- It's original work. No other Go app's, server's or book's name, art, sounds or problems.
  Problems are our own or cut from computer games, each proved by the solver, with its source
  recorded.
- Kids may play. No analytics, no free-text input to Gemini, no personal data beyond what the
  spec lists. Progress stays on the device.
- Game logic lives in the Go module, never duplicated in TypeScript. Browser and Worker load the
  same compiled `.wasm`. Keep the Go code TinyGo-compatible.
- Gemini never reads the board itself: every fact in a coach request comes from the rules module
  or the engine, as structured data the Worker checks.
- The Google AI Studio API key (`GEMINI_API_KEY`) lives only in a Cloudflare Worker secret. Never
  in the repo, tests or chat. Tests never call the real Gemini API or Cloudflare.
- Keep the spend controls in the spec true (workspace limit, reserved budget, per-user limits,
  fail closed) and the room quotas. A change that weakens them, the allowlist or the
  structured-only coach input needs the owner's explicit yes.
- Never put API keys, account or tenant IDs, domains other than the app's own, IPs, emails,
  secrets, or employer, customer or private-project names in the repo, commits, issues or PR
  text.
- Never ask for, show or store a secret in chat. The owner runs the step that handles it.
- Propose changes as pull requests. Never change a real account, deployment or spend setting
  without the owner's explicit yes.

## How to make a change

Four rules after the community "Karpathy guidelines" (MIT), reworded for agents that work unattended.

- Say what you assumed. When the ask leaves a detail open, pick the reasonable default, say which,
  and keep going. Stop to ask only when the choice changes the goal, something the owner will
  notice, or a step no one can undo; if no one is there to answer, do the reversible part and leave
  the question in the PR body. If a simpler way exists than the one asked for, say so.
- Write the least code that does the job: no features, options or abstractions nobody asked for,
  and no handling for cases that can't happen.
- Touch only what the task needs and match the style around it. Every changed line should trace
  back to the ask. Mention unrelated dead code instead of deleting it; remove only what your own
  change left unused.
- Before you start, name the check that proves the task is done (a failing test, the "Checks to
  run" below, an expected output), and don't call it done until it passes in front of you.

## Checks to run

```bash
go test ./...
node --test
```
