// An item's fields: where each value came from, what an edit changes, and the sold-search links.
import assert from "node:assert/strict";
import { applyItemEdits, generalListing, itemFields, soldSearches, withLookups, withSources } from "./item-fields.js";
import type { DraftBundle, FieldName, ItemAttributes } from "./types.js";

const attrs: ItemAttributes = {
  brand: "Coach", brandInferred: false, productName: "Willow Tote", category: "Bags > Totes", itemType: "bags", titleKeywords: [],
  size: null, color: "Black", material: "Leather", condition: "good", flaws: ["Scuffed corner"],
  dimensions: "≈ 15 x 11 x 4 in (estimate)", shippingWeightLb: 2.5, originalRetail: 350,
};
const field = (value: string | null) => ({ value, mapped: value !== null });
const draft = (over: Partial<ItemAttributes> = {}): DraftBundle => ({
  attributes: { ...attrs, ...over },
  price: { suggested: 100, low: 80, high: 120, currency: "USD", basis: "", sampleSize: 0 },
  comps: [], comparison: [], retail: [],
  listings: [
    { platform: "ebay", title: "Coach Willow Tote", description: "eBay text", price: 100, condition: "good", packageWeightLb: 2.5, itemSpecifics: { Brand: ["Coach"], Color: ["Black"], Style: ["Tote"] } },
    { platform: "depop", title: "", description: "Depop text", price: 90, condition: "good", marketFields: { depop: { category: field("Womenswear > Accessories > Bags"), size: field(null), brand: field("Coach"), condition: field("Used - Good"), color: field("Black"), shipping: field("medium") } } },
  ],
});
const get = (d: DraftBundle, name: FieldName) => {
  const { value, source } = itemFields(d).find((f) => f.name === name)!;
  return [value, source];
};

// The model's word for where a value came from is mapped, and checked where the code can check it.
{
  const from = (reported: unknown, notes: string, over: Partial<ItemAttributes> = {}) => withSources({ ...attrs, ...over }, reported, notes);
  const a = from({ brand: "photo", color: "photo", material: "guess", condition: "notes", weight: "guess", retail: "guess", size: "photo" }, "good condition", { size: "M" });
  assert.deepEqual([a.sources!.brand, a.sources!.material, a.sources!.condition, a.sources!.size], ["photo", "guessed", "you", "photo"]);
  assert.notEqual(from({ material: "notes" }, "  ").sources!.material, "you", "no notes were written, so nothing came from them");
  assert.equal(from({ brand: "photo" }, "", { brandInferred: true }).sources!.brand, "guessed", "an inferred brand is a guess whatever the model says");
  assert.equal(from({ size: "guess" }, "", { size: "M" }).size, null, "size is never guessed");
  const bare = from(undefined, "");
  assert.deepEqual([bare.sources!.color, bare.sources!.weight, bare.sources!.measurements], ["photo", "guessed", "guessed"], "no report: conservative defaults");
  assert.equal(bare.sources!.size, undefined, "a blank has no source");
  const shoe = { itemType: "shoes" as const, category: "Pumps", dimensions: "Heel 3 in" };
  assert.equal(from({ measurements: "guess" }, "", shoe).dimensions, null, "guessed shoe measurements are dropped");
  assert.equal(from({ measurements: "notes" }, "heel 3 in", shoe).dimensions, "Heel 3 in", "Sam's own are kept");
}

// A looked-up new price replaces a guess, never something Sam or a price tag said.
{
  const shops = [300, 200, 280].map((price) => ({ retailer: "shop", price, currency: "USD", url: "https://x.example" }));
  const looked = withLookups(withSources(attrs, { retail: "guess" }, ""), shops);
  assert.deepEqual([looked.originalRetail, looked.sources!.retail], [280, "looked up"]);
  assert.equal(withLookups(withSources(attrs, { retail: "notes" }, "paid 350"), shops).originalRetail, 350);
  assert.equal(withLookups(withSources(attrs, { retail: "guess" }, ""), []).sources!.retail, "guessed");
}

// The list has every field, blanks included; a draft saved before sources existed never claims Sam said it.
{
  assert.deepEqual(itemFields(draft()).map((f) => f.name), ["category", "brand", "size", "color", "material", "condition", "flaws", "measurements", "weight", "retail", "price"]);
  assert.deepEqual(get(draft(), "size"), ["", null]);
  assert.deepEqual(get(draft(), "brand"), ["Coach", "photo"]);
  assert.deepEqual(get(draft(), "price"), ["100", "guessed"]);
  const comps = draft();
  comps.price.sampleSize = 5;
  assert.deepEqual(get(comps, "price"), ["100", "looked up"]);
  assert.ok(itemFields(draft()).every((f) => f.source !== "you"));
  const minimal = { attributes: {}, listings: [] } as unknown as DraftBundle;
  assert.ok(itemFields(minimal).every((f) => f.value === "" && f.source === null), "a sparse old draft still opens");
  assert.deepEqual(generalListing(minimal), { title: "", description: "" });
}

