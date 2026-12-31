import { estimatedItemDimensions, itemTypeOf } from "../item-type.js";
import { complete, parseJson, type Msg } from "./anthropic.js";
import { DESCRIPTION_LIMITS, type GeneralListing, type ItemAttributes, type ListingDraft, type Platform, type PriceSuggestion } from "../types.js";

const VOICE: Record<Platform, string> = {
  ebay:
    "eBay: keyword-dense title up to 80 chars (brand, item, size, color, key terms buyers search). " +
    "Description is factual, scannable, states condition and every flaw plainly. No hype.",
  poshmark:
    "Poshmark: warmer, social tone. Shorter title. Description can use a couple of tasteful emojis, " +
    "mention styling, still states condition and flaws honestly.",
  depop:
    "Depop: casual and style-forward, but still honest. Depop has no title field: the description's " +
    "opening words are what search sees, so lead with brand, item, color and size. " +
    "Mention fit, vibe, measurements, condition, and flaws plainly. Avoid hype or invented details.",
  offerup:
    "OfferUp: local buyers on their phones. Short, plain title with brand, item and size. Description is brief: " +
    "what it is, size, condition and every flaw. No emojis, hashtags, contact details, or pickup and shipping terms.",
  nextdoor:
    "Nextdoor: a neighbor selling to neighbors. Short, plain title. Description is friendly and brief: what it is, size, " +
    "condition and every flaw. No emojis, hashtags, contact details, or pickup and shipping terms.",
};

const SYSTEM = `You write second-hand resale listings. Given item attributes and a target price,
write a listing for the requested platform. State condition and flaws honestly.
Never invent details not present in the attributes. Say nothing about the seller, their home,
smoking or pets, and never put the price in the description. When the
attributes give no measurements, do not mention measurements at all. When they list no
flaws, say nothing about flaws or damage, not even that there are none. Give the buyer no advice,
instructions or requests: nothing to check, compare, ask or message about. Reply with ONLY the JSON the user message asks for.`;
const REPLY = `Reply with ONLY JSON: { "title": string, "description": string }`;

/** Cuts at the last sentence or paragraph end that fits; a hard cut only when there is none. */
export function fitDescription(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit + 1);
  const sentence = Math.max(...[". ", "! ", "? ", ".\n", "!\n", "?\n"].map((end) => head.lastIndexOf(end)));
  const para = head.lastIndexOf("\n\n");
  const cut = sentence >= 0 && sentence + 1 <= limit ? sentence + 1 : para > 0 ? para : limit;
  return text.slice(0, cut).trimEnd();
}

const UNITS = /^(?:oz|lbs?|cm|mm|ml|kg)$/;

/**
 * Capitalizes every word, so titles look the same whatever the writer returns. Kept as written: words that
 * already have a capital (NWT, iPhone), the brand's own spelling (lululemon), units after a number, and "w/".
 */
export function titleCase(title: string, brand?: string | null): string {
  const text = title.trim().replace(/\s+/g, " ");
  const kept: [number, number][] = [];
  const name = brand?.trim();
  if (name) for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) kept.push([i, i + name.length]);
  return text.replace(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’.]*/gu, (word, at: number) => {
    if (!/^\p{Ll}[^\p{Lu}]*$/u.test(word)) return word;
    if (kept.some(([from, to]) => at >= from && at + word.length <= to)) return word;
    if (UNITS.test(word) && /\d ?$/.test(text.slice(0, at))) return word;
    if (word === "w" && text[at + 1] === "/") return word;
    return word[0].toUpperCase() + word.slice(1);
  });
}

/** Cuts a title at the last whole word that fits. */
const fitTitle = (title: string, limit: number): string =>
  title.length > limit ? title.slice(0, limit + 1).replace(/\s+\S*$/, "").slice(0, limit) : title;

type Ask = (system: string, messages: Msg[], maxTokens?: number) => Promise<string>;
type Reply = { title: string; description: string };

/** Depop's description, as parts the code lays out. A free-form draft ran past 1,000 too often. */
export type DescriptionParts = { summary: string; details: string[]; flaws: string[]; closing: string };

const DEPOP_TEMPLATE = `Depop description template. Fill these parts; the code lays them out, so no headings
or bullets of your own. Budgets are hard limits:
- "summary": 1-2 sentences, at most 220 characters: brand, item, color, size, the key features,
  and the overall condition.
- "details": up to 4 short facts, each at most 70 characters (material, measurements, retail).
- "flaws": one line per flaw in the attributes, each at most 90 characters. Never drop a flaw.
- "closing": one sentence about the item itself, at most 140 characters, or "". Nothing about
  the seller, their home, smoking or pets, and no requests to the buyer.
Depop has no title field, so write no title.
Reply with ONLY JSON: { "summary": string, "details": string[], "flaws": string[], "closing": string }`;

/**
 * Lays the parts out under the limit. Over it, the closing goes first, then details from the
 * end; the flaws stay. Only if summary plus flaws alone are too long does a sentence cut apply.
 */
