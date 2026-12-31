// Which way up a photo is. The model itself is a fake: nothing here goes to the network.
import assert from "node:assert";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { createOrienter, toGuess } from "./orientation.js";

const root = mkdtempSync(join(tmpdir(), "resell-orient-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("a class is the clockwise rotation the photo has, so the fix goes the other way round", () => {
  assert.deepEqual(toGuess([0.1, 0.7, 0.1, 0.1]), { turns: 3, confidence: 0.7 });
  assert.deepEqual(toGuess([0.9, 0.05, 0.03, 0.02]), { turns: 0, confidence: 0.9 });
  assert.equal(toGuess([0, 0, 1, 0]).turns, 2);
  assert.equal(toGuess([0, 0, 0, 1]).turns, 1);
});

test("a model that is not the pinned one is not kept", async () => {
  const dir = join(root, "wrong");
  const orient = createOrienter(dir, { fetch: async () => new Response("something else") });
  assert.equal(await orient("unused.jpg"), null);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
});

test("a failed download gives no guess, is shared by photos loading together, and is tried again", async () => {
  let calls = 0;
  const orient = createOrienter(join(root, "offline"), { fetch: async () => { calls++; throw new Error("offline"); } });
  assert.deepEqual(await Promise.all([orient("a.jpg"), orient("b.jpg")]), [null, null]);
  assert.equal(calls, 1);
  assert.equal(await orient("c.jpg"), null);
  assert.equal(calls, 2);
});

test("the model is given a 224 square of 0 to 1 values, wide photos padded gray", async () => {
  const path = join(root, "wide.jpg");
  await sharp({ create: { width: 448, height: 224, channels: 3, background: "white" } }).jpeg().toFile(path);
  let seen: Float32Array | undefined;
  const orient = createOrienter(root, { run: async (pixels) => { seen = pixels; return [0, 0, 1, 0]; } });
  assert.deepEqual(await orient(path), { turns: 2, confidence: 1 });
  assert.equal(seen!.length, 3 * 224 * 224);
  assert.ok(Math.abs(seen![0] - 128 / 255) < 0.01, "the top row is padding");
  assert.ok(seen![112 * 224 + 112] > 0.99, "the middle is the photo");
});
