// Run: npm run build && node dist/brain/aspects.test.js
import assert from "node:assert/strict";
import { keepFilled } from "./aspects.js";
import type { AspectSpec } from "../ebay/taxonomy.js";
import type { ItemAttributes } from "../types.js";

const specs: AspectSpec[] = [
  { name: "Size", required: true, values: ["S", "M", "1", "One Size"], selectionOnly: false },
  { name: "Size Type", required: true, values: ["Regular", "Juniors"], selectionOnly: true },
  { name: "Color", required: false, values: [], selectionOnly: false },
];
const reply = { Size: "1", "Size Type": "Regular", Color: "Black", Bogus: "x" };

// No size on the item: the model's size guess is dropped, Size Type stays.
assert.deepEqual(keepFilled(reply, { size: null } as ItemAttributes, specs), { "Size Type": ["Regular"], Color: ["Black"] });
// A known size passes through.
assert.deepEqual(keepFilled(reply, { size: "1" } as ItemAttributes, specs), { Size: ["1"], "Size Type": ["Regular"], Color: ["Black"] });

console.log("aspects.test ok");
