// The GUI script's pure helpers, lifted out of the built script and run here. No browser, no server.
// Run: npm test
import assert from "node:assert";
import { buildGuiScript } from "./gui-client.js";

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
  const setView = new Function("document", `${source("function setView(")}\nreturn setView;`)(fakeDocument) as (view: string) => void;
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
  const depop = { size: { value: "US 6.5", mapped: true }, brand: { value: null, mapped: false } };
  assert.deepEqual(helpers.handDetails({ platform: "depop", marketFields: { depop } }, attributes), [["Category", "Heels"], ["Brand", "Michael Kors"], ["Size", "US 6.5"], ["Condition", "fair"]]);
}

console.log("gui-client ok");
