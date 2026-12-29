// How the GUI keeps photos: limits, and one normalized JPEG per picture under a generated name.
import { randomUUID } from "node:crypto";
import { chmod, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const GUI_MAX_PHOTO_COUNT = 12;
/** The largest photo as stored. */
export const GUI_MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/** The largest photo taken in. Phone shots run past 10 MiB and come out smaller once stored; matches the phone upload. */
export const GUI_MAX_SOURCE_BYTES = 40 * 1024 * 1024;
export const GUI_MAX_TOTAL_PHOTO_BYTES = 30 * 1024 * 1024;
export const GUI_MAX_IMAGE_PIXELS = 40_000_000;

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export interface UploadedPhoto {
  name: string;
  path: string;
  mimeType: string;
}

/** A new name in `dir`. Never the client's filename: every stored file is a private JPEG with a generated one. */
export function photoFile(dir: string, index: number): UploadedPhoto {
  return { name: `photo-${index + 1}.jpg`, path: join(dir, `${String(index + 1).padStart(2, "0")}-${randomUUID()}.jpg`), mimeType: "image/jpeg" };
}

/** Stores one picture as a private, upright sRGB JPEG with a generated name. */
export async function storePhoto(input: Buffer, dir: string, index: number): Promise<UploadedPhoto> {
  if (!input.length) throw new HttpError(400, `Photo ${index + 1} is empty.`);
  if (input.length > GUI_MAX_SOURCE_BYTES) {
    throw new HttpError(413, `Photo ${index + 1} exceeds the ${GUI_MAX_SOURCE_BYTES / 1024 / 1024} MiB per-file limit.`);
  }

  let normalized: Buffer;
  try {
    const sharp = (await import("sharp")).default;
    const image = sharp(input, { limitInputPixels: GUI_MAX_IMAGE_PIXELS, failOn: "error" });
    const metadata = await image.metadata();
    const format = metadata.format?.toLowerCase();
    const allowedRasterFormats = new Set(["jpeg", "png", "webp", "gif", "avif", "tiff", "heif"]);
    if (!format || !allowedRasterFormats.has(format)) {
      throw new HttpError(415, `Photo ${index + 1} is not a supported raster image.`);
    }
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > GUI_MAX_IMAGE_PIXELS) {
      throw new HttpError(413, `Photo ${index + 1} has too many pixels.`);
    }
    normalized = await image.rotate().jpeg({ quality: 90 }).toBuffer();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(415, `Photo ${index + 1} is malformed or is not a supported raster image.`);
  }
  if (!normalized.length || normalized.length > GUI_MAX_PHOTO_BYTES) {
    throw new HttpError(413, `Photo ${index + 1} exceeds the normalized size limit.`);
  }

  const photo = photoFile(dir, index);
  await writeFile(photo.path, normalized, { mode: 0o600 });
  await chmod(photo.path, 0o600);
  return photo;
}

/** Stores a set within the total size limit, before and after normalizing. Nothing is left behind when one fails. */
export async function storePhotos(inputs: Buffer[], dir: string, firstIndex: number): Promise<UploadedPhoto[]> {
  if (inputs.reduce((sum, input) => sum + input.length, 0) > GUI_MAX_TOTAL_PHOTO_BYTES) {
    throw new HttpError(413, "Uploaded photos exceed the total size limit.");
  }
  const stored: UploadedPhoto[] = [];
  try {
    let total = 0;
    for (const [i, input] of inputs.entries()) {
      const photo = await storePhoto(input, dir, firstIndex + i);
      stored.push(photo);
      total += (await stat(photo.path)).size;
      if (total > GUI_MAX_TOTAL_PHOTO_BYTES) throw new HttpError(413, "Normalized photos exceed the total size limit.");
    }
    return stored;
  } catch (error) {
    for (const photo of stored) await rm(photo.path, { force: true });
    throw error;
  }
}
