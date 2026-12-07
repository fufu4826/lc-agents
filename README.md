# lc-agents

A small MCP server and a matching skill that let Claude Code hand a self-contained task to **Codex** (`codex exec`) or **agy** (Antigravity CLI: Gemini 4 Neon / Hydrogen / Carbon, orchestrators, or Claude through agy). Use it to save Claude tokens on searches, reads and routine code.

- No dependencies: one Node.js file (`server/server.mjs`), MCP over stdio.
- Two tools: `run_codex` and `run_agy`. Each returns only the final answer text, capped at 8,000 characters.
- Safe defaults: Codex runs with a `read-only` sandbox and agy runs in `plan` mode unless you ask for edits.
- Every prompt starts with a short brief: work only in the given folder, never read secrets, never commit, push or deploy, and give a short answer with `file:line` references.
- Each job writes a small status file to `server/status/` (kept for 24 hours). A monitor page can read these files; they are never sent to the model.

## Requirements

- Node.js 18+
- `codex` and/or `agy` installed and signed in, and on `PATH`

## Install

1. Clone the repo:
   ```
   git clone https://github.com/fufu4826/lc-agents ~/lc-agents
   ```
2. Register the server with Claude Code:
   ```
   claude mcp add lc-agents --scope user -- node ~/lc-agents/server/server.mjs
   ```
   Optional: describe your project in the brief the delegates get:
   ```
   claude mcp add lc-agents --scope user -e LC_AGENTS_PROJECT="the Acme repo (Node backend, React web)" -- node ~/lc-agents/server/server.mjs
   ```
3. Install the skill so Claude knows when and how to use the tools:
   ```
   mkdir -p ~/.claude/skills/lc-agents && cp ~/lc-agents/skill/SKILL.md ~/.claude/skills/lc-agents/
   ```

## Use

Ask Claude something like "ask agy neon to find every place we parse dates" or "have Codex review this diff". See [skill/SKILL.md](skill/SKILL.md) for the models, arguments and rules.

Model names change over time. Run `agy models` and update `AGY_FAMILIES` in `server/server.mjs` when they do.

## License

MIT
