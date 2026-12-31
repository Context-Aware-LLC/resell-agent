// What happens to an item's photos once it is saved: a copy to the outgoing folder, then the originals.
import { dirname, resolve } from "node:path";
import {
  copyListed, folderName, makeItemFolder, moveOriginals, overwriteOriginal, type FolderSettings, type NameValues,
} from "./folders.js";
import type { PhotoUse } from "./prep.js";

export interface Filed {
  /** The item's folders, kept so photos added later join them. */
  outFolder?: string;
  originalsFolder?: string;
  /** Where the photos the item was made from are now, so deleting the item can take them too. */
  originals?: string[];
}
export interface FilingRequest {
  settings: FolderSettings;
  item: Filed;
  values: NameValues;
  /** The photos just saved, in listing order, after `first` the item already had. */
  listed: string[];
  first: number;
  picks: { inboxId?: string; use: PhotoUse }[];
  /** The incoming file of each inbox id. */
  originals(ids: string[]): Promise<string[]>;
  written(paths: string[]): Promise<void>;
}

const inside = (folder: string | undefined, root: string) => folder && resolve(dirname(folder)) === resolve(root) ? folder : undefined;

/** "" when done. Otherwise what to tell the seller: the item is saved either way, so this never throws. */
export async function filePhotos({ settings, item, values, listed, first, picks, originals, written }: FilingRequest): Promise<string> {
  const name = folderName(settings.folderName, values);
  const incoming = picks.filter((pick) => pick.inboxId);
  let paths: string[] = [];
  let unfound: unknown;
  const before = item.originals ?? [];
  if (incoming.length) {
    try {
      paths = await originals(incoming.map((pick) => pick.inboxId!));
      item.originals = [...new Set([...before, ...paths])];
    } catch (error) {
      unfound = error;
    }
  }
  if (settings.outgoing) {
    try {
      item.outFolder = inside(item.outFolder, settings.outgoing) ?? await makeItemFolder(settings.outgoing, name);
      await copyListed(item.outFolder, listed, first);
    } catch (error) {
      return `The photos were not copied to the outgoing folder, so the originals were left alone: ${error instanceof Error ? error.message : error}`;
    }
  }
  if (settings.originals === "leave" || !incoming.length) return "";
  try {
    if (unfound) throw unfound;
    if (settings.originals === "move") {
      item.originalsFolder = inside(item.originalsFolder, settings.moveTo) ?? await makeItemFolder(settings.moveTo, name);
      item.originals = [...before, ...await moveOriginals(paths, item.originalsFolder)];
      return "";
    }
    const inListing = picks.filter((pick) => pick.use !== "leave out");
    const made: string[] = [];
    for (const [i, pick] of inListing.entries()) {
      if (pick.use !== "cutout" || !pick.inboxId) continue;
      made.push(await overwriteOriginal(paths[incoming.indexOf(pick)], listed[i]));
      item.originals = item.originals!.map((path) => (path === paths[incoming.indexOf(pick)] ? made.at(-1)! : path));
    }
    await written(made);
    return "";
  } catch (error) {
    return `The item is saved, but not every original was ${settings.originals === "move" ? "moved" : "overwritten"}: ${error instanceof Error ? error.message : error}`;
  }
}