// Edits: only what changed becomes Sam's, and the marketplace copies that still held the old value follow.
{
  const before = draft();
  const same = Object.fromEntries(itemFields(before).map((f) => [f.name, f.value]));
  assert.deepEqual(itemFields(applyItemEdits(before, { fields: same })), itemFields(before), "saving unchanged fields changes no source");
  const after = applyItemEdits(before, { fields: { ...same, price: "120", condition: "fair", brand: "Kate Spade", size: "Large", weight: "3" } });
  assert.equal(before.price.suggested, 100, "the stored draft is not touched until the edit is valid");
  assert.deepEqual([get(after, "price"), get(after, "size"), get(after, "color")], [["120", "you"], ["Large", "you"], ["Black", "photo"]]);
  const [ebay, depop] = after.listings;
  assert.equal(ebay.price, 120, "followed the item price");
  assert.equal(depop.price, 90, "a price set by hand on the card stays");
  assert.deepEqual([ebay.condition, depop.condition], ["fair", "fair"]);
  assert.equal(ebay.packageWeightLb, 3);
  assert.deepEqual(ebay.itemSpecifics, { Brand: ["Kate Spade"], Color: ["Black"], Style: ["Tote"] });
  const f = depop.marketFields!.depop!;
  assert.deepEqual([f.brand.value, f.condition.value, f.color.value, f.size.mapped], ["Kate Spade", "Used - Fair", "Black", false]);
  assert.equal(f.category.mapped, true, "category was not edited");

  const cleared = applyItemEdits(before, { fields: { color: "", flaws: "" } });
  assert.deepEqual([get(cleared, "color"), get(cleared, "flaws")], [["", null], ["", null]]);
  assert.ok(!("Color" in cleared.listings[0].itemSpecifics!), "a cleared value leaves eBay's specifics too");
  assert.deepEqual(applyItemEdits(before, { fields: { flaws: "Stain\n\n Loose thread " } }).attributes.flaws, ["Stain", "Loose thread"]);
  assert.equal(get(applyItemEdits(draft({ category: "Pumps", itemType: "shoes" }), { fields: { measurements: "Heel 3 in" } }), "measurements")[0], "Heel 3 in");
}

for (const bad of [{ price: "-1" }, { price: "abc" }, { weight: "0" }, { weight: "151" }, { condition: "" }, { condition: "mint" }, { color: 5 }, { colour: "x" }, { brand: "x".repeat(201) }]) {
  assert.throws(() => applyItemEdits(draft(), { fields: bad }), /./, JSON.stringify(bad));
}
for (const bad of [null, [], { fields: [] }, { general: "x" }, { general: { title: 1 } }]) assert.throws(() => applyItemEdits(draft(), bad), /./, JSON.stringify(bad));

// The general listing: its own text once there is one, otherwise the eBay text an old draft already has.
assert.deepEqual(generalListing(draft()), { title: "Coach Willow Tote", description: "eBay text" });
{
  const edited = applyItemEdits(draft(), { general: { title: "New title", description: "" } });
  assert.deepEqual(generalListing(edited), { title: "New title", description: "" });
  assert.equal(edited.listings[0].title, "Coach Willow Tote", "marketplace text is separate");
  assert.equal(applyItemEdits(draft(), { general: generalListing(draft()) }).general, undefined, "unchanged text is not stored as a copy");
}

// Sold searches: brand and product, no doubled brand, the last part of a category path, nothing without a query.
{
  const query = (over: Partial<ItemAttributes>) => soldSearches({ ...attrs, ...over }).map((s) => new URL(s.url).searchParams);
  const [ebay, posh] = query({});
  assert.deepEqual([ebay.get("_nkw"), ebay.get("LH_Sold"), ebay.get("LH_Complete")], ["Coach Willow Tote", "1", "1"]);
  assert.deepEqual([posh.get("query"), posh.get("availability")], ["Coach Willow Tote", "sold_out"]);
  assert.equal(query({ productName: "Coach Willow Tote" })[0].get("_nkw"), "Coach Willow Tote");
  assert.equal(query({ brand: "H&M", productName: null })[0].get("_nkw"), "H&M Totes");
  assert.deepEqual(query({ brand: null, productName: null, category: "" }), []);
}
console.log("item-fields.test ok");
