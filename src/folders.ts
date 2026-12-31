// Where photos come from, where finished ones go, and what happens to the originals.
import { constants } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { isItemFolder, ITEM_FILE } from "./phone-upload.js";
import { HttpError } from "./photo-store.js";

export type OriginalsAction = "leave" | "move" | "overwrite";
export interface FolderSettings {
  /** "" is the standard phone folder. */
  incoming: string;
  /** "" copies nothing. */
  outgoing: string;
  originals: OriginalsAction;
  moveTo: string;
  folderName: string;
}
export type NameValues = Record<"date" | "brand" | "category" | "title" | "sku", string>;

export const DEFAULT_FOLDERS: FolderSettings = {
  incoming: "", outgoing: "", originals: "leave", moveTo: "", folderName: "{date} {brand} {category}",
};

/** The settings in a saved or sent value; anything missing or of the wrong kind is the default. */
function read(value: unknown): FolderSettings {
  const given = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const text = (key: keyof FolderSettings) => (typeof given[key] === "string" ? (given[key] as string).trim() : "");
  const originals = text("originals");
  return {
    incoming: text("incoming"),
    outgoing: text("outgoing"),
    originals: originals === "move" || originals === "overwrite" ? originals : "leave",
    moveTo: text("moveTo"),
    folderName: text("folderName") || DEFAULT_FOLDERS.folderName,
  };
}

export async function loadFolderSettings(file: string): Promise<FolderSettings> {
  try {
    return read(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Could not read the folder settings: ${error}`);
    return { ...DEFAULT_FOLDERS };
  }
}

const same = (a: string, b: string) =>
  process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** Checks, creates the folders and saves. `standardIncoming` is what an empty incoming folder means. */
export async function saveFolderSettings(file: string, value: unknown, standardIncoming: string): Promise<FolderSettings> {
  const settings = read(value);
  const { incoming, outgoing, originals, moveTo } = settings;
  if ([incoming, outgoing, moveTo].some((path) => path && !isAbsolute(path))) throw new HttpError(400, "Give each folder as a full path.");
  if (originals === "move" && !moveTo) throw new HttpError(400, "Choose the folder to move the originals to.");
  const source = incoming || standardIncoming;
  if ((outgoing && same(outgoing, source)) || (originals === "move" && same(moveTo, source))) {
    throw new HttpError(400, "Choose a folder other than the incoming one.");
  }
  for (const path of [incoming, outgoing, originals === "move" ? moveTo : ""].filter(Boolean)) {
    await mkdir(path, { recursive: true }).catch((error) => { throw new HttpError(400, `Cannot use ${path}: ${error.message}`); });
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(settings, null, 2), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  return settings;
}

/** The pattern filled in, as a name Windows accepts. */
export function folderName(pattern: string, values: NameValues): string {
  const name = pattern
    .replace(/\{(date|brand|category|title|sku)\}/g, (_, key: keyof NameValues) => values[key])
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 100)
    .replace(/^[ .]+|[ .]+$/g, "");
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? "Item" : name;
}

/** A new folder in `root`; a taken name gets " 2", " 3". */
export async function makeItemFolder(root: string, name: string): Promise<string> {
  await mkdir(root, { recursive: true });
  for (let n = 1; ; n++) {
    const path = join(root, n === 1 ? name : `${name} ${n}`);
    try {
      await mkdir(path);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** Copies a file into `dir` under `name`, or a numbered one. Nothing is ever written over. */
async function copyNew(from: string, dir: string, name: string): Promise<string> {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? name : `${stem} ${n}${extension}`);
    try {
      await copyFile(from, path, constants.COPYFILE_EXCL);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** The listed photos, numbered in listing order after `first` that are there already. */
export async function copyListed(dir: string, photos: string[], first = 0): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [i, photo] of photos.entries()) await copyNew(photo, dir, `${String(first + i + 1).padStart(2, "0")}.jpg`);
}

/** A phone item folder with no photos left in it is only its item.json. */
export async function removeIfEmptied(dir: string): Promise<void> {
  if (!isItemFolder(basename(dir))) return;
  const left = await readdir(dir);
  if (left.some((name) => name !== ITEM_FILE)) return;
  await rm(join(dir, ITEM_FILE), { force: true });
  await rmdir(dir);
}

/** Returns where each one is now. */
export async function moveOriginals(paths: string[], dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const moved: string[] = [];
  for (const path of paths) {
    // Copied then removed, so it works onto another drive too.
    moved.push(await copyNew(path, dir, basename(path)));
    await rm(path);
  }
  for (const from of new Set(paths.map(dirname))) await removeIfEmptied(from);
  return moved;
}

/** Puts the finished JPEG in an original's place. Returns the file's path afterwards. */
export async function overwriteOriginal(path: string, finished: string): Promise<string> {
  if (/\.jpe?g$/i.test(path)) {
    const temporary = `${path}.part`;
    await copyFile(finished, temporary);
    await rename(temporary, path);
    return path;
  }
  const made = await copyNew(finished, dirname(path), `${basename(path, extname(path))}.jpg`);
  const list = join(dirname(path), ITEM_FILE);
  if (isItemFolder(basename(dirname(path)))) {
    const item = JSON.parse(await readFile(list, "utf8"));
    item.photos = item.photos.map((name: string) => (name === basename(path) ? basename(made) : name));
    await writeFile(list, JSON.stringify(item));
  }
  await rm(path);
  return made;
}
