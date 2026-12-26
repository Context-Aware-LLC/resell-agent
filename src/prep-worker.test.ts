// The cutout process: one at a time, restarted when it dies or hangs, stopped when idle. A fake worker, no Python.
import assert from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createPrepWorker, findPrepCommand, type CutModel, type CutRequest } from "./prep-worker.js";

const fake = { command: process.execPath, args: [fileURLToPath(new URL("../src/fixtures/fake-prep-worker.mjs", import.meta.url))] };
const cut = (photo: string, more: Partial<CutRequest> = {}): CutRequest => ({ photo, mask: "m.png", out: "o.png", model: "BiRefNet", manual: false, crop: null, ...more });
const pidOf = (result: { note: string }) => Number(result.note.split(" ")[0]);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid: number): Promise<void> {
  for (let i = 0; alive(pid); i++) {
    assert.ok(i < 100, `process ${pid} exits`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("two cuts asked for together run in order, one at a time, in one process", async () => {
  const worker = createPrepWorker(fake);
  const done: string[] = [];
  const [a, b] = await Promise.all(["ok-1", "ok-2"].map((name) => worker.cut(cut(name)).then((r) => { done.push(name); return r; })));
  assert.deepEqual(done, ["ok-1", "ok-2"]);
  assert.match(a.note, /ok-1/);
  assert.match(b.note, /ok-2/);
  assert.equal(pidOf(a), pidOf(b));
  await worker.close();
});

test("the request carries the crop, and the refined model is BEN2 with refine on", async () => {
  const worker = createPrepWorker(fake);
  const plain = await worker.cut(cut("ok", { manual: true, crop: [5, 6, 7, 8] }));
  assert.deepEqual(plain.crop, [5, 6, 7, 8]);
  assert.deepEqual(plain.suggested, [1, 2, 3, 4]);
  assert.match(plain.note, /BiRefNet false true$/);
  assert.match((await worker.cut(cut("ok", { model: "BEN2 refined" as CutModel }))).note, /BEN2 true false$/);
  await worker.close();
});

test("a failed cut gives the worker's message and the same process goes on", async () => {
  const worker = createPrepWorker(fake);
  const before = await worker.cut(cut("ok"));
  await assert.rejects(worker.cut(cut("fail")), { message: "No subject detected. Check this photo." });
  assert.equal(pidOf(await worker.cut(cut("ok"))), pidOf(before));
  await worker.close();
});

test("a process that dies or hangs fails that cut, and the next one gets a new process", async () => {
  const worker = createPrepWorker(fake, { cutTimeoutMs: 1500 });
  const first = pidOf(await worker.cut(cut("ok")));
  // The one waiting behind the death is not lost with it.
  const [died, next] = await Promise.allSettled([worker.cut(cut("die")), worker.cut(cut("ok"))]);
  assert.equal(died.status, "rejected");
  assert.match(String((died as PromiseRejectedResult).reason), /CUDA out of memory/);
  assert.equal(next.status, "fulfilled");
  const second = pidOf((next as PromiseFulfilledResult<{ note: string }>).value);
  assert.notEqual(second, first);
  await assert.rejects(worker.cut(cut("hang")), /took too long/);
  await gone(second);
  assert.notEqual(pidOf(await worker.cut(cut("ok"))), second);
  await worker.close();
});

test("a cut asked for while another hangs does not cancel its timeout", async () => {
  const worker = createPrepWorker(fake, { cutTimeoutMs: 3000 }); // Room for a slow process start on a busy machine.
  const hung = assert.rejects(worker.cut(cut("hang")), /took too long/);
  await new Promise((r) => setTimeout(r, 50));
  const next = worker.cut(cut("ok"));
  const late = setTimeout(() => void worker.close(), 12_000);
  await hung;
  await next;
  clearTimeout(late);
  await worker.close();
});

test("an idle process is stopped, and a later cut works", async () => {
  const worker = createPrepWorker(fake, { idleMs: 60 });
  const first = pidOf(await worker.cut(cut("ok")));
  await gone(first);
  assert.notEqual(pidOf(await worker.cut(cut("ok"))), first);
  await worker.close();
});

test("close ends the process and rejects whatever is waiting", async () => {
  const worker = createPrepWorker(fake);
  const pid = pidOf(await worker.cut(cut("ok")));
  const waiting = [worker.cut(cut("hang")), worker.cut(cut("ok"))].map((p) => assert.rejects(p, /closed/i));
  await worker.close();
  await Promise.all(waiting);
  await gone(pid);
  await assert.rejects(worker.cut(cut("ok")), /closed/i);
});

test("a command that cannot start rejects the cut", async () => {
  const worker = createPrepWorker({ command: join(tmpdir(), "no-such-python.exe"), args: [] });
  await assert.rejects(worker.cut(cut("ok")), /could not start/i);
  await worker.close();
});

test("the command is found only when Listing Prep and ComfyUI's Python are both there", () => {
  const dir = mkdtempSync(join(tmpdir(), "resell-prep-command-"));
  try {
    const prep = join(dir, "listing-prep"), comfy = join(dir, "ComfyUI", "Someone", "ComfyUI");
    const python = join(comfy, ".venv", "Scripts", "python.exe");
    const env = { LISTING_PREP_DIR: prep, COMFY_HOME: comfy };
    assert.equal(findPrepCommand(env), null);
    mkdirSync(prep);
    mkdirSync(join(comfy, ".venv", "Scripts"), { recursive: true });
    writeFileSync(python, "");
    assert.equal(findPrepCommand(env), null, "the folder is there but the worker script is not");
    writeFileSync(join(prep, "prep_worker.py"), "");
    const expected = { command: python, args: ["-u", join(prep, "prep_worker.py"), comfy] };
    assert.deepEqual(findPrepCommand(env), expected);
    assert.deepEqual(findPrepCommand({ LISTING_PREP_DIR: prep, LOCALAPPDATA: dir }), expected, "found under LOCALAPPDATA");
    assert.equal(findPrepCommand({ LISTING_PREP_DIR: prep, LOCALAPPDATA: prep }), null);
    rmSync(join(prep, "prep_worker.py"));
    assert.equal(findPrepCommand(env), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
