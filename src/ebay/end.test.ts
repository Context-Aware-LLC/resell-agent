// Ending an eBay listing because the item sold elsewhere. Stubbed eBay. Run: npm test
import assert from "node:assert";

process.env.EBAY_ENV = "production";
process.env.EBAY_CLIENT_ID = "client";
process.env.EBAY_CLIENT_SECRET = "secret";
process.env.EBAY_USER_REFRESH_TOKEN = "refresh";

const { endEbayListing } = await import("./end.js");

let asked: string[] = [];
function stub(answer: (url: string, init: RequestInit) => Response): void {
  asked = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.endsWith("/identity/v1/oauth2/token")) return Response.json({ access_token: "t", expires_in: 7200 });
    const call = new Headers(init.headers).get("x-ebay-api-call-name");
    asked.push(`${init.method ?? "GET"} ${url.replace(/^https:\/\/[^/]+/, "")}${call ? ` ${call}` : ""}`);
    return answer(url, init);
  }) as typeof fetch;
}
const offer = (listing: object, status = "PUBLISHED") => Response.json({ offerId: "o1", status, listing });
const xml = (body: string) => new Response(`<?xml version="1.0"?><EndItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">${body}</EndItemResponse>`);

// A listing the app published: its offer is withdrawn.
stub((url) => (url.endsWith("/withdraw") ? Response.json({}) : offer({ listingId: "111", listingStatus: "ACTIVE", soldQuantity: 0 })));
assert.deepStrictEqual(await endEbayListing({ offerId: "o1", listingId: "111" }), { ended: true, already: false });
assert.deepStrictEqual(asked, ["GET /sell/inventory/v1/offer/o1", "POST /sell/inventory/v1/offer/o1/withdraw"]);

// It sold on eBay as well: nothing is withdrawn, and the caller hears it sold twice.
stub(() => offer({ listingId: "111", listingStatus: "OUT_OF_STOCK", soldQuantity: 1 }));
assert.deepStrictEqual(await endEbayListing({ offerId: "o1" }), { ended: false, soldOnEbay: true });
assert.deepStrictEqual(asked, ["GET /sell/inventory/v1/offer/o1"]);

// Already down: nothing to do.
stub(() => offer({}, "UNPUBLISHED"));
assert.deepStrictEqual(await endEbayListing({ offerId: "o1" }), { ended: true, already: true });

// A listing made on eBay itself ends through the Trading API.
stub((_url, init) => {
  assert.match(String(init.body), /<ItemID>222<\/ItemID><EndingReason>NotAvailable<\/EndingReason>/);
  return xml("<Ack>Success</Ack>");
});
assert.deepStrictEqual(await endEbayListing({ listingId: "222" }), { ended: true, already: false });
assert.deepStrictEqual(asked, ["POST /ws/api.dll EndItem"]);

stub(() => xml("<Ack>Failure</Ack><Errors><ErrorCode>1047</ErrorCode><ShortMessage>Auction already closed.</ShortMessage></Errors>"));
assert.deepStrictEqual(await endEbayListing({ listingId: "222" }), { ended: true, already: true }, "already ended is not a failure");

stub(() => xml("<Ack>Failure</Ack><Errors><ErrorCode>21916</ErrorCode><ShortMessage>Not your listing.</ShortMessage></Errors>"));
await assert.rejects(endEbayListing({ listingId: "222" }), /would not end listing 222: Not your listing/);

await assert.rejects(endEbayListing({ listingId: "abc" }), /no offer or item number/, "a listing number has to be digits");

console.log("end.test ok");
