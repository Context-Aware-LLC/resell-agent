// Load ./.env when present, so agents can call `node dist/cli.js` (or the
// `resell` bin) directly: `npm run` prints a banner on stdout that breaks
// --json parsing. Values already in the environment win.
import { existsSync, readFileSync } from "node:fs";

// Same rules as applyEnvFile in desktop/main.mjs, so one file means the same to both.
// node's parseEnv cuts an unquoted value at '#', and every eBay token contains one.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}
