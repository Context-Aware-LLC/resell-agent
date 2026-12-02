// Listens on an ephemeral port and closes cleanly. No Electron, photos, or network APIs.
import assert from "node:assert";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "resell-agent-gui-server-"));
process.env.GUI_DATA_DIR = dir;
process.env.GUI_ALLOW_REMOTE = "";
process.env.GUI_HOST = "";

const shoeId = "12345678-1234-1234-1234-123456789012";
await mkdir(join(dir, shoeId));
await writeFile(join(dir, shoeId, "draft.json"), JSON.stringify({
  createdAt: new Date().toISOString(), photos: [],
  draft: {
    attributes: { category: "Pumps", size: "37.5", dimensions: "11 x 4 x 5 in (estimate)", shippingWeightLb: 2.5 },
    listings: [],
  },
}));

const { startGui } = await import("./gui.js");
const handle = await startGui(0);

try {
  assert.match(handle.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(handle.host, "127.0.0.1");
  assert.ok(handle.port > 0);
  const response = await fetch(handle.url);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /resell/i);
  // Only eBay starts checked: Depop blocks automated access (403, 2026-11-27) and Poshmark fill isn't built.
  const checked = [...html.matchAll(/name="platforms" value="(\w+)"( checked)?/g)].map((m) => `${m[1]}:${m[2] ? "on" : "off"}`);
  assert.deepEqual(checked.sort(), ["depop:off", "ebay:on", "poshmark:off"]);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /gui_token=/);
  assert.match(cookie, /HttpOnly/i);
  const draftResponse = await fetch(`${handle.url}/api/draft/${shoeId}`, {
    headers: { Cookie: cookie.split(";")[0] },
  });
  assert.equal(draftResponse.status, 200);
  const { draft } = await draftResponse.json() as { draft: { attributes: { dimensions: string | null; size: string; shippingWeightLb: number } } };
  assert.equal(draft.attributes.dimensions, null, "stored shoes hide estimates in the GUI summary");
  assert.equal(draft.attributes.size, "37.5");
  assert.equal(draft.attributes.shippingWeightLb, 2.5);
  console.log("gui-server.test ok");
} finally {
  await handle.close();
  await handle.close();
  await rm(dir, { recursive: true, force: true });
}
