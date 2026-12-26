// Listens on an ephemeral port and closes cleanly. No Electron, photos, or network APIs.
import assert from "node:assert";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "resell-agent-gui-server-"));
process.env.GUI_DATA_DIR = dir;
process.env.GUI_ALLOW_REMOTE = "";
process.env.GUI_HOST = "";
process.env.EBAY_ENV = "sandbox";
process.env.EBAY_CLIENT_ID = "fixture-id";
process.env.EBAY_CLIENT_SECRET = "fixture-secret";
process.env.EBAY_USER_REFRESH_TOKEN = "fixture-refresh";

const shoeId = "12345678-1234-1234-1234-123456789012";
await mkdir(join(dir, shoeId));
await writeFile(join(dir, shoeId, "draft.json"), JSON.stringify({
  createdAt: new Date().toISOString(), photos: [],
  publishResults: [{ platform: "ebay", status: "published", listingId: "12345", env: "sandbox" }],
  draft: {
    attributes: { category: "Pumps", size: "37.5", dimensions: "11 x 4 x 5 in (estimate)", shippingWeightLb: 2.5 },
    listings: [],
  },
}));

const { startGui } = await import("./gui.js");
const handle = await startGui(0);
const realFetch = globalThis.fetch;
const ebayCalls: string[] = [];
globalThis.fetch = async (input, options) => {
  if (typeof input !== "string" || !input.startsWith("https://api.sandbox.ebay.com/")) return realFetch(input, options);
  if (input.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-token", expires_in: 7200 });
  const headers = new Headers(options?.headers);
  assert.equal(headers.get("X-EBAY-API-IAF-TOKEN"), "fixture-token");
  const call = headers.get("X-EBAY-API-CALL-NAME");
  assert.match(String(options?.body), /<ItemID>12345<\/ItemID>/);
  ebayCalls.push(call!);
  if (call === "GetItem") {
    assert.match(String(options?.body), /<IncludeWatchCount>true<\/IncludeWatchCount>/);
    return new Response(`<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
      <Item><ItemID>12345</ItemID><WatchCount>2</WatchCount><BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>
      <SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus></Item></GetItemResponse>`);
  }
  assert.equal(call, "GetBestOffers");
  return new Response(`<GetBestOffersResponse><Ack>Success</Ack><BestOfferArray>
    <BestOffer><BestOfferID>123</BestOfferID><BestOfferCodeType>BuyerBestOffer</BestOfferCodeType><Status>Active</Status></BestOffer>
    <BestOffer><BestOfferID>456</BestOfferID><BestOfferCodeType>SellerCounterOffer</BestOfferCodeType><Status>Active</Status></BestOffer>
  </BestOfferArray></GetBestOffersResponse>`);
};

try {
  assert.match(handle.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(handle.host, "127.0.0.1");
  assert.ok(handle.port > 0);
  const response = await fetch(handle.url);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /resell/i);
  // Drafting covers every market; publishing starts with only those that have an API (Sam, 2026-12-18).
  const checked = (name: string) => [...html.matchAll(new RegExp(`name="${name}" value="(\\w+)"( checked)?`, "g"))].map((m) => `${m[1]}:${m[2] ? "on" : "off"}`).sort();
  assert.deepEqual(checked("platforms"), ["depop:on", "ebay:on", "poshmark:on"]);
  assert.deepEqual(checked("publish-platforms"), ["depop:off", "ebay:on", "poshmark:off"]);
  // The item and its marketplace cards are on separate pages.
  const page = (view: string) => [...html.matchAll(new RegExp(`data-view="${view}"[\\s\\S]*?(?=data-view=|</main>)`, "g"))].map((m) => m[0]).join("");
  for (const id of ["draft-photos", "item-general", "item-fields", "sold-searches"]) assert.match(page("item"), new RegExp(`id="${id}"`));
  for (const id of ["listing-cards", "ebay-section", "publish-all", "drafts-list"]) assert.match(page("drafts"), new RegExp(`id="${id}"`));
  assert.doesNotMatch(page("listing"), /publish-all|item-fields/);
  // Every element the script looks up by id is on the page.
  for (const [, id] of html.matchAll(/getElementById\('([\w-]+)'\)/g)) assert.match(html, new RegExp(`id="${id}"`), `#${id} exists`);
  const cookie = response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /gui_token=/);
  assert.match(cookie, /HttpOnly/i);
  const draftResponse = await fetch(`${handle.url}/api/draft/${shoeId}`, {
    headers: { Cookie: cookie.split(";")[0] },
  });
  assert.equal(draftResponse.status, 200);
  const { draft } = await draftResponse.json() as { draft: { attributes: { dimensions: string | null; size: string; shippingWeightLb: number } } };
  assert.equal(draft.attributes.dimensions, null, "stored shoes hide estimates in the GUI summary");
  assert.equal(draft.attributes.size, "37.5");
  assert.equal(draft.attributes.shippingWeightLb, 2.5);
  const activityUrl = `${handle.url}/api/items/activity`;
  assert.equal((await fetch(activityUrl)).status, 401);
  const [first, second] = await Promise.all([1, 2].map(() => fetch(activityUrl, {
    headers: { Cookie: cookie.split(";")[0] },
  }).then((res) => res.json())));
  assert.deepEqual(first, second);
  assert.deepEqual(first.items[shoeId].data, { watchers: 2, offersEnabled: true, pendingOfferIds: ["123"] });
  assert.deepEqual(ebayCalls, ["GetItem", "GetBestOffers"]);
  console.log("gui-server.test ok");
} finally {
  globalThis.fetch = realFetch;
  await handle.close();
  await handle.close();
  await rm(dir, { recursive: true, force: true });
}
