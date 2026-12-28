// Updating a live listing against a stubbed eBay. Run: npm test
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ListingDraft } from "../types.js";

process.env.EBAY_ENV = "production";
process.env.EBAY_CLIENT_ID = "client";
process.env.EBAY_CLIENT_SECRET = "secret";
process.env.EBAY_USER_REFRESH_TOKEN = "refresh";
const dir = mkdtempSync(join(tmpdir(), "resell-agent-revise-"));
process.env.GUI_DATA_DIR = dir;
process.env.GUI_ALLOW_REMOTE = "";
process.env.GUI_HOST = "";

const { previewRevision, reviseListing, reviseBlocked } = await import("./revise.js");
const { startGui, folderOpener } = await import("../gui.js");

// The shapes eBay returned for a live listing, 2026-12-18.
const liveOffer = () => ({
  offerId: "o1", sku: "sku-1", marketplaceId: "EBAY_US", format: "FIXED_PRICE", listingDescription: "Old text.",
  availableQuantity: 1, pricingSummary: { price: { value: "85.0", currency: "USD" } },
  listingPolicies: { paymentPolicyId: "p", returnPolicyId: "r", fulfillmentPolicyId: "f-changed-on-ebay" },
  categoryId: "45333", merchantLocationKey: "home", tax: { applyTax: false },
  listing: { listingId: "101", listingStatus: "ACTIVE", soldQuantity: 0 }, status: "PUBLISHED", listingDuration: "GTC",
});
const liveItem = () => ({
  sku: "sku-1", locale: "en_US", condition: "PRE_OWNED_FAIR",
  product: { title: "Old title", description: "Old text.", aspects: { Brand: ["Tod's"], "EU Shoe Size": ["36"] }, imageUrls: ["https://i.ebayimg.com/a.jpg"] },
  packageWeightAndSize: { packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 2.5, unit: "POUND" }, shippingIrregular: false },
  availability: { shipToLocationAvailability: { quantity: 1 } },
});
const same: ListingDraft = {
  platform: "ebay", title: "Old title", description: "Old text.", price: 85, condition: "fair", categoryId: "45333",
  packageWeightLb: 2.5, itemSpecifics: { Brand: ["Tod's"], "EU Shoe Size": ["EU 36"] },
};

const realFetch = globalThis.fetch;
let offer: any;
let item: any;
let puts: { path: string; body: any }[] = [];
let failOffer = false;
let uploads = 0;
// The listing as buyers see it: eBay's stored records unless a test edits it "on eBay".
let onEbay: Record<string, any> = {};
let getItemFails = false;
const xml = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
function getItem(): Response {
  if (getItemFails) return new Response("<GetItemResponse><Ack>Failure</Ack></GetItemResponse>");
  const pack = item.packageWeightAndSize.weight;
  const oz = onEbay.oz ?? pack.value * (pack.unit === "POUND" ? 16 : 1);
  const now: Record<string, any> = { title: item.product.title, description: offer.listingDescription, price: offer.pricingSummary.price.value, aspects: item.product.aspects, photos: item.product.imageUrls, policy: offer.listingPolicies.fulfillmentPolicyId, ...onEbay };
  const specifics = Object.entries(now.aspects as Record<string, string[]>)
    .map(([k, v]) => `<NameValueList><Name>${xml(k)}</Name>${v.map((x) => `<Value>${xml(x)}</Value>`).join("")}</NameValueList>`).join("");
  return new Response(`<?xml version="1.0"?><GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Item><ItemID>${offer.listing.listingId}</ItemID>
    <Title>${xml(now.title)}</Title><Description>${xml(now.description)}</Description><StartPrice currencyID="USD">${now.price}</StartPrice>
    <SellingStatus><CurrentPrice currencyID="USD">${now.salePrice ?? now.price}</CurrentPrice>${now.salePrice ? `<PromotionalSaleDetails><OriginalPrice currencyID="USD">${now.price}</OriginalPrice></PromotionalSaleDetails>` : ""}</SellingStatus>
    <PrimaryCategory><CategoryID>${offer.categoryId}</CategoryID></PrimaryCategory><ItemSpecifics>${specifics}</ItemSpecifics>
    <PictureDetails>${now.photos.map((u: string) => `<PictureURL>${xml(u)}</PictureURL>`).join("")}</PictureDetails>
    <ShippingPackageDetails><WeightMajor unit="lbs">${Math.floor(oz / 16)}</WeightMajor><WeightMinor unit="oz">${oz % 16}</WeightMinor></ShippingPackageDetails>
    <SellerProfiles><SellerShippingProfile><ShippingProfileID>${now.policy}</ShippingProfileID></SellerShippingProfile></SellerProfiles></Item></GetItemResponse>`);
}
function reset(): void {
  onEbay = {};
  getItemFails = false;
  offer = liveOffer();
  item = liveItem();
  puts = [];
  failOffer = false;
  uploads = 0;
}
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  if (url.endsWith("/ws/api.dll")) return getItem();
  if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "t", expires_in: 7200 });
  if (url.includes("/get_default_category_tree_id")) return Response.json({ categoryTreeId: "0" });
  if (url.includes("/get_item_aspects_for_category")) {
    return Response.json({ aspects: [
      { localizedAspectName: "EU Shoe Size", aspectConstraint: { aspectMode: "FREE_TEXT" }, aspectValues: [{ localizedValue: "36" }] },
      ...(url.endsWith("category_id=777") ? [{ localizedAspectName: "Heel Height", aspectConstraint: { aspectRequired: true } }] : []),
    ] });
  }
  if (url.endsWith("/create_image_from_file")) {
    uploads++;
    return Response.json({ imageUrl: `https://i.ebayimg.com/new-${uploads}.jpg` }, { status: 201 });
  }
  const path = url.replace(/^https:\/\/[^/]+\/sell\/inventory\/v1/, "");
  if ((init.method ?? "GET") === "GET") return Response.json(path.startsWith("/offer/") ? offer : item);
  if (failOffer && path.startsWith("/offer/")) return new Response("no", { status: 400 });
  puts.push({ path, body: JSON.parse(String(init.body)) });
  return new Response(null, { status: 204 });
}) as typeof fetch;

