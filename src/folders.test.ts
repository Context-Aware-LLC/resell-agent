import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  DEFAULT_FOLDERS, folderName, loadFolderSettings, makeItemFolder, moveOriginals, overwriteOriginal, saveFolderSettings,
} from "./folders.js";
import { filePhotos, type Filed } from "./filing.js";

const root = mkdtempSync(join(tmpdir(), "resell-folders-"));
after(() => rmSync(root, { recursive: true, force: true }));
const file = (name: string, text = name) => { const path = join(root, name); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); return path; };

test("settings: defaults, saved values, and refusals", async () => {
  const path = join(root, "folders.json");
  assert.deepEqual(await loadFolderSettings(path), DEFAULT_FOLDERS);
  const incoming = join(root, "in");
  await saveFolderSettings(path, { incoming, outgoing: join(root, "out"), originals: "leave", moveTo: "", folderName: "" }, incoming);
  const saved = await loadFolderSettings(path);
  assert.equal(saved.outgoing, join(root, "out"));
  assert.equal(saved.folderName, "{date} {brand} {category}");
  const base = { ...DEFAULT_FOLDERS };
  await assert.rejects(saveFolderSettings(path, { ...base, outgoing: "relative" }, incoming), /full path/);
  await assert.rejects(saveFolderSettings(path, { ...base, originals: "move" }, incoming), /move the originals to/);
  await assert.rejects(saveFolderSettings(path, { ...base, outgoing: incoming }, incoming), /incoming/);
});

test("folder names drop empty values and what Windows refuses", () => {
  const values = { date: "2026-12-28", brand: "Kyodan", category: "Jacket", title: 'A/B: "x"?', sku: "" };
  assert.equal(folderName("{date} {brand} {category}", values), "2026-12-28 Kyodan Jacket");
  assert.equal(folderName("{date} {brand} {category}", { ...values, brand: "" }), "2026-12-28 Jacket");
  assert.equal(folderName("{title}. ", values), "AB x");
  assert.equal(folderName("{sku}", values), "Item");
  assert.equal(folderName("CON", values), "Item");
});

test("a taken folder name gets a number", async () => {
  const out = join(root, "made");
  assert.equal(await makeItemFolder(out, "Same"), join(out, "Same"));
  assert.equal(await makeItemFolder(out, "Same"), join(out, "Same 2"));
});

test("moving never overwrites, and removes an emptied phone item folder", async () => {
  const item = "2026-12-28_15-27-00_001";
  const photo = file(`in/${item}/a.jpg`, "new");
  file(`in/${item}/item.json`, "{}");
  const to = join(root, "moved");
  file("moved/a.jpg", "old");
  await moveOriginals([photo], to);
  assert.equal(readFileSync(join(to, "a.jpg"), "utf8"), "old");
  assert.equal(readFileSync(join(to, "a 2.jpg"), "utf8"), "new");
  assert.equal(existsSync(join(root, "in", item)), false);
});

test("overwriting replaces the file; another format becomes .jpg", async () => {
  const finished = file("finished.jpg", "cut");
  const jpg = file("over/a.jpg", "raw");
  assert.equal(await overwriteOriginal(jpg, finished), jpg);
  assert.equal(readFileSync(jpg, "utf8"), "cut");
  const item = "2026-12-28_15-27-00_002";
  const png = file(`over/${item}/b.png`, "raw");
  file(`over/${item}/item.json`, JSON.stringify({ title: "T", photos: ["b.png"] }));
  file(`over/${item}/b.jpg`, "other");
  const made = await overwriteOriginal(png, finished);
  assert.equal(made, join(root, "over", item, "b 2.jpg"));
  assert.equal(existsSync(png), false);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "over", item, "item.json"), "utf8")).photos, ["b 2.jpg"]);
  assert.equal(readdirSync(join(root, "over", item)).length, 3);
});

test("an item keeps where its original photos are, moved or not", async () => {
  for (const originals of ["leave", "move"] as const) {
    const photo = file(`kept-${originals}/a.jpg`, "raw");
    const item: Filed = {};
    const moveTo = join(dirname(photo), "done");
    await filePhotos({
      settings: { ...DEFAULT_FOLDERS, originals, moveTo }, item,
      values: { date: "", brand: "", category: "", title: "", sku: "" }, listed: [], first: 0,
      picks: [{ inboxId: "a", use: "original" }], originals: async () => [photo], written: async () => {},
    });
    assert.deepEqual(item.originals, [originals === "leave" ? photo : join(item.originalsFolder!, "a.jpg")]);
  }
});

test("overwriting touches only the incoming photos that were cut out", async () => {
  const [a, b, c] = ["a", "b", "c"].map((name) => file(`filing/${name}.jpg`, `raw ${name}`));
  const listed = ["l1", "l2", "l3"].map((name) => file(`listed/${name}.jpg`, name));
  const written: string[] = [];
  const note = await filePhotos({
    settings: { ...DEFAULT_FOLDERS, originals: "overwrite" }, item: {},
    values: { date: "", brand: "", category: "", title: "", sku: "" }, listed, first: 0,
    // Listed: a as it was, c cut out, and a dropped file cut out. b is left out.
    picks: [{ inboxId: "a", use: "original" }, { inboxId: "b", use: "leave out" }, { inboxId: "c", use: "cutout" }, { use: "cutout" }],
    originals: async (ids) => ids.map((id) => ({ a, b, c })[id as "a" | "b" | "c"]),
    written: async (paths) => { written.push(...paths); },
  });
  assert.equal(note, "");
  assert.deepEqual([a, b, c].map((path) => readFileSync(path, "utf8")), ["raw a", "raw b", "l2"]);
  assert.deepEqual(written, [c]);
});
