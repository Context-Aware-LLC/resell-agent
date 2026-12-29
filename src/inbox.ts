// The phone's photo folder, read only: which photos are there, and which ones already went into an item.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";
import { isItemFolder, isPhotoName, ITEM_FILE, type ReceivedItem } from "./phone-upload.js";

export interface InboxPhoto {
  id: string; name: string; takenAt: string; path: string; earlier: boolean;
  /** The item the phone app sent it with. A loose photo has none. */
  item?: { folder: string; title: string; order: number };
}
export interface Inbox {
  /** Newest first; [] when the folder is missing. */
  list(): Promise<InboxPhoto[]>;
  /** In the order asked; throws if one is gone. */
  find(ids: string[]): Promise<InboxPhoto[]>;
  markUsed(ids: string[]): Promise<void>;
  /** Marks whatever is at these paths now: a file written over is a new photo to the folder. */
  markPaths(paths: string[]): Promise<void>;
}

const EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"]);

export function phoneFolder(env: NodeJS.ProcessEnv = process.env): string {
  return env.PHONE_PHOTOS_DIR?.trim() || join(homedir(), "Downloads", "Mobile Devices");
}

export function createInbox(folder: string, stateFile: string): Inbox {
  let used: Set<string> | null = null;
  /** What the previous look saw: a photo still being copied has a new id at every look. */
  let lastSeen = new Set<string>();
  let writing: Promise<void> = Promise.resolve();

  async function photoAt(path: string, name: string, key = name): Promise<Omit<InboxPhoto, "earlier"> | null> {
    try {
      const { size, mtimeMs } = await stat(path);
      if (!size) return null;
      const id = createHash("sha1").update(`${key}\n${size}\n${mtimeMs}`).digest("hex");
      return { id, name, takenAt: new Date(mtimeMs).toISOString(), path };
    } catch {
      return null; // It was moved or deleted between the two reads.
    }
  }

  /** The photos of an item the phone app finished sending; [] until its item.json is there. */
  async function itemPhotos(item: string): Promise<Omit<InboxPhoto, "earlier">[]> {
    let received: ReceivedItem;
    try {
      received = JSON.parse(await readFile(join(folder, item, ITEM_FILE), "utf8"));
      if (typeof received.title !== "string" || !received.photos.every((name) => isPhotoName(name))) return [];
    } catch {
      return [];
    }
    const photos = await Promise.all(received.photos.map(async (name, order) => {
      const photo = await photoAt(join(folder, item, name), name, `${item}/${name}`);
      return photo && { ...photo, item: { folder: item, title: received.title, order } };
    }));
    return photos.filter((photo) => photo !== null);
  }

  /** null when the folder is missing. Empty files are left out: they are copies that have not started. */
  async function scan(): Promise<Omit<InboxPhoto, "earlier">[] | null> {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return null;
    }
    const photos = await Promise.all(entries
      .filter((entry) => entry.isFile() && EXTENSIONS.has(extname(entry.name).toLowerCase()))
      .map(({ name }) => photoAt(join(folder, name), name)));
    const items = await Promise.all(entries.filter((entry) => entry.isDirectory() && isItemFolder(entry.name)).map((entry) => itemPhotos(entry.name)));
    return [...photos.filter((photo) => photo !== null), ...items.flat()]
      .sort((a, b) => b.takenAt.localeCompare(a.takenAt) || b.name.localeCompare(a.name));
  }

  function save(ids: Set<string>): Promise<void> {
    writing = writing.catch(() => undefined).then(async () => {
      await mkdir(dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify([...ids]), { mode: 0o600 });
        await rename(temporary, stateFile);
      } finally {
        await rm(temporary, { force: true });
      }
    });
    return writing;
  }

  /** What a first run counts as earlier: never something the phone app sent. */
  const loose = (photos: Omit<InboxPhoto, "earlier">[]) => photos.filter((photo) => !photo.item).map((photo) => photo.id);

  async function usedIds(present: string[]): Promise<Set<string>> {
    if (used) return used;
    let ids: Set<string>;
    let firstRun = false;
    try {
      const stored: unknown = JSON.parse(await readFile(stateFile, "utf8"));
      ids = new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : []);
    } catch (error) {
      // Only a file that does not exist is a first run. An unreadable one is left alone until a photo is used.
      firstRun = (error as NodeJS.ErrnoException).code === "ENOENT";
      ids = new Set(firstRun ? present : []);
    }
    // Two first looks at once: the one that got here first stands.
    if (used) return used;
    used = ids;
    if (firstRun) await save(ids);
    return ids;
  }

  return {
    async list() {
      const photos = await scan();
      if (!photos) return [];
      const ids = await usedIds(loose(photos));
      const settled = lastSeen;
      lastSeen = new Set(photos.map((photo) => photo.id));
      return photos
        // A photo from the phone app is whole as soon as it can be seen.
        .filter((photo) => photo.item || ids.has(photo.id) || settled.has(photo.id))
        .map((photo) => ({ ...photo, earlier: ids.has(photo.id) }));
    },
    async find(wanted) {
      const photos = (await scan()) ?? [];
      const ids = await usedIds(loose(photos));
      const byId = new Map(photos.map((photo) => [photo.id, photo]));
      return wanted.map((id) => {
        const photo = byId.get(id);
        if (!photo) throw new Error("A photo is no longer in the phone folder. Refresh and pick again.");
        return { ...photo, earlier: ids.has(id) };
      });
    },
    async markUsed(wanted) {
      const ids = await usedIds(loose((await scan()) ?? []));
      for (const id of wanted) ids.add(id);
      await save(ids);
    },
    async markPaths(paths) {
      const photos = (await scan()) ?? [];
      const ids = await usedIds(loose(photos));
      for (const photo of photos) if (paths.includes(photo.path)) ids.add(photo.id);
      await save(ids);
    },
  };
}
