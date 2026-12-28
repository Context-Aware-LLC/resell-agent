import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("keeps # in values, quoted or not, and lets the environment win", () => {
  const dir = mkdtempSync(join(tmpdir(), "resell-env-"));
  try {
    writeFileSync(join(dir, ".env"), "# note\nLE_BARE=v^1.1#i^1#f^0\r\nLE_QUOTED=\"v^1.1#i^1\"\nLE_SET=file\n");
    const script = `await import(${JSON.stringify(new URL("./load-env.js", import.meta.url).href)});
      console.log(JSON.stringify([process.env.LE_BARE, process.env.LE_QUOTED, process.env.LE_SET]))`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir, encoding: "utf8", env: { ...process.env, LE_SET: "shell" },
    });
    assert.deepEqual(JSON.parse(out), ["v^1.1#i^1#f^0", "v^1.1#i^1", "shell"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
