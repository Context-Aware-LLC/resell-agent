// The Items details table's helpers, lifted out of the built script and run here.
import assert from "node:assert";
import { buildGuiScript } from "./gui-client.js";
import { mergePublishResults } from "./publish.js";

const lines = buildGuiScript({
  platforms: ["ebay", "depop"],
  ebayDefaults: { sku: "", merchantLocationKey: "", fulfillmentPolicyId: "", paymentPolicyId: "", returnPolicyId: "" },
}).split("\n");
const fn = (name: string): string => {
  const i = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  assert.ok(i >= 0, name);
  return lines[i].endsWith("}") ? lines[i] : lines.slice(i, lines.indexOf("}", i) + 1).join("\n");
};
const line = (text: string): string => lines.find((l) => l.startsWith(text))!;
const vars = ["var PRESET_TAGS", "var PRESET_KEYS", "var TOP_TAG_KEYS", "var MARKET_ICONS", "var PLATFORM_LABELS", "var itemsOrder"].map(line).join("\n");
const names = ["itemName", "postedTime", "itemQty", "itemMarkets", "orderItems", "itemsTable", "takeLiveValues"];
const page = new Function(
  `${vars}\n${["tagKey", "compareTags", "rowTags", "escapeHtml", "safeHttpUrl", "shortDate", "marketIcon", ...names].map(fn).join("\n")}\nreturn { ${names.join(", ")} };`
)() as Record<string, (...args: any[]) => any>;

const ebay = (postedAt?: string) => ({ platform: "ebay", state: "published", url: "https://www.ebay.com/itm/1", ...(postedAt && { postedAt }) });
const item = (more: object) => ({ draftId: "a", title: "Long title", brand: "Eileen Fisher", tags: ["Women", "Footwear", "Boots"], price: 49.99, quantity: 1, markets: [], ...more });

// Item is the brand and the narrowest tag, or the title when no tag says what it is.
assert.equal(page.itemName(item({})), "Eileen Fisher Boots");
assert.equal(page.itemName(item({ tags: ["Item", "Journal", "Office"], brand: "Moleskine" })), "Moleskine Journal", "tags saved in an old order");
assert.equal(page.itemName(item({ brand: null })), "Boots");
assert.equal(page.itemName(item({ tags: [] })), "Long title");
assert.equal(page.itemName(item({ tags: ["Women"] })), "Long title");

// Quantity: sold is none left, and eBay's count wins.
assert.equal(page.itemQty(item({})), 1);
assert.equal(page.itemQty(item({ sale: {}, liveQuantity: 1 })), 0);
assert.equal(page.itemQty(item({ sale: {}, quantity: 5, liveQuantity: 3 })), 3);

// Posted is the first market it went up on; unknown dates sort last both ways.
const old = item({ draftId: "old", markets: [ebay("2026-11-27T18:00:00Z"), { platform: "depop", state: "published", postedAt: "2026-12-20T18:00:00Z" }] });
const fresh = item({ draftId: "fresh", markets: [ebay("2026-12-16T18:00:00Z")] });
const never = item({ draftId: "never" });
assert.equal(page.postedTime(old), Date.parse("2026-11-27T18:00:00Z"));
const ids = (down: boolean) => page.orderItems([never, old, fresh], { key: "posted", down }).map((r: { draftId: string }) => r.draftId);
assert.deepEqual(ids(true), ["fresh", "old", "never"]);
assert.deepEqual(ids(false), ["old", "fresh", "never"]);

// Markets go by name, a listing on two after the first alone; on none sorts last both ways.
const on = (draftId: string, ...platforms: string[]) => item({ draftId, markets: platforms.map((platform) => ({ platform, state: "published" })) });
const byMarket = (down: boolean) => page.orderItems([never, on("e", "ebay"), on("ed", "ebay", "depop"), on("d", "depop")], { key: "markets", down }).map((r: { draftId: string }) => r.draftId);
assert.deepEqual(byMarket(false), ["d", "ed", "e", "never"]);
assert.deepEqual(byMarket(true), ["e", "ed", "d", "never"]);

// The row: the name opens the item, and the icon links to the post.
const html = page.itemsTable([fresh, item({ title: "<b>", tags: [], markets: [{ platform: "depop", state: "unknown" }] })]) as string;
assert.match(html, /data-item-open="fresh"[^>]*>Eileen Fisher Boots</);
assert.match(html, /<a href="https:\/\/www\.ebay\.com\/itm\/1" target="_blank"[^>]*><img src="data:image\/png/);
assert.match(html, /Depop: needs confirmation/);
assert.match(html, /Not posted/);
assert.doesNotMatch(html, /<b>/);
assert.deepEqual([...html.matchAll(/data-items-sort="(\w+)"/g)].map((m) => m[1]), ["item", "price", "markets", "posted", "qty"]);

// eBay's values fill in once.
const row = item({ markets: [ebay()] });
const live = { a: { data: { postedAt: "2026-11-27T18:00:00Z", quantity: 2 } } };
assert.equal(page.takeLiveValues([row], live), true);
assert.equal(page.itemQty(row), 2);
assert.equal(page.takeLiveValues([row], live), false);

// Posting is dated when it is recorded; a listing that was already up is never given today's date.
{
  const up = { platform: "ebay" as const, status: "published" as const, message: "" };
  assert.ok(Date.parse(mergePublishResults([], [up])[0].postedAt!) > Date.now() - 60_000);
  assert.equal(mergePublishResults([{ ...up, postedAt: "2026-11-27T18:00:00Z" }], [up])[0].postedAt, "2026-11-27T18:00:00Z");
  assert.equal(mergePublishResults([up], [up])[0].postedAt, undefined);
}
console.log("items-client.test ok");
