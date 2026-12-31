// The real connector over stdio against a temporary app, with eBay faked; then the Sales page in installed Chrome.
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";
import { findChrome, loadPlaywright } from "./browser-automation.js";

const root = mkdtempSync(join(tmpdir(), "resell-mcp-"));
const data = join(root, "data");
const keyFile = join(root, "agent-key");
Object.assign(process.env, {
  GUI_DATA_DIR: data, PHONE_PHOTOS_DIR: root, GUI_ALLOW_REMOTE: "", GUI_HOST: "", RESELL_AGENT_KEY_FILE: keyFile,
  EBAY_ENV: "sandbox", EBAY_CLIENT_ID: "fixture-id", EBAY_CLIENT_SECRET: "fixture-secret", EBAY_USER_REFRESH_TOKEN: "fixture-refresh",
});
const at = "2026-12-20T00:00:00.000Z";
const image = await sharp({ create: { width: 1600, height: 1600, channels: 3, background: "red" } }).jpeg().toBuffer();
async function item(n: number, title: string, publishResults: object[]): Promise<string> {
  const draftId = `1234567${n}-1234-4234-8234-123456789012`;
  const dir = join(data, draftId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "01-x.jpg");
  writeFileSync(path, image);
  const attributes = { productName: "Thing", brand: "Coach", category: "Bags", color: "Red", condition: "good", size: null, flaws: [], sources: {} };
  const listings = [{ platform: "ebay", title, description: "d", price: 50, condition: "good" }];
  writeFileSync(join(dir, "draft.json"), JSON.stringify({
    draftId, photos: [{ name: "photo-1.jpg", path, mimeType: "image/jpeg" }], createdAt: at, updatedAt: at, publishResults,
    draft: { attributes, price: { suggested: 50 }, general: { title, description: "d" }, listings, comps: [], comparison: [], retail: [] },
  }));
  return draftId;
}
const tote = await item(1, "Coach Red Leather Tote", [
  { platform: "ebay", status: "published", listingId: "123456789012", env: "sandbox", message: "" },
  { platform: "poshmark", status: "published", url: "https://poshmark.com/listing/tote-1", message: "" },
]);
const belt = await item(2, "Coach Brown Belt", []);

