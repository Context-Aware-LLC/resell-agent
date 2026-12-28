import { cfg } from "../config.js";
import { uploadEbayImages } from "./media.js";
import { readLiveListing, type LiveListing } from "./live.js";
import { checkedAspects, ebayFetch, PACKAGE_TYPE } from "./sell.js";
import { conformAspects, getAspectSpecs } from "./taxonomy.js";
import type { ListingDraft } from "../types.js";

// Revises a live listing in place. eBay lets an Inventory API listing be changed only through the
// Inventory API, and both update calls replace the whole record. That record does not follow edits made
// on eBay's site: on 2026-12-28 sending it back reset a $19 price to an old $12. So each update starts
// from the live listing's values and changes only the chosen fields.

export const REVISE_FIELDS = {
  photos: "Photos",
  title: "Title",
  description: "Description",
  price: "Price",
  categoryId: "Category ID",
  packageWeightLb: "Package weight (lb)",
  itemSpecifics: "Item specifics",
} as const;
export type ReviseField = keyof typeof REVISE_FIELDS;

/** The draft's photo files now, and the ones eBay was last sent (unset until the photos are edited). */
export interface RevisePhotos {
  current: string[];
  sent?: string[];
}

/** One field where the draft differs from the live listing, as display text. */
export interface ReviseChange {
  field: ReviseField;
  label: string;
  live: string;
  draft: string;
}

const EBAY_TITLE_MAX = 80;
const LB_PER_UNIT: Record<string, number> = { POUND: 1, OUNCE: 1 / 16, KILOGRAM: 2.2046226, GRAM: 0.0022046226 };

type Json = Record<string, any>;
type Aspects = Record<string, string[]>;
interface Live {
  sku: string;
  listingId: string;
  offer: Json;
  item: Json;
  /** Whether eBay's stored record had fallen behind the live listing. */
  offerStale: boolean;
  itemStale: boolean;
}

async function readLive(offerId: string): Promise<Live> {
  let offer: Json;
  try {
    offer = await ebayFetch(`/sell/inventory/v1/offer/${encodeURIComponent(offerId)}`, { method: "GET" });
  } catch (error) {
    if ((error as { status?: number }).status === 404) throw new Error("eBay no longer has this listing, so there is nothing to update.");
    throw error;
  }
  const listingStatus = offer.listing?.listingStatus;
  if (offer.status !== "PUBLISHED" || (listingStatus && listingStatus !== "ACTIVE")) {
    throw new Error("This eBay listing is no longer active (sold or ended), so it can't be updated.");
  }
  const item: Json = await ebayFetch(`/sell/inventory/v1/inventory_item/${encodeURIComponent(offer.sku)}`, { method: "GET" });
  const listingId = String(offer.listing?.listingId ?? "");
  const now = await readLiveListing(listingId);
  return { sku: offer.sku, listingId, ...catchUp(offer, item, now) };
}

/** eBay's stored records with every value that differs on the live listing brought up to date. */
function catchUp(offer: Json, item: Json, now: LiveListing): Pick<Live, "offer" | "item" | "offerStale" | "itemStale"> {
  const offerFixes: Json = {};
  const itemFixes: Json = {};
  const product: Json = { ...item.product };
  let productStale = false;

  if (now.price !== undefined && now.price !== Number(offer.pricingSummary?.price?.value)) {
    offerFixes.pricingSummary = { ...offer.pricingSummary, price: { value: now.price.toFixed(2), currency: "USD" } };
  }
  if (now.categoryId && now.categoryId !== offer.categoryId) offerFixes.categoryId = now.categoryId;
  if (now.description && !sameText(now.description, offer.listingDescription ?? product.description ?? "")) {
    offerFixes.listingDescription = now.description;
  }
  const policies: Json = { ...offer.listingPolicies };
  for (const key of ["fulfillmentPolicyId", "paymentPolicyId", "returnPolicyId"] as const) {
    if (now[key] && now[key] !== policies[key]) {
      policies[key] = now[key];
      offerFixes.listingPolicies = policies;
    }
  }

  if (now.title && now.title !== product.title) {
    product.title = now.title;
    productStale = true;
  }
  const names = Object.keys({ ...product.aspects, ...now.specifics });
  if (now.specifics && names.some((name) => !sameValues(product.aspects?.[name], now.specifics![name]))) {
    product.aspects = now.specifics;
    productStale = true;
  }
  // eBay rewrites photo addresses, so only a different number of photos shows an edit.
  if (now.imageUrls.length && now.imageUrls.length !== product.imageUrls?.length) {
    product.imageUrls = now.imageUrls;
    productStale = true;
  }
  if (productStale) itemFixes.product = product;
  const pack: Json = { ...item.packageWeightAndSize };
  // The live weight is in whole ounces, so a smaller difference is rounding.
  if (now.weightLb && !(Math.abs((liveWeightLb(item) ?? 0) - now.weightLb) < 1.01 / 16)) {
    pack.weight = { value: now.weightLb, unit: "POUND" };
    itemFixes.packageWeightAndSize = pack;
  }
  if (pack.weight && !pack.packageType) {
    pack.packageType = PACKAGE_TYPE;
    itemFixes.packageWeightAndSize = pack;
  }
  return {
    offer: { ...offer, ...offerFixes },
    item: { ...item, ...itemFixes },
    offerStale: Object.keys(offerFixes).length > 0,
    itemStale: Object.keys(itemFixes).length > 0,
  };
}

