// One item's fields: each value, where it came from, and what changes when Sam edits it.
// A value lives once, in the draft's attributes (the price in draft.price); `attributes.sources` only labels it.
import { DEPOP_CONDITION } from "./brain/market-fields.js";
import { validPackageWeightLb } from "./gui-validation.js";
import { estimatedItemDimensions, itemTypeOf } from "./item-type.js";
import type { DraftBundle, FieldName, FieldSource, GeneralListing, ItemAttributes, RetailListing } from "./types.js";

export interface ItemField {
  name: FieldName;
  label: string;
  /** "" when blank. Flaws are one per line. */
  value: string;
  source: FieldSource | null;
}

const LABELS: Record<FieldName, string> = {
  category: "Category",
  brand: "Brand",
  size: "Size",
  color: "Color",
  material: "Material",
  condition: "Condition",
  flaws: "Flaws",
  measurements: "Measurements",
  weight: "Packed weight (lb)",
  retail: "Original retail ($)",
  price: "Price ($)",
};
export const FIELD_NAMES = Object.keys(LABELS) as FieldName[];

/** What a value is taken to be when nobody said: read off the photos, or only estimated from them. */
const ESTIMATES: readonly FieldName[] = ["material", "measurements", "weight", "retail", "price"];

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

function valueOf(draft: DraftBundle, name: FieldName): string {
  const a = draft.attributes;
  switch (name) {
    case "flaws":
      return Array.isArray(a.flaws) ? a.flaws.join("\n") : "";
    case "measurements":
      return text(estimatedItemDimensions(a));
    case "weight":
      return text(a.shippingWeightLb);
    case "retail":
      return text(a.originalRetail);
    case "price":
      return draft.price?.suggested > 0 ? String(draft.price.suggested) : "";
    default:
      return text(a[name]);
  }
}

function defaultSource(name: FieldName, attrs: ItemAttributes): FieldSource {
  if (name === "brand" && attrs.brandInferred) return "guessed";
  return ESTIMATES.includes(name) ? "guessed" : "photo";
}

export function itemFields(draft: DraftBundle): ItemField[] {
  return FIELD_NAMES.map((name) => {
    const value = valueOf(draft, name);
    const fallback = name === "price" && draft.price?.sampleSize > 0 ? "looked up" : defaultSource(name, draft.attributes);
    return { name, label: LABELS[name], value, source: value ? (draft.attributes.sources?.[name] ?? fallback) : null };
  });
}

/** Labels freshly read attributes from the model's own report, overruling it where the code knows better. */
export function withSources(attrs: ItemAttributes, reported: unknown, notes: string): ItemAttributes {
  const report = (reported && typeof reported === "object" ? reported : {}) as Record<string, unknown>;
  const sourceOf = (name: FieldName): FieldSource => {
    if (report[name] === "notes" && notes.trim()) return "you";
    if (report[name] === "guess") return "guessed";
    if (report[name] === "photo" && !(name === "brand" && attrs.brandInferred)) return "photo";
    return defaultSource(name, attrs);
  };
  const out: ItemAttributes = { ...attrs, sources: {} };
  if (sourceOf("size") === "guessed") out.size = null;
  for (const name of FIELD_NAMES) if (name !== "price") out.sources![name] = sourceOf(name);
  out.dimensions = estimatedItemDimensions(out);
  const blank = itemFields({ attributes: out } as DraftBundle).filter((f) => !f.value);
  for (const { name } of blank) delete out.sources![name];
  return out;
}

/** The median new price found in shops, unless Sam's notes or a price tag already gave one. */
export function withLookups(attrs: ItemAttributes, retail: Pick<RetailListing, "price">[]): ItemAttributes {
  const known = attrs.originalRetail && (attrs.sources?.retail === "you" || attrs.sources?.retail === "photo");
  const prices = retail.map((r) => r.price).filter((p) => p > 0).sort((a, b) => a - b);
  if (known || !prices.length) return attrs;
  return { ...attrs, originalRetail: prices[Math.floor(prices.length / 2)], sources: { ...attrs.sources, retail: "looked up" } };
}

// ---------- the listing text for the crosslister ----------

/** Drafts made before there was one show the marketplace text they already have. */
export function generalListing(draft: DraftBundle): GeneralListing {
  if (draft.general) return draft.general;
  const lead = draft.listings.find((l) => l.platform === "ebay") ?? draft.listings[0];
  return { title: lead?.title || draft.listings.find((l) => l.title)?.title || "", description: lead?.description ?? "" };
}

// ---------- edits ----------

const CONDITIONS: readonly string[] = Object.keys(DEPOP_CONDITION);

function numberIn(raw: string, label: string, valid: (n: number) => boolean): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !valid(n)) throw new Error(`${label} is not a valid number.`);
  return Math.round(n * 100) / 100;
}