// A draft that matches eBay ("85.0" is 85; "EU 36" is sent as "36") has no changes and sends nothing.
reset();
assert.deepEqual(await previewRevision(same, "o1"), []);
assert.deepEqual(await reviseListing(same, "o1", ["title", "price", "itemSpecifics"]), { listingId: "101", updated: [] });
assert.deepEqual(puts, []);

// Price alone touches only the offer, and keeps what was set on eBay. Read-only fields are not sent back.
reset();
assert.deepEqual(await previewRevision({ ...same, price: 70 }, "o1"), [{ field: "price", label: "Price", live: "$85.00", draft: "$70.00" }]);
assert.deepEqual(puts, [], "a preview changes nothing");
assert.deepEqual((await reviseListing({ ...same, price: 70 }, "o1", ["price"])).updated, ["price"]);
assert.deepEqual(puts.map((p) => p.path), ["/offer/o1"]);
{
  const { offerId: _a, sku: _b, marketplaceId: _c, format: _d, status: _e, listing: _f, ...kept } = liveOffer();
  assert.deepEqual(puts[0].body, { ...kept, pricingSummary: { price: { value: "70.00", currency: "USD" } } });
}

// Only ticked fields go: the edited price is left out. The description goes to both records; photos stay.
reset();
const edited: ListingDraft = { ...same, title: "New title", description: "New text.", price: 70, packageWeightLb: 3, itemSpecifics: { Brand: ["Tod's"], "EU Shoe Size": ["36"], Color: ["Pink"] } };
assert.deepEqual((await previewRevision(edited, "o1")).map((c) => c.field), ["title", "description", "price", "packageWeightLb", "itemSpecifics"]);
assert.deepEqual((await previewRevision(edited, "o1")).at(-1), { field: "itemSpecifics", label: "Item specifics", live: "Color: (none)", draft: "Color: Pink" });
await reviseListing(edited, "o1", ["title", "description", "packageWeightLb", "itemSpecifics"]);
assert.deepEqual(puts.map((p) => p.path), ["/inventory_item/sku-1", "/offer/o1"]);
{
  const { sku: _a, locale: _b, ...kept } = liveItem();
  assert.deepEqual(puts[0].body, {
    ...kept,
    packageWeightAndSize: { packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 3, unit: "POUND" }, shippingIrregular: false },
    product: { ...kept.product, title: "New title", description: "New text.", aspects: { Brand: ["Tod's"], "EU Shoe Size": ["36"], Color: ["Pink"] } },
  });
  assert.equal(puts[1].body.listingDescription, "New text.");
  assert.equal(puts[1].body.pricingSummary.price.value, "85.0", "the unticked price is untouched");
}

// Fields the draft lacks are not changes; a weight in ounces compares in pounds.
reset();
item.packageWeightAndSize.weight = { value: 40, unit: "OUNCE" };
assert.deepEqual(await previewRevision(same, "o1"), []);
assert.deepEqual(await previewRevision({ ...same, categoryId: undefined, packageWeightLb: undefined, itemSpecifics: undefined }, "o1"), []);

