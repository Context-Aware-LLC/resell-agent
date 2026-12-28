import { XMLParser } from "fast-xml-parser";
import { cfg } from "../config.js";
import { getUserToken } from "./auth.js";

/** What buyers see on a listing now. A field eBay did not return is undefined. */
export interface LiveListing {
  title?: string;
  description?: string;
  /** The regular price, not a temporary sale price. */
  price?: number;
  categoryId?: string;
  /** The whole path, parts joined by ":". */
  categoryName?: string;
  conditionId?: string;
  /** Copies still for sale. */
  quantity: number;
  specifics?: Record<string, string[]>;
  weightLb?: number;
  imageUrls: string[];
  fulfillmentPolicyId?: string;
  paymentPolicyId?: string;
  returnPolicyId?: string;
}

const parser = new XMLParser({
  parseTagValue: false,
  removeNSPrefix: true,
  isArray: (name) => ["NameValueList", "Value", "PictureURL", "Item"].includes(name),
});

// eBay writes amounts and weights as <Tag unit="...">1</Tag>.
const text = (node: any): string | undefined => {
  const value = node && typeof node === "object" ? node["#text"] : node;
  return value === undefined || value === "" ? undefined : String(value);
};

/** One Trading API read. Undefined when eBay refuses or can't be read. */
async function tradingRead(call: "GetItem" | "GetMyeBaySelling", fields: string): Promise<any> {
  const response = await fetch(`${cfg.apiBase}/ws/api.dll`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      "X-EBAY-API-CALL-NAME": call,
      "X-EBAY-API-SITEID": "0",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489",
      "X-EBAY-API-IAF-TOKEN": await getUserToken(),
    },
    body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents">${fields}</${call}Request>`,
  });
  const result = response.ok ? parser.parse(await response.text())[`${call}Response`] : undefined;
  return result?.Ack === "Success" || result?.Ack === "Warning" ? result : undefined;
}

/** Every listing for sale now, however it was made. */
export async function activeListings(): Promise<{ listingId: string; title: string; price: number | null }[]> {
  const found: { listingId: string; title: string; price: number | null }[] = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const result = await tradingRead("GetMyeBaySelling",
      `<ActiveList><Include>true</Include><Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></ActiveList>`);
    if (!result) throw new Error("Could not read your eBay listings. Try again.");
    pages = Number(result.ActiveList?.PaginationResult?.TotalNumberOfPages) || 1;
    for (const item of result.ActiveList?.ItemArray?.Item ?? []) {
      const price = Number(text(item.SellingStatus?.CurrentPrice) ?? text(item.BuyItNowPrice) ?? NaN);
      found.push({ listingId: String(item.ItemID), title: text(item.Title) ?? "", price: Number.isFinite(price) ? price : null });
    }
  }
  return found;
}

/** Reads the listing itself. The Inventory API can't: it returns what it was last sent, not edits made on eBay. */
export async function readLiveListing(listingId: string): Promise<LiveListing> {
  if (!/^\d+$/.test(listingId)) throw new Error("Invalid eBay listing ID");
  const result = await tradingRead("GetItem",
    `<ItemID>${listingId}</ItemID><DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics>`);
  const item = result?.Item?.[0];
  // Without the live values an update could undo edits made on eBay, so there is no falling back.
  if (text(item?.ItemID) !== listingId) {
    throw new Error("Could not read the live eBay listing, so nothing was changed. Try again.");
  }
  const amount = (node: any) => (text(node) === undefined ? undefined : Number(text(node)));
  const pack = item.ShippingPackageDetails;
  const pounds = (amount(pack?.WeightMajor) ?? 0) + (amount(pack?.WeightMinor) ?? 0) / 16;
  const specifics = (item.ItemSpecifics?.NameValueList ?? [])
    .filter((pair: any) => pair.Source !== "Product" && pair.Value?.length)
    .map((pair: any) => [String(pair.Name), pair.Value.map(String)]);
  const profiles = item.SellerProfiles;
  return {
    title: text(item.Title),
    description: text(item.Description),
    price: amount(item.SellingStatus?.PromotionalSaleDetails?.OriginalPrice) ?? amount(item.StartPrice),
    categoryId: text(item.PrimaryCategory?.CategoryID),
    categoryName: text(item.PrimaryCategory?.CategoryName),
    conditionId: text(item.ConditionID),
    quantity: (amount(item.Quantity) ?? 1) - (amount(item.SellingStatus?.QuantitySold) ?? 0),
    specifics: specifics.length ? Object.fromEntries(specifics) : undefined,
    weightLb: pounds || undefined,
    imageUrls: (item.PictureDetails?.PictureURL ?? []).map(String),
    fulfillmentPolicyId: text(profiles?.SellerShippingProfile?.ShippingProfileID),
    paymentPolicyId: text(profiles?.SellerPaymentProfile?.PaymentProfileID),
    returnPolicyId: text(profiles?.SellerReturnProfile?.ReturnProfileID),
  };
}
