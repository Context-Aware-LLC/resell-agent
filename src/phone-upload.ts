// Receives listing photos from the phone app, and does nothing else. It listens on this computer only; Tailscale brings the phone's
// requests to it (docs/designs/phone-capture.md). It must never be put behind Funnel, which is public.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { HttpError } from "./photo-store.js";

/** The port `tailscale serve` sends the phone's requests to. */
export const PHONE_PORT = 47616;

/** Local receiver override; the phone still connects through Tailscale HTTPS 8447. */
export function configuredPhonePort(value = process.env.RESELL_PHONE_PORT): number {
  const text = value?.trim();
  if (!text) return PHONE_PORT;
  const port = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("RESELL_PHONE_PORT must be an integer from 1 to 65535.");
  }
  return port;
}
export const ITEM_FILE = "item.json";
const INCOMING = ".incoming";
const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
const MAX_ITEM_BYTES = 256 * 1024;
const MAX_PHOTOS = 500;

export interface PhoneUpload { port: number; close(): Promise<void> }
/** What an item folder's item.json holds: the typed text as it was typed, and the photos in order. */
export interface ReceivedItem { title: string; photos: string[] }

/** Session start and item number: 2026-12-28_12-34-56_001 */
export const isItemFolder = (name: string): boolean => /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_\d{3,}$/.test(name);
/** A plain file name Windows accepts, numbered: "Kyodan - Jacket-001.jpg". */
export const isPhotoName = (name: string): boolean =>
  /^[^<>:"/\\|?*\u0000-\u001f\u007f]{1,150}-\d{3,}\.jpg$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)\s*\./i.test(name) && !/^[.\s]/.test(name);

const sha256 = (value: string | Buffer) => createHash("sha256").update(value);

function checkSender(req: IncomingMessage, key: string): void {
  if (req.headers["tailscale-funnel-request"] || req.headers.origin) throw new HttpError(403, "Only the phone app may send here.");
  if (!timingSafeEqual(sha256(String(req.headers.authorization ?? "")).digest(), sha256(`Bearer ${key}`).digest())) {
    throw new HttpError(401, "This phone is not paired.");
  }
}

/** The body in pieces. A refusal partway leaves the connection open, so the phone still gets the reason. */
const pieces = (req: IncomingMessage) => req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>;

async function receivePhoto(req: IncomingMessage, folder: string, item: string, name: string, limit: number): Promise<object> {
  if (Number(req.headers["content-length"] ?? 0) > limit) throw new HttpError(413, "That photo is too big.");
  const temporary = join(folder, INCOMING, `${randomUUID()}.part`);
  const hash = createHash("sha256");
  let size = 0;
  try {
    const file = await open(temporary, "wx");
    let head = Buffer.alloc(0);
    try {
      for await (const piece of pieces(req)) {
        size += piece.length;
        if (size > limit) throw new HttpError(413, "That photo is too big.");
        if (head.length < 3) head = Buffer.concat([head, piece.subarray(0, 3)]);
        hash.update(piece);
        await file.writeFile(piece);
      }
      await file.sync();
    } finally {
      await file.close();
    }
    if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) throw new HttpError(415, "That is not a JPEG photo.");
    const digest = hash.digest("hex");
    if (digest !== String(req.headers["x-sha256"] ?? "").toLowerCase()) throw new HttpError(422, "The photo was damaged on the way.");
    const path = join(folder, item, name);
    const known = await readFile(path).catch(() => null);
    if (known) {
      if (sha256(known).digest("hex") !== digest) throw new HttpError(409, "Another photo already has that name.");
      return { size, sha256: digest };
    }
    // Before it is moved into place, so the photo never changes once it can be seen.
    const taken = Number(req.headers["x-taken-at"]);
    if (Number.isSafeInteger(taken) && taken > 0) await utimes(temporary, taken / 1000, taken / 1000);
    await mkdir(join(folder, item), { recursive: true });
    await rename(temporary, path);
    return { size, sha256: digest };
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Marks an item complete, or says which of its photos are not here. */
async function finishItem(req: IncomingMessage, folder: string, item: string): Promise<{ missing: string[] }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const piece of pieces(req)) {
    total += piece.length;
    if (total > MAX_ITEM_BYTES) throw new HttpError(413, "That item's list is too long.");
    chunks.push(piece);
  }
  let body: { title?: unknown; photos?: unknown } | null = null;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { /* Refused below. */ }
  const photos = body?.photos as { name: string; size: number }[];
  if (typeof body?.title !== "string" || !Array.isArray(photos) || !photos.length || photos.length > MAX_PHOTOS
    || !photos.every((photo) => typeof photo?.name === "string" && isPhotoName(photo.name))) throw new HttpError(400, "That item's list cannot be read.");
  const here = await Promise.all(photos.map(({ name, size }) => stat(join(folder, item, name)).then((info) => info.size === size, () => false)));
  const missing = photos.filter((_, i) => !here[i]).map((photo) => photo.name);
  if (missing.length) return { missing };
  const received: ReceivedItem = { title: body.title.slice(0, 500), photos: photos.map((photo) => photo.name) };
  const temporary = join(folder, INCOMING, `${randomUUID()}.part`);
  try {
    await writeFile(temporary, JSON.stringify(received));
    await rename(temporary, join(folder, item, ITEM_FILE));
  } finally {
    await rm(temporary, { force: true });
  }
  return { missing };
}

export async function startPhoneUpload({ folder, key, port, maxPhotoBytes = MAX_PHOTO_BYTES }: {
  folder: string; key: string; port: number; maxPhotoBytes?: number;
}): Promise<PhoneUpload> {
  async function handle(req: IncomingMessage): Promise<[number, object]> {
    checkSender(req, key);
    let parts: string[];
    try {
      parts = (req.url ?? "/").split("?")[0].split("/").slice(1).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "That address cannot be read.");
    }
    const [kind, item, name] = parts;
    if (req.method === "GET" && parts.length === 1 && kind === "hello") return [200, { ok: true }];
    if (req.method !== "PUT" || !((kind === "photo" && parts.length === 3) || (kind === "item" && parts.length === 2))) throw new HttpError(404, "Not found");
    if (!isItemFolder(item)) throw new HttpError(400, "That is not an item from the phone app.");
    if (kind === "photo") {
      if (!isPhotoName(name)) throw new HttpError(400, "That photo name cannot be used.");
      return [200, await receivePhoto(req, folder, item, name, maxPhotoBytes)];
    }
    const result = await finishItem(req, folder, item);
    return [result.missing.length ? 409 : 200, result];
  }

  const server = createServer((req, res) => {
    const answer = (status: number, body: object) => {
      if (res.destroyed) return;
      // The rest of a refused upload is read and dropped, then the connection ends.
      if (!req.complete) { res.setHeader("Connection", "close"); req.resume(); }
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    handle(req).then(([status, body]) => answer(status, body), (error) => {
      if (error instanceof HttpError) { answer(error.status, { error: error.message }); return; }
      // A lost connection is ordinary: the phone sends the photo again.
      if (!req.destroyed) console.warn(`A phone photo was not saved: ${error}`);
      answer(500, { error: "The PC could not save it." });
    });
  });
  server.requestTimeout = 10 * 60_000;
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", done);
  });
  // Only once the port is ours: another copy of the app may be in the middle of receiving.
  await rm(join(folder, INCOMING), { recursive: true, force: true });
  await mkdir(join(folder, INCOMING), { recursive: true });
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
