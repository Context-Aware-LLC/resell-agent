// The browser panel (extension/) against the app and a synthetic form: installed Chrome, headless, on a throwaway profile.
// The form is served in place of web.vendoo.co, so nothing leaves this computer. The browser half skips without Chrome.
import assert from "node:assert";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { findChrome, loadPlaywright } from "./browser-automation.js";

const root = mkdtempSync(join(tmpdir(), "resell-extension-"));
const draftId = "12345678-1234-4234-8234-123456789012";
const dir = join(root, "data", draftId);
mkdirSync(dir, { recursive: true });
Object.assign(process.env, { GUI_DATA_DIR: join(root, "data"), PHONE_PHOTOS_DIR: root, GUI_ALLOW_REMOTE: "", GUI_HOST: "", RESELL_AGENT_KEY_FILE: join(root, "agent-key") });
const photos = [];
for (const [i, background] of ["red", "blue"].entries()) {
  const path = join(dir, `0${i + 1}-x.jpg`);
  writeFileSync(path, await sharp({ create: { width: 300, height: 300, channels: 3, background } }).jpeg().toBuffer());
  photos.push({ name: `photo-${i + 1}.jpg`, path, mimeType: "image/jpeg" });
}
const at = "2026-12-26T00:00:00.000Z";
const title = "Patagonia fleece jacket in blue, warm and soft, barely worn";
writeFileSync(join(dir, "draft.json"), JSON.stringify({
  draftId, photos, createdAt: at, updatedAt: at, publishResults: [], tags: ["Men", "Footwear"],
  draft: {
    attributes: { productName: "Fleece", brand: "Patagonia", category: "Jackets", color: "Blue", condition: "good", size: "M", flaws: [], sources: {} },
    price: { suggested: 45 }, general: { title, description: "Warm.\nSoft." }, listings: [], comps: [], comparison: [], retail: [],
  },
}));
const { startGui } = await import("./gui.js");
const gui = await startGui(0);
const port = await gui.openExtension(0);

/** A raw request, so any header can be set. */
const ask = (path: string, headers: Record<string, string>, method = "GET") => new Promise<{ status: number; body: any }>((done, fail) => {
  const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
    let text = "";
    res.on("data", (chunk) => { text += chunk; }).on("end", () => done({ status: res.statusCode!, body: JSON.parse(text) }));
  });
  req.on("error", fail).end();
});
const ours = { "X-Resell-Panel": "1" };