const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n").trim() === b.replace(/\r\n/g, "\n").trim();
const sameValues = (a: string[] = [], b: string[] = []) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function liveWeightLb(item: Json): number | undefined {
  const weight = item.packageWeightAndSize?.weight;
  const perUnit = LB_PER_UNIT[weight?.unit];
  return perUnit && Number.isFinite(Number(weight.value)) ? Math.round(Number(weight.value) * perUnit * 100) / 100 : undefined;
}

const photoCount = (n: number) => `${n} photo${n === 1 ? "" : "s"}`;

function diff(live: Live, draft: ListingDraft, aspects: Aspects | undefined, photos: RevisePhotos | undefined): ReviseChange[] {
  const changes: ReviseChange[] = [];
  const add = (field: ReviseField, was: string, now: string) => changes.push({ field, label: REVISE_FIELDS[field], live: was, draft: now });
  const product: Json = live.item.product ?? {};

  if (photos?.sent && photos.current.length && JSON.stringify(photos.current) !== JSON.stringify(photos.sent)) {
    add("photos", photoCount(product.imageUrls?.length ?? 0), `${photoCount(photos.current.length)}, as shown under Photos (replaces the set on eBay)`);
  }
  if (!sameText(product.title ?? "", draft.title)) add("title", product.title ?? "", draft.title);
  const description = live.offer.listingDescription ?? product.description ?? "";
  if (!sameText(description, draft.description)) add("description", description, draft.description);
  const price = Number(live.offer.pricingSummary?.price?.value);
  if (price !== draft.price) add("price", Number.isFinite(price) ? `$${price.toFixed(2)}` : "", `$${draft.price.toFixed(2)}`);
  // A field the draft doesn't have is no change, not a removal.
  if (draft.categoryId && draft.categoryId !== live.offer.categoryId) add("categoryId", live.offer.categoryId ?? "", draft.categoryId);
  const weight = liveWeightLb(live.item);
  if (draft.packageWeightLb !== undefined && draft.packageWeightLb !== weight) {
    add("packageWeightLb", weight === undefined ? "" : String(weight), String(draft.packageWeightLb));
  }
  if (aspects) {
    const was: Aspects = product.aspects ?? {};
    const names = [...new Set([...Object.keys(was), ...Object.keys(aspects)])].filter((name) => !sameValues(was[name], aspects[name]));
    const text = (from: Aspects) => names.map((name) => `${name}: ${from[name]?.join(", ") || "(none)"}`).join("\n");
    if (names.length) add("itemSpecifics", text(was), text(aspects));
  }
  return changes;
}

/** Where the draft differs from what is live on eBay now. Changes nothing. */
export async function previewRevision(draft: ListingDraft, offerId: string, photos?: RevisePhotos): Promise<ReviseChange[]> {
  const live = await readLive(offerId);
  let aspects = draft.itemSpecifics;
  if (aspects) {
    // Compare what would be sent: eBay stores "37.5" for a draft's "EU 37.5".
    try {
      aspects = conformAspects(aspects, await getAspectSpecs(draft.categoryId ?? live.offer.categoryId));
    } catch (e) {
      console.warn(`aspect check failed, comparing item specifics as drafted: ${String(e)}`);
    }
  }
  return diff(live, draft, aspects, photos);
}

