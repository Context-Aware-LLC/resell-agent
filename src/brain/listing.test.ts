// Listing generation against a scripted model. Run: npm test
import assert from "node:assert";
import { fitDescription, generateGeneral, generateListing, renderDescription, titleCase, type DescriptionParts } from "./listing.js";
import type { ItemAttributes, PriceSuggestion } from "../types.js";

const attrs: ItemAttributes = {
  brand: "Louboutin", brandInferred: false, productName: null, category: "heels", titleKeywords: [], size: "37.5",
  color: "black", material: "leather", condition: "good", flaws: ["scuffed heel tips"], dimensions: null, originalRetail: null,
};
const price: PriceSuggestion = { suggested: 150, low: 120, high: 180, currency: "USD", basis: "test", sampleSize: 1 };
const reply = (description: string) => JSON.stringify({ title: "Louboutin heels", description });

const parts = (p: Partial<DescriptionParts>) =>
  JSON.stringify({ title: "Louboutin heels", summary: "Louboutin pumps, EU 37.5.", details: [], flaws: [], closing: "", ...p });

// The general listing: one neutral text, no source labels in the prompt, title cut to 80 characters at a word.
{
  const general = await generateGeneral({ ...attrs, sources: { brand: "guessed" } }, async (_system, messages) => {
    assert.match(String(messages[0].content), /every marketplace/);
    assert.doesNotMatch(String(messages[0].content), /"sources"/);
    return JSON.stringify({ title: `${"x".repeat(70)} black heels`, description: "Scuffed heel tips." });
  });
  assert.deepStrictEqual(general, { title: `X${"x".repeat(69)} Black`, description: "Scuffed heel tips." });
}

// All platform prompts exclude legacy shoe estimates but retain the tagged size.
for (const platform of ["ebay", "poshmark", "depop", "offerup", "nextdoor"] as const) {
  const dimensions = "11 x 4 x 5 in (estimate)";
  const draft = await generateListing({ ...attrs, dimensions }, price, platform, async (system, messages) => {
    assert.match(system, /omit estimated overall dimensions/);
    assert.doesNotMatch(String(messages[0].content), /11 x 4 x 5/);
    assert.match(String(messages[0].content), /"size":"37.5"/);
    return reply("Size EU 37.5.");
  });
  assert.equal(draft.description, "Size EU 37.5.");
}

// Depop: the prompt carries the template and the cap; the code lays the parts out.
{
  const prompts: string[] = [];
  const ask = async (_s: string, messages: { content: unknown }[]) => {
    prompts.push(JSON.stringify(messages));
    return parts({ details: ["Leather upper"], flaws: ["Scuffed heel tips"], closing: "Ask for more photos." });
  };
  const out = await generateListing(attrs, price, "depop", ask);
  assert.equal(out.description, "Louboutin pumps, EU 37.5.\n\n- Leather upper\n\nFlaws:\n- Scuffed heel tips\n\nAsk for more photos.");
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /1000 characters/);
  assert.match(prompts[0], /template/);
  // Depop has no title field: none is asked for, and one in the reply is dropped.
  assert.equal(out.title, "");
  assert.doesNotMatch(prompts[0], /"title"/);
}
// eBay still gets its title.
assert.equal((await generateListing(attrs, price, "ebay", async () => reply("x"))).title, "Louboutin Heels");

// Every word is capitalized; codes, brand spelling, units and "w/" are kept.
assert.equal(titleCase("black leather pumps with bow, women's size 8"), "Black Leather Pumps With Bow, Women's Size 8");
assert.equal(titleCase("NWT lululemon long-sleeve t-shirt EU 38", "lululemon"), "NWT lululemon Long-Sleeve T-Shirt EU 38");
assert.equal(titleCase("iPhone case w/ strap 16 oz 5cm"), "iPhone Case w/ Strap 16 oz 5cm");
assert.equal(titleCase("  étoile   dress "), "Étoile Dress");

// Depop over the cap: one rewrite, then the closing and details are dropped before any flaw.
{
  const long = { details: ["d".repeat(300), "e".repeat(300)], flaws: ["f".repeat(300)], closing: "c".repeat(300) };
  const prompts: string[] = [];
  const ask = async (_s: string, messages: { content: unknown }[]) => { prompts.push(JSON.stringify(messages)); return parts(long); };
  const out = await generateListing(attrs, price, "depop", ask);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /every flaw/);
  assert.ok(out.description.length <= 1000);
  assert.ok(out.description.includes("f".repeat(300)), "the flaw survives");
  assert.ok(!out.description.includes("c".repeat(300)), "the closing went first");
  assert.ok(out.description.includes("d".repeat(300)), "details go from the end");
}

// A free-form reply on Depop still yields a description.
{
  const out = await generateListing(attrs, price, "depop", async () => reply("Short."));
  assert.equal(out.description, "Short.");
}

// Poshmark keeps the free-form path: too long gets one rewrite, which is used.
{
  const replies = [reply("x".repeat(1600)), reply("Rewritten, keeps the scuffed heel tips.")];
  const prompts: string[] = [];
  const ask = async (_s: string, messages: { content: unknown }[]) => { prompts.push(JSON.stringify(messages)); return replies.shift()!; };
  const out = await generateListing(attrs, price, "poshmark", ask);
  assert.equal(out.description, "Rewritten, keeps the scuffed heel tips.");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /1600 characters/);
}

// Still too long after the rewrite: cut at a sentence end, never past the cap.
{
  const replies = [reply("x".repeat(1600)), reply(`${"Sentence one. ".repeat(120)}`)];
  const out = await generateListing(attrs, price, "poshmark", async () => replies.shift()!);
  assert.ok(out.description.length <= 1500);
  assert.match(out.description, /\.$/);
}

assert.equal(renderDescription({ summary: "S.", details: [], flaws: [], closing: "" }, 1000), "S.", "empty parts leave no gaps");

// eBay has no description cap: no rewrite.
{
  let asked = 0;
  const out = await generateListing(attrs, price, "ebay", async () => { asked++; return reply("x".repeat(3000)); });
  assert.equal(asked, 1);
  assert.equal(out.description.length, 3000);
}

assert.equal(fitDescription("One. Two. Three.", 10), "One. Two.");
assert.equal(fitDescription("Para one.\n\nPara two is long.", 12), "Para one.");
assert.equal(fitDescription("x".repeat(20), 10), "x".repeat(10), "no boundary: a hard cut");
assert.equal(fitDescription("Fits.", 10), "Fits.");

console.log("listing.test ok");
