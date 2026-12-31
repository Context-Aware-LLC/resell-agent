// Preps over HTTP: cutting, changing, and building an item from one. The cutout tool and the writer are fakes the test controls.
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import type { Guess } from "./orientation.js";
import type { PrepView } from "./prep.js";
import type { CutRequest, CutResult } from "./prep-worker.js";

const root = mkdtempSync(join(tmpdir(), "resell-prep-"));
const data = join(root, "data"), phone = join(root, "phone");
mkdirSync(phone, { recursive: true });
process.env.GUI_DATA_DIR = data;
process.env.PHONE_PHOTOS_DIR = phone;
process.env.GUI_ALLOW_REMOTE = "";
process.env.GUI_HOST = "";
const { startGui, draftBuilder, prepWorkers, orienters, activePublishes } = await import("./gui.js");

type Color = "red" | "green" | "blue" | "white" | "black";
/** The nearest plain color of an image file or its bytes. */
async function colorOf(image: string | Buffer): Promise<Color> {
  const [r, g, b] = (await sharp(image).stats()).channels.map((c) => c.mean > 100);
  return r && g && b ? "white" : r ? "red" : g ? "green" : b ? "blue" : "black";
}
const picture = (background: string, width = 900, height = 600) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();

interface Asked { request: CutRequest; finish(color: string, result?: Partial<CutResult>): Promise<void>; fail(message: string): void }
let asked: Asked[] = [];
let workerClosed = 0;
let canCut = true;
prepWorkers.create = () => canCut ? {
  cut: (request) => new Promise((resolve, reject) => {
    asked.push({
      request,
      async finish(color, result = {}) {
        await sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toFile(request.out);
        resolve({ crop: request.manual ? request.crop : [10, 10, 110, 110], suggested: [10, 10, 110, 110], note: "", ...result });
      },
      fail: (message) => reject(new Error(message)),
    });
  }),
  close: async () => { workerClosed++; },
} : null;

/** What the fake orientation model says about the next photos, in the order they come in. */
let guesses: (Guess | null | Error)[] = [];
orienters.create = () => async () => {
  const next = guesses.shift() ?? null;
  if (next instanceof Error) throw next;
  return next;
};

let builds: { colors: Color[]; notes: string }[] = [];
let buildError: Error | null = null;
draftBuilder.build = (async (paths: string[], notes: string) => {
  builds.push({ colors: await Promise.all(paths.map(colorOf)), notes });
  if (buildError) throw buildError;
  return { attributes: { productName: "Thing" }, price: { suggested: 1 }, comps: [], comparison: [], retail: [], listings: [] };
}) as unknown as typeof draftBuilder.build;

let gui = await startGui(0);
let cookie = "";
const signIn = async () => { cookie = (await fetch(gui.url)).headers.get("set-cookie")!.split(";")[0]; };
await signIn();
after(async () => {
  await gui.close();
  rmSync(root, { recursive: true, force: true });
});