const realFetch = globalThis.fetch;
let allowed = false;
let photosDown = false;
const photoUrls: string[] = [];
const scopes: string[] = [];
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url.startsWith("https://i.ebayimg.com/")) {
    photoUrls.push(url);
    return photosDown ? new Response("no", { status: 500 }) : new Response(new Uint8Array(image));
  }
  if (!url.startsWith("https://api.sandbox.ebay.com/")) return realFetch(input, options);
  if (url.endsWith("/ws/api.dll")) {
    const body = String(options?.body);
    if (body.includes("<GetMyeBaySellingRequest")) {
      const rows = [["123456789012", "Coach Red Leather Tote"], ["200000000001", "Levi&apos;s 501 Jeans"], ["200000000002", "Coach Brown Belt Leather"]];
      return new Response(`<GetMyeBaySellingResponse><Ack>Success</Ack><ActiveList><ItemArray>${rows.map(([id, title]) => `<Item><ItemID>${id}</ItemID><Title>${title}</Title><SellingStatus><CurrentPrice currencyID="USD">20.0</CurrentPrice></SellingStatus></Item>`).join("")}</ItemArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></ActiveList></GetMyeBaySellingResponse>`);
    }
    const id = /<ItemID>(\d+)</.exec(body)![1];
    return new Response(`<GetItemResponse><Ack>Success</Ack><Item><ItemID>${id}</ItemID><Title>Levi&apos;s 501 Jeans</Title><StartPrice currencyID="USD">20.0</StartPrice><Quantity>3</Quantity><SellingStatus><QuantitySold>1</QuantitySold></SellingStatus>
      <Description>&lt;p&gt;Blue &amp;amp; soft, men&amp;rsquo;s.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Size 32&lt;/li&gt;&lt;/ul&gt;</Description><ConditionID>3000</ConditionID>
      <PrimaryCategory><CategoryID>11483</CategoryID><CategoryName>Clothing, Shoes &amp; Accessories:Men:Jeans</CategoryName></PrimaryCategory>
      <ItemSpecifics><NameValueList><Name>Brand</Name><Value>Levi&apos;s</Value></NameValueList><NameValueList><Name>Size</Name><Value>32</Value></NameValueList></ItemSpecifics>
      <PictureDetails><PictureURL>https://i.ebayimg.com/00/s/a/z/one/$_1.JPG?set_id=1</PictureURL><PictureURL>https://i.ebayimg.com/00/s/a/z/two/$_1.JPG?set_id=1</PictureURL></PictureDetails>
      <ShippingPackageDetails><WeightMajor>1</WeightMajor><WeightMinor>8</WeightMinor></ShippingPackageDetails></Item></GetItemResponse>`);
  }
  if (url.endsWith("/oauth2/token")) {
    const scope = new URLSearchParams(String(options?.body)).get("scope")!;
    scopes.push(scope);
    if (scope.includes("fulfillment") && !allowed) return Response.json({ error: "invalid_scope" }, { status: 400 });
    return Response.json({ access_token: "fixture-token", expires_in: 7200 });
  }
  assert.match(url, /\/sell\/fulfillment\/v1\/order\?filter=creationdate/);
  return Response.json({ total: 1, orders: [{
    orderId: "11-22222-33333", creationDate: new Date().toISOString(), orderPaymentStatus: "PAID", totalMarketplaceFee: { value: "7.10" },
    buyer: { username: "secretbuyer" }, lineItems: [{ title: "Coach Red Leather Tote", legacyItemId: "123456789012", quantity: 1, lineItemCost: { value: "50.00" } }],
  }] });
};

const { startGui, prepWorkers, draftBuilder, orienters } = await import("./gui.js");
// The cutout tool hands the photo back as it is, and the writer keeps the notes it was given.
orienters.create = () => null;
prepWorkers.create = () => ({
  cut: async (request) => { await sharp(request.photo).png().toFile(request.out); return { crop: null, suggested: null, note: "" }; },
  close: async () => {},
});
let written = "";
draftBuilder.build = (async (_paths: string[], notes: string) => {
  written = notes;
  const general = { title: "Democracy Camo Pants", description: "d" };
  return { attributes: { productName: "Pants", brand: "Democracy", flaws: [], sources: {} }, price: { suggested: 20 }, general,
    listings: [{ platform: "ebay", ...general, price: 20, condition: "good" }], comps: [], comparison: [], retail: [] };
}) as unknown as typeof draftBuilder.build;
const { buildConsentUrl, getUserToken } = await import("./ebay/auth.js");
const gui = await startGui(0);
const port = await gui.openExtension(0);
const client = new Client({ name: "test", version: "1" });