// Edits made on eBay's site win over eBay's stored record, and both records go so neither puts old values back.
reset();
onEbay = { price: "19.0", title: "Hers & his", description: "Edited <b>there</b>.", aspects: { Brand: ["Tod's"], Season: ["Fall", "Winter"] }, oz: 48, policy: "f-new", photos: ["https://i.ebayimg.com/a.jpg", "https://i.ebayimg.com/b.jpg"] };
const matching: ListingDraft = { ...same, price: 19, title: "Hers & his", description: "Edited <b>there</b>.", packageWeightLb: 3, itemSpecifics: { Brand: ["Tod's"], Season: ["Fall", "Winter"] } };
assert.deepEqual(await previewRevision(matching, "o1"), [], "compares with the live listing");
await reviseListing(matching, "o1", ["price"]);
assert.deepEqual(puts, [], "nothing to change sends nothing");
await reviseListing({ ...matching, itemSpecifics: { Brand: ["Tod's"] } }, "o1", ["itemSpecifics"]);
assert.deepEqual(puts.map((p) => p.path), ["/inventory_item/sku-1", "/offer/o1"]);
assert.deepEqual(puts[0].body.product, { ...liveItem().product, title: "Hers & his", aspects: { Brand: ["Tod's"] }, imageUrls: onEbay.photos });
assert.equal(puts[0].body.packageWeightAndSize.weight.value, 3);
assert.deepEqual([puts[1].body.pricingSummary.price.value, puts[1].body.listingDescription, puts[1].body.listingPolicies.fulfillmentPolicyId], ["19.00", "Edited <b>there</b>.", "f-new"]);

// A temporary sale price is not the listing's price.
reset();
onEbay = { salePrice: "60.0" };
assert.deepEqual(await previewRevision(same, "o1"), []);

// Unable to read the live listing: refuse, rather than risk old values.
reset();
getItemFails = true;
await assert.rejects(reviseListing({ ...same, price: 70 }, "o1", ["price"]), /nothing was changed/);
assert.deepEqual(puts, []);

// Stops before anything is sent: long title, a new category's missing specific, an ended listing.
reset();
await assert.rejects(reviseListing({ ...same, title: "x".repeat(81) }, "o1", ["title"]), /80 characters/);
await assert.rejects(reviseListing({ ...same, categoryId: "777" }, "o1", ["categoryId"]), /Heel Height/);
offer.listing.listingStatus = "ENDED";
await assert.rejects(reviseListing({ ...same, price: 70 }, "o1", ["price"]), /no longer active/);
assert.deepEqual(puts, []);

// The item went through and the offer didn't: the error says the update is partial.
reset();
failOffer = true;
await assert.rejects(reviseListing(edited, "o1", ["title", "price"]), /only part/);
assert.equal(puts.length, 1);

// Photos count as changed only against the set eBay was sent. A refused update uploads nothing.
reset();
const [a, b] = ["a.jpg", "b.jpg"].map((name) => join(dir, name));
for (const path of [a, b]) writeFileSync(path, Buffer.from([0xff, 0xd8]));
assert.deepEqual(await previewRevision(same, "o1", { current: [a, b] }), [], "never edited");
assert.deepEqual(await previewRevision(same, "o1", { current: [a, b], sent: [a, b] }), []);
const reordered = { current: [b, a], sent: [a, b] };
assert.deepEqual((await previewRevision(same, "o1", reordered)).map((c) => [c.field, c.live]), [["photos", "1 photo"]]);
await reviseListing({ ...same, price: 70 }, "o1", ["price"], reordered);
await assert.rejects(reviseListing({ ...same, title: "x".repeat(81) }, "o1", ["title", "photos"], reordered), /80 characters/);
assert.equal(uploads, 0);
reset();
assert.deepEqual((await reviseListing(same, "o1", ["photos"], reordered)).updated, ["photos"]);
assert.deepEqual(puts.map((p) => p.path), ["/inventory_item/sku-1"]);
assert.deepEqual(puts[0].body.product, { ...liveItem().product, imageUrls: ["https://i.ebayimg.com/new-1.jpg", "https://i.ebayimg.com/new-2.jpg"] });

// A sandbox listing is never updated in production.
assert.equal(reviseBlocked({ status: "published", offerId: "o1", env: "production" }), null);
assert.match(reviseBlocked({ status: "published", offerId: "o1", env: "sandbox" })!, /sandbox/);
assert.ok(reviseBlocked({ status: "error" }));
assert.ok(reviseBlocked(undefined));

