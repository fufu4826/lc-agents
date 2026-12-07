// lc-agents: minimal stdio MCP server that delegates work to Codex and agy.
// No dependencies. Tools: run_codex, run_agy. Output is capped to save tokens.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

// Bare names resolve via PATH; full .exe paths returned ENOENT under node spawn on this PC.
const CODEX = "codex";
const AGY = "agy";
const MAX_OUT = 8000;

// Job status for the agent-monitor page: one small JSON file per job in ./status.
// Not sent to the model, so it costs no tokens. A write failure must never break a job.
const STATUS_DIR = join(dirname(fileURLToPath(import.meta.url)), "status");
const KEEP_MS = 24 * 60 * 60 * 1000;
try {
  mkdirSync(STATUS_DIR, { recursive: true });
} catch {}

function pruneStatus() {
  try {
    for (const f of readdirSync(STATUS_DIR)) {
      const p = join(STATUS_DIR, f);
      if (Date.now() - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true });
    }
  } catch {}
}

function writeJob(job) {
  try {
    const file = join(STATUS_DIR, `${job.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(job, null, 2));
    renameSync(`${file}.tmp`, file);
  } catch {}
}

function startJob(tool, info) {
  pruneStatus();
  const job = {
    id: randomUUID(),
    tool,
    ...info,
    prompt: String(info.prompt).replace(/\s+/g, " ").slice(0, 300),
    state: "running",
    pid: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    outChars: null,
  };
  writeJob(job);
  return job;
}

function setPid(job, pid) {
  job.pid = pid;
  writeJob(job);
}

function finishJob(job, code, outChars) {
  job.state = code === 0 ? "done" : "failed";
  job.exitCode = code;
  job.endedAt = new Date().toISOString();
  job.outChars = outChars;
  writeJob(job);
}

// Every call is a fresh one-shot session (codex exec / agy -p, no resume). This brief is prepended so callers
// can send short task prompts and still get safe, compact answers.
// Prepended to every delegated prompt. Set LC_AGENTS_PROJECT to describe your repo, e.g. "the Acme repo (Node backend, React web)".
const PROJECT = process.env.LC_AGENTS_PROJECT || "this repository";
const BRIEF = `You are a one-shot worker on ${PROJECT}. This is a fresh session: you know only this message.
Rules:
- Work only inside the working directory. Search first, then read only the files and line ranges you need. No unrelated refactors.
- Never read or print secrets (.env*, credential files, tokens, keys).
- Never run git commit/push, deploys, ssh, database commands or network calls.
- If you edit code, keep the existing style and run the relevant single test file if one exists.
Final answer: plain text, as short as possible (at most 10 lines unless the task says otherwise): what you did or found, with file:line references, and what you could not verify. No code dumps unless asked; for edits, list each changed file with one line.

TASK:
`;

// agy may use every model it lists (`agy models`); pick per task.
// family -> efforts it offers (null = no effort suffix). Highest offered effort is used when the asked one is missing.
const AGY_FAMILIES = {
  hydrogen: { id: "gemini-4-hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
  neon: { id: "gemini-4-neon", efforts: ["low", "medium", "high", "xhigh"] },
  carbon: { id: "gemini-4-carbon", efforts: ["low", "medium", "high"] },
  orchestrator: { id: "gemini-pro-orchestrator-neon", efforts: null },
  "orchestrator-carbon": { id: "gemini-pro-orchestrator", efforts: null },
  "orchestrator-argon": { id: "gemini-pro-orchestrator-argon", efforts: null },
  sonnet: { id: "claude-sonnet-5-5", efforts: ["low", "medium", "high"] },
  opus: { id: "claude-opus-5-5", efforts: ["low", "medium", "high"] },
};
const EFFORTS = ["low", "medium", "high", "xhigh"];
function agyModel(family, effort) {
  const f = AGY_FAMILIES[family];
  if (!f) return null;
  if (!f.efforts) return f.id;
  const e = f.efforts.includes(effort) ? effort : f.efforts.filter((x) => EFFORTS.indexOf(x) <= EFFORTS.indexOf(effort)).pop() || f.efforts[0];
  return `${f.id}-${e}`;
}

const TOOLS = [
  {
    name: "run_codex",
    description:
      "Delegate a coding or analysis task to Codex (codex exec). Returns only Codex's final message, capped. Default sandbox is read-only.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Full task, self-contained" },
        cwd: { type: "string", description: "Working directory (absolute path)" },
        sandbox: { type: "string", enum: ["read-only", "workspace-write"], description: "Default read-only" },
        model: {
          type: "string",
          enum: ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"],
          description: "sol = hard/complex code; terra = general coding (use effort medium); luna = bulk code or debugging. Default gpt-6.1-sol",
        },
        effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh"],
          description: "Reasoning effort. Default low for sol, medium for terra; use high for luna debugging",
        },
        timeout_sec: { type: "number", description: "Default 900" },
      },
      required: ["prompt", "cwd"],
    },
  },
  {
    name: "run_agy",
    description:
      "Delegate a task to agy (Antigravity). Returns only the final text, capped. Default mode is plan (no edits). Pick model by task: neon = search/read-heavy analysis, finding things across many files, research (smart, mid cost); hydrogen = fast cheap everyday coding/edits (default); carbon = hardest long-horizon reasoning (in plan mode it may only write a plan file, so use accept-edits or neon for direct answers); orchestrator = Neon plans + Hydrogen executes, for big multi-step builds (also orchestrator-carbon; orchestrator-argon may be retired); sonnet/opus = Claude via agy (opus for hardest code review).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Full task, self-contained" },
        cwd: { type: "string", description: "Working directory (absolute path)" },
        model: { type: "string", enum: Object.keys(AGY_FAMILIES), description: "Default hydrogen. See tool description." },
        effort: { type: "string", enum: ["low", "medium", "high", "xhigh"], description: "Default medium; xhigh for hard reasoning. Ignored by orchestrator*; carbon/sonnet/opus top out at high." },
        mode: { type: "string", enum: ["plan", "accept-edits"], description: "Default plan" },
        timeout_sec: { type: "number", description: "Default 900" },
      },
      required: ["prompt", "cwd"],
    },
  },
];

function runProcess(cmd, args, cwd, timeoutSec, onSpawn) {
  return new Promise((resolve) => {
    // stdin must be closed: codex otherwise waits for piped stdin to end
    const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    onSpawn?.(child.pid);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutSec * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: String(e) });
    });
  });
}

function cap(text) {
  const t = (text || "").trim();
  return t.length > MAX_OUT ? t.slice(0, MAX_OUT) + `\n...[truncated ${t.length - MAX_OUT} chars]` : t;
}

async function runCodex({ prompt, cwd, sandbox = "read-only", model = "gpt-6.1-sol", effort, timeout_sec = 900 }) {
  effort ??= model === "gpt-6.1-terra" ? "medium" : "low";
  const job = startJob("run_codex", { model, effort, sandbox, cwd, prompt });
  const dir = mkdtempSync(join(tmpdir(), "lc-codex-"));
  const outFile = join(dir, "last.txt");
  try {
    const args = ["exec", "-m", model, "-c", `model_reasoning_effort="${effort}"`, "-s", sandbox, "-C", cwd, "-o", outFile, "--skip-git-repo-check", BRIEF + prompt];
    const r = await runProcess(CODEX, args, cwd, timeout_sec, (pid) => setPid(job, pid));
    let last = "";
    try {
      last = readFileSync(outFile, "utf8");
    } catch {}
    const text =
      r.code !== 0 && !last ? `codex failed (exit ${r.code}):\n${cap(r.err || r.out)}` : cap(last || r.out);
    finishJob(job, r.code, text.length);
    return text;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runAgy({ prompt, cwd, model: family = "hydrogen", effort = "medium", mode = "plan", timeout_sec = 900 }) {
  const model = agyModel(family, effort);
  if (!model) return `invalid model: ${family}`;
  const job = startJob("run_agy", { model, effort, mode, cwd, prompt });
  const args = ["-p", BRIEF + prompt, "--model", model, "--mode", mode, "--output-format", "text", "--add-dir", cwd];
  const r = await runProcess(AGY, args, cwd, timeout_sec, (pid) => setPid(job, pid));
  const text = r.code !== 0 ? `agy failed (exit ${r.code}):\n${cap(r.err || r.out)}` : cap(r.out);
  finishJob(job, r.code, text.length);
  return text;
}

async function callTool(name, args) {
  if (name === "run_codex") return runCodex(args);
  if (name === "run_agy") return runAgy(args);
  throw new Error(`unknown tool: ${name}`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (id === undefined) return; // notifications need no reply
  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "lc-agents", version: "0.1.0" },
        },
      });
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      const text = await callTool(params.name, params.arguments || {});
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    } else if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
    } else {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  } catch (e) {
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `error: ${e.message}` }], isError: true } });
  }
});
