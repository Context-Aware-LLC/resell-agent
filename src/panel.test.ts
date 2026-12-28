import assert from "node:assert";
import { panelRows, renderPanel } from "./panel.js";
import type { ItemField } from "./item-fields.js";

const field = (name: ItemField["name"], label: string, value: string, source: ItemField["source"]): ItemField => ({ name, label, value, source });
const general = { title: 'Fleece "XL" <b>', description: "Warm.\nSoft." };
const fields = [
  field("category", "Category", "Jackets", "photo"),
  field("brand", "Brand", "Patagonia", "photo"),
  field("size", "Size", "", null),
  field("condition", "Condition", "like-new", "photo"),
  field("retail", "Original retail ($)", "120", "guessed"),
  field("price", "Price ($)", "45", "you"),
];

const { rows, blank } = panelRows(general, fields);
assert.deepEqual(rows.map((r) => r.name), ["title", "description", "price", "brand", "category", "condition", "retail"]);
assert.equal(rows.find((r) => r.name === "condition")!.value, "Like new", "copied the way a person would write it");
assert.deepEqual(blank, ["Size", "Labels", "Tags (public)"]);
assert.deepEqual(panelRows(general, fields, ["Item", "Music"]).rows.slice(-2).map((r) => r.value), ["Item, Music", "Music"], "buyers do not get Item");

const draftId = "12345678-1234-1234-1234-123456789012";
const html = renderPanel({ draftId, general, fields, photos: [{ url: "/a?v=1.jpg" }, { url: "/b" }] });
assert.match(html, /data-value="Fleece &quot;XL&quot; &lt;b&gt;"/);
assert.doesNotMatch(html, /<b>/);
assert.match(html, /Drag all 2 photos/);
assert.match(html, /Blank: Size, Labels, Tags \(public\)/);
assert.equal(html.match(/<em>guessed<\/em>/g)!.length, 1);
new Function(html.match(/<script>([\s\S]*)<\/script>/)![1]); // parses
assert.doesNotMatch(renderPanel({ draftId, general, fields, photos: [] }), /id="all-photos"/);
console.log("panel.test ok");
