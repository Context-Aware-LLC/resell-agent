// What an agent can do in the app, as plain functions. src/mcp.ts describes them to agents and passes calls here.
// All of it is about records on this computer, with one exception: end_ebay_sold_elsewhere ends the eBay listing of an item
// that sold on another marketplace. Only the sale watcher (src/watch-sales.ts) calls it; the MCP connector does not offer it.
import { readFile, stat } from "node:fs/promises";
import { agentPrepTools, type AgentPrepApp } from "./agent-prep.js";
import { isAbsolute } from "node:path";
import type { EndOutcome } from "./ebay/end.js";
import { activeListings } from "./ebay/live.js";
import type { DraftListRow } from "./gui-drafts.js";
import type { EbayOrderLine } from "./ebay/orders.js";
import { findItem, type Findable } from "./find-item.js";
import { generalListing, itemFields } from "./item-fields.js";
import { CONDITIONS, draftFromWords } from "./new-item.js";
import { GUI_MAX_PHOTO_COUNT, GUI_MAX_SOURCE_BYTES, HttpError } from "./photo-store.js";
import { localDay, SALE_MARKETS, saleDate, type Sale, type SalesStore } from "./sales.js";
import { isExpectedPlatformUrl } from "./browser-automation.js";
import { isBrowserMarket, type BrowserMarket, type PlatformPublishResult } from "./publish.js";
import { allTags, cleanTags } from "./tags.js";
import { PLATFORM_NAMES, type DraftBundle, type Platform } from "./types.js";

export interface AgentItem {
  draftId: string;
  row: DraftListRow;
  draft: DraftBundle;
  photoCount: number;
  publishResults: PlatformPublishResult[];
  /** The code eBay knows it by. */
  sku: string;
  /** Listed in more than one copy. */
  several: boolean;
}

export interface AgentApp {
  /** Saves a new item with no photos. Gives its id. */
  addItem(draft: DraftBundle, tags: string[], listing: HandListing): Promise<string>;
  items(): AgentItem[];
  sales: SalesStore;
  photo(draftId: string, index: number): Promise<{ data: string; mimeType: string }>;
  activity(): Promise<unknown>;
  ebayOrders(days: number): Promise<EbayOrderLine[]>;
  /** Saves a listing made outside the app as a new item, or onto `draftId`. Gives the item's id. */
  importEbay(listingId: string, draftId?: string): Promise<string>;
  setTags(draftId: string, tags: string[]): Promise<string[]>;
  /** Records that an item is up on a marketplace Sam posts to by hand. */
  markListed(draftId: string, listing: HandListing): Promise<void>;
  addPhotos(draftId: string, inputs: Buffer[]): Promise<void>;
  /** Ends the item's live eBay listing and notes when, because it sold somewhere else. */
  endEbay(draftId: string): Promise<EndOutcome>;
  prep: AgentPrepApp;
}

export interface HandListing {
  platform: BrowserMarket;
  postedAt: string | null;
  url?: string;
}

type Args = Record<string, unknown>;

/** A listing Sam made by hand, as an agent describes it. */
function handListing(args: Args): HandListing {
  const platform = args.marketplace as Platform;
  if (!Object.hasOwn(PLATFORM_NAMES, String(platform)) || !isBrowserMarket(platform)) throw new HttpError(400, "marketplace must be one Sam posts to by hand. eBay listings come in with import_ebay.");
  const url = args.url === undefined ? undefined : text(args, "url");
  if (url !== undefined && !isExpectedPlatformUrl(platform, url)) throw new HttpError(400, `url must be an https ${platform} link.`);
  if (args.postedOn !== undefined && saleDate(args.postedOn, "postedOn") > localDay()) throw new HttpError(400, "postedOn can't be in the future.");
  // Midday, so it is the same day in any nearby time zone.
  const postedAt = args.postedOn === undefined ? null : new Date(`${args.postedOn}T12:00:00`).toISOString();
  return { platform, postedAt, url };
}

const text = (args: Args, name: string): string => {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `Give ${name}.`);
  return value.trim();
};
const whole = (value: unknown, fallback: number, min: number, max: number, label: string): number => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new HttpError(400, `${label} must be a whole number from ${min} to ${max}.`);
  return value as number;
};

