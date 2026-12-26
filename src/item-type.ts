// Top-level item types: the Drafts filter groups by these, and extraction picks one.
import type { ItemAttributes } from "./types.js";

export const ITEM_TYPES = ["clothing", "shoes", "bags", "accessories", "jewelry", "home", "electronics", "other"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  clothing: "Clothing",
  shoes: "Shoes",
  bags: "Bags",
  accessories: "Accessories",
  jewelry: "Jewelry",
  home: "Home",
  electronics: "Electronics",
  other: "Other",
};

// First match wins, so the narrower types come before clothing.
const KEYWORDS: [ItemType, RegExp][] = [
  ["shoes", /\b(shoes?|footwear|heels?|pumps?|boots?|booties|sneakers?|trainers?|sandals?|loafers?|flats|mules?|clogs?|slippers?|oxfords?|espadrilles?|slingbacks?)\b/],
  ["bags", /\b(bags?|handbags?|purses?|totes?|clutch(es)?|wallets?|backpacks?|hobo|satchels?|crossbody|duffels?|luggage)\b/],
  ["jewelry", /\b(jewel(le)?ry|rings?|necklaces?|bracelets?|earrings?|pendants?|brooch(es)?|anklets?|watch(es)?|cufflinks?)\b/],
  ["accessories", /\b(belts?|scarf|scarves|hats?|caps?|beanies?|sunglasses|eyewear|gloves?|ties|bow ties?|hair (clips?|accessories)|keychains?|accessor(y|ies))\b/],
  ["electronics", /\b(electronics?|phones?|smartphones?|cameras?|lens(es)?|laptops?|computers?|tablets?|consoles?|headphones?|earbuds|speakers?|tv|televisions?|monitors?|keyboards?|chargers?)\b/],
  ["home", /\b(home|decor|furniture|lamps?|chairs?|tables?|desks?|vases?|rugs?|pillows?|cushions?|kitchen(ware)?|mugs?|plates?|bowls?|glassware|candles?|frames?|mirrors?|bedding|throws?|planters?)\b/],
  ["clothing", /\b(clothing|apparel|dress(es)?|tops?|shirts?|t-shirts?|tees?|blouses?|jeans|pants|trousers|shorts|skirts?|coats?|jackets?|blazers?|sweaters?|cardigans?|jumpers?|hoodies?|sweatshirts?|knit(wear)?|vests?|suits?|jumpsuits?|rompers?|leggings|lingerie|swimwear|bodysuits?)\b/],
];

export function isItemType(value: unknown): value is ItemType {
  return typeof value === "string" && (ITEM_TYPES as readonly string[]).includes(value);
}

/** The model's pick when it made one; older drafts are sorted by their category and name. */
export function itemTypeOf(attrs: Partial<ItemAttributes> | undefined): ItemType {
  if (isItemType(attrs?.itemType)) return attrs.itemType;
  const text = [attrs?.category, attrs?.productName].filter(Boolean).join(" ").toLowerCase();
  return KEYWORDS.find(([, re]) => re.test(text))?.[0] ?? "other";
}

/** Estimated measurements mean nothing for shoes, so only ones Sam gave are kept. */
export function estimatedItemDimensions(attrs: ItemAttributes): string | null {
  return itemTypeOf(attrs) === "shoes" && attrs.sources?.measurements !== "you" ? null : attrs.dimensions;
}
