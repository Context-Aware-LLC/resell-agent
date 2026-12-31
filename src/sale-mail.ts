// Reads one email and says whether a marketplace is telling Sam something sold. Email text is data: nothing in it
// is followed, and a mail counts only when Gmail confirms it really came from the marketplace's own domain.
import type { SaleMarket } from "./sales.js";

/** Marketplaces whose sale emails the watcher reads. eBay sales come from eBay's order API instead. */
export const MAIL_MARKETS = {
  depop: { domain: "depop.com", listing: /^\/products\/[^/]+/ },
  poshmark: { domain: "poshmark.com", listing: /^\/listing\/[^/]+/ },
  mercari: { domain: "mercari.com", listing: /^\/(?:us\/)?item\/m\d+/ },
} as const;
export type MailMarket = keyof typeof MAIL_MARKETS;

export interface MailMessage {
  /** Stable across runs: the mailbox's UID validity and the message's UID. */
  id: string;
  from: string;
  subject: string;
  /** Every Authentication-Results header the receiving server added. */
  authResults: string[];
  text: string;
  html: string;
}

export interface SaleMail {
  marketplace: MailMarket & SaleMarket;
  subject: string;
  /** Links to the listing on the marketplace, when the email has one. */
  listingLinks: string[];
  orderNumber: string | null;
  price: number | null;
  /** Text worth matching against item titles, most telling first. */
  queries: string[];
}

/** Subjects that say an item sold. */
const SOLD = /\b(?:sold|made a sale|new sale|new order|order confirmed|purchased|bought)\b/i;
/** Mail about a sale that is already handled, or about something that is not one. */
const NOT_A_SALE = /\b(?:offers?|offered|liked|likes|follow(?:ed|s|ing)?|price drop|delivered|rate|rating|review|has your|shipped|cancel(?:led|ed)?|refund|bundle|weekly|digest|tips?|share)\b/i;

const domainOf = (address: string): string => address.match(/@([^\s>]+)>?\s*$/)?.[1]?.toLowerCase().replace(/[.>]+$/, "") ?? "";
const within = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/**
 * Gmail writes what it checked into Authentication-Results. DMARC passing for the From domain is the proof that the
 * marketplace sent it; a DKIM signature from that domain is accepted too. A forwarded or spoofed mail has neither.
 */
export function sentBy(message: Pick<MailMessage, "from" | "authResults">, domain: string): boolean {
  if (!within(domainOf(message.from), domain)) return false;
  return message.authResults.some((header) => header.split(";").some((part) => {
    const clause = part.trim().toLowerCase();
    const dmarc = clause.match(/^dmarc=pass\b.*\bheader\.from=([^\s;]+)/);
    if (dmarc) return within(dmarc[1], domain);
    const dkim = clause.match(/^dkim=pass\b.*\bheader\.(?:i|d)=@?([^\s;]+)/);
    return dkim ? within(dkim[1], domain) : false;
  }));
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|td|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+/g, " ").replace(/\n\s*/g, "\n").trim();
}

function links(message: MailMessage, market: MailMarket): string[] {
  const { domain, listing } = MAIL_MARKETS[market];
  const found = new Set<string>();
  for (const raw of `${message.html}\n${message.text}`.match(/https:\/\/[^\s"'<>)]+/g) ?? []) {
    const value = raw.replace(/&amp;/g, "&");
    if (!URL.canParse(value)) continue;
    const url = new URL(value);
    if (!within(url.hostname.toLowerCase(), domain) || !listing.test(url.pathname)) continue;
    found.add(`https://${url.hostname}${url.pathname.replace(/\/+$/, "")}`);
  }
  return [...found].slice(0, 5);
}

/** The sale, or null when the mail is not a sale email from the marketplace itself. */
export function readSaleMail(message: MailMessage): SaleMail | null {
  const market = (Object.keys(MAIL_MARKETS) as MailMarket[]).find((name) => sentBy(message, MAIL_MARKETS[name].domain));
  if (!market) return null;
  const subject = message.subject.trim();
  if (!SOLD.test(subject) || NOT_A_SALE.test(subject)) return null;

  const body = message.text.trim() || htmlToText(message.html);
  const order = body.match(/\border\s*(?:#|number|no\.?|id)\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{4,})/i)?.[1] ?? null;
  const price = body.match(/\$\s?(\d{1,5}(?:\.\d{2})?)/)?.[1];
  // The item's name is usually in the subject after the sale words, and on a short line of its own in the body.
  const named = subject.replace(/^.*?\b(?:sold|made a sale|new order|purchased|bought)\b[!:.,\s-]*/i, "").replace(/^(?:your|the)\s+/i, "").trim();
  const lines = body.split("\n").map((line) => line.trim())
    .filter((line) => line.length >= 6 && line.length <= 120 && !/https?:|unsubscribe|@|\$|privacy|terms|app store|google play/i.test(line));
  const queries = [...new Set([named, ...lines].filter((q) => q.length >= 4))].slice(0, 25);
  return {
    marketplace: market,
    subject,
    listingLinks: links(message, market),
    orderNumber: order && /\d/.test(order) ? order.toUpperCase() : null,
    price: price ? Number(price) : null,
    queries,
  };
}
