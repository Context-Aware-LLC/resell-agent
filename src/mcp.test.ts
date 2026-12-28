// The real connector over stdio against a temporary app, with eBay faked; then the Sales page in installed Chrome.
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const scopes: string[] = [];
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (!url.startsWith("https://api.sandbox.ebay.com/")) return realFetch(input, options);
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

const { startGui } = await import("./gui.js");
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
  assert.deepEqual(names, ["ebay_activity", "ebay_orders", "find_item", "get_item", "get_photo", "list_items", "list_sales", "record_sale", "sales_summary", "undo_sale", "update_sale"]);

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

  let chrome: string | null = null;
  try { chrome = findChrome(); } catch { console.log("SKIP mcp.test browser half: no installed Chrome."); }
  if (chrome) await inBrowser(chrome, run);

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
    await page.waitForSelector("text=Sold: eBay");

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
