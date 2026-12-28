import { XMLParser } from "fast-xml-parser";
import { cfg } from "../config.js";

type Xml = {
  [field: string]: Xml | Xml[] | string | undefined;
};

const parser = new XMLParser({
  parseTagValue: false,
  processEntities: false,
  removeNSPrefix: true,
  isArray: (name) => name === "BestOffer" || name === "Errors",
});

export interface EbayActivity {
  watchers: number | null;
  offersEnabled: boolean | null;
  pendingOfferIds: string[] | null;
  /** When the listing went up. */
  postedAt: string | null;
  /** Copies still for sale. */
  quantity: number | null;
}

async function tradingCall(
  apiBase: string, token: string, call: "GetItem" | "GetBestOffers", fields: string,
): Promise<Xml> {
  const response = await fetch(`${apiBase}/ws/api.dll`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      "X-EBAY-API-CALL-NAME": call,
      "X-EBAY-API-SITEID": "0",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489",
      "X-EBAY-API-IAF-TOKEN": token,
    },
    body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents">${fields}</${call}Request>`,
  });
  if (!response.ok) throw new Error(`eBay ${call} HTTP ${response.status}`);
  const xml = await response.text();
  const result = parser.parse(xml)[`${call}Response`] as Xml | undefined;
  if (result?.Ack === "Success" || result?.Ack === "Warning") return result;
  const errors = result?.Errors as Xml[] | undefined;
  if (call === "GetBestOffers" && errors?.length && errors.every((error) => error.ErrorCode === "21549")) {
    return {};
  }
  throw new Error(`eBay ${call} failed`);
}

function count(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function pendingOffers(apiBase: string, token: string, itemField: string): Promise<string[]> {
  const ids = new Set<string>();
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const result = await tradingCall(apiBase, token, "GetBestOffers",
      `${itemField}<BestOfferStatus>Active</BestOfferStatus><Pagination><EntriesPerPage>100</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>`);
    const offers = (result.BestOfferArray as Xml | undefined)?.BestOffer as Xml[] | undefined;
    for (const offer of offers ?? []) {
      const isBuyerOffer = offer.BestOfferCodeType === "BuyerBestOffer" || offer.BestOfferCodeType === "BuyerCounterOffer";
      if (isBuyerOffer && offer.Status === "Active" && typeof offer.BestOfferID === "string") {
        ids.add(offer.BestOfferID);
      }
    }
    const pagination = result.PaginationResult as Xml | undefined;
    pages = count(pagination?.TotalNumberOfPages) ?? 1;
  }
  return [...ids];
}

export async function readEbayActivity(listingId: string, token: string, apiBase = cfg.apiBase): Promise<EbayActivity> {
  if (!/^\d+$/.test(listingId)) throw new Error("Invalid eBay listing ID");
  const itemField = `<ItemID>${listingId}</ItemID>`;
  const result = await tradingCall(apiBase, token, "GetItem", itemField + "<IncludeWatchCount>true</IncludeWatchCount>" +
    "<OutputSelector>Item.ItemID</OutputSelector><OutputSelector>Item.WatchCount</OutputSelector>" +
    "<OutputSelector>Item.BestOfferDetails</OutputSelector><OutputSelector>Item.SellingStatus.ListingStatus</OutputSelector>" +
    "<OutputSelector>Item.SellingStatus.QuantitySold</OutputSelector><OutputSelector>Item.Quantity</OutputSelector>" +
    "<OutputSelector>Item.ListingDetails.StartTime</OutputSelector>");
  const item = result.Item as Xml | undefined;
  if (item?.ItemID !== listingId) throw new Error("eBay returned an unexpected listing ID");
  const selling = item.SellingStatus as Xml | undefined;
  const started = (item.ListingDetails as Xml | undefined)?.StartTime;
  const postedAt = typeof started === "string" && Number.isFinite(Date.parse(started)) ? started : null;
  if (selling?.ListingStatus !== "Active") return { watchers: null, offersEnabled: null, pendingOfferIds: null, postedAt, quantity: null };
  const total = count(item.Quantity);
  const quantity = total === null ? null : Math.max(0, total - (count(selling.QuantitySold) ?? 0));
  const watchers = count(item.WatchCount);
  const details = item.BestOfferDetails as Xml | undefined;
  const enabled = details?.BestOfferEnabled;
  const offersEnabled = enabled === "true" || enabled === "1" ? true : enabled === "false" || enabled === "0" ? false : null;
  const needsOffers = offersEnabled || (count(details?.BestOfferCount) ?? 0) > 0;
  const pendingOfferIds = needsOffers ? await pendingOffers(apiBase, token, itemField).catch(() => null) : [];
  return { watchers, offersEnabled, pendingOfferIds, postedAt, quantity };
}
