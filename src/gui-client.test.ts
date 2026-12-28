// The GUI script's pure helpers, lifted out of the built script and run here. No browser, no server.
// Run: npm test
import assert from "node:assert";
import { dragBox, fitRatio, type DragMode } from "./crop-box.js";
import { buildGuiScript } from "./gui-client.js";
import { GUI_PLATFORMS } from "./gui-validation.js";

const script = buildGuiScript({
  platforms: ["ebay", "depop"],
  ebayDefaults: { sku: "", merchantLocationKey: "", fulfillmentPolicyId: "", paymentPolicyId: "", returnPolicyId: "" },
});
const lines = script.split("\n");
// The whole script must parse: one broken string in it blanks the GUI.
new Function(script);
/** One top-level declaration of the script: the single line, or a function through its closing `}`. */
function source(start: string): string {
  const i = lines.findIndex((l) => l.startsWith(start));
  assert.ok(i >= 0, `the script declares ${start}`);
  if (!start.startsWith("function")) return lines[i];
  return lines.slice(i, lines.indexOf("}", i) + 1).join("\n");
}
const deleteConfirmText = new Function(`${source("var PLATFORM_LABELS")}\n${source("function deleteConfirmText(")}\nreturn deleteConfirmText;`)() as (row: unknown) => string;

const row = (markets: { platform: string; state: string; url?: string }[]) => ({ title: "Green fleece", markets });

