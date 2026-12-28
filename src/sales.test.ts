// The sales record, matching sale emails to items, and reading eBay orders. No network, no browser.
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { orderLines } from "./ebay/orders.js";
import { findItem, type Findable } from "./find-item.js";
import { openSales, type SaleInput } from "./sales.js";

const dir = mkdtempSync(join(tmpdir(), "resell-sales-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const newPath = () => join(dir, `sales-${++files}.json`);
const sale = (over: Partial<SaleInput> = {}): SaleInput =>
  ({ draftId: "a", title: "Coach tote", marketplace: "poshmark", orderNumber: "P-1", price: 60, soldOn: "2026-12-20", origin: "email", ...over });

test("the same order is counted once, however it is written or how often", async () => {
  const path = newPath();
  const store = await openSales(path);
  const calls = await Promise.all([store.record(sale()), store.record(sale({ orderNumber: " #p-1 " })), store.record(sale())]);
  assert.deepEqual(calls.map((c) => c.recorded), [true, false, false]);
  assert.equal((await (await openSales(path)).record(sale())).recorded, false, "also after a restart");
  assert.equal(store.list().length, 1);
  await assert.rejects(store.record(sale({ draftId: "b", title: "Other" })), /already recorded for "Coach tote"/);
  assert.equal((await store.record(sale({ draftId: "b", title: "Other", bundle: true }))).recorded, true, "a bundle holds more than one");
  await assert.rejects(store.record(sale({ orderNumber: "P-2" })), /already recorded as sold on Poshmark/);
  assert.equal((await store.record(sale({ orderNumber: "P-2", several: true }))).recorded, true, "listed in several copies");
});

test("an unlisted item found again in the same order is not counted twice", async () => {
  const store = await openSales(newPath());
  await store.record(sale({ draftId: null, title: "Coach Tote Bag" }));
  assert.equal((await store.record(sale({ draftId: null, title: "coach tote" }))).recorded, false);
  await assert.rejects(store.record(sale({ draftId: "a" })), /already recorded/);
});

test("an undone sale stays undone for an agent, and Sam can record it again", async () => {
  const store = await openSales(newPath());
  const { sale: first } = await store.record(sale());
  await store.undo(first.id);
  assert.equal(store.forItem("a"), null);
  assert.equal(store.summary().count, 0);
  await assert.rejects(store.record(sale()), /recorded before and undone/);
  assert.equal((await store.record(sale({ draftId: "b", title: "The right one" }))).recorded, true, "undoing a wrong match lets the right one in");
  await assert.rejects(store.amend(first.id, { cost: 5 }), /undone/);
  assert.equal(store.list({ undone: true }).length, 2);
  const other = await openSales(newPath());
  const { sale: again } = await other.record(sale());
  await other.undo(again.id);
  assert.equal((await other.record(sale({ origin: "you" }))).recorded, true);
});

test("bad numbers, dates and marketplaces are refused, and nothing is written", async () => {
  const store = await openSales(newPath());
  for (const [over, message] of [
    [{ price: 0 }, /sale price/], [{ price: -4 }, /sale price/], [{ price: "abc" }, /sale price/], [{ marketplace: "toString" }, /marketplace/],
    [{ marketplace: "vendoo" }, /marketplace/], [{ soldOn: "2026-02-30" }, /date/], [{ soldOn: "yesterday" }, /date/], [{ orderNumber: undefined }, /order number/],
    [{ fees: "x" }, /Fees/], [{ title: " " }, /Name/],
  ] as const) await assert.rejects(store.record(sale(over as Partial<SaleInput>)), message, JSON.stringify(over));
  assert.equal(store.list().length, 0);
  assert.equal((await store.record(sale({ origin: "you", orderNumber: "" }))).sale.orderNumber, null, "a sale in person has none");
});

test("totals subtract what is known and say what is not", async () => {
  const store = await openSales(newPath());
  const { sale: one } = await store.record(sale({ price: 60.1, fees: 12.02, shipping: 0 }));
  await store.record(sale({ draftId: "b", orderNumber: "E-1", marketplace: "ebay", price: 20.2, soldOn: "2026-11-30" }));
  await store.amend(one.id, { cost: "10" });
  const all = store.summary();
  assert.deepEqual([all.count, all.sales, all.fees, all.cost, all.net], [2, 80.3, 12.02, 10, 58.28]);
  assert.deepEqual(all.missing, { fees: 1, shipping: 1, cost: 1 });
  assert.equal(all.byMarketplace.ebay!.sales, 20.2);
  assert.equal(store.summary({ from: "2026-12-01", to: "2026-12-31" }).count, 1);
  assert.equal((await store.amend(one.id, { cost: "" })).cost, null, "a cleared box means not known");
});

test("an unreadable record is never written over", async () => {
  const path = newPath();
  writeFileSync(path, "{ half");
  const store = await openSales(path);
  assert.throws(() => store.list(), /can't be read/);
  await assert.rejects(store.record(sale()), /can't be read/);
  assert.equal(readFileSync(path, "utf8"), "{ half");
});

test("only an unmistakable match is certain", () => {
  const item = (itemId: string, title: string, over: Partial<Findable> = {}): Findable => ({ itemId, titles: [title], words: [], price: null, listings: [], ...over });
  const items = [
    item("m", "Patagonia Better Sweater Fleece Jacket Blue Size M", { price: 45, listings: ["123456789012"] }),
    item("l", "Patagonia Better Sweater Fleece Jacket Blue Size L", { listings: ["https://poshmark.com/listing/Patagonia-abc"] }),
    item("s1", "Lululemon Align Leggings"), item("s2", "Lululemon Align Leggings"),
  ];
  assert.equal(findItem("patagonia better sweater fleece jacket, blue size M", items).certain, "m", "case and punctuation do not matter");
  const near = findItem("Patagonia Better Sweater Fleece Jacket Blue", items);
  assert.equal(near.certain, null, "two sizes fit");
  assert.deepEqual(near.matches.map((m) => m.itemId).sort(), ["l", "m"]);
  assert.equal(findItem("Patagonia Better Sweater Fleece Jacket Blue Size XL", items).certain, null);
  assert.equal(findItem("Lululemon Align Leggings", items).certain, null, "one title on two items");
  assert.equal(findItem("https://www.ebay.com/itm/123456789012?mkcid=1", items).certain, "m");
  assert.equal(findItem("https://www.ebay.com/itm/Some-Title/123456789012", items).certain, "m");
  assert.equal(findItem("123456789012", items).certain, "m");
  assert.equal(findItem("https://poshmark.com/listing/Patagonia-abc?utm=x", items).certain, "l");
  assert.deepEqual(findItem("https://poshmark.com/listing/unknown", items), { certain: null, matches: [] });
  assert.equal(findItem("patagonia fleece", items, 45).matches[0].itemId, "m", "the price breaks a tie");
  assert.deepEqual(findItem("Nike running shoes", items).matches, []);
});

test("an eBay order keeps the sale and drops the buyer", () => {
  const line = { title: "Tote", legacyItemId: "123456789012", sku: "s", quantity: 1, lineItemCost: { value: "50.0" } };
  const order = {
    orderId: "12-1-1", creationDate: "2026-12-20T18:00:00.000Z", orderPaymentStatus: "PAID", cancelStatus: { cancelState: "NONE_REQUESTED" },
    buyer: { username: "secretbuyer" }, totalMarketplaceFee: { value: "6.63" }, lineItems: [line],
  };
  const [one] = orderLines(order);
  assert.deepEqual([one.price, one.fees, one.listingId, one.bundle, one.notASale], [50, 6.63, "123456789012", false, null]);
  assert.doesNotMatch(JSON.stringify(one), /secretbuyer/);
  const two = orderLines({ ...order, lineItems: [line, line] });
  assert.deepEqual(two.map((l) => [l.fees, l.bundle]), [[null, true], [null, true]]);
  assert.equal(orderLines({ ...order, cancelStatus: { cancelState: "CANCELED" } })[0].notASale, "cancelled");
  assert.equal(orderLines({ ...order, orderPaymentStatus: "FULLY_REFUNDED" })[0].notASale, "refunded");
});