// The GUI endpoint: preview, then send, with the result saved on the draft.
reset();
const live = "c0000000-0000-4000-8000-000000000001";
const unposted = "c0000000-0000-4000-8000-000000000002";
for (const id of [live, unposted]) {
  mkdirSync(join(dir, id));
  const at = new Date().toISOString();
  const publishResults = id === live ? [{ platform: "ebay", status: "published", message: "m", offerId: "o1", listingId: "101", env: "production" }] : [];
  const photos = ["one.jpg", "two.jpg"].map((name) => ({ name, path: join(dir, id, name), mimeType: "image/jpeg" }));
  for (const photo of photos) writeFileSync(photo.path, Buffer.from([0xff, 0xd8]));
  writeFileSync(join(dir, id, "draft.json"), JSON.stringify({ draftId: id, draft: { attributes: {}, listings: [{ ...same, price: 70 }] }, photos, createdAt: at, updatedAt: at, publishResults }));
}
const handle = await startGui(0);
try {
  const cookie = ((await fetch(handle.url)).headers.get("set-cookie") ?? "").split(";")[0];
  const post = (id: string, body: unknown) => fetch(`${handle.url}/api/draft/${id}/ebay-update`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  let res = await post(live, {});
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as any).changes.map((c: any) => c.field), ["price"]);
  for (const fields of [[], ["sku"], "price"]) assert.equal((await post(live, { fields })).status, 400);
  assert.equal((await post(unposted, {})).status, 409);
  assert.deepEqual(puts, []);
  res = await post(live, { fields: ["price"] });
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as any).updated, ["price"]);
  assert.equal(puts.length, 1);
  const saved = JSON.parse(readFileSync(join(dir, live, "draft.json"), "utf8")).publishResults[0];
  assert.deepEqual(saved, { platform: "ebay", status: "published", message: "eBay listing 101 updated: price.", offerId: "o1", listingId: "101", env: "production" });

  // Photos: add one, make it the cover, drop another, send, and the set counts as sent.
  puts = [];
  const photosUrl = (id: string) => `${handle.url}/api/draft/${id}/photos`;
  const order = (id: string, ids: unknown) => fetch(photosUrl(id), { method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ order: ids }) });
  const png = await (await import("sharp")).default({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer();
  const add = (id: string, count: number) => {
    const form = new FormData();
    for (let i = 0; i < count; i++) form.append("photos", new File([new Uint8Array(png)], "new.png", { type: "image/png" }));
    return fetch(photosUrl(id), { method: "POST", headers: { Cookie: cookie }, body: form });
  };
  res = await add(live, 1);
  assert.equal(res.status, 200);
  const ids = ((await res.json()) as any).photos.map((p: any) => p.id);
  assert.equal(ids.length, 3);
  for (const bad of [[], [ids[0], ids[0]], ["../draft.json"], "x"]) assert.equal((await order(live, bad)).status, 400);
  assert.equal((await add(live, 10)).status, 413);
  res = await order(live, [ids[2], ids[0]]);
  assert.deepEqual(((await res.json()) as any).photos.map((p: any) => p.id), [ids[2], ids[0]]);
  assert.deepEqual(((await (await post(live, {})).json()) as any).changes.map((c: any) => c.field), ["photos", "price"]);
  res = await post(live, { fields: ["photos"] });
  assert.deepEqual(((await res.json()) as any).updated, ["photos"]);
  assert.equal(puts[0].body.product.imageUrls.length, 2);
  assert.deepEqual(((await (await post(live, {})).json()) as any).changes.map((c: any) => c.field), ["price"]);
  // The hand-posting folder holds the current photos in order, and nothing left from an earlier set.
  let opened = "";
  folderOpener.open = async (path) => { opened = path; };
  const openPhotos = () => fetch(`${handle.url}/api/draft/${live}/open-photos`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
  assert.deepEqual(await (await openPhotos()).json(), { count: 2 });
  assert.deepEqual(readdirSync(opened).sort(), ["01.jpg", "02.jpg"]);
  assert.deepEqual(readFileSync(join(opened, "01.jpg")), readFileSync(join(dir, live, ids[2])));
  assert.equal((await order(live, [ids[0]])).status, 200);
  assert.deepEqual(await (await openPhotos()).json(), { count: 1 });
  assert.deepEqual(readdirSync(opened), ["01.jpg"]);

  // A draft that isn't on eBay keeps no record of sent photos.
  assert.equal((await order(unposted, ["two.jpg", "one.jpg"])).status, 200);
  assert.equal(JSON.parse(readFileSync(join(dir, unposted, "draft.json"), "utf8")).ebayPhotos, undefined);
} finally {
  await handle.close();
  await rm(dir, { recursive: true, force: true });
}
console.log("revise.test ok");
