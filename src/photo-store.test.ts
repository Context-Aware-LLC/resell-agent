import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { GUI_MAX_PHOTO_BYTES, storePhoto } from "./photo-store.js";

test("a phone photo over 10 MiB is stored smaller", async () => {
  const [width, height] = [2400, 2400];
  const large = await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).jpeg({ quality: 100, chromaSubsampling: "4:4:4" }).toBuffer();
  assert.ok(large.length > GUI_MAX_PHOTO_BYTES);
  const dir = await mkdtemp(join(tmpdir(), "photo-store-"));
  try {
    assert.ok((await stat((await storePhoto(large, dir, 0)).path)).size <= GUI_MAX_PHOTO_BYTES);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
