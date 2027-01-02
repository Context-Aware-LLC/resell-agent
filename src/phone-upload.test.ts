// The listener the phone app sends to: who gets in, what is accepted, and nothing half-written. Temporary folders only.
import assert from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configuredPhonePort, startPhoneUpload } from "./phone-upload.js";

test("the local phone receiver port can be overridden without changing the default", () => {
  assert.equal(configuredPhonePort(""), 47616);
  assert.equal(configuredPhonePort("48800"), 48800);
  assert.equal(configuredPhonePort(" 48800 "), 48800);
  for (const invalid of ["0", "-1", "65536", "abc", "1.5", "4e4"]) {
    assert.throws(() => configuredPhonePort(invalid), /RESELL_PHONE_PORT/);
  }
});

const KEY = "k".repeat(43);
const ITEM = "2026-12-28_12-34-56_001";
const PHOTO = "Kyodan - Jacket-001.jpg";
const TAKEN = Date.UTC(2026, 11, 28, 20, 35);
const jpeg = (text: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(text)]);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function setup(maxPhotoBytes?: number) {
  const root = mkdtempSync(join(tmpdir(), "resell-phone-"));
  const folder = join(root, "phone");
  const upload = await startPhoneUpload({ folder, key: KEY, port: 0, maxPhotoBytes });
  const send = (method: string, path: string, body?: Buffer | string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${upload.port}${path}`, { method, headers: { Authorization: `Bearer ${KEY}`, ...headers }, body: body as BodyInit });
  return {
    folder, send, port: upload.port,
    photo: (name: string, bytes: Buffer, headers: Record<string, string> = {}, item = ITEM) =>
      send("PUT", `/photo/${item}/${encodeURIComponent(name)}`, bytes, { "X-Sha256": sha(bytes), "X-Taken-At": String(TAKEN), ...headers }),
    finish: (photos: { name: string; size: number }[], title = "Kyodan / Jacket", item = ITEM) =>
      send("PUT", `/item/${item}`, JSON.stringify({ title, photos })),
    async done() { await upload.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test("a photo lands under its item with its own time, and the answer proves what was saved", async () => {
  const t = await setup();
  try {
    const bytes = jpeg("front");
    const response = await t.photo(PHOTO, bytes);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { size: bytes.length, sha256: sha(bytes) });
    assert.deepEqual(readFileSync(join(t.folder, ITEM, PHOTO)), bytes);
    assert.equal(statSync(join(t.folder, ITEM, PHOTO)).mtimeMs, TAKEN);
    assert.deepEqual(readdirSync(join(t.folder, ".incoming")), []);
  } finally { await t.done(); }
});

test("only the paired phone gets in, and never through Funnel or a web page", async () => {
  const t = await setup();
  try {
    for (const headers of [{ Authorization: "" }, { Authorization: "Bearer nope" }, { Authorization: `Bearer ${"x".repeat(43)}` }]) {
      assert.equal((await t.send("GET", "/hello", undefined, headers)).status, 401);
      assert.equal((await t.photo(PHOTO, jpeg("a"), headers)).status, 401);
    }
    assert.equal((await t.send("GET", "/hello", undefined, { "Tailscale-Funnel-Request": "?1" })).status, 403);
    assert.equal((await t.send("GET", "/hello", undefined, { Origin: "https://example.com" })).status, 403);
    assert.equal((await t.send("GET", "/hello")).status, 200);
    assert.equal((await t.send("GET", "/api/drafts")).status, 404);
    assert.equal(existsSync(join(t.folder, ITEM)), false);
  } finally { await t.done(); }
});

test("names that could leave the folder or that Windows refuses are turned away", async () => {
  const t = await setup();
  try {
    for (const name of ["../x-001.jpg", "..\\x-001.jpg", "a:b-001.jpg", "x.jpg", "x-001.exe", "-001.jpg", "con.a-001.jpg", "a\u0000-001.jpg", `${"a".repeat(200)}-001.jpg`]) {
      assert.equal((await t.photo(name, jpeg("a"))).status, 400, name);
    }
    for (const item of ["..", "work", "%2e%2e%2fwork", "2026-12-28_12-34-56"]) {
      assert.ok([400, 404].includes((await t.photo(PHOTO, jpeg("a"), {}, item)).status), item);
    }
    assert.equal((await t.send("PUT", `/photo/${ITEM}/%E0%A4%A`, jpeg("a"))).status, 400);
    assert.deepEqual(readdirSync(t.folder), [".incoming"]);
  } finally { await t.done(); }
});

test("a photo that is too big, damaged, or not a JPEG leaves nothing behind", async () => {
  const t = await setup(100);
  try {
    assert.equal((await t.photo(PHOTO, jpeg("x".repeat(200)))).status, 413);
    assert.equal((await t.photo(PHOTO, jpeg("a"), { "X-Sha256": sha(jpeg("b")) })).status, 422);
    assert.equal((await t.photo(PHOTO, Buffer.from("<html>"))).status, 415);
    assert.equal(existsSync(join(t.folder, ITEM)), false);
    assert.deepEqual(readdirSync(join(t.folder, ".incoming")), []);
  } finally { await t.done(); }
});

test("a connection lost halfway leaves nothing behind", async () => {
  const t = await setup();
  try {
    await new Promise<void>((resolve) => {
      const req = request({ port: t.port, host: "127.0.0.1", method: "PUT", path: `/photo/${ITEM}/${encodeURIComponent(PHOTO)}`, headers: { Authorization: `Bearer ${KEY}`, "Content-Length": "5000", "X-Sha256": "0".repeat(64) } });
      req.on("error", () => resolve());
      req.write(jpeg("only the start"), () => setTimeout(() => req.destroy(new Error("lost")), 50));
    });
    for (let i = 0; i < 40 && readdirSync(join(t.folder, ".incoming")).length; i++) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(readdirSync(join(t.folder, ".incoming")), []);
    assert.equal(existsSync(join(t.folder, ITEM)), false);
  } finally { await t.done(); }
});

test("sending a photo again is fine, and a different one never replaces it", async () => {
  const t = await setup();
  try {
    assert.equal((await t.photo(PHOTO, jpeg("a"))).status, 200);
    assert.equal((await t.photo(PHOTO, jpeg("a"))).status, 200);
    assert.equal((await t.photo(PHOTO, jpeg("b"))).status, 409);
    assert.deepEqual(readFileSync(join(t.folder, ITEM, PHOTO)), jpeg("a"));
  } finally { await t.done(); }
});

test("finishing an item records the typed text and order, and names photos that are missing", async () => {
  const t = await setup();
  try {
    const bytes = jpeg("a");
    const second = "Kyodan - Jacket-002.jpg";
    await t.photo(PHOTO, bytes);
    const early = await t.finish([{ name: PHOTO, size: bytes.length }, { name: second, size: 9 }]);
    assert.equal(early.status, 409);
    assert.deepEqual((await early.json() as { missing: string[] }).missing, [second]);
    assert.equal(existsSync(join(t.folder, ITEM, "item.json")), false);

    await t.photo(second, bytes);
    assert.equal((await t.finish([second, PHOTO].map((name) => ({ name, size: bytes.length })))).status, 200);
    assert.deepEqual(JSON.parse(readFileSync(join(t.folder, ITEM, "item.json"), "utf8")), { title: "Kyodan / Jacket", photos: [second, PHOTO] });
    assert.equal((await t.finish([{ name: "../x-001.jpg", size: 1 }])).status, 400);
    assert.equal((await t.finish([])).status, 400);
    assert.equal((await t.send("PUT", `/item/${ITEM}`, "{ broken")).status, 400);
  } finally { await t.done(); }
});
