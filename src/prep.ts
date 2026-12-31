// Photos being cropped and cut out before they become an item. Kept in memory and in one folder that is emptied at every start.
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fitRatio, turnBox } from "./crop-box.js";
import type { Guess, Orienter } from "./orientation.js";
import type { KeptPhoto } from "./orientation-set.js";
import {
  GUI_MAX_PHOTO_COUNT, GUI_MAX_TOTAL_PHOTO_BYTES, HttpError, photoFile, storePhoto, storePhotos, type UploadedPhoto,
} from "./photo-store.js";
import { CUT_MODELS, type Box, type CutModel, type CutResult, type PrepWorker } from "./prep-worker.js";

export type PhotoUse = "cutout" | "original" | "leave out";
export type CropRatio = "free" | "1:1" | "3:4";
export interface PrepPhoto {
  id: string; size: [number, number];
  /** "idle" has no cutout and none coming: nothing is cut until it is asked for. */
  state: "idle" | "waiting" | "cutting" | "done" | "failed";
  use: PhotoUse; crop: Box | null; suggested: Box | null; manual: boolean; ratio: CropRatio;
  note: string; originalUrl: string; cutoutUrl: string | null;
}
export interface PrepSource { input: Buffer; inboxId?: string }
export interface PrepView { id: string; canCut: boolean; model: CutModel; photos: PrepPhoto[] }

/** What an item takes over. `store` puts the listed photos, in order, into the item's folder. */
export interface PrepHandover {
  originals: string[];
  listedCount: number;
  inboxIds: string[];
  /** Every photo in prep order: where it came from and what it was used as. */
  picks: { inboxId?: string; use: PhotoUse }[];
  ratio: CropRatio;
  store(dir: string, firstIndex: number): Promise<UploadedPhoto[]>;
}

const USES: readonly unknown[] = ["cutout", "original", "leave out"];
const RATIOS: Record<CropRatio, [number, number] | null> = { free: null, "1:1": [1, 1], "3:4": [3, 4] };
export const isCropRatio = (value: unknown): value is CropRatio => typeof value === "string" && Object.hasOwn(RATIOS, value);
const fits = (size: [number, number], ratio: CropRatio) => !RATIOS[ratio] || fitRatio([0, 0, ...size], size, RATIOS[ratio]) !== null;

/** Gives a photo a shape and fits its crop to it. True when its cutout no longer matches. */
function setRatio(photo: StoredPhoto, name: CropRatio): boolean {
  photo.ratio = name;
  const ratio = RATIOS[name];
  if (!ratio || !photo.crop) return false;
  const fitted = fitRatio(photo.crop, photo.size, ratio)!;
  const changed = !photo.manual || fitted.some((edge, i) => edge !== photo.crop![i]);
  photo.crop = fitted;
  photo.manual = true;
  return changed;
}

interface StoredPhoto extends Omit<PrepPhoto, "originalUrl" | "cutoutUrl"> {
  /** The photo as it came in, upright. Every turn is made from this one, so quality is lost once. */
  base: string;
  path: string;
  turns: number;
  /** What the orientation model said as the photo came in, and whether anyone turned it afterwards. */
  guess: Guess | null;
  byHand: boolean;
  /** Goes up with every change that needs a new cut; a result for an older one is thrown away. */
  revision: number;
  cutout: string | null;
  /** `use` became "original" because the cut failed, not because it was picked. */
  fellBack: boolean;
  inboxId?: string;
}

interface Prep {
  id: string;
  dir: string;
  model: CutModel;
  /** One shape for the whole item: every photo has it, and so do photos added later. */
  ratio: CropRatio;
  photos: StoredPhoto[];
  /** Changes run one after the other: a turn takes a moment to make its file. */
  changes: Promise<unknown>;
  building: boolean;
}

export type PrepStore = ReturnType<typeof createPrepStore>;

function parseCrop(value: unknown, [width, height]: [number, number]): Box | null {
  if (value === null) return null;
  if (Array.isArray(value) && value.length === 4 && value.every(Number.isInteger)) {
    const [left, top, right, bottom] = value as Box;
    if (left >= 0 && top >= 0 && left < right && top < bottom && right <= width && bottom <= height) return [left, top, right, bottom];
  }
  throw new HttpError(400, "The crop must be a box inside the photo.");
}

/** Under this the model's answer is not acted on: at 0.8 it turned no upright photo in the 2026-12-30 test. */
const SURE = 0.8;

export interface PrepOptions {
  orient?: Orienter | null;
  /** Takes each original and how it ended up turned, once an item has been saved from them. */
  keep?: (photos: KeptPhoto[]) => Promise<void>;
}