/** Where the app knows an item is up, other than `except`. */
export function liveOn(row: DraftListRow, except?: string): { marketplace: string; url?: string }[] {
  return row.markets.filter((m) => m.state === "published" && m.platform !== except)
    .map(({ platform, url }) => ({ marketplace: platform, ...(url ? { url } : {}) }));
}

export function agentTools(app: AgentApp): Record<string, (args: Args) => Promise<unknown>> {
  const itemOf = (args: Args): AgentItem => {
    const id = text(args, "itemId");
    const item = app.items().find((candidate) => candidate.draftId === id);
    if (!item) throw new HttpError(404, "There is no item with that itemId. Use find_item or list_items.");
    return item;
  };
  const soldInfo = (sale: Sale | null) => sale && { saleId: sale.id, marketplace: sale.marketplace, soldOn: sale.soldOn, price: sale.price };
  const brief = (item: AgentItem) => ({
    itemId: item.draftId, title: generalListing(item.draft).title || item.row.title, price: item.row.price,
    brand: item.draft.attributes.brand, size: item.draft.attributes.size, tags: item.row.tags,
    listedOn: liveOn(item.row), sold: soldInfo(app.sales.forItem(item.draftId)),
  });
  const findable = (item: AgentItem): Findable => {
    const { brand, size, color, category, productName } = item.draft.attributes;
    const listings = item.publishResults.flatMap((r) => [r.url, r.listingId]).filter((v): v is string => Boolean(v));
    return {
      itemId: item.draftId, price: item.row.price, listings,
      titles: [...new Set([generalListing(item.draft).title, ...item.draft.listings.map((l) => l.title)].filter(Boolean))],
      words: [productName, brand, size, color, category].filter((v): v is string => Boolean(v)),
    };
  };

  const listedAs = (listingId: string) => app.items().find((item) => item.publishResults.some((r) => r.platform === "ebay" && r.listingId === listingId));

  const prep = agentPrepTools(app.prep);

  return {
    ...prep,
    async create_item(args) {
      const { draftId, filing } = await prep.create_item(args);
      return { item: brief(app.items().find((item) => item.draftId === draftId)!), ...(filing ? { filing } : {}) };
    },
    async ebay_missing() {
      const listings = await activeListings();
      const live = new Set(listings.map((l) => l.listingId));
      // An item whose own eBay listing is up is some other thing, however alike the titles are.
      const free = app.items().filter((item) => !item.publishResults.some((r) => r.platform === "ebay" && r.listingId && live.has(r.listingId)));
      return {
        active: listings.length,
        missing: listings.filter((l) => !listedAs(l.listingId)).map((l) => ({
          ...l, maybeItems: findItem(l.title, free.map(findable), l.price).matches.slice(0, 3).map(({ itemId, score, reasons }) => ({
            itemId, title: brief(free.find((item) => item.draftId === itemId)!).title, score, reasons,
          })),
        })),
      };
    },
    async import_ebay(args) {
      const listingId = text(args, "listingId");
      const target = args.itemId === undefined ? undefined : itemOf(args);
      const known = listedAs(listingId);
      if (known) return { imported: false, item: brief(known) };
      const live = new Set((await activeListings()).map((l) => l.listingId));
      if (!live.has(listingId)) throw new HttpError(404, "That is not one of Sam's active eBay listings.");
      const prior = target?.publishResults.find((r) => r.platform === "ebay" && r.status !== "skipped" && r.status !== "error" && r.status !== "not_posted");
      if (prior && (!prior.listingId || live.has(prior.listingId))) throw new HttpError(409, "That item already has an eBay listing.");
      if (target && app.sales.forItem(target.draftId)) throw new HttpError(409, "That item is recorded as sold.");
      const draftId = await app.importEbay(listingId, target?.draftId);
      return { imported: true, item: brief(app.items().find((item) => item.draftId === draftId)!) };
    },
    async list_items(args) {
      const state = args.state ?? "all";
      if (state !== "all" && state !== "sold" && state !== "unsold") throw new HttpError(400, "state must be all, sold or unsold.");
      const limit = whole(args.limit, 50, 1, 200, "limit");
      const tag = args.tag === undefined ? undefined : text(args, "tag").toLowerCase();
      const rows = app.items().map(brief).filter((item) => (state === "all" || (state === "sold") === Boolean(item.sold)) &&
        (tag === undefined || item.tags.some((t) => t.toLowerCase() === tag)));
      return { total: rows.length, items: rows.slice(0, limit) };
    },
    async get_item(args) {
      const item = itemOf(args);
      return {
        ...brief(item), createdAt: item.row.createdAt, updatedAt: item.row.updatedAt, photoCount: item.photoCount,
        listing: generalListing(item.draft),
        details: itemFields(item.draft).map(({ name, label, value, source }) => ({ name, label, value, source })),
        marketplaces: item.row.markets,
      };
    },
    async set_tags(args) {
      const list = (name: string): string[] => {
        const value = args[name] ?? [];
        if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new HttpError(400, `${name} must be a list of words.`);
        return value;
      };
      const add = list("add");
      const remove = new Set(list("remove").map((tag) => tag.trim().toLowerCase()));
      if (!add.length && !remove.size) throw new HttpError(400, "Give tags to add or remove.");
      // Every id is looked up first, so a wrong one changes nothing.
      const items = [...new Set(list("itemIds"))].map((itemId) => itemOf({ itemId }));
      if (!items.length) throw new HttpError(400, "Give itemIds.");
      const out = [];
      for (const item of items) {
        const kept = item.row.tags.filter((tag) => !remove.has(tag.toLowerCase()));
        out.push({ itemId: item.draftId, tags: await app.setTags(item.draftId, [...kept, ...add]) });
      }
      return { items: out, allTags: allTags(app.items().map((item) => item.row)) };
    },
    async add_item(args) {
      const optional = (name: string) => (args[name] === undefined ? null : text(args, name).slice(0, 200));
      const title = text(args, "title").slice(0, 200);
      const price = args.price;
      if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) throw new HttpError(400, "price must be more than 0.");
      const condition = CONDITIONS.find((c) => c === args.condition) ?? null;
      if (args.condition !== undefined && !condition) throw new HttpError(400, `condition must be one of: ${CONDITIONS.join(", ")}.`);
      const listing = handListing(args);
      const tags = cleanTags(args.tags ?? [], allTags(app.items().map((item) => item.row)));
      // The same call again, or an item already here under this name, adds nothing.
      const same = app.items().find((item) => brief(item).title.toLowerCase() === title.toLowerCase());
      if (same) return { added: false, item: brief(same) };
      const draft = draftFromWords({
        title, description: text(args, "description").slice(0, 20_000), price, category: text(args, "category").slice(0, 200), condition,
        brand: optional("brand"), size: optional("size"), color: optional("color"), material: optional("material"),
      }, listing.platform);
      const draftId = await app.addItem(draft, tags, listing);
      return { added: true, item: brief(app.items().find((item) => item.draftId === draftId)!) };
    },
    async mark_listed(args) {
      const item = itemOf(args);
      const { platform, postedAt, url } = handListing(args);
      const prior = item.publishResults.find((r) => r.platform === platform && r.status === "published");
      const next = { platform, postedAt: prior?.postedAt ?? postedAt, url: prior?.url ?? url };
      const changed = !prior || next.postedAt !== (prior.postedAt ?? null) || next.url !== prior.url;
      if (changed) await app.markListed(item.draftId, next);
      return { changed, item: brief(itemOf(args)) };
    },
    async add_photos(args) {
      const item = itemOf(args);
      const paths = args.paths;
      if (!Array.isArray(paths) || !paths.length || paths.length > GUI_MAX_PHOTO_COUNT || !paths.every((p) => typeof p === "string" && isAbsolute(p))) {
        throw new HttpError(400, `paths must be 1 to ${GUI_MAX_PHOTO_COUNT} full file paths.`);
      }
      // Only an item with none, so the same call again adds nothing and Sam's own photos are left alone.
      if (item.photoCount) return { added: 0, photoCount: item.photoCount };
      const inputs: Buffer[] = [];
      for (const path of paths as string[]) {
        const file = await stat(path).catch(() => null);
        if (!file?.isFile()) throw new HttpError(404, `No file at ${path}.`);
        if (file.size > GUI_MAX_SOURCE_BYTES) throw new HttpError(413, `${path} is too large.`);
        inputs.push(await readFile(path));
      }
      await app.addPhotos(item.draftId, inputs);
      return { added: inputs.length, photoCount: itemOf(args).photoCount };
    },
    async get_photo(args) {
      const item = itemOf(args);
      if (!item.photoCount) throw new HttpError(404, "That item has no photos.");
      const number = whole(args.number, 1, 1, item.photoCount, "number");
      return { number, of: item.photoCount, ...await app.photo(item.draftId, number - 1) };
    },
    async find_item(args) {
      const items = app.items();
      const price = typeof args.price === "number" ? args.price : null;
      const found = findItem(text(args, "query"), items.map(findable), price);
      const byId = new Map(items.map((item) => [item.draftId, item]));
      return {
        certainItemId: found.certain,
        matches: found.matches.map(({ itemId, score, reasons }) => ({ ...brief(byId.get(itemId)!), score, reasons })),
      };
    },
    ebay_activity: async () => app.activity(),
    async ebay_orders(args) {
      const items = app.items();
      const lines = await app.ebayOrders(whole(args.days, 7, 1, 90, "days"));
      return {
        orders: lines.map(({ listingId, sku, ...line }) => {
          const hits = items.filter((item) => (listingId && item.publishResults.some((r) => r.platform === "ebay" && r.listingId === listingId)) || (sku && item.sku === sku));
          const itemId = hits.length === 1 ? hits[0].draftId : null;
          const recorded = app.sales.byOrder("ebay", line.orderNumber).find((sale) => !line.bundle || (itemId ? sale.draftId === itemId : sale.title === line.title));
          return { ...line, listingId, itemId, recordedAsSaleId: recorded?.id ?? null };
        }),
      };
    },
    async record_sale(args) {
      const item = args.itemId === undefined ? null : itemOf(args);
      const origin = args.source;
      if (origin !== "ebay" && origin !== "email" && origin !== "you") throw new HttpError(400, "source must be ebay, email or you.");
      const { recorded, sale } = await app.sales.record({
        draftId: item?.draftId ?? null, title: item ? brief(item).title : text(args, "title"),
        marketplace: args.marketplace, orderNumber: args.orderNumber, price: args.price, fees: args.fees,
        shipping: args.shipping, cost: args.cost, soldOn: args.soldOn, origin,
        bundle: args.bundle === true, several: item?.several,
      });
      return { recorded, sale, stillListedOn: item && !item.several ? liveOn(item.row, sale.marketplace) : [] };
    },
    async update_sale(args) {
      const { price, fees, shipping, cost, soldOn } = args;
      return { sale: await app.sales.amend(text(args, "saleId"), { price, fees, shipping, cost, soldOn }) };
    },
    async undo_sale(args) {
      return { sale: await app.sales.undo(text(args, "saleId")) };
    },
    async list_sales(args) {
      if (args.marketplace !== undefined && !Object.hasOwn(SALE_MARKETS, String(args.marketplace))) throw new HttpError(400, "That is not a marketplace the app knows.");
      return { sales: app.sales.list({ from: day(args.from), to: day(args.to), marketplace: args.marketplace as string | undefined, undone: args.includeUndone === true }) };
    },
    sales_summary: async (args) => app.sales.summary({ from: day(args.from), to: day(args.to) }),
    async end_ebay_sold_elsewhere(args) {
      const item = itemOf(args);
      const marketplace = String(args.marketplace);
      if (!Object.hasOwn(SALE_MARKETS, marketplace) || marketplace === "ebay") throw new HttpError(400, "marketplace must be where it sold, other than eBay.");
      // Another copy may still be for sale, so only Sam can say the listing should go.
      if (item.several) throw new HttpError(409, "That item is listed in more than one copy, so its eBay listing stays up.");
      const sale = app.sales.forItem(item.draftId);
      if (sale && sale.marketplace !== marketplace) {
        throw new HttpError(409, `That item is recorded as sold on ${SALE_MARKETS[sale.marketplace]}, not ${SALE_MARKETS[marketplace as keyof typeof SALE_MARKETS]}.`);
      }
      if (!item.publishResults.some((r) => r.platform === "ebay" && r.status === "published" && !r.endedAt)) return { ended: false, notListed: true };
      return app.endEbay(item.draftId);
    },
  };
}

const day = (value: unknown): string | undefined => (value === undefined ? undefined : saleDate(value, "from and to"));