try {
  // Only the panel is answered: not a page without the header, one naming its origin, a rebound host name, or a browser's question.
  assert.deepEqual((await ask("/items", ours)).body, { items: [{ draftId, title: "Fleece" }] });
  assert.equal((await ask("/items", {})).status, 403);
  assert.equal((await ask("/items", { ...ours, Origin: "https://evil.example" })).status, 403);
  assert.equal((await ask("/items", { ...ours, Host: `evil.example:${port}` })).status, 403);
  assert.equal((await ask("/items", { Origin: "https://evil.example", "Access-Control-Request-Headers": "x-resell-panel" }, "OPTIONS")).status, 403);
  assert.equal((await ask("/item/nope", ours)).status, 404);
  assert.equal((await ask(`/item/${draftId}`, ours, "DELETE")).status, 404);
  assert.deepEqual((await ask(`/item/${draftId}`, ours)).body.photos, ["01-x.jpg", "02-x.jpg"]);

  // Saves that overlap, as when the app and the panel both edit the item, all land.
  const save = (weight: number) => fetch(`http://127.0.0.1:${port}/item/${draftId}`, { method: "PATCH", headers: { ...ours, "Content-Type": "application/json" }, body: JSON.stringify({ item: { fields: { weight: String(weight) } } }) });
  assert.deepEqual((await Promise.all([1, 2, 3, 4, 5, 6].map(save))).map((r) => r.status), Array(6).fill(200));

  let chrome: string | null = null;
  try { chrome = findChrome(); } catch { console.log("SKIP extension.test browser half: no installed Chrome."); }
  if (chrome) await inBrowser(chrome);
} finally {
  await gui.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function inBrowser(executablePath: string): Promise<void> {
  const folder = join(root, "extension");
  cpSync("extension", folder, { recursive: true });
  const script = readFileSync(join(folder, "panel.js"), "utf8");
  assert.match(script, /127\.0\.0\.1:27615/);
  writeFileSync(join(folder, "panel.js"), script.replace("27615", String(port)));

  const { chromium } = await loadPlaywright();
  const context = await chromium.launchPersistentContext(join(root, "profile"), {
    executablePath, headless: true, ignoreDefaultArgs: ["--disable-extensions"], args: ["--enable-unsafe-extension-debugging"],
  });
  try {
    context.setDefaultTimeout(6_000);
    await context.route("https://web.vendoo.co/**", (route: any) => route.fulfill({ contentType: "text/html", body: readFileSync("src/fixtures/crosslister-form.html", "utf8") }));
    const form = await context.newPage();
    await form.goto("https://web.vendoo.co/new");
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await cdp.send("Extensions.loadUnpacked" as never, { path: folder } as never) as { id: string };
    const panel = await context.newPage();
    const errors: string[] = [];
    panel.on("pageerror", (error: Error) => errors.push(error.message));
    // Here the panel is a tab, so "the tab beside it" is named; everything else is the real thing.
    await panel.goto(`chrome-extension://${id}/panel.html`);
    await panel.evaluate(() => {
      const tabs = (globalThis as any).chrome.tabs, query = tabs.query.bind(tabs);
      tabs.query = async () => (await query({})).filter((tab: any) => tab.url?.startsWith("https://web.vendoo.co/"));
    });
    const row = (label: string) => panel.locator(".row", { has: panel.getByRole("button", { name: `Fill ${label}`, exact: true }) });
    const fill = async (label: string) => {
      await row(label).locator(".fill").click();
      await panel.waitForFunction(([name]: string[]) => {
        const button = document.querySelector(`[aria-label="Fill ${name}"]`)!;
        const note = button.closest(".row")!.querySelector(".note")!;
        return button.textContent !== "Fill" || note.textContent !== "";
      }, [label]);
      return row(label).locator(".note").textContent();
    };
    const value = (field: string) => form.locator(`#${field}`).inputValue();

    await row("Title").waitFor();
    await panel.locator("#photos img").nth(1).waitFor();
    assert.equal(await value("f3"), "", "nothing fills before a click");

    // Too long for the page: nothing goes in. Shortened here, it does, and the item keeps the change.
    assert.match((await fill("Title"))!, /Too long: \d+ characters, and the page takes 40/);
    await row("Title").locator("textarea").fill("Patagonia fleece jacket");
    assert.equal(await fill("Title"), "");
    assert.equal(await form.evaluate("titleState"), "Patagonia fleece jacket", "a React field takes it in");
    assert.equal((await ask(`/item/${draftId}`, ours)).body.general.title, "Patagonia fleece jacket");

    assert.equal(await fill("Description"), "");
    assert.equal(await value("f4"), "Warm.\nSoft.");
    assert.equal(await fill("Price ($)"), "");
    assert.deepEqual([await value("f5"), await value("f2")], ["45", "7"], "the price, not the cost");
    assert.equal(await fill("Brand"), "");
    assert.equal(await form.locator("#f6").getAttribute("data-picked"), "Patagonia");
    assert.equal(await fill("Condition"), "");
    assert.equal(await form.locator("#f7").getAttribute("data-picked"), "Pre-Owned - Good", "in the site's own words");
    assert.equal(await fill("Color"), "");
    assert.equal(await value("f8"), "b2");

    // Tags go in as labels, one by one: the one already there is left alone, a new one is made, and one the page refuses is named.
    const chips = () => form.locator("#chips .chip").evaluateAll((all: Element[]) => all.map((c) => c.firstChild!.textContent!.trim()));
    assert.equal(await row("Labels").locator("textarea").inputValue(), "Men, Footwear");
    await row("Labels").locator("textarea").fill("boots, men, footwear");
    assert.equal(await fill("Labels"), "");
    assert.deepEqual(await chips(), ["Men", "Footwear", "boots"]);
    assert.equal(await form.locator("#f10").inputValue(), "");
    assert.deepEqual((await ask(`/item/${draftId}`, ours)).body.tags, ["Men", "Footwear", "boots"], "the item keeps the change");
    await row("Labels").locator("textarea").fill("Men, Footwear, boots, Something very long");
    assert.match((await fill("Labels"))!, /Not offered by the page: Something very long\. Add it there/);
    assert.deepEqual(await chips(), ["Men", "Footwear", "boots"], "none twice");

    // The public tags are a field of their own. One that is only a text box gets the words, and Sam is told to look.
    await row("Labels").locator("textarea").blur();
    await panel.waitForFunction(() => (document.querySelector('textarea[aria-label="Tags (public)"]') as HTMLTextAreaElement).value.endsWith("long"));
    assert.match((await fill("Tags (public)"))!, /Check them there/);
    assert.equal(await value("f11"), "Men, Footwear, boots, Something very long");

    // "Item" is for Sam: a label, never a public tag, and still on the item after the public row is edited.
    const publicTags = row("Tags (public)").locator("textarea");
    await row("Labels").locator("textarea").fill("Item, Music");
    await row("Labels").locator("textarea").blur();
    await panel.waitForFunction(() => (document.querySelector('textarea[aria-label="Tags (public)"]') as HTMLTextAreaElement).value === "Music");
    await publicTags.fill("Music, Stand");
    await fill("Tags (public)");
    assert.equal(await value("f11"), "Music, Stand");
    assert.deepEqual((await ask(`/item/${draftId}`, ours)).body.tags, ["Item", "Music", "Stand"]);

    // No such option, and no such field: left for Sam, who can point at one.
    await row("Condition").locator("select").selectOption("fair");
    assert.match((await fill("Condition"))!, /No option matches/);
    assert.match((await fill("Size"))!, /Did not find this field/);
    await form.locator("#f9").focus();
    await row("Size").getByRole("button", { name: "Put it in the field I clicked" }).click();
    await form.waitForFunction(() => (document.getElementById("f9") as HTMLInputElement).value === "M");

    await panel.locator("#put-photos").click();
    await panel.getByText("Photos added").waitFor();
    assert.deepEqual(await form.evaluate("photos"), ["photo-1.jpg:image/jpeg:true", "photo-2.jpg:image/jpeg:true"]);

    assert.equal(await form.evaluate("saves"), 0, "the panel never saves the listing");
    assert.deepEqual(errors, []);

    // An item open in the app takes in an edit from the panel when Sam comes back to it, so its next save cannot undo it.
    const appPage = await context.newPage();
    // The page's web fonts are not worth waiting on the internet for.
    await appPage.route(/fonts\.(googleapis|gstatic)\.com/, (route: { abort(): Promise<void> }) => route.abort());
    await appPage.goto(gui.url);
    await appPage.evaluate(async (id: string) => { const page = globalThis as any; page.renderDraft(await (await fetch(`/api/draft/${id}`)).json()); }, draftId);
    const appSize = appPage.locator('[data-item-field="size"]');
    assert.equal(await appSize.inputValue(), "M");
    await row("Size").locator("textarea").fill("L");
    await row("Size").locator("textarea").blur();
    for (let i = 0; i < 50 && (await ask(`/item/${draftId}`, ours)).body.fields.find((f: any) => f.name === "size").value !== "L"; i++) await new Promise((r) => setTimeout(r, 50));
    await appPage.evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await appPage.waitForFunction(() => (document.querySelector('[data-item-field="size"]') as HTMLInputElement).value === "L");

    if (process.env.EXTENSION_SHOT) {
      await panel.setViewportSize({ width: 360, height: 1000 });
      await panel.screenshot({ path: process.env.EXTENSION_SHOT });
    }
  } finally {
    await context.close();
  }
}
console.log("extension.test ok");
