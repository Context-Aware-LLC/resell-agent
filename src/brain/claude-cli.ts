// Local-only model backend: runs the Claude Code CLI (`claude -p`) signed in with your own
// Claude subscription, instead of calling the Messages API with a key. Anthropic's terms allow
// a personal subscription only in the unmodified Claude Code binary on your own machine, so
// this refuses to run on a host (Render). Every call starts a bare session: no tools, MCP
// servers, hooks, skills or CLAUDE.md, so the reply depends on the prompt alone.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Msg } from "./anthropic.js";

type Env = NodeJS.ProcessEnv;
type Block = Exclude<Msg["content"], string>[number];

const TIMEOUT_MS = 5 * 60_000;

export function hosted(env: Env = process.env): boolean {
  return Boolean(env.RENDER?.trim());
}

/**
 * CLAUDE_BACKEND=subscription uses the Claude Code CLI; CLAUDE_BACKEND=api uses the key.
 * Unset, the subscription is used only when no API credential is configured.
 */
export function useSubscription(env: Env = process.env): boolean {
  const choice = env.CLAUDE_BACKEND?.trim().toLowerCase() || "";
  if (choice && choice !== "subscription" && choice !== "api") {
    throw new Error(`CLAUDE_BACKEND must be "subscription" or "api", not "${choice}".`);
  }
  if (choice === "api") return false;
  const noKey = !env.ANTHROPIC_AUTH_TOKEN?.trim() && !env.ANTHROPIC_API_KEY?.trim();
  if (choice === "subscription" && hosted(env)) {
    throw new Error("CLAUDE_BACKEND=subscription is local-only; a hosted deploy must use ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN.");
  }
  return choice === "subscription" || (noKey && !hosted(env));
}

/** The CLI takes user turns only, so a multi-turn history is replayed inside one user turn. */
export function toUserContent(messages: Msg[]): Block[] {
  const blocks = (c: Msg["content"]): Block[] => (typeof c === "string" ? [{ type: "text", text: c }] : c);
  if (messages.length === 1 && messages[0].role === "user") return blocks(messages[0].content);
  return messages.flatMap((m, i): Block[] => [
    { type: "text", text: i === messages.length - 1 ? "[latest user turn]" : m.role === "assistant" ? "[your earlier reply]" : "[earlier user turn]" },
    ...blocks(m.content),
  ]);
}

const WEB_TOOLS = "WebSearch,WebFetch";

export function cliArgs(systemFile: string, model: string, web = false): string[] {
  return [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--system-prompt-file", systemFile,
    "--model", model,
    "--tools", web ? WEB_TOOLS : "",
    ...(web ? ["--allowedTools", WEB_TOOLS] : []),
    "--setting-sources", "",
    "--strict-mcp-config",
    "--settings", JSON.stringify({ disableAllHooks: true }),
    "--disable-slash-commands",
    "--no-session-persistence",
  ];
}

/** The child runs on the subscription login: API credentials and gateway settings are dropped. */
export function cliEnv(env: Env = process.env): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) if (!k.startsWith("ANTHROPIC_")) out[k] = v;
  out.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  out.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  return out;
}

// On Windows `claude` is a .cmd shim, which spawn can't run without a shell; find the real exe.
export function claudeExecutable(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env.CLAUDE_CLI_PATH?.trim();
  if (override) return override;
  if (platform !== "win32") return "claude";
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)) {
    const exe = join(dir, "claude.exe");
    if (existsSync(exe)) return exe;
    const npmExe = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    if (existsSync(npmExe)) return npmExe;
  }
  throw new Error("Claude Code CLI not found on PATH. Install it and run `claude` once to sign in, or set CLAUDE_CLI_PATH.");
}

type ResultEvent = { type: "result"; subtype?: string; is_error?: boolean; result?: string; stop_reason?: string };

export function readResult(stdout: string): ResultEvent {
  const events = stdout
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l) as { type?: string });
  const result = events.find((e): e is ResultEvent => e.type === "result");
  if (!result) throw new Error(`claude CLI gave no result: ${stdout.slice(-300)}`);
  if (result.is_error || result.subtype !== "success") throw new Error(`claude CLI error: ${result.result ?? result.subtype}`);
  return result;
}

/** The CLI sets its own output budget, so there is no max_tokens to pass. */
export async function completeWithClaudeCode(system: string, messages: Msg[], options: { web?: boolean } = {}): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "resell-claude-"));
  const systemFile = join(dir, "system.txt");
  writeFileSync(systemFile, system, "utf8");
  const model = process.env.CLAUDE_CLI_MODEL?.trim() || "sonnet";
  const input = JSON.stringify({ type: "user", message: { role: "user", content: toUserContent(messages) } }) + "\n";
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(claudeExecutable(), cliArgs(systemFile, model, options.web), { cwd: dir, env: cliEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let out = "";
      let err = "";
      const timer = setTimeout(() => { child.kill(); reject(new Error(`claude CLI timed out after ${TIMEOUT_MS / 1000}s`)); }, TIMEOUT_MS);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 || out.includes('"type":"result"')) resolve(out);
        else reject(new Error(`claude CLI exited ${code}: ${(err || out).slice(-400)}`));
      });
      child.stdin.end(input);
    });
    const result = readResult(stdout);
    const text = (result.result ?? "").trim();
    if (result.stop_reason === "max_tokens") throw new Error(`claude reply hit its output limit and was cut off: ${text.slice(0, 120)}`);
    return text;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
