// The Settings folders over HTTP: where photos are read from, and where they go once an item is built.
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";

const root = mkdtempSync(join(tmpdir(), "resell-filing-"));
process.env.GUI_DATA_DIR = join(root, "data");
process.env.PHONE_PHOTOS_DIR = join(root, "standard");
process.env.GUI_ALLOW_REMOTE = "";
process.env.GUI_HOST = "";
const { startGui, draftBuilder, prepWorkers, orienters } = await import("./gui.js");

orienters.create = () => null;
prepWorkers.create = () => null;
draftBuilder.build = (async () => ({
  attributes: { productName: "Thing", brand: "Kyodan", category: "Jacket" }, price: { suggested: 1 }, comps: [], comparison: [], retail: [], listings: [],
})) as unknown as typeof draftBuilder.build;

const gui = await startGui(0);
const cookie = (await fetch(gui.url)).headers.get("set-cookie")!.split(";")[0];
after(async () => {
  await gui.close();
  rmSync(root, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const response = await fetch(gui.url + path, {
    method,
    headers: { Cookie: cookie, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const incoming = join(root, "in"), out = join(root, "out"), moved = join(root, "moved");
const today = new Date();
const day = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const settings = { incoming, outgoing: out, originals: "move", moveTo: moved, folderName: "" };

/** Puts a photo in the incoming folder and builds an item from it. */
async function build(name: string) {
  writeFileSync(join(incoming, name), await sharp({ create: { width: 40, height: 40, channels: 3, background: "red" } }).jpeg().toBuffer());
  await api("GET", "/api/inbox");
  const { body: inbox } = await api("GET", "/api/inbox");
  const photo = inbox.photos.find((p: any) => p.name === name);
  const { body: prep } = await api("POST", "/api/prep", { inbox: [photo.id] });
  const form = new FormData();
  form.set("prep", prep.id);
  form.set("notes", "");
  form.append("platforms", "ebay");
  const built = await api("POST", "/api/draft", form);
  assert.equal(built.status, 200, JSON.stringify(built.body));
  return built.body;
}

test("folders are saved, read from and filed into", async () => {
  mkdirSync(incoming, { recursive: true });
  const saved = await api("PUT", "/api/folders", settings);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await api("GET", "/api/inbox")).body.folder, incoming);
  assert.equal((await api("GET", "/api/folders")).body.settings.folderName, "{date} {brand} {category}");

  assert.equal((await build("a.jpg")).filing, "");
  assert.deepEqual(readdirSync(join(out, `${day} Kyodan Jacket`)), ["01.jpg"]);
  assert.deepEqual(readdirSync(join(moved, `${day} Kyodan Jacket`)), ["a.jpg"]);
  assert.equal(existsSync(join(incoming, "a.jpg")), false);
  assert.equal((await build("b.jpg")).filing, "");
  assert.ok(existsSync(join(out, `${day} Kyodan Jacket 2`, "01.jpg")));
});

test("an unusable outgoing folder leaves the originals alone", async () => {
  rmSync(out, { recursive: true, force: true });
  writeFileSync(out, "a file where the folder should be");
  const item = await build("c.jpg");
  assert.match(item.filing, /originals were left alone/);
  assert.ok(readFileSync(join(incoming, "c.jpg")).length);
});
