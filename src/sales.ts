// The sales record: one file, sales.json, apart from the items, so deleting an item never loses its sale.
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { HttpError } from "./photo-store.js";

/** Everywhere a sale can happen, which is more than the app drafts for. */
export const SALE_MARKETS = {
  ebay: "eBay", poshmark: "Poshmark", depop: "Depop", offerup: "OfferUp", nextdoor: "Nextdoor", mercari: "Mercari",
  facebook: "Facebook Marketplace", etsy: "Etsy", vinted: "Vinted", grailed: "Grailed", whatnot: "Whatnot", other: "Other",
} as const;
export type SaleMarket = keyof typeof SALE_MARKETS;
export type SaleOrigin = "ebay" | "email" | "you";

export interface Sale {
  id: string;
  /** Null for something sold that was never an item here. */
  draftId: string | null;
  title: string;
  marketplace: SaleMarket;
  orderNumber: string | null;
  price: number;
  /** Null means not known, which is not the same as none. */
  fees: number | null;
  shipping: number | null;
  /** What Sam paid for the item. */
  cost: number | null;
  /** YYYY-MM-DD */
  soldOn: string;
  origin: SaleOrigin;
  recordedAt: string;
  undoneAt?: string;
}

export interface SalesTotals {
  count: number;
  sales: number;
  fees: number;
  shipping: number;
  cost: number;
  /** Sales less the fees, shipping and cost that are known. */
  net: number;
  /** How many sales lack each number, so `net` is read as the most it can be. */
  missing: { fees: number; shipping: number; cost: number };
}

export interface SalesSummary extends SalesTotals {
  from: string | null;
  to: string | null;
  byMarketplace: Partial<Record<SaleMarket, SalesTotals>>;
}

const bad = (message: string) => new HttpError(400, message);
const cents = (n: number) => Math.round(n * 100) / 100;

function money(value: unknown, label: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1_000_000) throw bad(`${label} must be an amount in dollars.`);
  return cents(n);
}

export function saleDate(value: unknown, label = "The sold date"): string {
  const ok = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value);
  if (!ok) throw bad(`${label} must be a date like 2026-12-31.`);
  return value as string;
}

/** The computer's own calendar day, which is the day Sam means. */
export function localDay(at = new Date()): string {
  return [at.getFullYear(), String(at.getMonth() + 1).padStart(2, "0"), String(at.getDate()).padStart(2, "0")].join("-");
}

function orderNumberOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > 100) throw bad("The order number must be short text.");
  return value.replace(/\s+/g, "").replace(/^#/, "").toUpperCase() || null;
}

export interface SaleInput {
  draftId: string | null;
  title: string;
  marketplace?: unknown;
  orderNumber?: unknown;
  price?: unknown;
  fees?: unknown;
  shipping?: unknown;
  cost?: unknown;
  soldOn?: unknown;
  origin: SaleOrigin;
  /** The order held several items, and this is another one of them. */
  bundle?: boolean;
  /** This item is listed in more than one copy, so a second sale of it is real. */
  several?: boolean;
}

export interface SalesStore {
  /** Newest first. */
  list(options?: { from?: string; to?: string; marketplace?: string; undone?: boolean }): Sale[];
  forItem(draftId: string): Sale | null;
  byOrder(marketplace: SaleMarket, orderNumber: string): Sale[];
  /** `recorded: false` means this very sale was already there, and nothing changed. */
  record(input: SaleInput): Promise<{ recorded: boolean; sale: Sale }>;
  amend(id: string, changes: Record<string, unknown>): Promise<Sale>;
  undo(id: string): Promise<Sale>;
  summary(options?: { from?: string; to?: string }): SalesSummary;
}

function totals(sales: Sale[]): SalesTotals {
  const sum = (key: "price" | "fees" | "shipping" | "cost") => cents(sales.reduce((all, sale) => all + (sale[key] ?? 0), 0));
  const without = (key: "fees" | "shipping" | "cost") => sales.filter((sale) => sale[key] === null).length;
  const out = { count: sales.length, sales: sum("price"), fees: sum("fees"), shipping: sum("shipping"), cost: sum("cost") };
  return {
    ...out,
    net: cents(out.sales - out.fees - out.shipping - out.cost),
    missing: { fees: without("fees"), shipping: without("shipping"), cost: without("cost") },
  };
}

