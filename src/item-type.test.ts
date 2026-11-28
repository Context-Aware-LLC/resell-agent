// Top-level item types for the Drafts filter. Run: npm test
import assert from "node:assert";
import { itemTypeOf } from "./item-type.js";

assert.equal(itemTypeOf({ itemType: "electronics", category: "heels" }), "electronics", "the model's pick wins");
assert.equal(itemTypeOf({ itemType: "nonsense" as never, category: "heels" }), "shoes", "an unknown pick falls back");
assert.equal(itemTypeOf({ category: "Peep-toe Mary Jane pumps" }), "shoes");
assert.equal(itemTypeOf({ category: "crossbody bag" }), "bags");
assert.equal(itemTypeOf({ category: "gold earrings" }), "jewelry");
assert.equal(itemTypeOf({ category: "spring jacket" }), "clothing", "'spring' is not a ring");
assert.equal(itemTypeOf({ category: "T-shirt" }), "clothing");
assert.equal(itemTypeOf({ category: "table lamp" }), "home");
assert.equal(itemTypeOf({ category: "film camera" }), "electronics");
assert.equal(itemTypeOf({ category: "silk scarf" }), "accessories");
assert.equal(itemTypeOf({ category: "vinyl record" }), "other");
assert.equal(itemTypeOf(undefined), "other");

console.log("item-type.test ok");
