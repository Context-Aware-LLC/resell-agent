// Originals and how each ended up turned, kept so a model can one day be trained on them.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Guess } from "./orientation.js";

export interface KeptPhoto {
  /** The upright-by-EXIF photo, before any turn. */
  base: string;
  /** Quarter turns clockwise it had when the item was saved. */
  turns: number;
  guess: Guess | null;
  /** Someone used the turn buttons or adjust_photo, so `turns` is not only the model's word. */
  byHand: boolean;
}

/** One picture and one record per photo, named by content: saving it again replaces its record. */
export function createOrientationKeeper(dir: string) {
  return async (photos: KeptPhoto[]): Promise<void> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const { base, ...record } of photos) {
      const bytes = await readFile(base);
      const name = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      await writeFile(join(dir, `${name}.jpg`), bytes);
      await writeFile(join(dir, `${name}.json`), JSON.stringify({ file: `${name}.jpg`, ...record }) + "\n");
    }
  };
}
