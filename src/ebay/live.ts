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
  isArray: (name) => ["NameValueList", "Value", "PictureURL", "Errors"].includes(name),
});

// eBay writes amounts and weights as <Tag unit="...">1</Tag>.
const text = (node: any): string | undefined => {
  const value = node && typeof node === "object" ? node["#text"] : node;
  return value === undefined || value === "" ? undefined : String(value);
};

/** Reads the listing itself. The Inventory API can't: it returns what it was last sent, not edits made on eBay. */
export async function readLiveListing(listingId: string): Promise<LiveListing> {
  if (!/^\d+$/.test(listingId)) throw new Error("Invalid eBay listing ID");
  const response = await fetch(`${cfg.apiBase}/ws/api.dll`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "Content-Type": "text/xml; charset=utf-8",
      "X-EBAY-API-CALL-NAME": "GetItem",
      "X-EBAY-API-SITEID": "0",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489",
      "X-EBAY-API-IAF-TOKEN": await getUserToken(),
    },
    body: `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${listingId}</ItemID>` +
      "<DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics></GetItemRequest>",
  });
  const result = response.ok ? parser.parse(await response.text()).GetItemResponse : undefined;
  const item = result?.Item;
  // Without the live values an update could undo edits made on eBay, so there is no falling back.
  if ((result?.Ack !== "Success" && result?.Ack !== "Warning") || text(item?.ItemID) !== listingId) {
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
    specifics: specifics.length ? Object.fromEntries(specifics) : undefined,
    weightLb: pounds || undefined,
    imageUrls: (item.PictureDetails?.PictureURL ?? []).map(String),
    fulfillmentPolicyId: text(profiles?.SellerShippingProfile?.ShippingProfileID),
    paymentPolicyId: text(profiles?.SellerPaymentProfile?.PaymentProfileID),
    returnPolicyId: text(profiles?.SellerReturnProfile?.ReturnProfileID),
  };
}
