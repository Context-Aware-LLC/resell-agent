// The sale watcher: which listings it ends and what it tells Sam, against a fake mailbox, app and alerts. No network.
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { MailMessage } from "./sale-mail.js";
import { AppClosed, checkOnce, readWatchState, writeWatchState, type AppClient, type WatchOptions, type WatchState } from "./sale-watch.js";

const passed = (domain: string) => [`mx.google.com; dkim=pass header.i=@${domain}; dmarc=pass (p=REJECT) header.from=${domain}`];
const depopSale = (id: string, over: Partial<MailMessage> = {}): MailMessage => ({
  id, from: "noreply@depop.com", subject: "You sold an item!", authResults: passed("depop.com"),
  text: "Your item sold\nhttps://www.depop.com/products/sam-levis-501\nOrder number: 5550001", html: "", ...over,
});

interface FakeItem { title: string; markets: { platform: string; state: string; url?: string }[]; sold?: { marketplace: string; soldOn: string }; link: string }

function fakeApp(items: Record<string, FakeItem>, end: (itemId: string) => any = () => ({ ended: true, already: false }), orders: any[] = []) {
  const calls: string[] = [];
  const app: AppClient = {
    async call(tool, args: any) {
      calls.push(`${tool} ${JSON.stringify(args)}`);
      if (tool === "find_item") {
        const hit = Object.entries(items).find(([, item]) => item.link === args.query || item.title === args.query);
        return { certainItemId: hit?.[0] ?? null, matches: [] };
      }
      if (tool === "get_item") {
        const item = items[args.itemId];
        return { itemId: args.itemId, title: item.title, sold: item.sold ?? null, marketplaces: item.markets };
      }
      if (tool === "end_ebay_sold_elsewhere") return end(args.itemId);
      if (tool === "record_sale") return { recorded: true };
      if (tool === "ebay_orders") return { orders };
      throw new Error(`no tool ${tool}`);
    },
  };
  return { app, calls };
}

const levis = (): Record<string, FakeItem> => ({
  a: {
    title: "Levi's 501 jeans", link: "https://www.depop.com/products/sam-levis-501",
    markets: [
      { platform: "depop", state: "published", url: "https://www.depop.com/products/sam-levis-501" },
      { platform: "poshmark", state: "published", url: "https://poshmark.com/listing/levis-501-abc" },
      { platform: "ebay", state: "published", url: "https://www.ebay.com/itm/123" },
    ],
  },
});

function run(state: WatchState, messages: MailMessage[], app: AppClient, over: Partial<WatchOptions> = {}) {
  const sent: { subject: string; body: string }[] = [];
  const options: WatchOptions = {
    mailbox: { arrivedAfter: async () => ({ messages, cursor: { uidValidity: "1", uid: 99 } }) },
    app, alerts: { send: async (subject, body) => { sent.push({ subject, body }); } },
    endEbay: true, ebay: false, ...over,
  };
  return checkOnce(state, options).then((next) => ({ next, sent }));
}
const fresh = (): WatchState => ({ mail: { uidValidity: "1", uid: 1 }, ebaySeeded: true, handled: [] });

test("a Depop sale ends the eBay listing, records the sale, and names Poshmark to delist", async () => {
  const { app, calls } = fakeApp(levis());
  const { next, sent } = await run(fresh(), [depopSale("1:2")], app);
  assert.ok(calls.some((c) => c.startsWith('end_ebay_sold_elsewhere {"itemId":"a","marketplace":"depop"}')));
  assert.ok(calls.some((c) => c.startsWith('record_sale {"itemId":"a","marketplace":"depop","orderNumber":"5550001","source":"email"')));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, "Delist now: Levi's 501 jeans sold on Depop");
  assert.match(sent[0].body, /I ended the eBay listing\./);
  assert.match(sent[0].body, /Poshmark: https:\/\/poshmark\.com\/listing\/levis-501-abc/);
  assert.doesNotMatch(sent[0].body, /- eBay/, "eBay is not left to Sam");
  assert.deepEqual(next.handled, ["1:2"]);
  assert.deepEqual(next.mail, { uidValidity: "1", uid: 99 });
});

test("the same email is never handled twice", async () => {
  const { app, calls } = fakeApp(levis());
  const { sent } = await run({ ...fresh(), handled: ["1:2"] }, [depopSale("1:2")], app);
  assert.equal(sent.length, 0);
  assert.equal(calls.length, 0);
});

test("an item already sold elsewhere is a double sale, and nothing is ended", async () => {
  const items = levis();
  items.a.sold = { marketplace: "poshmark", soldOn: "2026-12-31" };
  const { app, calls } = fakeApp(items);
  const { sent } = await run(fresh(), [depopSale("1:2")], app);
  assert.equal(sent[0].subject, "Sold twice: Levi's 501 jeans");
  assert.match(sent[0].body, /already recorded as sold on Poshmark/);
  assert.ok(!calls.some((c) => c.startsWith("end_ebay")));
});

