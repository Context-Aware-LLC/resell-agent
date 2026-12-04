// Pure checks for the local subscription backend. The live CLI call is not run here.
// Run: npm run build && node dist/brain/claude-cli.test.js
import assert from "node:assert/strict";
import { cliArgs, cliEnv, readResult, toUserContent, useSubscription } from "./claude-cli.js";
import { modelConfigured } from "./anthropic.js";

// Backend choice.
assert.equal(useSubscription({}), true, "no key, local: subscription");
assert.equal(useSubscription({ ANTHROPIC_API_KEY: "k" }), false, "a key keeps the API");
assert.equal(useSubscription({ ANTHROPIC_API_KEY: "k", CLAUDE_BACKEND: "subscription" }), true);
assert.equal(useSubscription({ CLAUDE_BACKEND: "api" }), false);
assert.equal(useSubscription({ RENDER: "true" }), false, "hosted never falls back to the subscription");
assert.throws(() => useSubscription({ RENDER: "true", CLAUDE_BACKEND: "subscription" }), /local-only/);
assert.throws(() => useSubscription({ CLAUDE_BACKEND: "max" }), /must be/);
assert.equal(modelConfigured({ RENDER: "true" }), false);
assert.equal(modelConfigured({}), true);

// A single user turn passes through; a history is replayed in order inside one turn.
const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg", data: "AA" } };
assert.deepEqual(toUserContent([{ role: "user", content: "hi" }]), [{ type: "text", text: "hi" }]);
assert.deepEqual(toUserContent([{ role: "user", content: [image] }]), [image]);
assert.deepEqual(
  toUserContent([
    { role: "user", content: "write" },
    { role: "assistant", content: "{}" },
    { role: "user", content: "shorter" },
  ]).map((b) => (b.type === "text" ? b.text : b.type)),
  ["[earlier user turn]", "write", "[your earlier reply]", "{}", "[latest user turn]", "shorter"]
);

// The child gets no tools and no API credentials.
const args = cliArgs("sys.txt", "sonnet");
assert.equal(args[args.indexOf("--tools") + 1], "");
assert.ok(args.includes("--strict-mcp-config") && args.includes("--no-session-persistence"));
const env = cliEnv({ ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "x", PATH: "p" });
assert.equal(env.ANTHROPIC_API_KEY, undefined);
assert.equal(env.ANTHROPIC_BASE_URL, undefined);
assert.equal(env.PATH, "p");

// Result parsing.
const ok = '{"type":"system","subtype":"init"}\n{"type":"result","subtype":"success","is_error":false,"result":"{\\"a\\":1}"}\n';
assert.equal(readResult(ok).result, '{"a":1}');
assert.throws(() => readResult('{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Not logged in"}'), /Not logged in/);
assert.throws(() => readResult("garbage"), /no result/);

console.log("claude-cli.test ok");
