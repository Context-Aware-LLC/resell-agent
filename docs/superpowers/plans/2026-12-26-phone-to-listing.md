# Phone to listing in one window (phases 3 and 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (recommended here) or
> superpowers:subagent-driven-development to implement this plan task by task. Tick the boxes as you go.

**Goal:** new phone photos appear in resell-agent; Sam ticks the ones for an item, checks the crops and cutouts, and
the listing is written, without opening Listing Prep.

**Spec:** `docs/designs/listing-studio.md`, phases 3 and 4. Built together (Sam, 2026-12-26), because phase 4 retires
Listing Prep's folder watcher and the phase 3 inbox is what replaces it.

**Architecture:** Listing Prep's image code runs as a hidden Python process that resell-agent starts on demand and
talks to in JSON lines. A "prep" is a temporary set of photos being cropped and cut out. It ends by becoming a new item
or by being added to an existing one, through the storage code that is already there.

**Tech:** TypeScript/Node 22, `node --test` through `npm test`, sharp. Python 3 from ComfyUI's `.venv`, `unittest`.
No new dependencies in either repo.

**Repos:** resell-agent (this one, MIT) and `..\listing-prep` (GPL-3.0, public). Task 1 and Task 7 touch listing-prep.

## Global constraints

- Listing Prep code stays in its own repo. No Python or GPL code is copied into resell-agent. The two talk only over
  stdin/stdout and files. The crop geometry in Task 4 is written fresh from the behavior described there.
- Photos in `Downloads\Mobile Devices` are only read: never moved, changed or deleted.
- resell-agent still works with no Listing Prep, no ComfyUI and no GPU. Photos are then used uncut, and the page says so.
- Exports stay 1280 × 1280 on pure white. The mask always runs at 1024 (it beat 640 on 16 hand-fixed photos).
- Models offered: BiRefNet (default), Lucida, BEN2, BEN2 with refined edges.
- Sam's GPU has 6 GB. One worker, one cut at a time, and the worker is stopped after 5 idle minutes.
- `listing-prep/.gitignore` is a whitelist: every new file there needs its own `!/name` line or it is not committed.

## Decisions

- **The writer reads the originals; the listing gets the cutouts.** A cutout can erase a tag or a tape measure.
- **Preps are temporary.** They live in memory and in `DATA_DIR/prep/<id>`, and are swept at startup. An inbox photo is
  marked used only when its item is saved, so nothing is lost if the app closes mid-prep.
- **A failed build keeps the prep**, so an API error does not cost the crops.
- **Photos are normalized once, on entry** (upright sRGB JPEG, the existing `savePhoto` rules). Browser and Python then
  agree on crop coordinates, and the worker never deals with rotation.
- **First launch:** everything already in the phone folder counts as "earlier" and sits behind a toggle.

## Review focus

- A photo still copying from the phone: it must not appear until its size and time have held still (Task 3).
- The worker dying or hanging mid-batch: that photo reports an error, the next cut starts a fresh worker (Task 2).
- A cutout that fails or finds no item: the photo falls back to the original with a visible reason, and the item can
  still be built (Task 5).
- A crop changed while its earlier cut is still running: the late result must not replace the newer crop (Task 5).
- Python libraries printing to stdout: it must not corrupt the JSON stream (Task 1).

## Files

| File | Job |
| --- | --- |
| `listing-prep/matte.py` | Image and model code, moved out of `listing_prep.py`. No tkinter |
| `listing-prep/prep_worker.py` | The JSON-lines loop |
| `listing-prep/test_prep_worker.py` | Its tests, with a stub model |
| `src/prep-worker.ts` | Finds, starts, feeds and stops the Python process |
| `src/inbox.ts` | What is in the phone folder and what is already used |
| `src/crop-box.ts` | Crop geometry, used by the browser and by tests |
| `src/prep.ts` | Prep state, the cut queue, handing photos to an item |
| `src/prep-client.ts` | Browser script for the inbox and prep pages |
| `src/gui.ts`, `src/gui-client.ts` | Routes, page markup, wiring |

---

### Task 1: Listing Prep without a window (listing-prep repo)

**Files:** create `matte.py`, `prep_worker.py`, `test_prep_worker.py`; modify `listing_prep.py`, `.gitignore`.

