import assert from "node:assert/strict";
import { extractAttributes } from "./extract.js";

const modelResult = { category: "Pumps", itemType: "shoes", dimensions: "11 x 4 x 5 in (estimate)", size: "37.5", shippingWeightLb: 2.5 };
const shoe = await extractAttributes([], "", undefined, async (system) => {
  assert.match(system, /return null for all footwear/);
  return JSON.stringify(modelResult);
});
assert.equal(shoe.dimensions, null, "ignore a shoe estimate even if the model returns one");
assert.equal(shoe.size, "37.5");
assert.equal(shoe.shippingWeightLb, 2.5);

const bag = { ...modelResult, category: "Tote", itemType: "bags" };
assert.equal((await extractAttributes([], "", undefined, async () => JSON.stringify(bag))).dimensions, bag.dimensions);