export async function openSales(path: string): Promise<SalesStore> {
  let sales: Sale[] = [];
  /** An unreadable file is kept as it is: writing over it would lose every sale. */
  let broken: string | null = null;
  try {
    const stored = JSON.parse(await readFile(path, "utf8")) as { sales?: unknown };
    if (!Array.isArray(stored?.sales)) throw new Error("it holds no list of sales");
    sales = stored.sales as Sale[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      broken = `The sales record (${path}) can't be read: ${error instanceof Error ? error.message : error}. It was left as it is.`;
      console.warn(broken);
    }
  }
  const usable = () => { if (broken) throw new HttpError(500, broken); };
  const live = () => { usable(); return sales.filter((sale) => !sale.undoneAt); };

  // One change at a time, and memory follows the file: a failed write leaves neither changed.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = last.then(work);
    last = run.catch(() => undefined);
    return run;
  };
  const save = async (next: Sale[]) => {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ sales: next }, null, 2), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    sales = next;
  };
  const change = (id: string, edit: (sale: Sale) => Sale) => inTurn(async () => {
    usable();
    const before = sales.find((sale) => sale.id === id);
    if (!before) throw new HttpError(404, "There is no such sale.");
    const after = edit(before);
    if (after !== before) await save(sales.map((sale) => (sale === before ? after : sale)));
    return after;
  });

  const between = (rows: Sale[], from?: string, to?: string) => {
    if (from) saleDate(from, "from");
    if (to) saleDate(to, "to");
    return rows.filter((sale) => (!from || sale.soldOn >= from) && (!to || sale.soldOn <= to));
  };

  return {
    list({ from, to, marketplace, undone } = {}) {
      usable();
      return between(undone ? sales : live(), from, to)
        .filter((sale) => !marketplace || sale.marketplace === marketplace)
        .sort((a, b) => b.soldOn.localeCompare(a.soldOn) || b.recordedAt.localeCompare(a.recordedAt));
    },
    forItem: (draftId) => (broken ? null : sales.find((sale) => sale.draftId === draftId && !sale.undoneAt) ?? null),
    byOrder: (marketplace, orderNumber) => live().filter((sale) => sale.marketplace === marketplace && sale.orderNumber === orderNumberOf(orderNumber)),
    record: (input) => inTurn(async () => {
      usable();
      const marketplace = input.marketplace as SaleMarket;
      if (typeof marketplace !== "string" || !Object.hasOwn(SALE_MARKETS, marketplace)) {
        throw bad(`marketplace must be one of: ${Object.keys(SALE_MARKETS).join(", ")}.`);
      }
      const title = input.title.trim().slice(0, 300);
      if (!title) throw bad("Name what was sold.");
      const price = money(input.price, "The sale price");
      if (!price) throw bad("Give the sale price in dollars.");
      const orderNumber = orderNumberOf(input.orderNumber);
      if (!orderNumber && input.origin !== "you") throw bad("Give the order number: it is what stops a sale from being counted twice.");
      const soldOn = input.soldOn === undefined || input.soldOn === "" ? localDay() : saleDate(input.soldOn);

      if (orderNumber) {
        const same = sales.filter((sale) => sale.marketplace === marketplace && sale.orderNumber === orderNumber);
        const again = same.find((sale) => !sale.undoneAt && sale.draftId === input.draftId && (input.draftId || !input.bundle || sale.title === title));
        if (again) return { recorded: false, sale: again };
        const active = same.find((sale) => !sale.undoneAt);
        if (active && !input.bundle) {
          throw new HttpError(409, `Order ${orderNumber} is already recorded for "${active.title}". If this item was in the same order, say it is a bundle.`);
        }
        // Sam undid it, so an agent reading the same email the next night must not bring it back.
        if (input.origin !== "you" && same.some((sale) => sale.undoneAt && sale.draftId === input.draftId)) {
          throw new HttpError(409, `This sale (order ${orderNumber}) was recorded before and undone. Ask Sam; it can be recorded again in the app.`);
        }
      }
      const earlier = input.draftId && !input.several ? sales.find((sale) => sale.draftId === input.draftId && !sale.undoneAt) : undefined;
      if (earlier) {
        throw new HttpError(409, `"${earlier.title}" is already recorded as sold on ${SALE_MARKETS[earlier.marketplace]} on ${earlier.soldOn}. If that one is wrong, undo it first.`);
      }
      const sale: Sale = {
        id: randomUUID(), draftId: input.draftId, title, marketplace, orderNumber, price,
        fees: money(input.fees, "Fees"), shipping: money(input.shipping, "Shipping"), cost: money(input.cost, "What you paid"),
        soldOn, origin: input.origin, recordedAt: new Date().toISOString(),
      };
      await save([...sales, sale]);
      return { recorded: true, sale };
    }),
    amend: (id, changes) => change(id, (sale) => {
      if (sale.undoneAt) throw new HttpError(409, "That sale was undone.");
      const next = { ...sale };
      if (changes.price !== undefined) next.price = money(changes.price, "The sale price") || sale.price;
      if (changes.fees !== undefined) next.fees = money(changes.fees, "Fees");
      if (changes.shipping !== undefined) next.shipping = money(changes.shipping, "Shipping");
      if (changes.cost !== undefined) next.cost = money(changes.cost, "What you paid");
      if (changes.soldOn !== undefined) next.soldOn = saleDate(changes.soldOn);
      return next;
    }),
    undo: (id) => change(id, (sale) => (sale.undoneAt ? sale : { ...sale, undoneAt: new Date().toISOString() })),
    summary({ from, to } = {}) {
      const rows = between(live(), from, to);
      const byMarketplace: SalesSummary["byMarketplace"] = {};
      for (const market of new Set(rows.map((sale) => sale.marketplace))) byMarketplace[market] = totals(rows.filter((sale) => sale.marketplace === market));
      return { from: from ?? null, to: to ?? null, ...totals(rows), byMarketplace };
    },
  };
}
