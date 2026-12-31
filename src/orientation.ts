// Which way up a photo is, judged by a small local model that is downloaded once.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const REVISION = "dfe36fa8bc66cd6242cde1fc85baba2053c60763";
const URL = `https://huggingface.co/tinylens/image-orientation-small/resolve/${REVISION}/onnx/model_quantized.onnx`;
const SHA256 = "df53b42101d5b9eaf9acbfb88b82aed9ea491118c2f81b981571f971ceb0ee3c";
const SIZE = 224;

/** `turns` is how many quarter turns clockwise make the photo upright. */
export interface Guess { turns: 0 | 1 | 2 | 3; confidence: number }
export type Orienter = (path: string) => Promise<Guess | null>;
type Run = (pixels: Float32Array) => Promise<ArrayLike<number>>;

/** The model answers 0, 90, 180, 270: how far clockwise the photo is from upright. */
export function toGuess(probs: ArrayLike<number>): Guess {
  let best = 0;
  for (let i = 1; i < 4; i++) if (probs[i] > probs[best]) best = i;
  return { turns: ((4 - best) % 4) as Guess["turns"], confidence: probs[best] };
}

async function pixelsOf(path: string): Promise<Float32Array> {
  const sharp = (await import("sharp")).default;
  const gray = { r: 128, g: 128, b: 128 };
  const data = await sharp(path).resize(SIZE, SIZE, { fit: "contain", background: gray, kernel: "cubic" })
    .flatten({ background: gray }).toColourspace("srgb").raw().toBuffer();
  const pixels = new Float32Array(3 * SIZE * SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) for (let c = 0; c < 3; c++) pixels[c * SIZE * SIZE + i] = data[i * 3 + c] / 255;
  return pixels;
}

/** The model file, downloaded and checked if it is not there yet. */
async function modelFile(dir: string, get: typeof fetch): Promise<string> {
  const path = join(dir, `orientation-${REVISION.slice(0, 8)}.onnx`);
  const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const have = await readFile(path).catch(() => null);
  if (have && hashOf(have) === SHA256) return path;
  const response = await get(URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`download failed: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hashOf(bytes) !== SHA256) throw new Error("the downloaded model is not the expected file");
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(`${path}.part`, bytes);
    await rename(`${path}.part`, path);
  } finally {
    await rm(`${path}.part`, { force: true });
  }
  return path;
}

async function loadModel(dir: string, get: typeof fetch): Promise<Run> {
  const path = await modelFile(dir, get);
  const ort = (await import("onnxruntime-node")).default;
  const session = await ort.InferenceSession.create(path);
  return async (pixels) => {
    const { probs } = await session.run({ pixel_values: new ort.Tensor("float32", pixels, [1, 3, SIZE, SIZE]) });
    return probs.data as Float32Array;
  };
}

/** Gives null, never an error, when the model cannot be had or cannot read the photo. */
export function createOrienter(dir: string, options: { fetch?: typeof fetch; run?: Run } = {}): Orienter {
  let loading: Promise<Run> | null = options.run ? Promise.resolve(options.run) : null;
  return async (path) => {
    try {
      loading ??= loadModel(dir, options.fetch ?? fetch).catch((error) => {
        loading = null;
        console.warn(`Photos will not be turned automatically: ${error instanceof Error ? error.message : error}`);
        throw error;
      });
      const run = await loading;
      return toGuess(await run(await pixelsOf(path)));
    } catch {
      return null;
    }
  };
}
