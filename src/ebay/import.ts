// An item for a listing made outside the app (on eBay's site or through a crosslister), filled in from the listing itself.
import { itemTypeOf } from "../item-type.js";
import type { DraftBundle, FieldName, ItemAttributes } from "../types.js";
import type { LiveListing } from "./live.js";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—",
  hellip: "…", bull: "•", middot: "·", reg: "®", trade: "™", copy: "©", deg: "°", eacute: "é", times: "×", frac12: "½", frac14: "¼",
};

/** A listing's HTML description as plain text, keeping its line breaks. */
export function plainDescription(html: string): string {
  return html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|tr|ul|ol)>/gi, "\n")
    .replace(/<[a-z/!][^>]*>/gi, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, code: string) => {
      if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
      const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    })
    .replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** eBay's condition numbers in the app's four grades. */
function conditionOf(id: string | undefined): ItemAttributes["condition"] {
  if (id === "1000") return "NWT";
  if (["1500", "1750", "2750", "2990"].includes(id ?? "")) return "like-new";
  if (["3010", "6000", "7000"].includes(id ?? "")) return "fair";
  return "good";
}

export function draftFromListing(live: LiveListing): DraftBundle {
  if (!live.title || live.price === undefined) throw new Error("eBay did not return this listing's title and price.");
  const specific = (...names: string[]): string | null => {
    for (const name of names) {
      const value = live.specifics?.[name]?.join(", ").trim();
      if (value && !/^(unbranded|does not apply|n\/a)$/i.test(value)) return value;
    }
    return null;
  };
  const category = live.categoryName?.split(":").pop()?.trim() ?? "";
  const attributes: ItemAttributes = {
    brand: specific("Brand"), brandInferred: false, productName: null, category, titleKeywords: [],
    size: specific("Size", "US Shoe Size", "EU Shoe Size"), color: specific("Color"),
    material: specific("Material", "Upper Material", "Outer Shell Material"),
    condition: conditionOf(live.conditionId), flaws: [], dimensions: null,
    shippingWeightLb: live.weightLb ?? null, originalRetail: null,
  };
  // The whole category path says more than its last part ("Clothing, Shoes & Accessories:Women:...").
  const type = itemTypeOf({ category });
  attributes.itemType = type === "other" && /^clothing/i.test(live.categoryName ?? "") ? "clothing" : type;
  // Sam wrote the listing, so nothing here is a guess.
  const given: [FieldName, unknown][] = [
    ["category", category], ["brand", attributes.brand], ["size", attributes.size], ["color", attributes.color],
    ["material", attributes.material], ["condition", live.conditionId], ["weight", live.weightLb], ["price", live.price],
  ];
  attributes.sources = Object.fromEntries(given.filter(([, value]) => value).map(([name]) => [name, "you"]));
  const description = plainDescription(live.description ?? "");
  return {
    attributes,
    price: { suggested: live.price, low: live.price, high: live.price, currency: "USD", basis: "The price on eBay", sampleSize: 0 },
    comps: [], comparison: [], retail: [],
    general: { title: live.title, description },
    listings: [{
      platform: "ebay", title: live.title, description, price: live.price, condition: attributes.condition,
      ...(live.categoryId ? { categoryId: live.categoryId } : {}),
      ...(live.specifics ? { itemSpecifics: live.specifics } : {}),
      ...(live.weightLb ? { packageWeightLb: live.weightLb } : {}),
    }],
  };
}

/** The listing's own photos, full size. */
export async function listingPhotos(urls: string[]): Promise<Buffer[]> {
  return Promise.all(urls.map(async (address) => {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.hostname !== "i.ebayimg.com") throw new Error("A photo of this listing is not on eBay's own photo server.");
    // $_57 is eBay's largest size.
    url.pathname = url.pathname.replace(/\$_\d+\./, "$_57.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`eBay did not return a photo (HTTP ${response.status}). Try again.`);
    return Buffer.from(await response.arrayBuffer());
  }));
}