/** Sends the chosen fields that differ to the live listing. Safe to repeat: it compares again each time. */
export async function reviseListing(
  draft: ListingDraft,
  offerId: string,
  fields: ReviseField[],
  photos?: RevisePhotos
): Promise<{ listingId: string; updated: ReviseField[] }> {
  const live = await readLive(offerId);
  const chosen = new Set(fields);
  const categoryId: string = chosen.has("categoryId") && draft.categoryId ? draft.categoryId : live.offer.categoryId;
  const aspects = chosen.has("itemSpecifics") && draft.itemSpecifics
    ? await checkedAspects(draft.itemSpecifics, categoryId)
    : undefined;
  const updated = diff(live, draft, aspects, photos).map((c) => c.field).filter((f) => chosen.has(f));
  const has = (field: ReviseField) => updated.includes(field);
  if (has("title") && draft.title.length > EBAY_TITLE_MAX) {
    throw new Error(`eBay titles can be at most ${EBAY_TITLE_MAX} characters; this one is ${draft.title.length}.`);
  }
  // A new category can require specifics the listing lacks. Stop before either call goes out.
  if (has("categoryId") && !aspects) await checkedAspects(live.item.product?.aspects, categoryId);

  // Uploaded only once the checks pass; eBay drops uploads no listing uses.
  const imageUrls = has("photos") ? await uploadEbayImages(photos!.current) : undefined;

  if (!updated.length) return { listingId: live.listingId, updated };

  // The item goes first: a new category may need the new specifics in place. A record that had fallen
  // behind goes too, or eBay would apply its old values along with this update.
  const itemFields = updated.filter((f) => f !== "price" && f !== "categoryId");
  const sendItem = itemFields.length > 0 || live.itemStale;
  if (sendItem) {
    const { sku: _sku, locale: _locale, groupIds: _groupIds, inventoryItemGroupKeys: _keys, ...item } = live.item;
    await ebayFetch(`/sell/inventory/v1/inventory_item/${encodeURIComponent(live.sku)}`, {
      method: "PUT",
      body: JSON.stringify({
        ...item,
        ...(has("packageWeightLb")
          ? { packageWeightAndSize: { packageType: PACKAGE_TYPE, ...item.packageWeightAndSize, weight: { value: draft.packageWeightLb, unit: "POUND" } } }
          : {}),
        product: {
          ...item.product,
          ...(imageUrls ? { imageUrls } : {}),
          ...(has("title") ? { title: draft.title } : {}),
          ...(has("description") ? { description: draft.description } : {}),
          ...(has("itemSpecifics") ? { aspects } : {}),
        },
      }),
    });
  }

  if (has("price") || has("categoryId") || has("description") || live.offerStale) {
    const { offerId: _id, sku: _sku, marketplaceId: _market, format: _format, status: _status, listing: _listing, ...offer } = live.offer;
    try {
      await ebayFetch(`/sell/inventory/v1/offer/${encodeURIComponent(offerId)}`, {
        method: "PUT",
        body: JSON.stringify({
          ...offer,
          categoryId,
          ...(has("description") ? { listingDescription: draft.description } : {}),
          ...(has("price")
            ? { pricingSummary: { ...offer.pricingSummary, price: { value: draft.price.toFixed(2), currency: "USD" } } }
            : {}),
        }),
      });
    } catch (error) {
      if (!sendItem) throw error;
      throw new Error(`eBay took only part of this update. Click Update eBay listing again to see what is left. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { listingId: live.listingId, updated };
}

export function isReviseField(value: unknown): value is ReviseField {
  return typeof value === "string" && Object.hasOwn(REVISE_FIELDS, value);
}

/** Why this draft's eBay listing can't be updated from here, or null when it can. */
export function reviseBlocked(prior: { status: string; offerId?: string; env?: string } | undefined): string | null {
  if (prior?.status !== "published" || !prior.offerId) return "This draft has no published eBay listing to update.";
  const env = cfg.env === "production" ? "production" : "sandbox";
  return prior.env && prior.env !== env ? `This listing is on eBay ${prior.env}, but the app is set to ${env}.` : null;
}