function setValue(draft: DraftBundle, name: FieldName, raw: string): void {
  const a = draft.attributes;
  const money = (n: number) => n >= 0 && n <= 1_000_000;
  switch (name) {
    case "condition":
      if (!CONDITIONS.includes(raw)) throw new Error("Choose a condition from the list.");
      a.condition = raw as ItemAttributes["condition"];
      return;
    case "flaws":
      a.flaws = raw.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
      return;
    case "measurements":
      a.dimensions = raw || null;
      return;
    case "weight":
      a.shippingWeightLb = numberIn(raw, LABELS.weight, (n) => validPackageWeightLb(n) !== undefined);
      return;
    case "retail":
      a.originalRetail = numberIn(raw, LABELS.retail, money);
      return;
    case "price":
      draft.price.suggested = numberIn(raw, LABELS.price, money) ?? 0;
      return;
    case "category": {
      a.category = raw;
      const type = itemTypeOf({ category: raw });
      if (type !== "other") a.itemType = type;
      return;
    }
    default:
      a[name] = raw || null;
      if (name === "brand") a.brandInferred = false;
  }
}

const SPECIFIC_NAMES: Partial<Record<FieldName, string>> = { brand: "brand", size: "size", color: "color", material: "material" };

/** Marketplace copies that still hold the item's old value take the new one; what Sam set on a card stays. */
function followEdit(draft: DraftBundle, name: FieldName, before: string): void {
  const after = valueOf(draft, name);
  for (const listing of draft.listings) {
    if (name === "condition") listing.condition = draft.attributes.condition;
    if (name === "price" && Number(before) === listing.price) listing.price = Number(after);
    if (listing.platform === "ebay") {
      if (name === "weight" && Number(before) === (listing.packageWeightLb ?? 0)) {
        if (after) listing.packageWeightLb = Number(after);
        else delete listing.packageWeightLb;
      }
      for (const [key, values] of Object.entries(listing.itemSpecifics ?? {})) {
        if (!before || key.toLowerCase() !== SPECIFIC_NAMES[name] || values.length !== 1 || values[0].toLowerCase() !== before.toLowerCase()) continue;
        if (after) listing.itemSpecifics![key] = [after];
        else delete listing.itemSpecifics![key];
      }
    }
    const depop = listing.marketFields?.depop;
    if (!depop) continue;
    if (name === "brand" || name === "color") depop[name] = { value: after || null, mapped: Boolean(after) };
    if (name === "condition") depop.condition = { value: DEPOP_CONDITION[draft.attributes.condition], mapped: true };
    // Depop words these its own way, so a new value is Sam's to pick there.
    if (name === "size" || name === "category") depop[name] = { value: null, mapped: false };
  }
}

function plainObject(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} must be an object.`);
  return value as Record<string, unknown>;
}

function limitedText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(`${label} is too long.`);
  return trimmed;
}

/** Applies `{ fields?, general? }` from the item page to a copy of the draft. Only values that changed become Sam's. */
export function applyItemEdits(stored: DraftBundle, submitted: unknown): DraftBundle {
  const input = plainObject(submitted, "Item edits");
  const draft = structuredClone(stored);
  if (input.fields !== undefined) {
    for (const [key, raw] of Object.entries(plainObject(input.fields, "Item fields"))) {
      const name = key as FieldName;
      if (!FIELD_NAMES.includes(name)) throw new Error(`Unknown item field: ${key}`);
      const value = limitedText(raw, LABELS[name], name === "flaws" ? 4_000 : 200);
      const before = valueOf(draft, name);
      if (value.replace(/\r\n/g, "\n") === before) continue;
      setValue(draft, name, value);
      const { [name]: _old, ...others } = draft.attributes.sources ?? {};
      draft.attributes.sources = value ? { ...others, [name]: "you" } : others;
      followEdit(draft, name, before);
    }
  }
  if (input.general !== undefined) {
    const patch = plainObject(input.general, "The listing text");
    const now = generalListing(draft);
    const title = patch.title === undefined ? now.title : limitedText(patch.title, "Title", 200);
    const description = patch.description === undefined ? now.description : limitedText(patch.description, "Description", 20_000);
    if (title !== now.title || description !== now.description) draft.general = { title, description };
  }
  return draft;
}

// ---------- sold searches ----------

export function soldSearches(attrs: ItemAttributes): { label: string; url: string }[] {
  const brand = text(attrs.brand);
  const product = text(attrs.productName) || text(attrs.category).split(">").pop()!.trim();
  const query = product.toLowerCase().includes(brand.toLowerCase()) ? product : `${brand} ${product}`.trim();
  if (!query) return [];
  const link = (base: string, params: Record<string, string>) => `${base}?${new URLSearchParams(params)}`;
  return [
    { label: "eBay sold", url: link("https://www.ebay.com/sch/i.html", { _nkw: query, LH_Sold: "1", LH_Complete: "1" }) },
    { label: "Poshmark sold", url: link("https://poshmark.com/search", { query, availability: "sold_out" }) },
  ];
}