**Produces:** `python -u prep_worker.py <COMFY_HOME>`, one JSON object per line, UTF-8:

- On start it writes `{"ready": true}`. Models load on the first cut, not here.
- Request: `{"id", "photo", "mask", "out", "model", "refine", "manual", "crop"}`. Paths are absolute. `crop` is
  `[left, top, right, bottom]` in photo pixels, or `null` for the whole photo. It is used only when `manual` is true.
- Success: `{"id", "ok": true, "crop", "suggested", "note"}`. `crop` is what was exported.
- Failure: `{"id", "ok": false, "error"}`. The loop carries on. End of stdin ends the process.

Steps:

- [x] Move everything in `listing_prep.py` that is not tkinter, folder watching or batch loading into `matte.py`
  (`read_photo` through `MatteModel`, plus the constants they use). `listing_prep.py` imports it. Drop the hidden
  `tkinter` dependency from the moved code. Open the old window once and export a photo: it still works.
- [x] Write the failing tests against `handle(request, engine) -> dict`, where the stub engine's
  `get_mask(name, photo, resolution)` returns a mask that is white in one rectangle and counts its calls:
  - `test_suggests_and_exports`: `manual: false` gives `crop == suggested`, and `out` is a 1280 × 1280 RGB PNG whose
    corner pixel is `(255, 255, 255)`.
  - `test_manual_crop_is_kept`: the response `crop` equals the request's.
  - `test_manual_crop_across_the_item_is_flagged`: `note` is `"Manual crop crosses detected foreground. Check the export."`
  - `test_mask_file_is_reused`: a second call with the same `mask` path leaves the stub's count at 1.
  - `test_nothing_found`: an all-black mask returns `ok: false`, and `out` does not exist.
  - `test_stdout_is_only_json`: run the script as a subprocess with an unreadable photo; every stdout line parses as JSON.
- [x] Run `<COMFY_HOME>\.venv\Scripts\python.exe -m unittest test_prep_worker -v`. Expect failures for the missing module.
- [x] Implement `handle` from `process_batch`'s per-photo steps. Write `out` and `mask` to a temporary name, then
  replace. Before importing anything from ComfyUI, keep a private copy of stdout for the protocol and point
  `sys.stdout` and file descriptor 1 at stderr. Remove `COMFY_HOME` from `sys.argv`, as `listing_prep.py` does, because
  ComfyUI reads `sys.argv` itself.
- [x] Tests pass. Then do one real cut from the shell with a photo from the phone folder, and look at the result.
- [x] Add the three files to `.gitignore`'s whitelist, commit, push.

### Task 2: Starting and feeding the worker

**Files:** create `src/prep-worker.ts`, `src/prep-worker.test.ts`, `src/fixtures/fake-prep-worker.mjs`.

**Produces:**

```ts
export type Box = [number, number, number, number];
export type CutModel = "BiRefNet" | "Lucida" | "BEN2" | "BEN2 refined";
export interface CutRequest { photo: string; mask: string; out: string; model: CutModel; manual: boolean; crop: Box | null }
export interface CutResult { crop: Box | null; suggested: Box | null; note: string }
export interface PrepWorker { cut(request: CutRequest): Promise<CutResult>; close(): Promise<void> }
/** null when Listing Prep or ComfyUI's Python is not on this computer. */
export function findPrepCommand(env?: NodeJS.ProcessEnv): { command: string; args: string[] } | null;
export function createPrepWorker(command: { command: string; args: string[] }, options?: { cutTimeoutMs?: number; idleMs?: number }): PrepWorker;
```

- Listing Prep: `LISTING_PREP_DIR`, else `~/Documents/projects/listing-prep`. ComfyUI: `COMFY_HOME`, else the first
  `%LOCALAPPDATA%\ComfyUI\*\ComfyUI` with `.venv\Scripts\python.exe`. Both must exist, including `prep_worker.py`.
- Spawn with `windowsHide: true`. `cutTimeoutMs` defaults to 180000 (the first cut loads the model), `idleMs` to 300000.
- `"BEN2 refined"` is sent as `model: "BEN2", refine: true`. Every other model sends `refine: false`.

Steps:

