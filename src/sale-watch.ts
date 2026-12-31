// The sale watcher's logic: when something sells, end its eBay listing and tell Sam at once where else it is still up.
// Mail, the app and alerts come in from outside (src/watch-sales.ts), so the tests can fake all three.
import { readFile, rename, writeFile } from "node:fs/promises";
import { readSaleMail, type MailMessage, type SaleMail } from "./sale-mail.js";
import { SALE_MARKETS, type SaleMarket } from "./sales.js";

export interface MailCursor { uidValidity: string; uid: number }

export interface Mailbox {
  /** Mail that arrived after `after`. With no cursor (the first run) it returns none, only where the mailbox stands. */
  arrivedAfter(after: MailCursor | null): Promise<{ messages: MailMessage[]; cursor: MailCursor | null }>;
}

/** Thrown by the app client when Resell Agent is not running. */
export class AppClosed extends Error {}

export interface AppClient {
  call(tool: string, args: Record<string, unknown>): Promise<any>;
}

export interface Alerts {
  send(subject: string, body: string): Promise<void>;
}

export interface WatchState {
  mail: MailCursor | null;
  /** eBay orders seen: false until the first look, which marks every order already there as seen. */
  ebaySeeded: boolean;
  /** Mail ids and eBay order lines already handled, newest last. */
  handled: string[];
}