export function renderDescription(parts: DescriptionParts, limit: number): string {
  const layout = (p: DescriptionParts) =>
    [
      p.summary.trim(),
      p.details.length ? p.details.map((d) => `- ${d.trim()}`).join("\n") : "",
      p.flaws.length ? `Flaws:\n${p.flaws.map((f) => `- ${f.trim()}`).join("\n")}` : "",
      p.closing.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
  const p = { ...parts, details: [...parts.details] };
  let text = layout(p);
  if (text.length > limit && p.closing) { p.closing = ""; text = layout(p); }
  while (text.length > limit && p.details.length) { p.details.pop(); text = layout(p); }
  return fitDescription(text, limit);
}

function readParts(raw: string): { parts: DescriptionParts } {
  const r = parseJson<Partial<DescriptionParts> & { description?: string }>(raw);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
  return {
    // A reply in the old free-form shape still works: its description stands in as the summary.
    parts: { summary: r.summary ?? r.description ?? "", details: list(r.details), flaws: list(r.flaws), closing: r.closing ?? "" },
  };
}

async function generateTemplated(attrs: ItemAttributes, price: PriceSuggestion, limit: number, ask: Ask, system: string) {
  const messages: Msg[] = [
    {
      role: "user",
      content:
        `Platform rules: ${VOICE.depop} The whole description must be at most ${limit} characters.\n\n${DEPOP_TEMPLATE}` +
        `\n\nAttributes: ${JSON.stringify(attrs)}\nTarget price: ${price.suggested} ${price.currency}\n\nWrite the listing as JSON.`,
    },
  ];
  const raw = await ask(system, messages, 2500);
  let { parts } = readParts(raw);
  const length = renderDescription(parts, Number.MAX_SAFE_INTEGER).length;
  if (length > limit) {
    // One rewrite before anything is dropped: dropping loses details, which a rewrite can keep.
    const retry = await ask(
      system,
      [
        ...messages,
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `Laid out, that description is ${length} characters; the limit is ${limit}. Shorten the parts to fit. Keep the condition and every flaw; shorten the closing and details first. Reply with the same JSON.`,
        },
      ],
      2500
    );
    const again = readParts(retry);
    if (again.parts.summary) parts = again.parts;
  }
  return renderDescription(parts, limit);
}

/** What the writer sees: the item's values, without the labels of where each came from. */
const facts = (attrs: ItemAttributes): ItemAttributes => ({ ...attrs, dimensions: estimatedItemDimensions(attrs), sources: undefined,
  // The packed weight is an estimate for postage, not a fact about the item.
  shippingWeightLb: attrs.sources?.weight === "you" ? attrs.shippingWeightLb : undefined });

const systemFor = (attrs: ItemAttributes): string =>
  itemTypeOf(attrs) === "shoes"
    ? SYSTEM + "\nFor footwear, omit estimated overall dimensions from the title and description. Keep the known shoe size."
    : SYSTEM;

const GENERAL =
  "One listing reused as is on every marketplace, through a crossposting tool. Title up to 80 characters: brand, item, " +
  "size, color, key terms buyers search. Description is plain and scannable: what it is, material, size and " +
  "measurements when known, condition, and every flaw. Leave out anything unknown instead of saying " +
  "it is unknown, and add no closing lines, policies or requests to the buyer. No emojis, hashtags, price, or marketplace names.";

export async function generateGeneral(attrs: ItemAttributes, ask: Ask = complete): Promise<GeneralListing> {
  const content = `Platform rules: ${GENERAL}\n\nAttributes: ${JSON.stringify(facts(attrs))}\n\n${REPLY}\nWrite the listing as JSON.`;
  const { title, description } = parseJson<Reply>(await ask(systemFor(attrs), [{ role: "user", content }], 2500));
  return { title: fitTitle(titleCase(title, attrs.brand), 80), description };
}

export async function generateListing(
  attrs: ItemAttributes,
  price: PriceSuggestion,
  platform: Platform,
  ask: Ask = complete
): Promise<ListingDraft> {
  const limit = DESCRIPTION_LIMITS[platform];
  const listingAttrs = facts(attrs);
  const system = systemFor(attrs);
  if (platform === "depop" && limit) {
    const description = await generateTemplated(listingAttrs, price, limit, ask, system);
    return { platform, title: "", description, price: price.suggested, condition: attrs.condition };
  }
  const messages: Msg[] = [
    {
      role: "user",
      content:
        `Platform rules: ${VOICE[platform]}` +
        (limit ? ` The description must be at most ${limit} characters, spaces and line breaks included.` : "") +
        `\n\nAttributes: ${JSON.stringify(listingAttrs)}\n` +
        `Target price: ${price.suggested} ${price.currency}\n\n` +
        `${REPLY}\nWrite the listing as JSON.`,
    },
  ];
  const raw = await ask(system, messages, 2500);
  const { title } = parseJson<Reply>(raw);
  let { description } = parseJson<Reply>(raw);
  if (limit && description.length > limit) {
    // One rewrite before any cut: a cut could drop the flaws, which buyers must see.
    const retry = await ask(
      system,
      [
        ...messages,
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `That description is ${description.length} characters; the limit is ${limit}. Rewrite it under ${limit} characters. Keep the condition and every flaw; cut styling and filler first. Reply with the same JSON.`,
        },
      ],
      2500
    );
    description = parseJson<Reply>(retry).description || description;
  }
  if (limit) description = fitDescription(description, limit);
  return {
    platform,
    title: fitTitle(titleCase(title, attrs.brand), platform === "ebay" ? 80 : 120),
    description,
    price: price.suggested,
    condition: attrs.condition,
  };
}