- [x] Write the failing tests against the fake worker, a Node script that follows Task 1's protocol and takes its
  behavior from the photo name (`ok`, `fail`, `hang`, `die`):
  - two cuts asked for together run one after the other, in order, in one process
  - `fail` rejects with the worker's own message, and the next cut succeeds in the same process
  - `die` and `hang` (with a short timeout) reject, and the next cut succeeds in a new process
  - after `idleMs` with no work the process has exited, and a later cut works
  - `close()` ends the process and rejects anything waiting
  - `findPrepCommand` returns null when either folder is missing
- [x] Run `npm test`. Expect the new file to fail to compile.
- [x] Implement. Keep the last few stderr lines and use the final one as the error message when the process dies.
- [x] `npm test` passes. Commit.

### Task 3: The phone inbox

**Files:** create `src/inbox.ts`, `src/inbox.test.ts`; modify `src/gui.ts`, `src/gui-server.test.ts`.

**Produces:**

```ts
export interface InboxPhoto { id: string; name: string; takenAt: string; path: string; earlier: boolean }
export interface Inbox {
  list(): Promise<InboxPhoto[]>;              // newest first; [] when the folder is missing
  find(ids: string[]): Promise<InboxPhoto[]>; // in the order asked; throws if one is gone
  markUsed(ids: string[]): Promise<void>;
}
export function createInbox(folder: string, stateFile: string): Inbox;
```

- Folder: `PHONE_PHOTOS_DIR`, else `~/Downloads/Mobile Devices`. Top level only (its `process` and `work` subfolders
  are not photos to list). Extensions: jpg, jpeg, png, webp, tif, tiff.
- `id` is a hash of name, size and modified time, so a reused file name is a new photo. `takenAt` is the modified time.
- State is `DATA_DIR/inbox.json`, a list of used ids, written to a temporary name and renamed. If the file does not
  exist, every photo there now is written to it. If it is unreadable, treat nothing as used and do not overwrite it
  until the next `markUsed`.
- `earlier` is true for ids in the state file.

Routes: `GET /api/inbox` returns `{ folder, found, photos: [{ id, name, takenAt, earlier, url }] }`, without paths.
`GET /api/inbox/photo/:id` returns a 360 px JPEG made with sharp. `POST /api/inbox/hide` takes `{ ids }` and marks them used.

Steps:

- [x] Write the failing tests in a temporary folder:
  - first run: photos already there are `earlier`; one added afterwards is not
  - a new photo is missing from the first `list()` that sees it and present in the second; one whose size changed
    between looks waits again; an empty file never appears
  - the same name with new content after `markUsed` is new again
  - photos in subfolders and other file types are ignored; a missing folder gives `[]`
  - `find` keeps the asked order and throws `"A photo is no longer in the phone folder. Refresh and pick again."`
  - server: an unknown photo id is 404, the JSON has no `path`, and a request without the token is 401
- [x] Run `npm test`, see them fail, implement, see them pass. Commit.

### Task 4: Crop geometry

**Files:** create `src/crop-box.ts`, `src/crop-box.test.ts`.

**Produces:** pure functions, each using only its arguments and other exports of this file, so Task 6 can put them in
the page with `fn.toString()`:

```ts
export type DragMode = "draw" | "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export function clampTo(value: number, low: number, high: number): number;
export function fitRatio(box: Box, size: [number, number], ratio: [number, number]): Box | null;
export function dragBox(mode: DragMode, start: [number, number], point: [number, number], original: Box | null, size: [number, number], ratio: [number, number] | null): Box | null;
export function turnBox(box: Box, size: [number, number], quarterTurns: number): Box;
```

Behavior: whole pixels, always inside the photo. A drawn box under 5 px on a side is `null`. Moving keeps the size.
With a ratio, a corner drag keeps the opposite corner fixed, an edge drag keeps the opposite edge fixed and grows
both ways on the other axis, sliding along the photo's edge when it meets one, and the box never leaves the photo. `fitRatio` keeps the center where it can and
grows rather than cuts, and is `null` when the photo is smaller than one ratio unit. Turns are clockwise.

Steps:

- [x] Write the failing tests on a 1000 × 800 photo:
  - `dragBox("draw", [10, 10], [12, 300], null, size, null)` is `null`
  - `dragBox("draw", [300, 300], [100, 100], null, size, null)` is `[100, 100, 300, 300]`
  - `dragBox("move", [0, 0], [-500, 0], [100, 100, 300, 300], size, null)` is `[0, 100, 200, 300]`
  - `dragBox("e", [300, 200], [5000, 200], [100, 100, 300, 300], size, null)` is `[100, 100, 1000, 300]`
  - `fitRatio([100, 100, 300, 200], size, [1, 1])` is `[100, 50, 300, 250]`
  - for every mode, both ratios (1:1 and 3:4) and a grid of points: the result is `null` or inside the photo, with the
    exact ratio
  - `turnBox([100, 200, 300, 500], size, 1)` is `[300, 100, 600, 300]`, and four single turns return the start box
- [x] Run, see them fail, implement, see them pass. Commit.

### Task 5: Preps, and building an item from one

**Files:** create `src/prep.ts`, `src/prep.test.ts`; modify `src/gui.ts`, `src/gui-server.test.ts`.

**Produces:**

```ts
export type PhotoUse = "cutout" | "original" | "leave out";
export interface PrepPhoto {
  id: string; size: [number, number]; state: "waiting" | "cutting" | "done" | "failed";
  use: PhotoUse; crop: Box | null; suggested: Box | null; manual: boolean; ratio: "free" | "1:1" | "3:4";
  note: string; originalUrl: string; cutoutUrl: string | null;
}
export interface PrepView { id: string; canCut: boolean; model: CutModel; photos: PrepPhoto[] }
```

- `savePhoto` splits: the part after reading the upload becomes `storePhoto(input: Buffer, dir, index)`, shared by
  uploads, inbox photos and cutouts. Existing limits hold: 12 photos, 10 MB each, 30 MB together.
- Every photo is queued as soon as the prep exists. Changing its crop, turning it, or changing the prep's model queues
  it again. Each photo has a revision number, and a result for an older revision is thrown away.
- A failed cut sets `use` to `"original"` and `note` to the reason. If Sam then picks "cutout", it is tried again.
- `canCut` is false when `findPrepCommand()` is null: every photo is `done` with `use: "original"`.
- Turning re-makes the photo from the first normalized file, so quality is lost once and not on every turn. A manual
  crop turns with it (`turnBox`), then is refitted to its ratio. An automatic one is suggested again.
- Mask files are named by photo, turn and model, so a crop change reuses the mask.
- "original" is the whole photo, uncropped. "leave out" photos are still read by the writer but are not in the listing.

Routes:

| Route | Does |
| --- | --- |
| `POST /api/prep` | JSON `{ inbox: ids }` or multipart `photos`. Returns `PrepView` |
| `GET /api/prep/:id` | `PrepView`; the page polls it once a second while anything is waiting or cutting |
| `PATCH /api/prep/:id` | `{ model }` |
| `PATCH /api/prep/:id/photo/:photoId` | Any of `{ crop, ratio, turn: 1 or -1, use, suggestion: true }`; a `crop` is manual |
| `GET /api/prep/:id/photo/:photoId/original` or `/cutout` | The image; the URL carries the revision |
| `DELETE /api/prep/:id` | Drops it and its files |

`POST /api/draft` and `POST /api/draft/:id/photos` accept a form field `prep` in place of `photos`. The listed photos are
stored in the item in prep order. For a new item, `buildDraft` is given the originals of every photo, and the record
keeps the listed ones. When the item is saved, inbox photos are marked used and the prep is deleted.

Steps:

- [x] Write the failing tests with a fake `PrepWorker` whose cuts the test finishes by hand, and `buildDraft` made
  replaceable the way `folderOpener` is:
  - all photos done: the item's photos are the cutouts, and `buildDraft` received the originals, in order
  - crop B set while the cut for crop A is running: A's result is ignored, B's is shown
  - a failed cut falls back to the original with its reason, and the item still builds
  - `canCut: false`: the item builds from originals
  - a build that throws leaves the prep in place and the inbox photos unused; a second try succeeds
  - building while a photo is waiting is 409 `"Still cutting out photos. Wait a moment."`
  - leaving out every photo is 400 `"Keep at least one photo in the listing."`
  - adding a prep to an existing item appends its photos, and is refused past 12 or while publishing
  - a crop outside the photo or with bad numbers is 400
  - startup removes `DATA_DIR/prep` and leaves items alone
