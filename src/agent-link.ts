// How the connector (src/mcp.ts) reaches the app: a fixed local port, and a key only this user's programs can read.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appDataRoot } from "./browser-automation.js";

/** The port the browser panel (extension/panel.js) and the connector look for the app on. */
export const LOCAL_PORT = 47615;

export const agentKeyPath = (): string => process.env.RESELL_AGENT_KEY_FILE?.trim() || join(appDataRoot(), "agent-key");

export async function readAgentKey(): Promise<string | null> {
  const key = await readFile(agentKeyPath(), "utf8").then((value) => value.trim(), () => "");
  return key.length >= 32 ? key : null;
}

/** Kept between runs, so a connector that is already open still works after the app restarts. */
export async function ensureAgentKey(): Promise<string> {
  const known = await readAgentKey();
  if (known) return known;
  const key = randomBytes(32).toString("base64url");
  await mkdir(dirname(agentKeyPath()), { recursive: true });
  await writeFile(agentKeyPath(), key, { encoding: "utf8", mode: 0o600 });
  return key;
}
