// The agent's side of preparing photos (cut_photos, adjust_photo, create_item): the same store the app's New listing page uses.
import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { Inbox, InboxPhoto } from "./inbox.js";
import { GUI_MAX_PHOTO_COUNT, GUI_MAX_SOURCE_BYTES, HttpError } from "./photo-store.js";
import type { PhotoUse, PrepSource, PrepStore, PrepView } from "./prep.js";

export interface AgentPrepApp {
  preps(): PrepStore;
  inbox(): Inbox;
  /** Writes and saves an item from a prep. Gives its id, and what went wrong filing its photos, or "". */
  build(prepId: string, notes: string): Promise<{ draftId: string; filing: string }>;
}

/** Cuts take a while and agents give up on a slow call, so a call waits this long and says to ask again. */
const WAIT_MS = 45_000;
const USES: readonly PhotoUse[] = ["cutout", "original", "leave out"];
const CELL = 400;

interface Session { title: string; names: string[]; batch?: string }

/** One picture of every photo as it stands, numbered, so the agent can see what to turn or keep. */
async function sheet(preps: PrepStore, view: PrepView): Promise<{ data: string; mimeType: string }> {
  const sharp = (await import("sharp")).default;
  const columns = Math.min(3, view.photos.length);
  const cells = await Promise.all(view.photos.map(async (photo, i) => {
    const { bytes } = await preps.image(view.id, photo.id, photo.use === "cutout" && photo.cutoutUrl ? "cutout" : "original");
    const label = `${i + 1}${photo.use === "cutout" ? "" : ` ${photo.use}`}`;
    const tag = Buffer.from(`<svg width="${CELL}" height="${CELL}"><rect width="${label.length * 17 + 20}" height="40" fill="#000"/><text x="10" y="29" font-size="28" font-family="sans-serif" fill="#fff">${label}</text></svg>`);
    const picture = await sharp(bytes).resize(CELL, CELL, { fit: "contain", background: "#fff" }).flatten({ background: "#fff" }).png().toBuffer();
    return { input: await sharp(picture).composite([{ input: tag }]).png().toBuffer(), left: (i % columns) * (CELL + 8), top: Math.floor(i / columns) * (CELL + 8) };
  }));
  const rows = Math.ceil(view.photos.length / columns);
  const image = await sharp({ create: { width: columns * (CELL + 8) - 8, height: rows * (CELL + 8) - 8, channels: 3, background: "#888" } })
    .composite(cells).jpeg({ quality: 80 }).toBuffer();
  return { data: image.toString("base64"), mimeType: "image/jpeg" };
}