// Nothing live or unconfirmed: the plain confirm.
assert.strictEqual(
  deleteConfirmText(row([{ platform: "ebay", state: "error" }, { platform: "depop", state: "not_posted" }])),
  'Delete the draft "Green fleece"? Its photos, edits and publish results are removed from this computer.'
);
// A live listing: deleting never ends it.
assert.match(deleteConfirmText(row([{ platform: "ebay", state: "published", url: "https://www.ebay.com/itm/1" }])), /live eBay listing/);
// A market Sam hasn't confirmed (unknown, or a filling the Drafts list shows as unknown): the record is lost.
for (const state of ["unknown", "filling"]) {
  const text = deleteConfirmText(row([{ platform: "depop", state }]));
  assert.match(text, /This draft has a Depop listing you haven't confirmed; deleting it loses that record\./, state);
  assert.doesNotMatch(text, /live Depop listing/);
}

// Top navigation: one view shows at a time, and its nav button is marked current.
{
  const el = (view: string) => ({ dataset: { view }, hidden: false });
  const sections = [el("listing"), el("listing"), el("drafts")];
  const attrs: Record<string, string | null> = {};
  const navButton = (view: string) => ({
    dataset: { nav: view },
    setAttribute: (name: string, value: string) => { attrs[`${view}:${name}`] = value; },
    removeAttribute: (name: string) => { attrs[`${view}:${name}`] = null; },
  });
  const navs = [navButton("listing"), navButton("drafts")];
  const fakeDocument = { querySelectorAll: (sel: string) => (sel === "[data-view]" ? sections : sel === "[data-nav]" ? navs : []) };
  const setView = new Function("document", "paintCrumbs", `${source("function setView(")}\nreturn setView;`)(fakeDocument, () => {}) as (view: string) => void;
  setView("drafts");
  assert.deepEqual(sections.map((s) => s.hidden), [true, true, false]);
  assert.equal(attrs["drafts:aria-current"], "page");
  assert.equal(attrs["listing:aria-current"], null);
  setView("listing");
  assert.deepEqual(sections.map((s) => s.hidden), [false, false, true]);
  assert.equal(attrs["listing:aria-current"], "page");
  assert.equal(attrs["drafts:aria-current"], null);
}

// The item page sends only what differs from the server's copy, so an untouched value keeps its source.
{
  const input = (dataset: object, value: string) => ({ dataset, value });
  const fields = [input({ itemField: "brand" }, " Coach "), input({ itemField: "flaws" }, "Scuff\nStain"), input({ itemField: "size" }, "M")];
  const general = [input({ general: "title" }, "Coach tote"), input({ general: "description" }, "Line one\nLine two")];
  const state = { itemSaved: { brand: "Coach", flaws: "Scuff\r\nStain", size: "" }, generalSaved: { title: "Coach tote", description: "Line one\r\nLine two" } };
  const els = { itemFields: { querySelectorAll: () => fields }, itemGeneral: { querySelectorAll: () => general } };
  const collect = new Function("state", "els", `${source("function sameText(")}\n${source("function collectItemEdits(")}\nreturn collectItemEdits;`)(state, els) as () => unknown;
  assert.deepEqual(collect(), { fields: { size: "M" } });
  fields[2].value = "";
  assert.equal(collect(), null, "nothing changed, nothing to save");
  general[0].value = "Black Coach tote";
  assert.deepEqual(collect(), { general: { title: "Black Coach tote" } });
}

// The Depop description counter shows the cap and how far over it is.
{
  const limits = lines.find((l) => l.startsWith("const DESCRIPTION_LIMITS"))!;
  const descriptionCount = new Function(`${limits}
${source("function descriptionCount(")}
return descriptionCount;`)() as (p: string, t: string) => string;
  assert.equal(descriptionCount("depop", "x".repeat(999)), "999 / 1,000 characters");
  assert.equal(descriptionCount("depop", "x".repeat(1250)), "1,250 / 1,000 characters (over by 250; shorten before publishing)");
}

// Drafts filter: a platform matches only where the item is live; item types match the row's type.
{
  const rowPlatforms = lines.find((l) => l.startsWith("function rowPlatforms("))!;
  const rowMatches = new Function(`${rowPlatforms}\n${source("function rowMatches(")}\nreturn rowMatches;`)() as (
    row: unknown, platforms: string[], types: string[]
  ) => boolean;
  const draft = (state: string, itemType = "shoes") => ({ itemType, markets: [{ platform: "poshmark", state }] });
  assert.equal(rowMatches(draft("published"), ["poshmark"], []), true, "live on Poshmark");
  for (const state of ["none", "not_posted", "unknown", "error", "held"]) {
    assert.equal(rowMatches(draft(state), ["poshmark"], []), false, `${state} is not live`);
  }
  assert.equal(rowMatches(draft("none"), [], []), true, "no picks: everything shows");
  assert.equal(rowMatches(draft("published", "bags"), ["poshmark"], ["shoes"]), false, "groups narrow each other");
  assert.equal(rowMatches({ markets: [] }, [], ["other"]), true, "a row without a type counts as Other");
}

// Posting by hand: prices and fields in each market's own terms; a blank field gets no button.
{
  const helpers = new Function(`${source("function handPrice(")}\n${source("function handDetails(")}\nreturn { handPrice, handDetails };`)() as {
    handPrice: (platform: string, price: unknown) => string;
    handDetails: (listing: unknown, attributes: unknown) => string[][];
  };
  assert.equal(helpers.handPrice("poshmark", "38.24"), "38", "Poshmark takes whole dollars");
  assert.equal(helpers.handPrice("depop", "38.24"), "38.24");
  assert.equal(helpers.handPrice("depop", 85), "85");
  assert.equal(helpers.handPrice("poshmark", 0), "");
  const attributes = { brand: "Michael Kors", size: "6.5 M", color: null, category: "Heels", condition: "fair", originalRetail: 130 };
  assert.deepEqual(helpers.handDetails({ platform: "poshmark" }, attributes), [["Category", "Heels"], ["Brand", "Michael Kors"], ["Size", "6.5 M"], ["Condition", "fair"], ["Original price", "130"]]);
  assert.deepEqual(helpers.handDetails({ platform: "offerup" }, attributes), [["Category", "Heels"], ["Brand", "Michael Kors"], ["Size", "6.5 M"], ["Condition", "fair"]]);
  const sellPages = new Function(`${source("var SELL_PAGES")}\nreturn SELL_PAGES;`)() as Record<string, string>;
  for (const platform of GUI_PLATFORMS) if (platform !== "ebay") assert.match(sellPages[platform] ?? "", /^https:/, `${platform} has a page to open`);
  const depop = { size: { value: "US 6.5", mapped: true }, brand: { value: null, mapped: false } };
  assert.deepEqual(helpers.handDetails({ platform: "depop", marketFields: { depop } }, attributes), [["Category", "Heels"], ["Brand", "Michael Kors"], ["Size", "US 6.5"], ["Condition", "fair"]]);
}

// The crop editor runs the tested geometry: the copies in the page work alone and agree with the originals.
{
  const page = new Function(`${source("function clampTo(")}\n${source("function fitRatio(")}\n${source("function dragBox(")}\nreturn { fitRatio, dragBox };`)() as { fitRatio: typeof fitRatio; dragBox: typeof dragBox };
  const size: [number, number] = [1000, 800];
  assert.deepEqual(page.fitRatio([100, 100, 300, 200], size, [1, 1]), [100, 50, 300, 250]);
  for (const mode of ["draw", "move", "n", "e", "sw"] as DragMode[]) for (const ratio of [null, [3, 4]] as ([number, number] | null)[]) {
    const args = [mode, [120, 140], [420.4, 390], [100, 100, 400, 500], size, ratio] as Parameters<typeof dragBox>;
    assert.deepEqual(page.dragBox(...args), dragBox(...args), `${mode} ${ratio}`);
  }
}

// Ticking phone photos: the order ticked is the photo order, and unticking closes the gap.
{
  const togglePick = new Function(`${source("function togglePick(")}\nreturn togglePick;`)() as (picks: string[], id: string) => string[];
  let picks: string[] = [];
  for (const id of ["a", "b", "c"]) picks = togglePick(picks, id);
  assert.deepEqual(picks, ["a", "b", "c"]);
  picks = togglePick(picks, "a");
  assert.deepEqual([picks.indexOf("b") + 1, picks.indexOf("c") + 1, picks.indexOf("a") + 1], [1, 2, 0]);
}

// Build waits for every cut, and needs one photo that is listed.
{
  const prepReady = new Function(`${source("function prepReady(")}\nreturn prepReady;`)() as (prep: unknown) => boolean;
  const prep = (...photos: [string, string][]) => ({ photos: photos.map(([state, use]) => ({ state, use })) });
  assert.equal(prepReady(null), false);
  assert.equal(prepReady(prep(["done", "cutout"], ["cutting", "cutout"])), false);
  assert.equal(prepReady(prep(["done", "cutout"], ["waiting", "leave out"])), false);
  assert.equal(prepReady(prep(["done", "leave out"])), false);
  assert.equal(prepReady(prep(["failed", "original"], ["done", "leave out"])), true);
  assert.equal(prepReady(prep(["done", "cutout"], ["idle", "cutout"])), false, "checked but not cut");
  assert.equal(prepReady(prep(["idle", "original"], ["idle", "leave out"])), true);
}

// Saving an item uses up only the phone photos it was made from; ticks for another item stay.
{
  const usePicks = new Function(`${source("function usePicks(")}\nreturn usePicks;`)() as (flow: unknown) => void;
  const make = (used: string[]) => ({ picks: ["a", "b"], used, inbox: { photos: ["a", "b", "c"].map((id) => ({ id, earlier: false })) } });
  const picked = make(["a", "b"]), dropped = make([]);
  usePicks(picked);
  assert.deepEqual([picked.picks, picked.used, picked.inbox.photos.map((p) => p.earlier)], [[], [], [true, true, false]]);
  usePicks(dropped);
  assert.deepEqual([dropped.picks, dropped.inbox.photos.map((p) => p.earlier)], [["a", "b"], [false, false, false]]);
}

// What the phone app sent: one group per item, newest first, its photos in the order taken.
{
  const phoneItems = new Function(`${source("function phoneItems(")}\nreturn phoneItems;`)() as (photos: unknown[]) => { folder: string; title: string; photos: { id: string }[] }[];
  const photo = (id: string, folder?: string, order?: number) => ({ id, item: folder && { folder, title: `T${folder}`, order } });
  const groups = phoneItems([photo("loose"), photo("b2", "1_002", 1), photo("b1", "1_002", 0), photo("a1", "1_001", 0)]);
  assert.deepEqual(groups.map((g) => [g.folder, g.title, g.photos.map((p) => p.id)]), [["1_002", "T1_002", ["b1", "b2"]], ["1_001", "T1_001", ["a1"]]]);
}

// Clicking an item takes all its photos in order, as many as fit; clicking again puts them back.
{
  const toggleItem = new Function(`${source("function toggleItem(")}\nreturn toggleItem;`)() as (picks: string[], ids: string[], room: number) => string[];
  assert.deepEqual(toggleItem(["x"], ["a", "b"], 12), ["x", "a", "b"]);
  assert.deepEqual(toggleItem(["b", "x"], ["a", "b", "c"], 12), ["b", "x", "a", "c"], "the ones already picked keep their place");
  assert.deepEqual(toggleItem(["a", "x", "b"], ["a", "b"], 12), ["x"]);
  assert.deepEqual(toggleItem([], ["a", "b", "c"], 2), ["a", "b"]);
  assert.deepEqual(toggleItem(["a", "b"], ["a", "b", "c"], 2), [], "a full pick can still be put back");
}

// The button says what a click will do, also when there is no room left.
{
  const itemAction = new Function(`${source("function itemAction(")}\nreturn itemAction;`)() as (picked: number, count: number, room: number) => string;
  assert.equal(itemAction(0, 4, 12), "Take all 4");
  assert.equal(itemAction(1, 4, 11), "Take the other 3");
  assert.equal(itemAction(4, 4, 8), "Put back");
  assert.equal(itemAction(12, 14, 0), "Put back");
  assert.equal(itemAction(0, 14, 12), "Take the first 12 of 14");
  assert.equal(itemAction(0, 4, 0), "No room");
}

// The typed text goes in the notes without touching anything Sam wrote there.
{
  const fillNotes = new Function(`${source("function fillNotes(")}\nreturn fillNotes;`)() as (current: string, filled: string, titles: string[]) => string;
  assert.equal(fillNotes("", "", ["Kyodan - Jacket"]), "Kyodan - Jacket");
  assert.equal(fillNotes("Old item", "Old item", ["New item"]), "New item");
  assert.equal(fillNotes("Old item", "Old item", []), "", "text from an item that is no longer picked goes away");
  assert.equal(fillNotes("small stain", "", ["Kyodan - Jacket"]), "Kyodan - Jacket\nsmall stain");
  assert.equal(fillNotes("small stain", "", []), "small stain");
  assert.equal(fillNotes("Kyodan - Jacket\nstain", "", ["Kyodan - Jacket"]), "Kyodan - Jacket\nstain");
}

// Two looks at the phone folder are never close together: a photo still being copied must have time to change.
{
  const inboxDue = new Function(`${lines.find((l) => l.startsWith("var INBOX_MS"))}\n${source("function inboxDue(")}\nreturn inboxDue;`)() as (last: number, now: number) => boolean;
  assert.equal(inboxDue(0, 1_000_000), true);
  assert.equal(inboxDue(1_000_000, 1_000_200), false);
  assert.equal(inboxDue(1_000_000, 1_003_000), true);
}

// Items are built from a prep; photos go to it, never straight to a draft.
assert.match(script, /formData\.set\('prep', /);
assert.doesNotMatch(script, /append\('photos'[^\n]*\n[^\n]*\/api\/draft/);

console.log("gui-client ok");