test("when eBay says it sold there too, Sam hears it sold twice", async () => {
  const { app } = fakeApp(levis(), () => ({ ended: false, soldOnEbay: true }));
  const { sent } = await run(fresh(), [depopSale("1:2")], app);
  assert.equal(sent[0].subject, "Sold twice: Levi's 501 jeans");
  assert.match(sent[0].body, /also sold on eBay/);
});

test("an item it can't be sure of ends nothing, and Sam is told to delist it himself", async () => {
  const { app, calls } = fakeApp(levis());
  const { sent } = await run(fresh(), [depopSale("1:3", { text: "Your item sold\nSome jacket" })], app);
  assert.ok(!calls.some((c) => c.startsWith("end_ebay") || c.startsWith("record_sale")));
  assert.equal(sent[0].subject, "Sold on Depop: delist it everywhere else");
  assert.match(sent[0].body, /couldn't tell for sure which item/);
});

test("with the app closed, Sam still hears about the sale at once", async () => {
  const app: AppClient = { call: async () => { throw new AppClosed("closed"); } };
  const { sent } = await run(fresh(), [depopSale("1:2")], app);
  assert.match(sent[0].body, /Resell Agent was closed/);
});

test("with ending turned off, eBay is on the list to delist", async () => {
  const { app, calls } = fakeApp(levis());
  const { sent } = await run(fresh(), [depopSale("1:2")], app, { endEbay: false });
  assert.ok(!calls.some((c) => c.startsWith("end_ebay")));
  assert.match(sent[0].body, /- eBay: https:\/\/www\.ebay\.com\/itm\/123/);
});

test("a dry run changes nothing and sends nothing", async () => {
  const { app, calls } = fakeApp(levis());
  const lines: string[] = [];
  const { sent } = await run(fresh(), [depopSale("1:2")], app, { dryRun: true, log: (line) => lines.push(line) });
  assert.equal(sent.length, 0);
  assert.ok(!calls.some((c) => c.startsWith("end_ebay") || c.startsWith("record_sale")));
  assert.ok(lines.some((line) => /would have been ended/.test(line)));
});

test("an eBay sale names the other marketplaces; the first look only marks what is there", async () => {
  const items = levis();
  const orders = [{ orderNumber: "11-1", listingId: "123", itemId: "a", title: "Levi's 501 jeans", price: 40, fees: 5, soldOn: "2026-12-31", bundle: false, notASale: null }];
  const first = fakeApp(items, undefined, orders);
  const seeded = await run({ ...fresh(), ebaySeeded: false }, [], first.app, { ebay: true });
  assert.equal(seeded.sent.length, 0, "orders from before the watcher started are left alone");
  assert.equal(seeded.next.ebaySeeded, true);

  const later = fakeApp(items, undefined, [...orders, { ...orders[0], orderNumber: "11-2" }]);
  const { sent } = await run(seeded.next, [], later.app, { ebay: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, "Delist now: Levi's 501 jeans sold on eBay");
  assert.match(sent[0].body, /Depop: https:\/\/www\.depop\.com\/products\/sam-levis-501\n- Poshmark/);
  assert.ok(!later.calls.some((c) => c.startsWith("end_ebay")), "an eBay sale ends nothing on eBay");
});

test("an unpaid eBay order is looked at again once it is paid", async () => {
  const order = { orderNumber: "11-3", listingId: "123", itemId: "a", title: "Levi's 501 jeans", price: 40, soldOn: "2026-12-31", notASale: "not paid" };
  const unpaid = await run(fresh(), [], fakeApp(levis(), undefined, [order]).app, { ebay: true });
  assert.equal(unpaid.sent.length, 0);
  const paid = await run(unpaid.next, [], fakeApp(levis(), undefined, [{ ...order, notASale: null }]).app, { ebay: true });
  assert.equal(paid.sent.length, 1);
});

test("the state file round-trips and an unreadable one is not overwritten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "resell-watch-"));
  try {
    const path = join(dir, "state.json");
    assert.deepEqual(await readWatchState(path), { mail: null, ebaySeeded: false, handled: [] });
    await writeWatchState(path, { mail: { uidValidity: "7", uid: 3 }, ebaySeeded: true, handled: ["7:3"] });
    assert.deepEqual(await readWatchState(path), { mail: { uidValidity: "7", uid: 3 }, ebaySeeded: true, handled: ["7:3"] });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, "{not json");
    await assert.rejects(readWatchState(path), /can't be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