export function createPrepStore(root: string, worker: PrepWorker | null, { orient, keep }: PrepOptions = {}) {
  const preps = new Map<string, Prep>();
  let cutting = false;
  let closed = false;

  function get(id: string): Prep {
    const prep = preps.get(id);
    if (!prep) throw new HttpError(404, "These photos are no longer being prepared. Pick them again.");
    return prep;
  }

  function getPhoto(prep: Prep, photoId: string): StoredPhoto {
    const photo = prep.photos.find((candidate) => candidate.id === photoId);
    if (!photo) throw new HttpError(404, "Photo not found.");
    return photo;
  }

  function view(prep: Prep): PrepView {
    return {
      id: prep.id,
      canCut: worker !== null,
      model: prep.model,
      photos: prep.photos.map(({ id, size, state, use, crop, suggested, manual, ratio, note, turns, revision, cutout }) => ({
        id, size, state, use, crop, suggested, manual, ratio, note,
        originalUrl: `/api/prep/${prep.id}/photo/${id}/original?v=${turns}`,
        cutoutUrl: cutout && `/api/prep/${prep.id}/photo/${id}/cutout?v=${revision}`,
      })),
    };
  }

  /** Drops a cutout that no longer fits. A new one is made only for a photo that was sent to be cut and still wants it. */
  function queue(photo: StoredPhoto): void {
    const again = photo.state !== "idle" && (photo.use === "cutout" || photo.fellBack);
    photo.revision++;
    if (photo.cutout) void rm(photo.cutout, { force: true }).catch(() => undefined);
    photo.cutout = null;
    photo.note = "";
    photo.state = !worker ? "done" : again ? "waiting" : "idle";
  }

  function finish(photo: StoredPhoto, out: string, result: CutResult): void {
    photo.state = "done";
    photo.cutout = out;
    photo.suggested = result.suggested;
    photo.note = result.note;
    if (photo.fellBack) photo.use = "cutout";
    photo.fellBack = false;
    if (photo.manual) return;
    photo.crop = result.crop;
    // A ratio picked while the suggestion was still being made applies to it now.
    const ratio = RATIOS[photo.ratio];
    const fitted = ratio && photo.crop && fitRatio(photo.crop, photo.size, ratio);
    if (!fitted) return;
    const changed = fitted.some((edge, i) => edge !== photo.crop![i]);
    photo.crop = fitted;
    photo.manual = true;
    if (changed) queue(photo);
  }

  /** One cut at a time, always from a photo's latest state, so changes made while it waited cost nothing. */
  function pump(): void {
    if (!worker || cutting || closed) return;
    for (const prep of preps.values()) {
      const photo = prep.photos.find((candidate) => candidate.state === "waiting");
      if (!photo) continue;
      cutting = true;
      photo.state = "cutting";
      const { revision } = photo;
      const current = () => photo.revision === revision;
      const out = join(prep.dir, `${photo.id}-cut-${revision}.png`);
      // Refining changes edge color only, so both BEN2 choices share a mask.
      const mask = join(prep.dir, `${photo.id}-mask-${photo.turns}-${prep.model.split(" ")[0]}.png`);
      worker.cut({ photo: photo.path, mask, out, model: prep.model, manual: photo.manual, crop: photo.manual ? photo.crop : null })
        .then((result) => {
          if (current()) finish(photo, out, result);
          else void rm(out, { force: true }).catch(() => undefined);
        }, (error: unknown) => {
          if (!current()) return;
          photo.state = "failed";
          photo.note = error instanceof Error ? error.message : String(error);
          if (photo.use !== "cutout") return;
          photo.use = "original";
          photo.fellBack = true;
        })
        .finally(() => {
          cutting = false;
          pump();
        });
      return;
    }
  }

  /** Runs a change after the ones before it, never while an item is being built from the photos. */
  async function change(id: string, work: (prep: Prep) => void | Promise<void>): Promise<PrepView> {
    const prep = get(id);
    const run = prep.changes.then(async () => {
      if (prep.building) throw new HttpError(409, "An item is being built from these photos. Wait for it to finish.");
      get(id);
      await work(prep);
      pump();
      return view(prep);
    });
    prep.changes = run.catch(() => undefined);
    return run;
  }

  async function turn(dir: string, photo: StoredPhoto, step: number): Promise<void> {
    const turns = (photo.turns + step + 4) % 4;
    let path = photo.base;
    if (turns) {
      path = join(dir, `${photo.id}-turn-${turns}.jpg`);
      const sharp = (await import("sharp")).default;
      await sharp(photo.base).rotate(turns * 90).jpeg({ quality: 90 }).toFile(path);
    }
    const before = photo.size;
    photo.turns = turns;
    photo.path = path;
    photo.size = step % 2 ? [before[1], before[0]] : before;
    photo.suggested = photo.suggested && turnBox(photo.suggested, before, step);
    const ratio = RATIOS[photo.ratio];
    const turned = photo.manual && photo.crop ? turnBox(photo.crop, before, step) : null;
    photo.crop = turned && ratio ? fitRatio(turned, photo.size, ratio) : turned;
  }

  async function changePhoto(prep: Prep, photo: StoredPhoto, body: Record<string, unknown>): Promise<void> {
    // Everything is checked before anything is changed.
    const has = (key: string) => body[key] !== undefined;
    if (!["crop", "ratio", "turn", "use", "suggestion"].some(has)) throw new HttpError(400, "Nothing to change.");
    if (has("turn") && body.turn !== 1 && body.turn !== -1) throw new HttpError(400, "turn must be 1 or -1.");
    if (has("ratio") && !isCropRatio(body.ratio)) throw new HttpError(400, "Unknown crop ratio.");
    if (has("use") && !USES.includes(body.use)) throw new HttpError(400, "Unknown use for a photo.");
    if (has("suggestion") && body.suggestion !== true) throw new HttpError(400, "suggestion must be true.");
    if (body.use === "cutout" && !worker) throw new HttpError(400, "Photos cannot be cut out on this computer.");
    const size: [number, number] = has("turn") ? [photo.size[1], photo.size[0]] : photo.size;
    const crop = has("crop") ? parseCrop(body.crop, size) : undefined;
    const ratioName = has("ratio") ? (body.ratio as CropRatio) : photo.ratio;
    if (has("ratio") && !prep.photos.every((other) => fits(other === photo ? size : other.size, ratioName))) throw new HttpError(400, "This photo is too small for that crop ratio.");

    let recut = false;
    if (has("turn")) {
      await turn(prep.dir, photo, body.turn as number);
      photo.byHand = true;
      recut = true;
    }
    photo.ratio = ratioName;
    if (crop !== undefined) {
      photo.crop = crop;
      photo.manual = true;
      recut = true;
    } else if (has("ratio")) {
      recut = setRatio(photo, ratioName) || recut;
    }
    if (has("ratio")) {
      prep.ratio = ratioName;
      for (const other of prep.photos) if (other !== photo && setRatio(other, ratioName)) queue(other);
    }
    if (has("suggestion")) {
      photo.manual = false;
      photo.crop = photo.suggested;
      setRatio(photo, photo.ratio);
      recut = true;
    }
    if (has("use")) {
      photo.use = body.use as PhotoUse;
      photo.fellBack = false;
      if (photo.use === "cutout" ? photo.state === "failed" : photo.state === "waiting") {
        photo.state = "idle";
        photo.note = "";
      }
    }
    if (recut) queue(photo);
  }

  /** Turns the photos the model is sure are not upright. One that cannot be turned stays as it came. */
  async function upright(dir: string, photos: StoredPhoto[]): Promise<void> {
    if (!orient) return;
    for (const photo of photos) {
      try {
        photo.guess = await orient(photo.base);
        if (!photo.guess?.turns || photo.guess.confidence < SURE) continue;
        await turn(dir, photo, photo.guess.turns);
        photo.ratio = fits(photo.size, photo.ratio) ? photo.ratio : "free";
      } catch (error) {
        console.warn(`Could not turn a photo: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /** Stores photos in the prep's folder, numbered after the ones already there. */
  async function load(sources: PrepSource[], dir: string, before: StoredPhoto[], ratio: CropRatio): Promise<StoredPhoto[]> {
    if (before.length + sources.length > GUI_MAX_PHOTO_COUNT) throw new HttpError(413, `Choose no more than ${GUI_MAX_PHOTO_COUNT} photos.`);
    const sharp = (await import("sharp")).default;
    const stored = await storePhotos(sources.map((source) => source.input), dir, before.length);
    try {
      let total = 0;
      for (const path of [...before.map((photo) => photo.base), ...stored.map((photo) => photo.path)]) total += (await stat(path)).size;
      if (total > GUI_MAX_TOTAL_PHOTO_BYTES) throw new HttpError(413, "The photos exceed the total size limit.");
      const photos = await Promise.all(stored.map(async ({ path }, i): Promise<StoredPhoto> => {
        const { width, height } = await sharp(path).metadata();
        const size: [number, number] = [width, height];
        return {
          id: `p${before.length + i + 1}`, base: path, path, turns: 0, guess: null, byHand: false, size, state: worker ? "idle" : "done", use: worker ? "cutout" : "original",
          crop: null, suggested: null, manual: false, ratio: fits(size, ratio) ? ratio : "free", note: "", revision: 0, cutout: null, fellBack: false, inboxId: sources[i].inboxId,
        };
      }));
      await upright(dir, photos);
      return photos;
    } catch (error) {
      for (const { path } of stored) await rm(path, { force: true });
      throw error;
    }
  }

  return {
    async create(sources: PrepSource[], ratio: CropRatio = "free"): Promise<PrepView> {
      if (!sources.length) throw new HttpError(400, "Choose at least one photo.");
      const id = randomUUID();
      const dir = join(root, id);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        const photos = await load(sources, dir, [], ratio);
        const prep: Prep = { id, dir, model: "BiRefNet", ratio, photos, changes: Promise.resolve(), building: false };
        preps.set(id, prep);
        return view(prep);
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    },

    view: (id: string): PrepView => view(get(id)),

    /** More photos after the ones already there. A phone photo that is there already is skipped. */
    addPhotos: (id: string, sources: PrepSource[]): Promise<PrepView> => change(id, async (prep) => {
      const fresh = sources.filter(({ inboxId }) => !inboxId || !prep.photos.some((photo) => photo.inboxId === inboxId));
      prep.photos.push(...await load(fresh, prep.dir, prep.photos, prep.ratio));
    }),

    /** Sends the photos marked for a cutout that have none yet. */
    cut: (id: string): Promise<PrepView> => change(id, (prep) => {
      for (const photo of prep.photos) if (photo.state === "idle" && photo.use === "cutout") photo.state = "waiting";
    }),

    setModel: (id: string, model: unknown): Promise<PrepView> => change(id, (prep) => {
      if (!CUT_MODELS.includes(model as CutModel)) throw new HttpError(400, "Unknown cutout model.");
      if (prep.model === model) return;
      prep.model = model as CutModel;
      prep.photos.forEach(queue);
    }),

    changePhoto: (id: string, photoId: string, body: Record<string, unknown>): Promise<PrepView> =>
      change(id, (prep) => changePhoto(prep, getPhoto(prep, photoId), body)),

    async image(id: string, photoId: string, kind: string): Promise<{ bytes: Buffer; mimeType: string }> {
      const photo = getPhoto(get(id), photoId);
      const path = kind === "original" || kind === "thumb" ? photo.path : kind === "cutout" ? photo.cutout : null;
      if (!path) throw new HttpError(404, "Photo not found.");
      try {
        if (kind === "thumb") {
          const sharp = (await import("sharp")).default;
          return { bytes: await sharp(path).resize(240, 240, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer(), mimeType: "image/jpeg" };
        }
        return { bytes: await readFile(path), mimeType: kind === "cutout" ? "image/png" : "image/jpeg" };
      } catch {
        throw new HttpError(404, "Photo not found."); // Replaced by a newer cut a moment ago.
      }
    },

    async remove(id: string): Promise<void> {
      const { dir } = get(id);
      await change(id, () => { preps.delete(id); });
      // A cut still running may hold a file open; whatever stays is swept at the next start.
      await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    },

    /** Hands the photos to an item. They are locked while `work` runs, dropped when it succeeds and kept when it fails. */
    async handOver<T>(id: string, work: (photos: PrepHandover) => Promise<T>): Promise<T> {
      const prep = get(id);
      await change(id, () => {
        if (prep.photos.some((photo) => photo.state === "waiting" || photo.state === "cutting")) {
          throw new HttpError(409, "Still cutting out photos. Wait a moment.");
        }
        if (prep.photos.some((photo) => photo.state === "idle" && photo.use === "cutout")) {
          throw new HttpError(409, "Cut out the checked photos first, or uncheck them.");
        }
        if (prep.photos.every((photo) => photo.use === "leave out")) throw new HttpError(400, "Keep at least one photo in the listing.");
        prep.building = true;
      });
      try {
        const listed = prep.photos.filter((photo) => photo.use !== "leave out");
        const result = await work({
          originals: prep.photos.map((photo) => photo.path),
          listedCount: listed.length,
          ratio: prep.ratio,
          inboxIds: prep.photos.flatMap((photo) => photo.inboxId ?? []),
          picks: prep.photos.map(({ inboxId, use }) => ({ inboxId, use })),
          async store(dir, firstIndex) {
            const added: UploadedPhoto[] = [];
            try {
              for (const [i, photo] of listed.entries()) {
                const index = firstIndex + i;
                if (photo.use === "cutout" && photo.cutout) {
                  added.push(await storePhoto(await readFile(photo.cutout), dir, index));
                } else {
                  // Already a stored JPEG: copied, not compressed again.
                  const file = photoFile(dir, index);
                  await copyFile(photo.path, file.path);
                  added.push(file);
                }
              }
              return added;
            } catch (error) {
              for (const photo of added) await rm(photo.path, { force: true });
              throw error;
            }
          },
        });
        preps.delete(id);
        // The item is saved by now: losing a training copy is not worth failing it.
        await keep?.(prep.photos.map(({ base, turns, guess, byHand }) => ({ base, turns, guess, byHand })))
          .catch((error) => console.warn(`Could not keep photos for training: ${error}`));
        await rm(prep.dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
        return result;
      } finally {
        prep.building = false;
      }
    },

    async close(): Promise<void> {
      closed = true;
      await worker?.close();
    },
  };
}
