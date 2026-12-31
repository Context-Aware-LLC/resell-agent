// Tiny Anthropic Messages API client. No SDK dependency — one fetch call.
// Locally it can run on your Claude subscription instead (see claude-cli.ts).

import { completeWithClaudeCode, useSubscription } from "./claude-cli.js";

export interface Msg {
  role: "user" | "assistant";
  content:
    | string
    | Array<
        | { type: "text"; text: string }
        | {
            type: "image";
            source: { type: "base64"; media_type: string; data: string };
          }
      >;
}

export function messagesEndpoint(baseUrl = process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com"): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
}

export function authenticationHeaders(
  authToken = process.env.ANTHROPIC_AUTH_TOKEN,
  apiKey = process.env.ANTHROPIC_API_KEY
): Record<string, string> {
  if (authToken?.trim()) return { Authorization: `Bearer ${authToken.trim()}` };
  if (apiKey?.trim()) return { "x-api-key": apiKey.trim() };
  throw new Error("Missing env ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY.");
}

/** True when a model call can be made: an API credential, or the local subscription backend. */
export function modelConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return useSubscription(env) || Boolean(env.ANTHROPIC_AUTH_TOKEN?.trim() || env.ANTHROPIC_API_KEY?.trim());
  } catch {
    return false;
  }
}

/** `web`: the model may search and read web pages to answer. */
export async function complete(system: string, messages: Msg[], maxTokens = 1000, options: { web?: boolean } = {}): Promise<string> {
  if (useSubscription()) return completeWithClaudeCode(system, messages, options);
  const res = await fetch(messagesEndpoint(), {
    method: "POST",
    headers: {
      ...authenticationHeaders(),
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-5", max_tokens: maxTokens, system, messages,
      ...(options.web ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 6 }] } : {}),
    }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);

  const j = (await res.json()) as { content: Array<{ type: string; text?: string }>; stop_reason?: string };
  const text = j.content.map((b) => b.text ?? "").join("").trim();
  // A cut-off reply otherwise surfaces later as a baffling "no JSON" parse error.
  if (j.stop_reason === "max_tokens") throw new Error(`anthropic reply hit max_tokens (${maxTokens}) and was cut off: ${text.slice(0, 120)}`);
  return text;
}

// Models sometimes wrap JSON in prose or ```json fences, or send a second object after the
// first (a revised draft). Take the first complete object; braces inside strings don't count.
export function parseJson<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf("{");
  if (start === -1) throw new Error(`no JSON in model reply: ${raw.slice(0, 200)}`);
  let depth = 0;
  let inString = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(body.slice(start, i + 1)) as T;
  }
  throw new Error(`no complete JSON object in model reply: ${raw.slice(0, 200)}`);
}
