import assert from "node:assert/strict";
import { findNewPrice, holdUnderNew, readNewPrice } from "./new-price.js";
import type { ItemAttributes } from "./types.js";

const price = { suggested: 76.49, low: 55, high: 100, currency: "USD", basis: "Sold comps.", sampleSize: 8 };
const held = holdUnderNew(price, { price: 32, url: "https://www.ostroy.com/shirt" });
assert.deepEqual([held.suggested, held.low, held.high], [25.6, 25.6, 25.6]);
assert.match(held.basis, /\$32 new at ostroy\.com/);
assert.equal(holdUnderNew({ ...price, suggested: 12 }, { price: 32, url: "https://ostroy.com/s" }).suggested, 12, "already far enough under");
assert.equal(holdUnderNew(price, null), price);

assert.equal(readNewPrice('{"price":32,"url":"https://www.ebay.com/itm/1"}'), null, "second-hand is not new");
assert.equal(readNewPrice('{"price":null}'), null);
assert.deepEqual(readNewPrice('Found it. {"price":32,"url":"https://ostroy.com/s"}'), { price: 32, url: "https://ostroy.com/s" });

const attrs = { brand: "Ostroy" } as ItemAttributes;
assert.equal(await findNewPrice(attrs, async () => { throw new Error("offline"); }), null);
assert.equal(await findNewPrice({ brand: null } as ItemAttributes, async () => assert.fail("no brand, no search")), null);
console.log("new-price.test ok");