async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const form = body instanceof FormData;
  const response = await fetch(gui.url + path, {
    method,
    headers: { Cookie: cookie, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}
const bytes = async (url: string) => Buffer.from(await (await fetch(gui.url + url, { headers: { Cookie: cookie } })).arrayBuffer());
async function until<T>(look: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (let i = 0; i < 300; i++) {
    const value = await look();
    if (value) return value as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("waited too long");
}
async function files(...colors: string[]): Promise<FormData> {
  const form = new FormData();
  for (const color of colors) form.append("photos", new Blob([new Uint8Array(await picture(color))]), "x.jpg");
  return form;
}
/** Photos in a prep, nothing cut yet. */
async function hold(...colors: string[]): Promise<PrepView> {
  asked = [];
  builds = [];
  const made = await api<PrepView>("POST", "/api/prep", await files(...colors));
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return made.body;
}
const go = (prep: PrepView) => api<PrepView>("PATCH", `/api/prep/${prep.id}`, { cut: true });
async function upload(...colors: string[]): Promise<PrepView> {
  const prep = await hold(...colors);
  assert.equal((await go(prep)).status, 200);
  return prep;
}
const see = async (id: string) => (await api<PrepView>("GET", `/api/prep/${id}`)).body;
const cutNumber = (n: number) => until(() => asked[n]);
const patch = (prep: PrepView, index: number, change: unknown) => api<PrepView>("PATCH", `/api/prep/${prep.id}/photo/${prep.photos[index].id}`, change);
const settled = (prep: PrepView) => until(async () => { const now = await see(prep.id); return now.photos.every((p) => p.state === "done" || p.state === "failed") ? now : null; });
/** Finishes every cut of a fresh prep in order. */
async function cutAll(prep: PrepView, ...colors: string[]): Promise<PrepView> {
  for (const [i, color] of colors.entries()) await (await cutNumber(i)).finish(color);
  return settled(prep);
}
const build = (id: string, notes = "") => {
  const form = new FormData();
  form.set("prep", id);
  form.set("notes", notes);
  form.append("platforms", "ebay");
  return api("POST", "/api/draft", form);
};
const itemColors = async (item: { photos: { url: string }[] }) => Promise.all(item.photos.map(async (p) => colorOf(await bytes(p.url))));

test("an item gets the cutouts and the writer reads the originals, in order", async () => {
  const prep = await upload("red", "blue");
  assert.equal(prep.canCut, true);
  assert.equal(prep.model, "BiRefNet");
  assert.deepEqual(prep.photos[0].size, [900, 600]);
  const first = await cutNumber(0);
  assert.equal(asked.length, 1, "one cut at a time");
  assert.equal(first.request.manual, false);
  assert.deepEqual((await see(prep.id)).photos.map((p) => p.state), ["cutting", "waiting"]);
  const early = await build(prep.id);
  assert.deepEqual([early.status, early.body.error], [409, "Still cutting out photos. Wait a moment."]);
  await first.finish("green");
  await (await cutNumber(1)).finish("white");
  const done = await settled(prep);
  assert.deepEqual(done.photos.map((p) => [p.state, p.use, p.crop, p.manual]), Array(2).fill(["done", "cutout", [10, 10, 110, 110], false]));
  assert.equal(await colorOf(await bytes(done.photos[0].cutoutUrl!)), "green");
  assert.equal(await colorOf(await bytes(done.photos[0].originalUrl)), "red");
  const small = await sharp(await bytes(done.photos[0].originalUrl.replace("/original?", "/thumb?"))).metadata();
  assert.deepEqual([small.width, small.height], [240, 160]);
  const made = await build(prep.id, "tiny scuff");
  assert.equal(made.status, 200, made.body.error);
  assert.deepEqual(builds, [{ colors: ["red", "blue"], notes: "tiny scuff" }]);
  assert.deepEqual(await itemColors(made.body), ["green", "white"]);
  assert.equal((await api("GET", `/api/prep/${prep.id}`)).status, 404, "the prep is gone once its item is saved");
  assert.deepEqual(readdirSync(join(data, "prep")), []);
});

test("nothing is cut until asked, more photos can join, and unchecked ones stay as they are", async () => {
  const prep = await hold("red");
  await patch(prep, 0, { crop: [0, 0, 200, 200] });
  await patch(prep, 0, { turn: 1 });
  await api("PATCH", `/api/prep/${prep.id}`, { model: "BEN2" });
  const more = await api<PrepView>("POST", `/api/prep/${prep.id}/photos`, await files("blue", "green"));
  assert.equal(more.status, 200, JSON.stringify(more.body));
  assert.deepEqual(more.body.photos.map((p) => [p.id, p.state, p.use]), [["p1", "idle", "cutout"], ["p2", "idle", "cutout"], ["p3", "idle", "cutout"]]);
  assert.equal(asked.length, 0);
  const early = await build(prep.id);
  assert.deepEqual([early.status, early.body.error], [409, "Cut out the checked photos first, or uncheck them."]);
  await patch(prep, 0, { use: "original" });
  await api("PATCH", `/api/prep/${prep.id}/photo/p2`, { use: "original" });
  await go(prep);
  await (await cutNumber(0)).finish("white");
  await until(async () => (await see(prep.id)).photos[2].state === "done");
  // A photo added after a cut waits too, and an edit to an unchecked one cuts nothing.
  await api("POST", `/api/prep/${prep.id}/photos`, await files("red"));
  await patch(prep, 0, { turn: -1 });
  assert.deepEqual((await see(prep.id)).photos.map((p) => p.state), ["idle", "idle", "done", "idle"]);
  await api("PATCH", `/api/prep/${prep.id}/photo/p4`, { use: "leave out" });
  assert.equal((await api("POST", `/api/prep/${prep.id}/photos`, await files(...Array(9).fill("red")))).status, 413);
  assert.equal((await see(prep.id)).photos.length, 4);
  const made = await build(prep.id);
  assert.equal(made.status, 200, made.body.error);
  assert.deepEqual(await itemColors(made.body), ["red", "blue", "white"]);
  assert.equal(asked.length, 1);
  assert.equal((await api("POST", `/api/prep/${prep.id}/photos`, await files("red"))).status, 404);
});

test("unchecking a photo that waits its turn takes it out of the queue", async () => {
  const prep = await upload("red", "blue");
  const first = await cutNumber(0);
  assert.equal((await patch(prep, 1, { use: "original" })).body.photos[1].state, "idle");
  await first.finish("green");
  await until(async () => (await see(prep.id)).photos[0].state === "done");
  assert.equal((await patch(prep, 1, { use: "cutout" })).body.photos[1].state, "idle", "checking alone starts nothing");
  assert.equal(asked.length, 1);
  await go(prep);
  await (await cutNumber(1)).finish("green");
});

test("a crop changed during its cut wins over the late result", async () => {
  const prep = await upload("red");
  const auto = await cutNumber(0);
  assert.equal((await patch(prep, 0, { crop: [0, 0, 200, 200] })).status, 200);
  assert.equal((await patch(prep, 0, { crop: [0, 0, 300, 300] })).status, 200);
  await auto.finish("green");
  const latest = await cutNumber(1);
  assert.deepEqual(latest.request.crop, [0, 0, 300, 300], "the crop in between is never cut");
  assert.equal(latest.request.manual, true);
  assert.equal(latest.request.mask, auto.request.mask, "a crop change reuses the mask");
  assert.notEqual(latest.request.out, auto.request.out);
  const during = (await see(prep.id)).photos[0];
  assert.deepEqual([during.state, during.cutoutUrl, during.crop], ["cutting", null, [0, 0, 300, 300]]);
  await latest.finish("blue");
  const [photo] = (await settled(prep)).photos;
  assert.deepEqual(photo.crop, [0, 0, 300, 300]);
  assert.equal(await colorOf(await bytes(photo.cutoutUrl!)), "blue");
  await patch(prep, 0, { suggestion: true });
  const again = await cutNumber(2);
  assert.equal(again.request.manual, false);
  await again.finish("green");
  assert.deepEqual((await settled(prep)).photos[0].crop, [10, 10, 110, 110]);
});

test("a failed cut falls back to the original, says why, and is retried on request", async () => {
  const prep = await upload("red", "blue");
  (await cutNumber(0)).fail("No subject detected. Check this photo.");
  await (await cutNumber(1)).finish("green");
  const failed = await settled(prep);
  assert.deepEqual([failed.photos[0].state, failed.photos[0].use, failed.photos[0].note], ["failed", "original", "No subject detected. Check this photo."]);
  await patch(prep, 0, { use: "cutout" });
  await go(prep);
  (await cutNumber(2)).fail("Still nothing.");
  assert.equal((await settled(prep)).photos[0].use, "original");
  const made = await build(prep.id);
  assert.equal(made.status, 200, made.body.error);
  assert.deepEqual(await itemColors(made.body), ["red", "green"]);
  // A new crop that works brings the cutout back; a photo Sam left out stays out when its cut fails.
  const second = await upload("red", "blue");
  (await cutNumber(0)).fail("Nothing.");
  await cutNumber(1);
  await patch(second, 1, { use: "leave out" });
  asked[1].fail("Nothing.");
  await patch(second, 0, { crop: [0, 0, 500, 500] });
  await (await cutNumber(2)).finish("green");
  assert.deepEqual((await settled(second)).photos.map((p) => p.use), ["cutout", "leave out"]);
});

test("left out photos are read but not listed, and one must stay", async () => {
  const prep = await upload("red", "blue");
  await cutAll(prep, "green", "green");
  await patch(prep, 0, { use: "leave out" });
  await patch(prep, 1, { use: "leave out" });
  const none = await build(prep.id);
  assert.deepEqual([none.status, none.body.error], [400, "Keep at least one photo in the listing."]);
  await patch(prep, 1, { use: "original" });
  const made = await build(prep.id);
  assert.deepEqual(await itemColors(made.body), ["blue"]);
  assert.deepEqual(builds[0].colors, ["red", "blue"]);
});

test("turning swaps the size, turns a manual crop with it, and asks for a new mask", async () => {
  const prep = await upload("red");
  await cutAll(prep, "green");
  await patch(prep, 0, { crop: [100, 200, 300, 500] });
  await (await cutNumber(1)).finish("green");
  await settled(prep);
  const turned = (await patch(prep, 0, { turn: 1 })).body.photos[0];
  assert.deepEqual([turned.size, turned.crop, turned.manual], [[600, 900], [100, 100, 400, 300], true]);
  const cut = await cutNumber(2);
  assert.notEqual(cut.request.mask, asked[0].request.mask);
  assert.deepEqual(await sharp(cut.request.photo).metadata().then((m) => [m.width, m.height]), [600, 900]);
  assert.deepEqual(await sharp(await bytes(turned.originalUrl)).metadata().then((m) => [m.width, m.height]), [600, 900]);
  await cut.finish("green");
  await settled(prep);
  // Two turns asked for at once both count.
  await Promise.all([patch(prep, 0, { turn: 1 }), patch(prep, 0, { turn: 1 })]);
  assert.deepEqual((await see(prep.id)).photos[0].size, [600, 900]);
  assert.deepEqual((await see(prep.id)).photos[0].crop, [200, 600, 500, 800]);
  await api("DELETE", `/api/prep/${prep.id}`);
  asked.at(-1)!.fail("its prep is gone");
});

test("a ratio refits the crop, also one that is still being suggested", async () => {
  const prep = await upload("red");
  const first = await cutNumber(0);
  await patch(prep, 0, { ratio: "3:4" });
  await first.finish("green");
  const refit = await cutNumber(1);
  assert.deepEqual([refit.request.manual, refit.request.crop], [true, [9, 0, 111, 136]]);
  await refit.finish("green");
  await settled(prep);
  const square = (await patch(prep, 0, { ratio: "1:1" })).body.photos[0];
  assert.deepEqual([square.ratio, square.crop], ["1:1", [0, 0, 136, 136]]);
  await (await cutNumber(2)).finish("green");
  await settled(prep);
  const whole = (await patch(prep, 0, { crop: null })).body.photos[0];
  assert.deepEqual([whole.crop, whole.manual], [null, true]);
  await (await cutNumber(3)).finish("green");
});

test("a ratio belongs to the item: every photo, later ones, and photos added to the item after it is built", async () => {
  const prep = await hold("red", "blue");
  await patch(prep, 0, { crop: [0, 0, 300, 100] });
  await patch(prep, 1, { ratio: "1:1" });
  await api("POST", `/api/prep/${prep.id}/photos`, await files("green"));
  assert.deepEqual((await see(prep.id)).photos.map((p) => [p.ratio, p.crop]), [["1:1", [0, 0, 300, 300]], ["1:1", null], ["1:1", null]]);
  await go(prep);
  await (await cutNumber(0)).finish("green");
  // Each suggestion is fitted and cut again, except the crop drawn by hand.
  for (const n of [1, 2, 3, 4]) await (await cutNumber(n)).finish("green", { crop: asked[n].request.manual ? asked[n].request.crop : [10, 10, 110, 60], suggested: [10, 10, 110, 60] });
  await settled(prep);
  await patch(prep, 1, { suggestion: true });
  assert.deepEqual((await see(prep.id)).photos[1].ratio, "1:1", "taking the suggestion keeps the ratio");
  assert.deepEqual((await see(prep.id)).photos[1].crop, [10, 0, 110, 100]);
  await (await cutNumber(5)).finish("green");
  await settled(prep);
  const item = (await build(prep.id)).body;
  const later = await api<PrepView>("POST", `/api/prep?item=${item.draftId}`, await files("red"));
  assert.equal(later.body.photos[0].ratio, "1:1");
  assert.equal((await hold("red")).photos[0].ratio, "free", "a new item starts free");
});

test("another model cuts every photo again", async () => {
  const prep = await upload("red");
  await cutAll(prep, "green");
  assert.equal((await api("PATCH", `/api/prep/${prep.id}`, { model: "Nope" })).status, 400);
  assert.equal((await api("PATCH", `/api/prep/${prep.id}`, { model: "BEN2" })).body.model, "BEN2");
  const cut = await cutNumber(1);
  assert.equal(cut.request.model, "BEN2");
  assert.notEqual(cut.request.mask, asked[0].request.mask);
  await cut.finish("blue");
});

test("bad changes are refused", async () => {
  const prep = await upload("red");
  await cutAll(prep, "green");
  for (const change of [
    { crop: [0, 0, 901, 100] }, { crop: [-1, 0, 100, 100] }, { crop: [50, 50, 50, 90] }, { crop: [0, 0, 10.5, 90] }, { crop: ["0", 0, 90, 90] }, { crop: [0, 0, 90] }, { crop: "x" },
    { ratio: "2:1" }, { turn: 2 }, { use: "maybe" }, { suggestion: false }, {},
  ]) assert.equal((await patch(prep, 0, change)).status, 400, JSON.stringify(change));
  assert.equal(asked.length, 1, "nothing was cut again");
  assert.equal((await api("PATCH", `/api/prep/${prep.id}/photo/nope`, { turn: 1 })).status, 404);
  assert.equal((await api("PATCH", "/api/prep/nope", { model: "BEN2" })).status, 404);
  assert.equal((await fetch(`${gui.url}/api/prep/${prep.id}`)).status, 401);
  assert.equal((await api("POST", "/api/prep", { inbox: [] })).status, 400);
  assert.equal((await api("POST", "/api/prep", { inbox: Array.from({ length: 13 }, (_, i) => String(i).padStart(40, "0")) })).status, 413);
});

test("a failed build keeps the prep and leaves the phone photos unused", async () => {
  writeFileSync(join(phone, "a.jpg"), await picture("red"));
  writeFileSync(join(phone, "b.jpg"), await picture("blue"));
  type Listed = { photos: { id: string; name: string; earlier: boolean }[] };
  const list = async () => (await api<Listed>("GET", "/api/inbox")).body.photos;
  // Whatever the first look recorded, these count as new.
  writeFileSync(join(data, "inbox.json"), "[]");
  await gui.close();
  gui = await startGui(0);
  await signIn();
  await list();
  const photos = await list();
  const id = (name: string) => photos.find((p) => p.name === name)!.id;
  asked = [];
  builds = [];
  const prep = (await api<PrepView>("POST", "/api/prep", { inbox: [id("b.jpg")] })).body;
  const joined = await api<PrepView>("POST", `/api/prep/${prep.id}/photos`, { inbox: [id("b.jpg"), id("a.jpg")] });
  assert.equal(joined.body.photos.length, 2, "a phone photo joins once");
  await go(prep);
  await cutAll(prep, "green", "white");
  buildError = new Error("The writer is down.");
  const failed = await build(prep.id);
  assert.deepEqual([failed.status, failed.body.error], [500, "The writer is down."]);
  assert.deepEqual((await list()).map((p) => p.earlier), [false, false]);
  assert.equal((await see(prep.id)).photos.length, 2);
  buildError = null;
  const made = await build(prep.id);
  assert.equal(made.status, 200, made.body.error);
  assert.deepEqual(builds[1].colors, ["blue", "red"], "tick order");
  assert.deepEqual((await list()).map((p) => p.earlier), [true, true]);
  assert.ok(existsSync(join(phone, "a.jpg")), "the phone folder is only read");
  rmSync(join(phone, "a.jpg"));
  const gone = await api("POST", "/api/prep", { inbox: [id("a.jpg")] });
  assert.deepEqual([gone.status, gone.body.error], [409, "A photo is no longer in the phone folder. Refresh and pick again."]);
});

test("a prep being built cannot be changed, dropped or built twice", async () => {
  const prep = await upload("red");
  await cutAll(prep, "green");
  const real = draftBuilder.build;
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  draftBuilder.build = (async (...args: Parameters<typeof real>) => { await held; return real(...args); }) as typeof real;
  const building = build(prep.id);
  await until(async () => (await build(prep.id)).status === 409);
  assert.equal((await patch(prep, 0, { turn: 1 })).status, 409);
  assert.equal((await api("DELETE", `/api/prep/${prep.id}`)).status, 409);
  release();
  draftBuilder.build = real;
  assert.equal((await building).status, 200);
});

test("a prep adds its photos to an existing item", async () => {
  const first = await upload("red");
  await cutAll(first, "green");
  const item = (await build(first.id)).body;
  const add = (prep: PrepView) => { const form = new FormData(); form.set("prep", prep.id); return api("POST", `/api/draft/${item.draftId}/photos`, form); };
  const more = await upload("blue", "red");
  await cutAll(more, "white", "green");
  await patch(more, 1, { use: "leave out" });
  activePublishes.add(item.draftId);
  assert.equal((await add(more)).status, 409);
  activePublishes.delete(item.draftId);
  const added = await add(more);
  assert.equal(added.status, 200, added.body.error);
  assert.deepEqual(await itemColors(added.body), ["green", "white"]);
  assert.equal(builds.length, 0, "adding photos writes nothing");
  assert.equal((await api("GET", `/api/prep/${more.id}`)).status, 404);
  const many = await upload(...Array(11).fill("red"));
  await cutAll(many, ...Array(11).fill("green"));
  assert.equal((await add(many)).status, 413);
  assert.equal((await see(many.id)).photos.length, 11, "refused, so the prep stays");
});

test("a restart sweeps preps, keeps items, and without the cutout tool items build from originals", async () => {
  const left = await upload("red");
  await cutNumber(0);
  assert.ok(existsSync(join(data, "prep", left.id)));
  const before = (await api("GET", "/api/drafts")).body.drafts.length;
  assert.ok(before > 0);
  const closes = workerClosed;
  await gui.close();
  assert.equal(workerClosed, closes + 1);
  canCut = false;
  gui = await startGui(0);
  await signIn();
  assert.equal(existsSync(join(data, "prep")), false);
  assert.equal((await api("GET", `/api/prep/${left.id}`)).status, 404);
  assert.equal((await api("GET", "/api/drafts")).body.drafts.length, before);
  const prep = await upload("red", "blue");
  assert.equal(prep.canCut, false);
  assert.deepEqual(prep.photos.map((p) => [p.state, p.use, p.cutoutUrl]), Array(2).fill(["done", "original", null]));
  assert.equal((await patch(prep, 0, { use: "cutout" })).status, 400);
  assert.deepEqual((await patch(prep, 0, { turn: -1 })).body.photos[0].size, [600, 900]);
  const made = await build(prep.id);
  assert.equal(made.status, 200, made.body.error);
  assert.deepEqual(await itemColors(made.body), ["red", "blue"]);
  assert.equal(asked.length, 0);
});

test("a photo the model is sure about comes in turned, and no other", async () => {
  guesses = [{ turns: 1, confidence: 0.8 }, { turns: 2, confidence: 0.99 }, { turns: 1, confidence: 0.79 }, new Error("broken")];
  const prep = await hold("red", "blue", "green", "white");
  assert.deepEqual(prep.photos.map((p) => p.size), [[600, 900], [900, 600], [900, 600], [900, 600]]);
  assert.deepEqual(prep.photos.map((p) => p.originalUrl.split("v=")[1]), ["1", "2", "0", "0"]);
  const turned = await sharp(await bytes(prep.photos[0].originalUrl)).metadata();
  assert.deepEqual([turned.width, turned.height], [600, 900]);
});

test("saving an item keeps each original as it came in, with how it ended up turned", async () => {
  const set = join(data, "orientation-set");
  rmSync(set, { recursive: true, force: true });
  guesses = [{ turns: 1, confidence: 0.9 }, { turns: 3, confidence: 0.9 }];
  const prep = await hold("red", "blue");
  assert.equal((await patch(prep, 1, { turn: 1 })).status, 200);
  for (const index of [0, 1]) await patch(prep, index, { use: "original" });
  assert.equal((await build(prep.id)).status, 200);
  const records = readdirSync(set).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(set, name), "utf8")));
  records.sort((a, b) => a.turns - b.turns);
  assert.deepEqual(records.map(({ turns, guess, byHand }) => ({ turns, guess, byHand })), [
    { turns: 0, guess: { turns: 3, confidence: 0.9 }, byHand: true },
    { turns: 1, guess: { turns: 1, confidence: 0.9 }, byHand: false },
  ]);
  for (const record of records) {
    const { width, height } = await sharp(join(set, record.file)).metadata();
    assert.deepEqual([width, height], [900, 600]);
  }
});