export function agentPrepTools(app: AgentPrepApp) {
  const sessions = new Map<string, Session>();

  const batchesOf = async () => {
    const batches = new Map<string, InboxPhoto[]>();
    for (const photo of await app.inbox().list()) {
      if (photo.item) batches.set(photo.item.folder, [...batches.get(photo.item.folder) ?? [], photo]);
    }
    for (const photos of batches.values()) photos.sort((a, b) => a.item!.order - b.item!.order);
    return batches;
  };

  const session = (prepId: unknown): [string, Session] => {
    const found = typeof prepId === "string" ? sessions.get(prepId) : undefined;
    if (!found) throw new HttpError(404, "There is nothing being prepared under that prepId. Start again with cut_photos.");
    return [prepId as string, found];
  };

  /** Waits for the cuts, then says where each photo stands. */
  async function report(prepId: string) {
    const preps = app.preps();
    let view = preps.view(prepId);
    const busy = () => view.photos.some((photo) => photo.state === "waiting" || photo.state === "cutting");
    for (const end = Date.now() + WAIT_MS; busy() && Date.now() < end; view = preps.view(prepId)) await new Promise((done) => setTimeout(done, 250));
    const { title, names } = sessions.get(prepId)!;
    return {
      prepId, title, done: !busy(),
      photos: view.photos.map(({ state, use, note }, i) => ({ number: i + 1, name: names[i], state, use, note })),
      ...(busy() ? { next: "Still cutting. Call cut_photos again with this prepId." } : { sheet: await sheet(preps, view) }),
    };
  }

  async function start(title: string, names: string[], sources: PrepSource[], batch?: string): Promise<string> {
    const { id } = await app.preps().create(sources);
    sessions.set(id, { title, names, batch });
    await app.preps().cut(id);
    return id;
  }

  return {
    async phone_items() {
      return {
        batches: [...await batchesOf()].sort(([a], [b]) => b.localeCompare(a)).map(([batch, photos]) => ({
          batch, title: photos[0].item!.title, photos: photos.length, alreadyAnItem: photos.every((photo) => photo.earlier),
        })),
      };
    },
    async cut_photos(args: Record<string, unknown>) {
      if ([args.batch, args.paths, args.prepId].filter((value) => value !== undefined).length !== 1) {
        throw new HttpError(400, "Give one of batch, paths or prepId.");
      }
      if (args.prepId !== undefined) return report(session(args.prepId)[0]);
      if (args.batch !== undefined) {
        const open = [...sessions].find(([, value]) => value.batch === args.batch);
        if (open) return report(open[0]);
        const photos = (await batchesOf()).get(String(args.batch));
        if (!photos) throw new HttpError(404, "There is no such batch. Use phone_items.");
        if (photos.every((photo) => photo.earlier)) throw new HttpError(409, "Those photos are already in an item. Find it with find_item.");
        const sources = await Promise.all(photos.map(async ({ id, path }) => ({ inboxId: id, input: await readFile(path) })));
        return report(await start(photos[0].item!.title, photos.map((photo) => photo.name), sources, String(args.batch)));
      }
      const paths = args.paths;
      if (!Array.isArray(paths) || !paths.length || paths.length > GUI_MAX_PHOTO_COUNT || !paths.every((p) => typeof p === "string" && isAbsolute(p))) {
        throw new HttpError(400, `paths must be 1 to ${GUI_MAX_PHOTO_COUNT} full file paths.`);
      }
      const sources: PrepSource[] = [];
      for (const path of paths as string[]) {
        const file = await stat(path).catch(() => null);
        if (!file?.isFile()) throw new HttpError(404, `No file at ${path}.`);
        if (file.size > GUI_MAX_SOURCE_BYTES) throw new HttpError(413, `${path} is too large.`);
        sources.push({ input: await readFile(path) });
      }
      return report(await start("", (paths as string[]).map((path) => basename(path)), sources));
    },
    async adjust_photo(args: Record<string, unknown>) {
      const [prepId] = session(args.prepId);
      const preps = app.preps();
      const photo = preps.view(prepId).photos[Number(args.number) - 1];
      if (!photo) throw new HttpError(404, "There is no photo with that number.");
      const { turn, use } = args;
      if (turn === undefined && use === undefined) throw new HttpError(400, "Give turn or use.");
      if (turn !== undefined && turn !== 90 && turn !== 180 && turn !== 270) throw new HttpError(400, "turn must be 90, 180 or 270 degrees clockwise.");
      if (use !== undefined && !USES.includes(use as PhotoUse)) throw new HttpError(400, `use must be one of: ${USES.join(", ")}.`);
      if (use !== undefined) await preps.changePhoto(prepId, photo.id, { use });
      // The app turns a quarter at a time.
      for (const step of turn === 90 ? [1] : turn === 180 ? [1, 1] : turn === 270 ? [-1] : []) await preps.changePhoto(prepId, photo.id, { turn: step });
      await preps.cut(prepId);
      return report(prepId);
    },
    async create_item(args: Record<string, unknown>) {
      const [prepId, { title }] = session(args.prepId);
      if (args.notes !== undefined && typeof args.notes !== "string") throw new HttpError(400, "notes must be text.");
      // What Sam typed on the phone goes first, as New listing puts it in the notes.
      const notes = [title, args.notes].filter(Boolean).join("\n").slice(0, 20_000);
      const built = await app.build(prepId, notes);
      sessions.delete(prepId);
      return built;
    },
  };
}
