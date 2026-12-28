// The phone folder: what is new, what is used, and nothing half-copied. Temporary folders only.
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createInbox } from "./inbox.js";

function setup(): { folder: string; state: string; add(name: string, content?: string, minute?: number): void; done(): void } {
  const root = mkdtempSync(join(tmpdir(), "resell-inbox-"));
  const folder = join(root, "phone");
  mkdirSync(folder);
  return {
    folder,
    state: join(root, "data", "inbox.json"),
    add(name, content = name, minute = 0) {
      writeFileSync(join(folder, name), content);
      const at = new Date(Date.UTC(2026, 11, 26, 10, minute));
      utimesSync(join(folder, name), at, at);
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}
const names = (photos: { name: string }[]) => photos.map((p) => p.name);

test("the first run treats what is there as earlier, and later photos as new", async () => {
  const t = setup();
  try {
    t.add("old.jpg");
    const inbox = createInbox(t.folder, t.state);
    assert.deepEqual((await inbox.list()).map((p) => [p.name, p.earlier]), [["old.jpg", true]]);
    t.add("new.jpg", "new", 5);
    await inbox.list();
    const listed = await inbox.list();
    assert.deepEqual(listed.map((p) => [p.name, p.earlier]), [["new.jpg", false], ["old.jpg", true]], "newest first");
    assert.equal(listed[0].takenAt, "2026-12-26T10:05:00.000Z");
    // Still so after a restart.
    const again = createInbox(t.folder, t.state);
    await again.list();
    assert.deepEqual((await again.list()).map((p) => p.earlier), [false, true]);
  } finally { t.done(); }
});

test("a photo shows only once its size and time have held still, and an empty one never does", async () => {
  const t = setup();
  try {
    const inbox = createInbox(t.folder, t.state);
    assert.deepEqual(await inbox.list(), []);
    t.add("a.jpg", "part");
    t.add("empty.jpg", "");
    assert.deepEqual(names(await inbox.list()), []);
    t.add("a.jpg", "part and more");
    assert.deepEqual(names(await inbox.list()), [], "it grew, so it waits again");
    assert.deepEqual(names(await inbox.list()), ["a.jpg"]);
    assert.deepEqual(names(await inbox.list()), ["a.jpg"]);
  } finally { t.done(); }
});

test("a used photo is earlier, and the same name with new content is new", async () => {
  const t = setup();
  try {
    const inbox = createInbox(t.folder, t.state);
    await inbox.list();
    t.add("a.jpg", "first");
    await inbox.list();
    const [photo] = await inbox.list();
    await inbox.markUsed([photo.id]);
    assert.equal((await inbox.list())[0].earlier, true);
    t.add("a.jpg", "another photo", 9);
    await inbox.list();
    const [reused] = await inbox.list();
    assert.equal(reused.earlier, false);
    assert.notEqual(reused.id, photo.id);
    assert.deepEqual(readdirSync(join(t.state, "..")), ["inbox.json"], "no temporary file is left");
  } finally { t.done(); }
});

test("subfolders and other files are ignored, and a missing folder is empty", async () => {
  const t = setup();
  try {
    const inbox = createInbox(t.folder, t.state);
    await inbox.list();
    mkdirSync(join(t.folder, "work"));
    writeFileSync(join(t.folder, "work", "inner.jpg"), "x");
    mkdirSync(join(t.folder, "folder.jpg"));
    for (const name of ["a.JPG", "b.jpeg", "c.png", "d.webp", "e.tif", "f.tiff", "g.mp4", "h.txt", "i.jpg.part"]) t.add(name);
    await inbox.list();
    assert.deepEqual(names(await inbox.list()).sort(), ["a.JPG", "b.jpeg", "c.png", "d.webp", "e.tif", "f.tiff"]);
    const state = join(t.folder, "..", "other", "inbox.json");
    const missing = createInbox(join(t.folder, "nope"), state);
    assert.deepEqual(await missing.list(), []);
    assert.equal(existsSync(state), false, "a folder that is not there yet does not count as the first run");
  } finally { t.done(); }
});

test("find keeps the asked order and says when a photo is gone", async () => {
  const t = setup();
  try {
    for (const [i, name] of ["a.jpg", "b.jpg", "c.jpg"].entries()) t.add(name, name, i);
    const inbox = createInbox(t.folder, t.state);
    const [c, b, a] = await inbox.list();
    assert.deepEqual(names(await inbox.find([b.id, a.id, c.id])), ["b.jpg", "a.jpg", "c.jpg"]);
    rmSync(join(t.folder, "b.jpg"));
    await assert.rejects(inbox.find([a.id, b.id]), { message: "A photo is no longer in the phone folder. Refresh and pick again." });
    await assert.rejects(inbox.find(["nope"]), /no longer in the phone folder/);
  } finally { t.done(); }
});

test("an unreadable state file uses nothing up and stays as it is until a photo is used", async () => {
  const t = setup();
  try {
    t.add("a.jpg");
    mkdirSync(join(t.state, ".."));
    writeFileSync(t.state, "{ broken");
    const inbox = createInbox(t.folder, t.state);
    await inbox.list();
    const [photo] = await inbox.list();
    assert.equal(photo.earlier, false);
    assert.equal(readFileSync(t.state, "utf8"), "{ broken");
    await inbox.markUsed([photo.id]);
    assert.deepEqual(JSON.parse(readFileSync(t.state, "utf8")), [photo.id]);
  } finally { t.done(); }
});

const ITEM = "2026-12-28_12-34-56_001";
function addItem(t: ReturnType<typeof setup>, folder: string, title: string, photos: string[]): void {
  mkdirSync(join(t.folder, folder), { recursive: true });
  photos.forEach((name, i) => t.add(join(folder, name), name, i));
  writeFileSync(join(t.folder, folder, "item.json"), JSON.stringify({ title, photos }));
}

test("a received item shows at once, its photos in the order sent and tied to the typed text", async () => {
  const t = setup();
  try {
    addItem(t, ITEM, "Kyodan / Jacket", ["J-001.jpg", "J-002.jpg", "J-003.jpg"]);
    const inbox = createInbox(t.folder, t.state);
    const listed = await inbox.list();
    assert.deepEqual(listed.map((p) => p.earlier), [false, false, false], "never swallowed by the first run");
    assert.deepEqual([...listed].sort((a, b) => a.item!.order - b.item!.order).map((p) => [p.name, p.item]), [
      ["J-001.jpg", { folder: ITEM, title: "Kyodan / Jacket", order: 0 }],
      ["J-002.jpg", { folder: ITEM, title: "Kyodan / Jacket", order: 1 }],
      ["J-003.jpg", { folder: ITEM, title: "Kyodan / Jacket", order: 2 }],
    ]);
    const [found] = await inbox.find([listed[0].id]);
    assert.equal(found.path, join(t.folder, ITEM, listed[0].name));
    await inbox.markUsed([listed[0].id]);
    assert.equal((await inbox.list()).filter((p) => p.earlier).length, 1);
  } finally { t.done(); }
});

test("the same photo name in two items is two photos", async () => {
  const t = setup();
  try {
    addItem(t, ITEM, "Jacket", ["J-001.jpg"]);
    addItem(t, "2026-12-28_12-34-56_002", "Jacket", ["J-001.jpg"]);
    const ids = (await createInbox(t.folder, t.state).list()).map((p) => p.id);
    assert.equal(new Set(ids).size, 2);
  } finally { t.done(); }
});

test("an item still arriving, a damaged one, and a name pointing outside are left out", async () => {
  const t = setup();
  try {
    mkdirSync(join(t.folder, ITEM));
    t.add(join(ITEM, "J-001.jpg"));
    addItem(t, "2026-12-28_12-34-56_002", "Outside", ["../outside.jpg"]);
    mkdirSync(join(t.folder, "2026-12-28_12-34-56_003"));
    writeFileSync(join(t.folder, "2026-12-28_12-34-56_003", "item.json"), "{ broken");
    addItem(t, "2026-12-28_12-34-56_004", "Good", ["G-001.jpg", "G-002.jpg"]);
    rmSync(join(t.folder, "2026-12-28_12-34-56_004", "G-001.jpg"));
    const inbox = createInbox(t.folder, t.state);
    assert.deepEqual(names((await inbox.list()).filter((p) => p.item)), ["G-002.jpg"]);
  } finally { t.done(); }
});