try {
  // Only a caller with the key gets in, and never a web page.
  const key = readFileSync(keyFile, "utf8");
  const ask = (headers: Record<string, string>, path = "/agent/list_items") => new Promise<number>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "Content-Type": "application/json", ...headers } }, (res) => { res.resume(); done(res.statusCode!); });
    req.on("error", fail).end("{}");
  });
  const ours = { "X-Resell-Agent-Key": key };
  assert.equal(await ask(ours), 200);
  assert.equal(await ask({}), 403);
  assert.equal(await ask({ "X-Resell-Panel": "1" }), 403);
  assert.equal(await ask({ "X-Resell-Agent-Key": "x".repeat(key.length) }), 403);
  assert.equal(await ask({ ...ours, Origin: "chrome-extension://abc" }), 403);
  assert.equal(await ask({ ...ours, Host: `evil.example:${port}` }), 403);
  assert.equal(await ask(ours, "/agent/constructor"), 404);

  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["dist/mcp.js"],
    env: { ...process.env as Record<string, string>, RESELL_AGENT_PORT: String(port), RESELL_AGENT_NO_START: "1" },
  }));
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text: string; data: string }[] };
    if (result.isError) throw new Error(result.content[0].text);
    return result.content[0].type === "text" ? JSON.parse(result.content[0].text) : result.content[0];
  };
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["add_item", "add_photos", "adjust_photo", "create_item", "cut_photos", "ebay_activity", "ebay_missing", "ebay_orders", "find_item", "get_item", "get_photo", "import_ebay", "list_items", "list_sales", "mark_listed", "phone_items", "record_sale", "sales_summary", "set_tags", "undo_sale", "update_sale"]);

  assert.equal((await run("list_items")).total, 2);
  assert.equal((await run("get_item", { itemId: tote })).listing.title, "Coach Red Leather Tote");
  await assert.rejects(run("get_item", { itemId: "nope" }), /no item with that itemId/);
  const photo = await run("get_photo", { itemId: tote });
  assert.equal((await sharp(Buffer.from(photo.data, "base64")).metadata()).width, 1024);
  assert.equal((await run("find_item", { query: "https://poshmark.com/listing/tote-1?x=1" })).certainItemId, tote);
  const vague = await run("find_item", { query: "Coach" });
  assert.equal(vague.certainItemId, null);
  assert.equal(vague.matches.length, 2);

  // A sign-in from before order reading: a clear message, and publishing's own token still works.
  await assert.rejects(run("ebay_orders"), /sign in to eBay again/);
  await getUserToken();
  assert.doesNotMatch(scopes.at(-1)!, /fulfillment/);
  assert.match(new URL(buildConsentUrl()).searchParams.get("scope")!, /sell\.inventory .*sell\.fulfillment\.readonly/);
  allowed = true;
  const { orders: [order] } = await run("ebay_orders");
  assert.deepEqual([order.itemId, order.price, order.fees, order.recordedAsSaleId, order.notASale], [tote, 50, 7.1, null, null]);
  assert.doesNotMatch(JSON.stringify(order), /secretbuyer/);

  // The night's run, twice.
  const sold = { itemId: order.itemId, marketplace: "ebay", orderNumber: order.orderNumber, price: order.price, fees: order.fees, soldOn: order.soldOn, source: "ebay" };
  const first = await run("record_sale", sold);
  assert.equal(first.recorded, true);
  assert.deepEqual(first.stillListedOn, [{ marketplace: "poshmark", url: "https://poshmark.com/listing/tote-1" }]);
  assert.equal((await run("record_sale", sold)).recorded, false);
  assert.equal((await run("ebay_orders")).orders[0].recordedAsSaleId, first.sale.id);
  assert.equal((await run("sales_summary")).count, 1);
  assert.deepEqual((await run("list_items", { state: "sold" })).items.map((i: { itemId: string }) => i.itemId), [tote]);

  // A sold item is not posted again.
  const page = await fetch(gui.url);
  const cookie = page.headers.get("set-cookie")!.split(";")[0];
  const publish = await fetch(`${gui.url}/api/publish`, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ draftId: tote, platforms: ["ebay"] }) });
  assert.equal(publish.status, 409);
  assert.match((await publish.json() as { error: string }).error, /recorded as sold on eBay/);

  // Listings made outside the app: found, brought in whole, or attached to the item they already are. Once each.
  const missing = async () => (await run("ebay_missing")).missing;
  const found = await missing();
  assert.deepEqual(found.map((l: any) => [l.listingId, l.maybeItems.map((m: any) => m.itemId)]), [["200000000001", []], ["200000000002", [belt]]]);
  photosDown = true;
  await assert.rejects(run("import_ebay", { listingId: "200000000001" }), /did not return a photo/);
  photosDown = false;
  assert.equal((await run("list_items")).total, 2, "a failed import leaves nothing behind");
  const jeans = await run("import_ebay", { listingId: "200000000001" });
  assert.equal(jeans.imported, true);
  assert.equal((await run("import_ebay", { listingId: "200000000001" })).imported, false);
  const saved = await run("get_item", { itemId: jeans.item.itemId });
  assert.deepEqual(saved.listing, { title: "Levi's 501 Jeans", description: "Blue & soft, men’s.\n\n- Size 32" });
  assert.deepEqual([saved.price, saved.brand, saved.size, saved.photoCount], [20, "Levi's", "32", 2]);
  assert.equal(saved.details.find((d: any) => d.name === "weight").value, "1.5");
  assert.match(photoUrls.at(-1)!, /\$_57\.JPG/);
  const onDisk = JSON.parse(readFileSync(join(data, jeans.item.itemId, "draft.json"), "utf8"));
  assert.deepEqual([onDisk.publishResults[0].env, onDisk.publishResults[0].offerId, onDisk.ebay.quantity], ["sandbox", undefined, 2]);
  await assert.rejects(run("import_ebay", { listingId: "200000000002", itemId: tote }), /already has an eBay listing/);
  await assert.rejects(run("import_ebay", { listingId: "999" }), /not one of Sam's active/);
  const linked = await run("import_ebay", { listingId: "200000000002", itemId: belt });
  assert.deepEqual([linked.item.itemId, linked.item.title, linked.item.listedOn], [belt, "Coach Brown Belt", [{ marketplace: "ebay" }].map((m) => ({ ...m, url: "https://sandbox.ebay.com/itm/200000000002" }))]);
  assert.equal(linked.item.price, 20, "an attached item takes eBay's price");
  assert.deepEqual(await missing(), []);

  // Tags: one spelling each, all or nothing, and still there after the app closes.
  await assert.rejects(run("set_tags", { itemIds: [tote, "nope"], add: ["Bags"] }), /no item with that itemId/);
  assert.equal((await run("list_items", { tag: "bags" })).total, 0);
  await run("set_tags", { itemIds: [tote, belt], add: ["Leather"] });
  const tagged = await run("set_tags", { itemIds: [tote], add: [" leather", "Needs  photos, Bags"] });
  assert.deepEqual(tagged, { items: [{ itemId: tote, tags: ["Bags", "Leather", "Needs photos"] }], allTags: ["Bags", "Leather", "Needs photos"] });
  assert.deepEqual((await run("set_tags", { itemIds: [tote], remove: ["NEEDS PHOTOS"] })).allTags, ["Bags", "Leather"]);
  assert.equal((await run("list_items", { tag: "leather" })).total, 2);
  await assert.rejects(run("set_tags", { itemIds: [tote], add: ["x".repeat(31)] }), /at most 30/);
  assert.deepEqual(JSON.parse(readFileSync(join(data, tote, "draft.json"), "utf8")).tags, ["Bags", "Leather"]);

  // A listing Sam made by hand: recorded without a link, dated only when the day is known, and never changed after.
  await assert.rejects(run("mark_listed", { itemId: belt, marketplace: "depop", url: "https://example.com/x" }), /depop link/);
  await assert.rejects(run("mark_listed", { itemId: belt, marketplace: "ebay" }));
  const depop = async () => (await run("get_item", { itemId: belt })).marketplaces.find((m: any) => m.platform === "depop");
  assert.equal((await run("mark_listed", { itemId: belt, marketplace: "depop" })).changed, true);
  assert.deepEqual(await depop(), { platform: "depop", state: "published" }, "no date is made up");
  assert.equal((await run("mark_listed", { itemId: belt, marketplace: "depop", postedOn: "2026-11-20" })).changed, true);
  assert.equal((await run("mark_listed", { itemId: belt, marketplace: "depop", postedOn: "2026-11-21" })).changed, false);
  assert.equal((await depop()).postedAt, new Date("2026-11-20T12:00:00").toISOString());

  // Broad tags come first and keep their spelling.
  assert.deepEqual((await run("set_tags", { itemIds: [belt], add: ["belts", "accessory", "MEN"] })).items[0].tags, ["Men", "Accessory", "belts", "Leather"]);
  await run("set_tags", { itemIds: [belt], remove: ["belts", "Accessory", "Men"] });

  let chrome: string | null = null;
  try { chrome = findChrome(); } catch { console.log("SKIP mcp.test browser half: no installed Chrome."); }
  if (chrome) await inBrowser(chrome, run);

  // An item from Sam's words: once only, no photos, and what he did not say is not claimed.
  const words = { title: "TOMS Moccasin Boots", description: "Woven stripes", price: 40, category: "Women's Boots", brand: "TOMS", size: "US 8.5", tags: ["Women", "Footwear", "Boots"], marketplace: "depop" };
  const added = await run("add_item", words);
  assert.equal(added.added, true);
  assert.equal((await run("add_item", words)).added, false);
  const toms = await run("get_item", { itemId: added.item.itemId });
  assert.deepEqual([toms.title, toms.price, toms.photoCount, toms.tags], ["TOMS Moccasin Boots", 40, 0, ["Women", "Footwear", "Boots"]]);
  assert.deepEqual(toms.marketplaces, [{ platform: "depop", state: "published" }]);
  assert.equal(toms.details.find((d: any) => d.name === "condition").source, "guessed");
  assert.ok(existsSync(join(data, added.item.itemId, "draft.json")));

  // Photos from files, only for an item with none.
  const picture = join(root, "boots.png");
  await sharp({ create: { width: 600, height: 800, channels: 3, background: "red" } }).png().toFile(picture);
  await assert.rejects(run("add_photos", { itemId: added.item.itemId, paths: ["boots.png"] }), /full file paths/);
  await assert.rejects(run("add_photos", { itemId: added.item.itemId, paths: [join(root, "none.png")] }), /No file at/);
  await assert.rejects(run("add_photos", { itemId: added.item.itemId, paths: [join(data, added.item.itemId, "draft.json")] }), /not a supported raster image/);
  assert.deepEqual(await run("add_photos", { itemId: added.item.itemId, paths: [picture] }), { added: 1, photoCount: 1 });
  assert.deepEqual(await run("add_photos", { itemId: added.item.itemId, paths: [picture] }), { added: 0, photoCount: 1 });
  const cover = await run("get_photo", { itemId: added.item.itemId });
  assert.equal((await sharp(Buffer.from(cover.data, "base64")).metadata()).width, 600);

  // A folder from the phone becomes an item: cut, rotated, written, once.
  const batch = "2026-12-28_20-01-17_001";
  mkdirSync(join(root, batch));
  const tall = await sharp({ create: { width: 600, height: 800, channels: 3, background: "blue" } }).jpeg().toBuffer();
  for (const name of ["Democracy - Pants-001.jpg", "Democracy - Pants-002.jpg"]) writeFileSync(join(root, batch, name), tall);
  writeFileSync(join(root, batch, "item.json"), JSON.stringify({ title: "Democracy - Pants", photos: ["Democracy - Pants-001.jpg", "Democracy - Pants-002.jpg"] }));
  assert.deepEqual((await run("phone_items")).batches, [{ batch, title: "Democracy - Pants", photos: 2, alreadyAnItem: false }]);
  const raw = await client.callTool({ name: "cut_photos", arguments: { batch } }) as { content: { type: string; text: string }[] };
  const cut = JSON.parse(raw.content[0].text);
  assert.deepEqual([raw.content[1].type, cut.done, cut.photos.map((p: any) => p.state)], ["image", true, ["done", "done"]]);
  assert.equal((await run("cut_photos", { batch })).prepId, cut.prepId, "asking again starts nothing new");
  await assert.rejects(run("cut_photos", {}), /one of batch, paths or prepId/);
  await assert.rejects(run("adjust_photo", { prepId: cut.prepId, number: 3, turn: 90 }), /no photo with that number/);
  await run("adjust_photo", { prepId: cut.prepId, number: 1, turn: 90 });
  await run("adjust_photo", { prepId: cut.prepId, number: 2, use: "original" });
  const made = await run("create_item", { prepId: cut.prepId, notes: "Size 8" });
  assert.equal(written, "Democracy - Pants\nSize 8");
  assert.equal(made.item.brand, "Democracy");
  const stored = JSON.parse(readFileSync(join(data, made.item.itemId, "draft.json"), "utf8")).photos;
  assert.deepEqual(await Promise.all(stored.map(async (p: any) => (await sharp(p.path).metadata()).width)), [800, 600], "only the first was rotated");
  await assert.rejects(run("create_item", { prepId: cut.prepId }), /Start again with cut_photos/);
  await assert.rejects(run("cut_photos", { batch }), /already in an item/);

  await gui.close();
  await assert.rejects(run("list_items"), /not running/);
} finally {
  await client.close();
  await gui.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function inBrowser(executablePath: string, run: (name: string, args?: Record<string, unknown>) => Promise<any>): Promise<void> {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    // The page's web fonts are not worth waiting on the internet for.
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route: { abort(): Promise<void> }) => route.abort());
    await page.goto(gui.url);
    await page.click("#nav-items");

    // Items opens as a details table: headings sort it, and an item's name opens its page.
    await page.waitForSelector(".items-table");
    assert.deepEqual(await page.locator(".items-table th").allInnerTexts().then((all: string[]) => all.map((text) => text.replace(/[^a-z]/gi, "").toLowerCase())), ["item", "price", "markets", "posted", "qty"]);
    const prices = async () => (await page.locator(".items-table tbody td:nth-child(2)").allInnerTexts()).map((text: string) => Number(text.replace("$", "")));
    await page.click("[data-items-sort=price]");
    assert.deepEqual(await prices(), (await prices()).sort((a: number, b: number) => b - a));
    await page.click("[data-items-sort=price]");
    assert.deepEqual(await prices(), (await prices()).sort((a: number, b: number) => a - b));
    assert.equal(await page.isVisible("#items-sort"), false);
    await page.click(`.items-table [data-item-open="${belt}"]`);
    await page.waitForSelector("#item-title");
    await page.click("#nav-items");
    await page.click("[data-items-view=cards]");
    await page.waitForSelector("text=Sold: eBay");

    // Tags filter and sort the page: picking two needs both, and a new one can be typed on a card.
    const titles = () => page.locator("#items-grid h3").allInnerTexts();
    const pick = (name: string) => page.click(`#items-tags button:has-text("${name}")`);
    await pick("Leather");
    assert.equal((await titles()).length, 2);
    await pick("Bags");
    assert.deepEqual(await titles(), ["Coach Red Leather Tote"]);
    assert.match(await page.innerText("#items-count"), /^1 of 3 items$/);
    await pick("No tags");
    assert.deepEqual(await titles(), ["Levi's 501 Jeans"]);
    const offered = await page.locator("#all-tags option").evaluateAll((all: { value: string }[]) => all.map((o) => o.value));
    assert.deepEqual([offered[0], offered.includes("Footwear"), offered.at(-1)], ["Men", true, "Leather"]);
    const add = page.locator("#items-grid [data-tag-add]");
    await add.fill("<b>Denim");
    await add.press("Enter");
    await page.waitForSelector("#items-tags button:has-text('<b>Denim (1)')");
    assert.equal(await page.evaluate(() => (globalThis as any).document.activeElement.matches("[data-tag-add]")), true);
    await pick("No tags");
    await page.selectOption("#items-sort", "high");
    assert.equal((await titles())[0], "Coach Red Leather Tote");
    await page.selectOption("#items-sort", "tag");
    assert.equal((await titles())[0], "Levi's 501 Jeans");
    if (process.env.TAGS_SHOT) await page.screenshot({ path: process.env.TAGS_SHOT });
    await page.click("#nav-drafts");
    await page.click("#drafts-tags button:has-text('Bags')");
    assert.equal(await page.locator("[data-draft-row]").count(), 1);
    await page.click("#clear-filters");
    assert.equal(await page.locator("[data-draft-row]").count(), 3);
    await page.click("#nav-items");
    await page.waitForSelector("text=Sold: eBay");

    // The trail goes back up one page at a time, and Items returns to the same place in the list.
    const trail = () => page.locator("#crumbs li").allInnerTexts();
    const up = (name: string) => page.click(`#crumbs button:has-text("${name}")`);
    assert.equal(await page.isVisible("#crumbs"), false, "a top page has none");
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.locator(`[data-item-open="${belt}"]`).scrollIntoViewIfNeeded();
    await page.evaluate(() => (globalThis as any).scrollTo(0, 120));
    const place = await page.evaluate(() => (globalThis as any).scrollY);
    assert.ok(place > 0);
    await page.evaluate((id: string) => (globalThis as any).document.querySelector(`[data-item-open="${id}"]`).click(), belt);
    await page.waitForSelector("#item-title");
    const name = await page.innerText("#item-title");
    const row = await page.evaluate((id: string) => (globalThis as any).itemName((globalThis as any).itemRows.find((r: any) => r.draftId === id)), belt);
    assert.notEqual(row, name, "brand and narrowest tag, not the title");
    assert.deepEqual(await trail(), ["Items", row]);
    await page.fill("#item-general [data-general=title]", `${name} Edited`);
    await up("Items");
    await page.waitForFunction((y: number) => (globalThis as any).scrollY === y, place);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click(`[data-item-open="${belt}"]`);
    await page.click("#go-posting");
    await page.waitForSelector("#publish-panel");
    assert.deepEqual(await trail(), ["Items", row, "Post"]);
    await up(row);
    await page.waitForSelector("#item-title");
    await page.click("#add-photos");
    await page.waitForSelector("#pick-adding");
    assert.deepEqual(await trail(), ["Items", row, "Add photos"]);
    const loose = join(root, "loose.png");
    await sharp({ create: { width: 300, height: 400, channels: 3, background: "blue" } }).png().toFile(loose);
    await page.setInputFiles("#photos", loose);
    await page.waitForSelector("#prepare-step");
    assert.deepEqual(await trail(), ["Items", row, "Add photos", "Prepare"]);
    if (process.env.CRUMBS_SHOT) await page.screenshot({ path: process.env.CRUMBS_SHOT });
    await up("Add photos");
    await page.waitForSelector("#pick-cancel:has-text('Back to your photos (1)')");
    await up(row);
    await page.waitForSelector("#item-title");
    await page.fill("#item-general [data-general=title]", name);
    await up("Items");
    await page.waitForSelector(`[data-item-open="${belt}"]`);

    // Sam marks the other item sold by hand, then undoes it and does it again.
    await page.click(`[data-item-open="${belt}"]`);
    const mark = async () => {
      await page.selectOption("#sale-form [name=marketplace]", "offerup");
      await page.fill("#sale-form [name=price]", "25");
      await page.click("#sale-form button");
      await page.waitForSelector("#item-sale >> text=on OfferUp for $25.00");
    };
    await mark();
    await page.click("#item-sale [data-sale-undo]");
    await page.waitForSelector("#sale-form");
    await mark();

    await page.click("#nav-sales");
    await page.waitForSelector("#sales-list tbody tr:nth-child(2)");
    assert.match(await page.innerText("#sales-totals"), /\$75\.00/);
    const toteRow = page.locator("#sales-list tr", { hasText: "Tote" });
    await toteRow.locator("[data-sale-field=cost]").fill("12");
    await toteRow.locator("[data-sale-field=cost]").press("Tab");
    await page.waitForFunction(() => /\$55\.90/.test((globalThis as any).document.getElementById("sales-totals").innerText));
    if (process.env.SALES_SHOT) await page.screenshot({ path: process.env.SALES_SHOT, fullPage: true });
    assert.equal((await run("list_sales", { marketplace: "ebay" })).sales[0].cost, 12);
    assert.equal((await run("sales_summary")).net, 55.9);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