- [x] Run, see them fail, implement, see them pass. `GuiHandle.close()` also closes the worker.
- [x] Commit.

### Task 6: The pages

**Files:** create `src/prep-client.ts`; modify `src/gui.ts`, `src/gui-client.ts`, `src/gui-client.test.ts`,
`src/gui-server.test.ts`.

**New listing** becomes two steps in the same view, and the old direct form goes:

1. **Pick.** The phone inbox as a grid, newest first, under day headings. Clicking ticks a photo and shows its number:
   tick order is photo order, and the first is the cover. Buttons: **Use these photos (n)**, **Hide**, **Show earlier
   photos**. The drop area stays, for photos from anywhere else. The inbox refreshes every 3 seconds while this step is
   visible and keeps the ticks. If the folder is missing it says which folder it looked for.
2. **Prepare.** A strip of thumbnails with each photo's state. The selected photo shows large on the left with its crop
   box, and its cutout on the right. Controls: crop ratio (**Free**, **1:1 eBay / Depop / Mercari / Grailed**,
   **3:4 Poshmark**), **Use suggestion**, **Whole photo**, turn left and right, **Cutout / Original / Leave out**, and
   the model for the whole set. Below: seller notes, marketplaces, **Build item**, which is off until no photo is
   waiting. **Back** drops the prep and returns to the inbox with the same ticks.

On an item's page, **Add photos** opens the same two steps with the last button reading **Add to item**. The settings
panel stays on the pick step.

- Crop dragging uses pointer events and `dragBox`: handles at corners and edges, drag inside to move, Shift-drag or drag
  outside to draw, Escape to cancel. One PATCH is sent on release. Arrow keys move the focused box by 1 px, or 10 with Shift.
- `buildGuiScript` includes the Task 4 functions by `toString()`, then `prepClientScript()`.
- The page's current look carries over: same cards, buttons, status line and type. Check it at 900 px wide, the desktop
  window's minimum.

Steps:

- [x] Write the failing tests: the whole script still parses (`new Function(script)`), and the embedded `dragBox` and
  `fitRatio` run on their own and match the imported ones; ticking 3 photos and unticking the first renumbers the rest;
  the page has the new controls and no longer posts `photos` straight to `/api/draft`.
- [x] Run, see them fail, implement, see them pass.
- [x] Drive the real app in a browser with a scratch `GUI_DATA_DIR` and a scratch `PHONE_PHOTOS_DIR` holding six copied
  phone photos. Check: a photo copied in appears by itself; every drag mode; a turned photo; both ratios; a changed crop
  replaces the cutout; Back keeps the ticks; adding to an existing item. Then repeat with `LISTING_PREP_DIR` pointed at an
  empty folder.
- [x] Commit.

### Task 7: Prove it, ship it, retire the old window

- [x] One live item from real phone photos, including a tag close-up, through to the item page. Compare its cutouts with
  Listing Prep's exports of the same photos: same framing, same edges.
- [x] Update `README.md`, `docs/designs/listing-studio.md` (phases 3 and 4 built) and the settings it documents
  (`PHONE_PHOTOS_DIR`, `LISTING_PREP_DIR`, `COMFY_HOME`).
- [x] Rebuild the desktop app with `npm run desktop:dist:win` and repeat the pick and prepare steps there. Not installed:
  Sam's shortcut runs this repo with electron, and the installer would replace it with a copy that has no `.env`.
  Paths differ in the packaged app.
  Use the `changelog` skill for the build.
- [ ] **Stop and ask Sam to use it for a real item.** Retire the old window only on his word.
- [ ] Then, in listing-prep: delete `listing_prep.py`, `listing-prep.cmd` and `listing-prep.ico` and their `.gitignore`
  lines, rewrite the README for the worker (setup, protocol, license), commit, push. Delete the **Listing Prep** shortcut.
  Leave `models-path.txt` and the models: the worker uses them.
- [ ] Update the handoff and the `listing-photos-app` memory, then delete this plan file.

## Not in this plan

- The Chrome extension (phase 2), which comes next.
- Re-cropping photos already saved in an item. Remove and add again.
- Keeping a half-finished prep after the app closes.
