# Automatic photo turning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Turn prepared photos upright and keep a training set.
**Architecture:** `createPrepStore` takes an optional guesser and keeper; `gui.ts` wires the real ones.
**Tech Stack:** onnxruntime-node 1.30.0, sharp, node:test.
**Spec:** docs/superpowers/specs/2026-12-30-photo-orientation-design.md

## Global Constraints

- Model `tinylens/image-orientation-small`, revision `dfe36fa8bc66cd6242cde1fc85baba2053c60763`, `onnx/model_quantized.onnx`, SHA-256 `df53b42101d5b9eaf9acbfb88b82aed9ea491118c2f81b981571f971ceb0ee3c`.
- Turn only at confidence >= 0.8. Loading never fails because of the model.
- Tests never touch the network.

## Review Focus

Offline or failed download; a 180° turn on a non-square photo; a person turning a photo back; two photos loading during the first download; the packaged app missing the runtime's DLLs.

### Task 1: `src/orientation.ts`

**Produces:** `interface Guess { turns: 0|1|2|3; confidence: number }` (turns = clockwise quarter turns that make it upright), `type Orienter = (path: string) => Promise<Guess | null>`, `createOrienter(dir: string, options?: { fetch?, run? }): Orienter`, `toGuess(probs: ArrayLike<number>): Guess`.

- [ ] Tests: class index 1 (rotated cw 90) gives turns 3; a download with the wrong hash leaves no file and gives null; a failed download gives null and is retried next call.
- [ ] Implement: letterbox to 224 on gray 128, [0,1] CHW, input `pixel_values`, output `probs`.
- [ ] `npm test`, commit.

### Task 2: turning and dataset in prep

**Files:** `src/prep.ts`, `src/orientation-set.ts`, `src/gui.ts`, `src/prep.test.ts`, other GUI tests (stub `orienters.create`).

**Produces:** `createPrepStore(root, worker, { orient?, keep? })`; `keep(photos: KeptPhoto[])`, `KeptPhoto { base: string; turns: number; guess: Guess | null; byHand: boolean }`; `createOrientationKeeper(dir)`; `orienters.create()` in gui.ts.

- [ ] Tests over HTTP: a confident guess turns the photo and swaps its size; 180° keeps the size; 0.79 does nothing; a throwing guesser still loads; after build, `orientation-set/` holds the unturned original and its record; a hand turn is recorded.
- [ ] Implement, `npm test`, commit.

### Task 3: packaging and docs

- [ ] Add `onnxruntime-node` to dependencies; ship and unpack it in `package.json` `build`, this platform's binaries only.
- [ ] README and CHANGELOG lines.
- [ ] Verify: run the real model through `createOrienter` on the four reported photos; `npm run desktop:dist:win` and check the packaged runtime loads. Commit.
