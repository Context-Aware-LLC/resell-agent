// Runs Listing Prep's windowless mode (its own repo, GPL-3.0) as a separate process: JSON lines in and out, photos as files.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** left, top, right, bottom in photo pixels. */
export type Box = [number, number, number, number];
export const CUT_MODELS = ["BiRefNet", "Lucida", "BEN2", "BEN2 refined"] as const;
export type CutModel = (typeof CUT_MODELS)[number];
export interface CutRequest { photo: string; mask: string; out: string; model: CutModel; manual: boolean; crop: Box | null }
export interface CutResult { crop: Box | null; suggested: Box | null; note: string }
export interface PrepWorker { cut(request: CutRequest): Promise<CutResult>; close(): Promise<void> }
export interface PrepCommand { command: string; args: string[] }

const STDERR_LINES = 20;
const EXIT_GRACE_MS = 5_000;

function findComfyHome(env: NodeJS.ProcessEnv): string | null {
  const python = (home: string) => existsSync(join(home, ".venv", "Scripts", "python.exe"));
  const configured = env.COMFY_HOME?.trim();
  if (configured) return python(configured) ? configured : null;
  if (!env.LOCALAPPDATA) return null;
  const installs = join(env.LOCALAPPDATA, "ComfyUI");
  try {
    return readdirSync(installs).sort().map((name) => join(installs, name, "ComfyUI")).find(python) ?? null;
  } catch {
    return null;
  }
}

/** null when Listing Prep or ComfyUI's Python is not on this computer. */
export function findPrepCommand(env: NodeJS.ProcessEnv = process.env): PrepCommand | null {
  const script = join(env.LISTING_PREP_DIR?.trim() || join(homedir(), "Documents", "projects", "listing-prep"), "prep_worker.py");
  const comfy = findComfyHome(env);
  if (!comfy || !existsSync(script)) return null;
  return { command: join(comfy, ".venv", "Scripts", "python.exe"), args: ["-u", script, comfy] };
}

interface Job {
  id: string;
  request: CutRequest;
  resolve(result: CutResult): void;
  reject(error: Error): void;
}

/** One process, one cut at a time (the GPU holds one model). The first cut after a start also loads the model, hence the long timeout. */
export function createPrepWorker(command: PrepCommand, options: { cutTimeoutMs?: number; idleMs?: number } = {}): PrepWorker {
  const { cutTimeoutMs = 180_000, idleMs = 300_000 } = options;
  const queue: Job[] = [];
  let current: Job | null = null;
  let child: ChildProcess | null = null;
  /** The process has been told to stop; nothing more is sent to it, and the next cut waits for it to be gone. */
  let stopping = false;
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let count = 0;

  function settle(finish: (job: Job) => void): void {
    const job = current;
    clearTimeout(timer);
    current = null;
    if (job) finish(job);
  }

  function start(): ChildProcess {
    const started = spawn(command.command, command.args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const errors: string[] = [];
    let ended = false;
    stopping = false;
    const onEnd = (reason: string) => {
      if (ended) return;
      ended = true;
      child = null;
      settle((job) => job.reject(new Error(reason)));
      pump();
    };
    started.stdin!.on("error", () => undefined); // The process is gone; its close event reports it.
    started.once("error", (error) => onEnd(`The cutout tool could not start: ${error.message}`));
    started.once("close", (code) => onEnd(errors.at(-1) ?? `The cutout tool stopped (exit ${code}).`));
    createInterface({ input: started.stderr! }).on("line", (line) => {
      if (!line.trim()) return;
      errors.push(line.trim());
      if (errors.length > STDERR_LINES) errors.shift();
    });
    createInterface({ input: started.stdout! }).on("line", (line) => {
      let answer: { id?: string; ok?: boolean; error?: string } & Partial<CutResult>;
      try {
        answer = JSON.parse(line);
      } catch {
        return;
      }
      if (!current || answer.id !== current.id) return;
      settle((job) => {
        if (answer.ok) job.resolve({ crop: answer.crop ?? null, suggested: answer.suggested ?? null, note: answer.note ?? "" });
        else job.reject(new Error(answer.error || "The cutout failed."));
      });
      pump();
    });
    return started;
  }

  function rest(): void {
    const resting = child;
    if (!resting) return;
    stopping = true;
    resting.stdin!.end();
    const force = setTimeout(() => resting.kill(), EXIT_GRACE_MS);
    force.unref();
    resting.once("close", () => clearTimeout(force));
  }

  function pump(): void {
    if (closed || current || (child && stopping)) return;
    clearTimeout(timer);
    const job = queue.shift();
    if (!job) {
      if (child) {
        timer = setTimeout(rest, idleMs);
        timer.unref();
      }
      return;
    }
    current = job;
    child ??= start();
    const { model, ...files } = job.request;
    const refine = model === "BEN2 refined";
    child.stdin!.write(`${JSON.stringify({ id: job.id, ...files, model: refine ? "BEN2" : model, refine })}\n`);
    timer = setTimeout(() => {
      stopping = true;
      settle((late) => late.reject(new Error("The cutout took too long and was stopped.")));
      child?.kill();
    }, cutTimeoutMs);
  }

  return {
    cut(request) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(new Error("The cutout tool is closed."));
        queue.push({ id: String(++count), request, resolve, reject });
        pump();
      });
    },
    async close() {
      closed = true;
      const error = new Error("The cutout tool was closed.");
      settle((job) => job.reject(error));
      for (const job of queue.splice(0)) job.reject(error);
      const running = child;
      if (!running) return;
      await new Promise<void>((done) => {
        running.once("close", () => done());
        running.kill();
      });
    },
  };
}
