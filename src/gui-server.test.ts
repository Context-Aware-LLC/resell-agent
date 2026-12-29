// Listens on an ephemeral port and closes cleanly. No Electron, photos, or network APIs.
import assert from "node:assert";
import { mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "resell-agent-gui-server-"));
process.env.GUI_DATA_DIR = dir;
const phone = mkdtempSync(join(tmpdir(), "resell-agent-gui-phone-"));
process.env.PHONE_PHOTOS_DIR = phone;
process.env.RESELL_PHONE_KEY_FILE = join(dir, "phone-key");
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
      <Item><ItemID>12345</ItemID><WatchCount>2</WatchCount><Quantity>5</Quantity><ListingDetails><StartTime>2026-11-27T18:00:00.000Z</StartTime></ListingDetails><BestOfferDetails><BestOfferEnabled>true</BestOfferEnabled></BestOfferDetails>
      <SellingStatus><ListingStatus>Active</ListingStatus><QuantitySold>2</QuantitySold></SellingStatus></Item></GetItemResponse>`);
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
  assert.deepEqual(checked("platforms"), ["depop:on", "ebay:on", "nextdoor:on", "offerup:on", "poshmark:on"]);
  assert.deepEqual(checked("publish-platforms"), ["depop:off", "ebay:on", "nextdoor:off", "offerup:off", "poshmark:off"]);
  // The item and its marketplace cards are on separate pages.
  const page = (view: string) => [...html.matchAll(new RegExp(`data-view="${view}"[\\s\\S]*?(?=data-view=|</main>)`, "g"))].map((m) => m[0]).join("");
  for (const id of ["draft-photos", "item-general", "item-fields", "sold-searches"]) assert.match(page("item"), new RegExp(`id="${id}"`));
  for (const id of ["listing-cards", "ebay-section", "publish-all", "drafts-list"]) assert.match(page("drafts"), new RegExp(`id="${id}"`));
  assert.doesNotMatch(page("listing"), /publish-all|item-fields/);
  for (const id of ["folder-incoming", "folder-outgoing", "folder-name", "folder-originals", "folder-move", "settings-panel"]) assert.match(page("settings"), new RegExp(`id="${id}"`), id);
  assert.match(html, /id="nav-settings"/);
  // New listing: pick, then prepare. The form that builds the item has no file input of its own.
  for (const id of ["inbox-grid", "use-photos", "hide-photos", "show-earlier", "photos", "prep-strip", "crop-stage", "crop-box", "cutout-image", "prep-model", "prep-cut", "prep-more", "prep-back", "build-draft"]) {
    assert.match(page("listing"), new RegExp(`id="${id}"`), id);
  }
  const attributes = (name: string) => [...page("listing").matchAll(new RegExp(`data-${name}="([^"]+)"`, "g"))].map((m) => m[1]);
  assert.deepEqual(attributes("ratio"), ["free", "1:1", "3:4"]);
  assert.deepEqual(attributes("use"), ["cutout", "original", "leave out"]);
  assert.deepEqual(attributes("handle").sort(), ["e", "n", "ne", "nw", "s", "se", "sw", "w"]);
  assert.doesNotMatch(html.match(/<form id="draft-form">[\s\S]*?<\/form>/)![0], /type="file"/);
  assert.match(page("item"), /<button id="add-photos"/);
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
  // The side panel is for the signed-in app only, and the desktop app can look up an item's files.
  assert.equal((await fetch(`${handle.url}/panel?id=${shoeId}`)).status, 401);
  const openPanel = (id: string) => fetch(`${handle.url}/panel?id=${id}`, { headers: { Cookie: cookie.split(";")[0] } });
  const panel = await openPanel(shoeId);
  assert.equal(panel.status, 200);
  assert.match(await panel.text(), /data-copy="size" data-value="37\.5"/);
  assert.equal((await openPanel("nope")).status, 404);
  assert.deepEqual(handle.photoPaths(shoeId), []);
  assert.deepEqual(handle.photoPaths("nope"), []);
  const activityUrl = `${handle.url}/api/items/activity`;
  assert.equal((await fetch(activityUrl)).status, 401);
  const [first, second] = await Promise.all([1, 2].map(() => fetch(activityUrl, {
    headers: { Cookie: cookie.split(";")[0] },
  }).then((res) => res.json())));
  assert.deepEqual(first, second);
  assert.deepEqual(first.items[shoeId].data, { watchers: 2, offersEnabled: true, pendingOfferIds: ["123"], postedAt: "2026-11-27T18:00:00.000Z", quantity: 3 });
  // eBay's posting date is kept, so it shows without asking eBay again.
  const listed = await (await fetch(`${handle.url}/api/drafts`, { headers: { Cookie: cookie.split(";")[0] } })).json() as { drafts: { draftId: string; quantity: number; markets: { postedAt?: string }[] }[] };
  assert.equal(listed.drafts[0].quantity, 1);
  assert.equal(listed.drafts[0].markets[0].postedAt, "2026-11-27T18:00:00.000Z");
  assert.equal(JSON.parse(await readFile(join(dir, shoeId, "draft.json"), "utf8")).publishResults[0].postedAt, "2026-11-27T18:00:00.000Z");
  assert.deepEqual(ebayCalls, ["GetItem", "GetBestOffers"]);

  // The phone inbox: photos without their paths, small previews, and hiding.
  const headers = { Cookie: cookie.split(";")[0] };
  const inboxUrl = `${handle.url}/api/inbox`;
  assert.equal((await fetch(inboxUrl)).status, 401);
  const readInbox = async () => (await fetch(inboxUrl, { headers })).json() as Promise<{ folder: string; found: boolean; photos: Record<string, unknown>[] }>;
  assert.deepEqual(await readInbox(), { folder: phone, found: true, photos: [] });
  const sharp = (await import("sharp")).default;
  await sharp({ create: { width: 900, height: 600, channels: 3, background: "#456" } }).jpeg().toFile(join(phone, "shirt.jpg"));
  await readInbox();
  const [photo] = (await readInbox()).photos;
  assert.deepEqual(Object.keys(photo).sort(), ["earlier", "id", "name", "takenAt", "url"]);
  assert.equal(photo.earlier, false);
  const preview = await fetch(handle.url + photo.url, { headers });
  assert.equal(preview.headers.get("content-type"), "image/jpeg");
  const size = await sharp(Buffer.from(await preview.arrayBuffer())).metadata();
  assert.deepEqual([size.width, size.height], [360, 240]);
  assert.equal((await fetch(handle.url + photo.url)).status, 401);
  assert.equal((await fetch(`${inboxUrl}/photo/nope`, { headers })).status, 404);
  const hide = (ids: unknown) => fetch(`${inboxUrl}/hide`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
  assert.equal((await hide("x")).status, 400);
  assert.equal((await hide([photo.id])).status, 200);
  assert.equal((await readInbox()).photos[0].earlier, true);

  // What the phone app sends shows up as an item, without waiting for a second look.
  const phonePort = await handle.openPhone(0);
  const phoneKey = (await readFile(join(dir, "phone-key"), "utf8")).trim();
  const sendPhone = (path: string, body: Buffer | string, more = {}) => fetch(`http://127.0.0.1:${phonePort}${path}`, {
    method: "PUT", body: body as BodyInit, headers: { Authorization: `Bearer ${phoneKey}`, ...more },
  });
  const item = "2026-12-28_12-34-56_001";
  const front = await readFile(join(phone, "shirt.jpg"));
  assert.equal((await sendPhone(`/photo/${item}/Shirt-001.jpg`, front, { "X-Sha256": createHash("sha256").update(front).digest("hex") })).status, 200);
  assert.equal((await readInbox()).photos.length, 1, "not before the item is complete");
  assert.equal((await sendPhone(`/item/${item}`, JSON.stringify({ title: "Kyodan / Shirt", photos: [{ name: "Shirt-001.jpg", size: front.length }] }))).status, 200);
  const sent = (await readInbox()).photos.find((p) => p.item)!;
  assert.deepEqual([sent.name, sent.earlier, sent.item], ["Shirt-001.jpg", false, { folder: item, title: "Kyodan / Shirt", order: 0 }]);
  assert.equal((await fetch(handle.url + sent.url, { headers })).status, 200);

  // A listener that cannot start is said on the page, since Sam never sees the console.
  await assert.rejects(handle.openPhone(phonePort));
  assert.match(String((await readInbox() as { phoneError?: string }).phoneError), /cannot receive/);

  await rm(phone, { recursive: true, force: true });
  assert.deepEqual({ ...await readInbox(), phoneError: undefined }, { folder: phone, found: false, photos: [], phoneError: undefined });
  console.log("gui-server.test ok");
} finally {
  globalThis.fetch = realFetch;
  await handle.close();
  await handle.close();
  await rm(dir, { recursive: true, force: true });
  await rm(phone, { recursive: true, force: true });
}
