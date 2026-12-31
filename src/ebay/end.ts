// Ends one of Sam's eBay listings because the item sold somewhere else. The one eBay change the sale watcher makes.
import { XMLParser } from "fast-xml-parser";
import { cfg } from "../config.js";
import { getUserToken } from "./auth.js";
import { ebayFetch, offerStock } from "./sell.js";

export type EndOutcome =
  /** The listing is down now: ended by this call, or already ended. */
  | { ended: true; already: boolean }
  /** It sold on eBay too: two buyers have the same item, and Sam has to cancel one. */
  | { ended: false; soldOnEbay: true };

const parser = new XMLParser({ parseTagValue: false, removeNSPrefix: true, isArray: (name) => name === "Errors" });

/** eBay's code for "the listing has already ended" (1047), which leaves nothing to do. */
const ALREADY_ENDED = new Set(["1047"]);

/**
 * A listing the app published has an offer, and eBay wants those withdrawn through the Inventory API.
 * One made on eBay itself (brought in with import_ebay) has only an item number, so it ends through the Trading API.
 */
export async function endEbayListing(listing: { offerId?: string; listingId?: string }): Promise<EndOutcome> {
  if (listing.offerId) {
    const stock = await offerStock(listing.offerId);
    if (stock === "sold") return { ended: false, soldOnEbay: true };
    if (stock === "ended") return { ended: true, already: true };
    await ebayFetch(`/sell/inventory/v1/offer/${encodeURIComponent(listing.offerId)}/withdraw`, { method: "POST" });
    return { ended: true, already: false };
  }
  const listingId = listing.listingId ?? "";
  if (!/^\d+$/.test(listingId)) throw new Error("This eBay listing has no offer or item number to end it by.");
  return endItem(listingId);
}

async function endItem(listingId: string): Promise<EndOutcome> {
  const response = await fetch(`${cfg.apiBase}/ws/api.dll`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      "X-EBAY-API-CALL-NAME": "EndItem",
      "X-EBAY-API-SITEID": "0",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489",
      "X-EBAY-API-IAF-TOKEN": await getUserToken(),
    },
    body: '<?xml version="1.0" encoding="utf-8"?><EndItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">' +
      `<ItemID>${listingId}</ItemID><EndingReason>NotAvailable</EndingReason></EndItemRequest>`,
  });
  if (!response.ok) throw new Error(`eBay EndItem HTTP ${response.status}`);
  const result = parser.parse(await response.text())?.EndItemResponse;
  if (result?.Ack === "Success" || result?.Ack === "Warning") return { ended: true, already: false };
  const errors: any[] = result?.Errors ?? [];
  // A listing that ended because it sold on eBay says so in the same error; the caller checks orders for that.
  if (errors.length && errors.every((error) => ALREADY_ENDED.has(String(error.ErrorCode)))) return { ended: true, already: true };
  const said = errors.map((error) => error.ShortMessage).filter(Boolean).join("; ");
  throw new Error(`eBay would not end listing ${listingId}${said ? `: ${said}` : ""}.`);
}
