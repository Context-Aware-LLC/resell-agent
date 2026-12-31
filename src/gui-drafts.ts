// The GUI Drafts list: what a stored GUI draft looks like in the list, and which fields Sam still has to fill.
import { unmappedFields } from "./brain/market-fields.js";
import { itemTypeOf, type ItemType } from "./item-type.js";
import type { PlatformPublishResult } from "./publish.js";
import type { DraftBundle, Platform } from "./types.js";

/** GUI draft ids are the server's own randomUUID(); anything else (including `../`) is not a draft id. */
const GUI_DRAFT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isGuiDraftId(value: string): boolean {
  return GUI_DRAFT_ID_RE.test(value);
}

/** The fields a draft-list row needs; DraftRecord in gui.ts satisfies it. */
export interface StoredGuiDraft {
  draftId: string;
  draft: DraftBundle;
  photos: unknown[];
  createdAt: string;
  updatedAt: string;
  publishResults: PlatformPublishResult[];
  tags?: string[];
  ebay?: { quantity?: number };
}

export type MarketState = "published" | "unknown" | "error" | "not_posted" | "held" | "ended" | "none";

export interface DraftListRow {
  draftId: string;
  title: string;
  brand: string | null;
  price: number | null;
  /** Copies Sam set for eBay, or one. */
  quantity: number;
  createdAt: string;
  updatedAt: string;
  thumbnailUrl: string | null;
  itemType: ItemType;
  tags: string[];
  markets: { platform: Platform; state: MarketState; url?: string; postedAt?: string }[];
}

function marketState(result: PlatformPublishResult | undefined): MarketState {
  if (result?.status === "published" && result.endedAt) return "ended";
  switch (result?.status) {
    case undefined:
    case "skipped":
      return "none";
    case "filling":
      return "unknown";
    case "published":
    case "unknown":
    case "error":
    case "not_posted":
    case "held":
      return result.status;
    default:
      return "error";
  }
}

/** Only an https link the list can open: a browser market's captured URL, or eBay's item page from its listing id. */
function publishedUrl(result: PlatformPublishResult): string | undefined {
  if (result.url && /^https:\/\//i.test(result.url)) return result.url;
  if (result.platform === "ebay" && result.listingId && /^\d+$/.test(result.listingId)) {
    return `${result.env === "sandbox" ? "https://sandbox.ebay.com" : "https://www.ebay.com"}/itm/${result.listingId}`;
  }
  return undefined;
}

export function draftListRow(record: StoredGuiDraft): DraftListRow {
  const listings = Array.isArray(record.draft?.listings) ? record.draft.listings : [];
  const lead = listings.find((l) => l.platform === "ebay") ?? listings[0];
  const results = Array.isArray(record.publishResults) ? record.publishResults : [];
  const platforms = [...new Set<Platform>([...listings.map((l) => l.platform), ...results.map((r) => r.platform)])];
  const markets = platforms.map((platform) => {
    const result = results.find((r) => r.platform === platform);
    const state = marketState(result);
    const url = state === "published" && result ? publishedUrl(result) : undefined;
    const postedAt = state === "published" ? result?.postedAt : undefined;
    return { platform, state, ...(url && { url }), ...(postedAt && { postedAt }) };
  });
  const price = lead && Number.isFinite(lead.price) ? lead.price : (Number.isFinite(record.draft?.price?.suggested) ? record.draft.price.suggested : null);
  return {
    draftId: record.draftId,
    // A Depop-only draft has no title (Depop has none): another market's, then the product name.
    title: lead?.title || listings.find((l) => l.title)?.title || record.draft?.attributes?.productName || "Untitled draft",
    brand: record.draft?.attributes?.brand || null,
    price,
    quantity: record.ebay?.quantity ?? 1,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    thumbnailUrl: record.photos.length ? `/api/draft/${record.draftId}/photo/0` : null,
    itemType: itemTypeOf(record.draft?.attributes),
    tags: record.tags ?? [],
    markets,
  };
}

/** Every stored draft, newest first. */
export function draftListRows(records: Iterable<StoredGuiDraft>): DraftListRow[] {
  const time = (value: string) => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...records].map(draftListRow).sort((a, b) => time(b.createdAt) - time(a.createdAt));
}

/** S11: per-market fields the tool could not fill, which Sam fills himself (Depop only today). */
export function unmappedByMarket(draft: DraftBundle): Partial<Record<Platform, string[]>> {
  const out: Partial<Record<Platform, string[]>> = {};
  for (const listing of Array.isArray(draft?.listings) ? draft.listings : []) {
    const fields = unmappedFields(listing);
    if (fields.length) out[listing.platform] = fields;
  }
  return out;
}
