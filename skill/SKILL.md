---
name: lc-agents
description: Delegate a self-contained task to Codex (run_codex) or agy/Antigravity (run_agy: Gemini 4 Neon/Hydrogen/Carbon, Orchestrator, Claude) through the lc-agents MCP server, to save Claude tokens. Use when the user asks to hand work to Codex or agy/Antigravity, or wants a cheap second pass on a search, read, or code task.
---

# lc-agents: delegate to Codex or agy

The `lc-agents` MCP server (`server/server.mjs` in this repo, registered in Claude Code under the name `lc-agents`) exposes two tools. Each returns only the final text, capped at 8000 characters.

## Tools

- `mcp__lc-agents__run_codex` runs `codex exec`.
  - Args: `prompt` and `cwd` (required), `sandbox` (`read-only` by default, or `workspace-write`), `timeout_sec` (default 900).
  - `model`: `gpt-6.1-sol` (default) for hard, complex code, or `gpt-6-luna` for bulk code and debugging.
  - `effort`: `low` (default), `medium`, `high`, or `xhigh`. Use `low` for sol and `high` for luna debugging.
- `mcp__lc-agents__run_agy` runs agy with any model it lists. Pick `model` per task:
  - `neon`: search- and read-heavy work, such as finding things across many files, research and analysis. Good for big searches.
  - `hydrogen` (default): fast, cheap everyday code and edits.
  - `carbon`: the hardest long reasoning. In `plan` mode it may only write a plan file, so use `accept-edits`, or `neon` for a direct answer.
  - `orchestrator`: Neon plans and Hydrogen executes, for big multi-step builds. `orchestrator-carbon` is also available. `orchestrator-argon` may be retired.
  - `sonnet` / `opus`: Claude through agy. Use `opus` for the hardest code review.
  - `effort` is `low|medium|high|xhigh`. Carbon, Sonnet and Opus top out at `high`. Orchestrators ignore it.
  - Args: `prompt` and `cwd` (required), `effort` (`low`, `medium` by default, `high`, or `xhigh`), `mode` (`plan` by default, or `accept-edits`), `timeout_sec`.

## How to use

1. Write a self-contained prompt. The delegate does not see this conversation, so include the goal, the file paths, and the output format you want.
2. Ask for a short answer, for example "reply in at most 10 lines". This keeps the returned text small.
3. Keep `sandbox` read-only and `mode` as `plan` unless the task needs edits. Let edits happen in a git worktree, not in the user's main checkout.
4. Treat the result as a lead. Verify it before you change code or report it as fact.

## Rules

- Never put secrets in a prompt: `.env` files, credential files, tokens. Use env variable names only.
- Model names change. Run `agy models` to see what the CLI offers now, and update `AGY_FAMILIES` in `server.mjs` if a name moved. Codex has usage limits; check your quota before large runs.
- Use `cwd` only inside an approved worktree or the repo you are reading.
- If the result starts with `codex failed` or `agy failed`, read the error and retry once with a narrower prompt. Do not fall back to a silent retry.
