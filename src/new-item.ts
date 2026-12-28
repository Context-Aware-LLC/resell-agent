// An item from what Sam says about it: a listing of his that the app can't read, or something not photographed yet.
import { itemTypeOf } from "./item-type.js";
import { HAS_TITLE, type DraftBundle, type FieldName, type ItemAttributes, type Platform } from "./types.js";

export const CONDITIONS = ["NWT", "like-new", "good", "fair"] as const;

export interface NewItem {
  title: string;
  description: string;
  price: number;
  category: string;
  brand: string | null;
  size: string | null;
  color: string | null;
  material: string | null;
  /** Null when Sam did not say: the item starts as good, marked as a guess. */
  condition: ItemAttributes["condition"] | null;
}

export function draftFromWords(item: NewItem, platform: Platform): DraftBundle {
  const { title, description, price, category, brand, size, color, material } = item;
  const condition = item.condition ?? "good";
  const given: [FieldName, unknown][] = [["category", category], ["brand", brand], ["size", size], ["color", color], ["material", material], ["price", price]];
  const attributes: ItemAttributes = {
    brand, brandInferred: false, productName: title, category, itemType: itemTypeOf({ category }), titleKeywords: [], size, color, material, condition,
    flaws: [], dimensions: null, shippingWeightLb: null, originalRetail: null,
    sources: { ...Object.fromEntries(given.filter(([, value]) => value).map(([name]) => [name, "you"])), condition: item.condition ? "you" : "guessed" },
  };
  return {
    attributes, price: { suggested: price, low: price, high: price, currency: "USD", basis: "Your price", sampleSize: 0 },
    comps: [], comparison: [], retail: [], general: { title, description },
    listings: [{ platform, title: HAS_TITLE[platform] ? title : "", description, price, condition }],
  };
}
