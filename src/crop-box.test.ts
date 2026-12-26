// Crop geometry: pure functions, also run in the page. Run: npm test
import assert from "node:assert";
import { test } from "node:test";
import { clampTo, dragBox, fitRatio, turnBox, type DragMode } from "./crop-box.js";
import type { Box } from "./prep-worker.js";

const size: [number, number] = [1000, 800];
const start: Box = [100, 100, 300, 300];

test("free drags", () => {
  assert.equal(clampTo(12, 0, 10), 10);
  assert.equal(dragBox("draw", [10, 10], [12, 300], null, size, null), null, "a sliver is not a crop");
  assert.deepEqual(dragBox("draw", [300, 300], [100, 100], null, size, null), [100, 100, 300, 300]);
  assert.deepEqual(dragBox("draw", [900, 700], [5000, 5000], null, size, null), [900, 700, 1000, 800]);
  assert.deepEqual(dragBox("move", [0, 0], [-500, 0], start, size, null), [0, 100, 200, 300]);
  assert.deepEqual(dragBox("move", [0, 0], [5000, 5000], start, size, null), [800, 600, 1000, 800]);
  assert.deepEqual(dragBox("e", [300, 200], [5000, 200], start, size, null), [100, 100, 1000, 300]);
  assert.deepEqual(dragBox("nw", [100, 100], [120, 90], start, size, null), [120, 90, 300, 300]);
  assert.deepEqual(dragBox("w", [100, 200], [900, 200], start, size, null), [295, 100, 300, 300], "an edge stops short of its opposite");
});

test("locked drags keep the opposite corner or edge", () => {
  assert.deepEqual(dragBox("se", [300, 300], [400, 400], start, size, [1, 1]), [100, 100, 400, 400]);
  assert.deepEqual(dragBox("nw", [100, 100], [-5000, -5000], start, size, [1, 1]), [0, 0, 300, 300], "it stops growing at the photo's edge");
  assert.deepEqual(dragBox("e", [300, 200], [400, 200], start, size, [1, 1]), [100, 50, 400, 350], "both sides grow on the other axis");
  assert.deepEqual(dragBox("e", [900, 100], [1000, 100], [700, 0, 900, 200], size, [1, 1]), [700, 0, 1000, 300], "a box at the photo's edge still grows, away from that edge");
  assert.deepEqual(dragBox("s", [900, 200], [900, 500], [800, 0, 1000, 200], size, [1, 1]), [500, 0, 1000, 500], "from the upper right corner too");
  assert.deepEqual(dragBox("draw", [500, 400], [200, 300], null, size, [3, 4])?.slice(2), [500, 400], "drawing up and left ends at the start point");
});

test("fitting a ratio grows around the center", () => {
  assert.deepEqual(fitRatio([100, 100, 300, 200], size, [1, 1]), [100, 50, 300, 250]);
  assert.deepEqual(fitRatio([0, 0, 200, 100], size, [1, 1]), [0, 0, 200, 200], "pushed back inside the photo");
  assert.deepEqual(fitRatio([0, 0, 1000, 800], size, [1, 1]), [100, 0, 900, 800], "as large as fits");
  assert.equal(fitRatio([0, 0, 2, 3], [2, 3], [3, 4]), null);
});

test("every drag stays in the photo, in whole pixels, at the exact ratio", () => {
  const modes: DragMode[] = ["draw", "move", "n", "s", "e", "w", "ne", "nw", "se", "sw"];
  const steps = [-900.5, -3, 0, 1, 99.7, 251, 400, 799, 800, 1000, 2300];
  for (const ratio of [[1, 1], [3, 4]] as [number, number][]) {
    const original = fitRatio([240, 160, 560, 500], size, ratio)!;
    for (const mode of modes) for (const from of [[0, 0], [400, 330], [1000, 800]] as [number, number][]) for (const x of steps) for (const y of steps) {
      const box = dragBox(mode, from, [x, y], mode === "draw" ? null : original, size, ratio);
      if (!box) continue;
      const [l, t, r, b] = box;
      const label = `${mode} ${ratio} ${from} -> ${x},${y}: ${box}`;
      assert.ok(box.every(Number.isInteger), label);
      assert.ok(l >= 0 && t >= 0 && r <= 1000 && b <= 800 && l < r && t < b, label);
      assert.equal((r - l) * ratio[1], (b - t) * ratio[0], label);
      if (mode === "move") assert.equal(r - l, original[2] - original[0], label);
    }
  }
});

test("turns are clockwise and four of them come back", () => {
  assert.deepEqual(turnBox([100, 200, 300, 500], size, 1), [300, 100, 600, 300]);
  let box: Box = [100, 200, 300, 500];
  let photo = size;
  for (let i = 0; i < 4; i++) {
    box = turnBox(box, photo, 1);
    photo = [photo[1], photo[0]];
  }
  assert.deepEqual(box, [100, 200, 300, 500]);
  assert.deepEqual(turnBox(turnBox(box, size, 1), [800, 1000], -1), box);
  assert.deepEqual(turnBox(box, size, 2), [700, 300, 900, 600]);
});
