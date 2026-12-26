// Crop box geometry in whole photo pixels. The page runs these same functions (copied in by toString), so each may use
// only its arguments and the other exports here.
import type { Box } from "./prep-worker.js";

export type DragMode = "draw" | "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export function clampTo(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}

/** Grows the box around its center to the ratio, as far as the photo allows. null when the photo is smaller than one ratio unit. */
export function fitRatio(box: Box, size: [number, number], ratio: [number, number]): Box | null {
  const [left, top, right, bottom] = box;
  const wanted = Math.max(Math.ceil((right - left) / ratio[0]), Math.ceil((bottom - top) / ratio[1]));
  const units = Math.min(wanted, Math.floor(size[0] / ratio[0]), Math.floor(size[1] / ratio[1]));
  if (units < 1) return null;
  const width = units * ratio[0];
  const height = units * ratio[1];
  const x = clampTo(Math.floor((left + right - width) / 2), 0, size[0] - width);
  const y = clampTo(Math.floor((top + bottom - height) / 2), 0, size[1] - height);
  return [x, y, x + width, y + height];
}

/** The box for a drag from `start` to `point`. null when nothing usable was drawn. */
export function dragBox(
  mode: DragMode,
  start: [number, number],
  point: [number, number],
  original: Box | null,
  size: [number, number],
  ratio: [number, number] | null
): Box | null {
  const smallest = 5;
  const drawing = mode === "draw";
  let box: Box;
  if (drawing) {
    const x = clampTo(Math.round(start[0]), 0, size[0]);
    const y = clampTo(Math.round(start[1]), 0, size[1]);
    box = [x, y, x, y];
  } else {
    if (!original) return null;
    box = original;
  }
  const [left, top, right, bottom] = box;
  const dx = Math.round(point[0]) - Math.round(start[0]);
  const dy = Math.round(point[1]) - Math.round(start[1]);

  if (mode === "move") {
    const x = clampTo(dx, -left, size[0] - right);
    const y = clampTo(dy, -top, size[1] - bottom);
    return [left + x, top + y, right + x, bottom + y];
  }

  // Which side follows the pointer on each axis: 1 right or bottom, -1 left or top, 0 neither.
  const across = drawing ? (dx < 0 || (dx === 0 && left > size[0] / 2) ? -1 : 1) : mode.includes("e") ? 1 : mode.includes("w") ? -1 : 0;
  const down = drawing ? (dy < 0 || (dy === 0 && top > size[1] / 2) ? -1 : 1) : mode.includes("s") ? 1 : mode.includes("n") ? -1 : 0;

  if (!ratio) {
    const gapX = drawing ? 0 : Math.min(smallest, right - left);
    const gapY = drawing ? 0 : Math.min(smallest, bottom - top);
    const free: Box = [
      across < 0 ? clampTo(left + dx, 0, right - gapX) : left,
      down < 0 ? clampTo(top + dy, 0, bottom - gapY) : top,
      across > 0 ? clampTo(right + dx, left + gapX, size[0]) : right,
      down > 0 ? clampTo(bottom + dy, top + gapY, size[1]) : bottom,
    ];
    return drawing && (free[2] - free[0] < smallest || free[3] - free[1] < smallest) ? null : free;
  }

  // Locked: the side or corner opposite the pointer stays put, and an axis that is not dragged grows both ways, sliding along when it meets the photo's edge.
  const roomX = across > 0 ? size[0] - left : across < 0 ? right : size[0];
  const roomY = down > 0 ? size[1] - top : down < 0 ? bottom : size[1];
  const most = Math.min(Math.floor(roomX / ratio[0]), Math.floor(roomY / ratio[1]));
  const least = Math.ceil(smallest / Math.min(ratio[0], ratio[1]));
  const wantX = across ? (right - left + across * dx) / ratio[0] : 0;
  const wantY = down ? (bottom - top + down * dy) / ratio[1] : 0;
  const wanted = Math.round(Math.max(wantX, wantY));
  if (most < least || (drawing && wanted < least)) return null;
  const units = clampTo(wanted, least, most);
  const width = units * ratio[0];
  const height = units * ratio[1];
  const x = across > 0 ? left : across < 0 ? right - width : clampTo(Math.floor((left + right - width) / 2), 0, size[0] - width);
  const y = down > 0 ? top : down < 0 ? bottom - height : clampTo(Math.floor((top + bottom - height) / 2), 0, size[1] - height);
  return [x, y, x + width, y + height];
}

/** Where the box is once the photo of this size has been turned clockwise. */
export function turnBox(box: Box, size: [number, number], quarterTurns: number): Box {
  let [left, top, right, bottom] = box;
  let [width, height] = size;
  for (let turn = ((quarterTurns % 4) + 4) % 4; turn > 0; turn--) {
    [left, top, right, bottom] = [height - bottom, left, height - top, right];
    [width, height] = [height, width];
  }
  return [left, top, right, bottom];
}
