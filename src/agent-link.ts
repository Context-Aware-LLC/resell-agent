// How the connector (src/mcp.ts) reaches the app: a fixed local port, and a key only this user's programs can read.
// The phone app has a key of its own, so neither can be used for the other.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appDataRoot } from "./browser-automation.js";

/** The port the browser panel (extension/panel.js) and the connector look for the app on. */
// Not 44620-48715: WSL in mirrored networking mode holds that range on Windows, and the listen fails.
export const LOCAL_PORT = 27615;

export const agentKeyPath = (): string => process.env.RESELL_AGENT_KEY_FILE?.trim() || join(appDataRoot(), "agent-key");
export const phoneKeyPath = (): string => process.env.RESELL_PHONE_KEY_FILE?.trim() || join(appDataRoot(), "phone-key");

export async function readAgentKey(path = agentKeyPath()): Promise<string | null> {
  const key = await readFile(path, "utf8").then((value) => value.trim(), () => "");
  return key.length >= 32 ? key : null;
}

/** Kept between runs, so a connector that is already open still works after the app restarts. */
export async function ensureAgentKey(path = agentKeyPath()): Promise<string> {
  const known = await readAgentKey(path);
  if (known) return known;
  const key = randomBytes(32).toString("base64url");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, key, { encoding: "utf8", mode: 0o600 });
  return key;
}