export interface WatchOptions {
  mailbox: Mailbox;
  app: AppClient;
  alerts: Alerts;
  /** End the eBay listing of an item that sold elsewhere. On unless SALE_WATCH_END_EBAY=0. */
  endEbay: boolean;
  /** Look at eBay orders too. */
  ebay: boolean;
  /** Say what would happen, and change nothing. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

const KEEP_HANDLED = 2_000;

export async function readWatchState(path: string): Promise<WatchState> {
  try {
    const stored = JSON.parse(await readFile(path, "utf8"));
    return {
      mail: stored?.mail && typeof stored.mail.uidValidity === "string" && Number.isInteger(stored.mail.uid) ? stored.mail : null,
      ebaySeeded: stored?.ebaySeeded === true,
      handled: Array.isArray(stored?.handled) ? stored.handled.filter((id: unknown) => typeof id === "string") : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`The watcher's state file (${path}) can't be read. Move it aside to start fresh.`);
    return { mail: null, ebaySeeded: false, handled: [] };
  }
}

export async function writeWatchState(path: string, state: WatchState): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, JSON.stringify({ ...state, handled: state.handled.slice(-KEEP_HANDLED) }, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temporary, path);
}

interface Market { platform: string; state: string; url?: string }
const name = (market: string) => SALE_MARKETS[market as SaleMarket] ?? market;
const where = (markets: Market[]) => markets.map((m) => `- ${name(m.platform)}: ${m.url ?? "no link saved, find it in your listings"}`).join("\n");

/** One look at the mailbox and eBay. Returns the state to save. */
export async function checkOnce(state: WatchState, options: WatchOptions): Promise<WatchState> {
  const log = options.log ?? (() => undefined);
  const handled = new Set(state.handled);
  const next: WatchState = { ...state, handled: [...state.handled] };
  const done = (id: string) => { handled.add(id); next.handled.push(id); };

  const { messages, cursor } = await options.mailbox.arrivedAfter(state.mail);
  for (const message of messages) {
    if (handled.has(message.id)) continue;
    const sale = readSaleMail(message);
    if (sale) await onMailSale(sale, options, log);
    else log(`Not a sale email: "${message.subject.slice(0, 80)}"`);
    done(message.id);
  }
  next.mail = cursor;

  if (options.ebay) {
    let lines: any[] | null = null;
    try {
      lines = (await options.app.call("ebay_orders", { days: 2 })).orders ?? [];
    } catch (error) {
      log(`eBay orders not read: ${error instanceof Error ? error.message : error}`);
    }
    for (const line of lines ?? []) {
      const id = `ebay:${line.orderNumber}:${line.listingId ?? line.title}`;
      if (handled.has(id)) continue;
      // An unpaid order may still be paid, so it is looked at again until it is a sale or gone.
      if (next.ebaySeeded && line.notASale) continue;
      if (next.ebaySeeded) await onEbaySale(line, options, log);
      done(id);
    }
    if (lines) next.ebaySeeded = true;
  }
  return next;
}

/** The item a sale email is about, when only one item can be it; and the likeliest ones otherwise. */
async function matchItem(sale: SaleMail, app: AppClient): Promise<{ itemId: string | null; maybe: any[] }> {
  let maybe: any[] = [];
  for (const query of [...sale.listingLinks, ...sale.queries]) {
    const found = await app.call("find_item", { query, ...(sale.price ? { price: sale.price } : {}) });
    if (found.certainItemId) return { itemId: found.certainItemId, maybe: [] };
    if (!maybe.length && found.matches?.length) maybe = found.matches.slice(0, 3);
  }
  return { itemId: null, maybe };
}

async function onMailSale(sale: SaleMail, options: WatchOptions, log: (line: string) => void): Promise<void> {
  const market = name(sale.marketplace);
  log(`Sale email from ${market}: "${sale.subject}"`);
  let match: { itemId: string | null; maybe: any[] };
  try {
    match = await matchItem(sale, options.app);
  } catch (error) {
    const why = error instanceof AppClosed ? "Resell Agent was closed" : `Resell Agent answered: ${error instanceof Error ? error.message : error}`;
    await alert(options, log, `Sold on ${market}: delist it everywhere else`,
      `${market} says: "${sale.subject}"\n\n${why}, so I couldn't tell which item it is or end anything. Delist it on your other marketplaces now.`);
    return;
  }

  if (!match.itemId) {
    const guesses = match.maybe.map((m) => `- ${m.title}${m.listedOn?.length ? ` (up on ${m.listedOn.map((l: any) => name(l.marketplace)).join(", ")})` : ""}`).join("\n");
    await alert(options, log, `Sold on ${market}: delist it everywhere else`,
      `${market} says: "${sale.subject}"\n\nI couldn't tell for sure which item this is, so nothing was ended.` +
      (guesses ? `\n\nIt may be one of these:\n${guesses}` : "") +
      (sale.listingLinks[0] ? `\n\nThe ${market} listing: ${sale.listingLinks[0]}` : ""));
    return;
  }
  await onSold(match.itemId, sale.marketplace, sale, options, log);
}

async function onEbaySale(line: any, options: WatchOptions, log: (line: string) => void): Promise<void> {
  log(`eBay order ${line.orderNumber}: "${line.title}"`);
  if (!line.itemId) {
    await alert(options, log, "Sold on eBay: delist it everywhere else",
      `eBay order ${line.orderNumber}: "${line.title}"\n\nThis listing isn't tied to an item in Resell Agent, so I can't tell where else it's up. Check your other marketplaces.`);
    return;
  }
  await onSold(line.itemId, "ebay", { orderNumber: line.orderNumber, price: line.price, fees: line.fees, soldOn: line.soldOn, bundle: line.bundle }, options, log);
}

async function onSold(
  itemId: string, marketplace: SaleMarket,
  sale: { orderNumber: string | null; price: number | null; fees?: number | null; soldOn?: string; bundle?: boolean },
  options: WatchOptions, log: (line: string) => void,
): Promise<void> {
  const market = name(marketplace);
  const item = await options.app.call("get_item", { itemId });
  const title = item.title as string;

  if (item.sold && item.sold.marketplace !== marketplace) {
    await alert(options, log, `Sold twice: ${title}`,
      `"${title}" sold on ${market}, but it is already recorded as sold on ${name(item.sold.marketplace)} on ${item.sold.soldOn}. One of the two orders has to be cancelled.`);
    return;
  }

  const notes: string[] = [];
  if (sale.orderNumber && !item.sold && !options.dryRun) {
    try {
      await options.app.call("record_sale", {
        itemId, marketplace, orderNumber: sale.orderNumber, source: marketplace === "ebay" ? "ebay" : "email",
        ...(sale.price ? { price: sale.price } : {}), ...(sale.fees != null ? { fees: sale.fees } : {}),
        ...(sale.soldOn ? { soldOn: sale.soldOn } : {}), ...(sale.bundle ? { bundle: true } : {}),
      });
    } catch (error) {
      log(`Sale not recorded: ${error instanceof Error ? error.message : error}`);
    }
  }

  const others: Market[] = (item.marketplaces ?? []).filter((m: Market) => m.state === "published" && m.platform !== marketplace);
  const left = others.filter((m) => m.platform !== "ebay");
  const onEbay = others.find((m) => m.platform === "ebay");
  if (onEbay) {
    if (!options.endEbay) left.unshift(onEbay);
    else if (options.dryRun) notes.push("Dry run: the eBay listing would have been ended.");
    else {
      try {
        const outcome = await options.app.call("end_ebay_sold_elsewhere", { itemId, marketplace });
        if (outcome.soldOnEbay) {
          await alert(options, log, `Sold twice: ${title}`,
            `"${title}" sold on ${market}, and it has also sold on eBay. One of the two orders has to be cancelled.` + (left.length ? `\n\nStill up on:\n${where(left)}` : ""));
          return;
        }
        notes.push(outcome.notListed ? "" : `I ended the eBay listing${outcome.already ? " (it had already ended)" : ""}.`);
      } catch (error) {
        left.unshift(onEbay);
        notes.push(`I couldn't end the eBay listing: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  const said = notes.filter(Boolean).join("\n");
  if (!left.length) {
    if (said) await alert(options, log, `Sold on ${market}: ${title}`, `"${title}" sold on ${market}.\n\n${said}\n\nIt isn't listed anywhere else.`);
    else log(`"${title}" isn't listed anywhere else.`);
    return;
  }
  await alert(options, log, `Delist now: ${title} sold on ${market}`,
    `"${title}" sold on ${market}.` + (said ? `\n\n${said}` : "") + `\n\nStill up on:\n${where(left)}`);
}

async function alert(options: WatchOptions, log: (line: string) => void, subject: string, body: string): Promise<void> {
  log(`Alert: ${subject}`);
  if (options.dryRun) {
    log(body);
    return;
  }
  await options.alerts.send(subject, body);
}
