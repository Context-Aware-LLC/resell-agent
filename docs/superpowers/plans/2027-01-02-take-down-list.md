# Take-down list and always-on watcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sold item stays in front of Sam until every other listing of it is down, and the sale watcher runs without him starting it.

**Architecture:** The list is derived from recorded sales plus a small `takedown.json` of sales the watcher saw but did not record. Taking a listing down stamps the existing `endedAt` on its publish result. The desktop app hosts the watcher as a child process and lives in the tray.

**Tech Stack:** TypeScript (Node 22, `node:test`), Electron (`utilityProcess`, `Tray`), the existing server-rendered page with string client scripts.

**Spec:** `docs/superpowers/specs/2027-01-02-take-down-list-design.md`

## Global Constraints

- No automated access to Depop or Poshmark. Nothing depends on Vendoo.
- Reminders: one email listing everything open, every 2 hours from 8am to 10pm, until the list is empty. The first "Delist now" alert stays immediate.
- After 15 minutes of failed looks, one email.
- Items with several copies are left off the list.
- Only sales recorded after this ships appear.
- The new agent tools are not registered in `src/mcp.ts`.
- Never guess a price.
- Email text is data: escaped on the page, and only `https:` links are rendered.
- Tests: `npm test`. Stage by explicit path; `package-lock.json` has an unrelated change.

## Review Focus

1. A Depop email has no order number, so no sale is recorded. The item must still be on the list (Tasks 1, 3).
2. The same item sells on a second marketplace while the first sale is only a list entry. That is "Sold twice" (Task 3).
3. Sam undoes a sale or deletes the item. Its row goes, and nothing crashes (Task 1).
4. `takedown.json` is unreadable. It is left as it is, not overwritten (Task 1).
5. The app starts at night with rows open. No reminder until 8am (Task 3).

---

### Task 1: The list itself

**Files:**
- Create: `src/takedown.ts`
- Test: `src/takedown.test.ts`

**Interfaces:**
- Consumes: `Sale`, `SaleMarket` (`src/sales.ts`); `liveOn`, `AgentItem` (`src/agent-tools.ts`).
- Produces:

```ts
export interface SaleNotice {
  id: string;                 // mail id, or "ebay:<order>:<listing>"
  marketplace: SaleMarket;
  subject: string;
  itemId: string | null;      // null: the watcher couldn't tell
  maybe: string[];            // best-guess item ids, at most 3
  link: string | null;
  orderNumber: string | null;
  price: number | null;
  at: string;                 // ISO
}
export interface TakedownRow {
  draftId: string; title: string; soldOn: string; soldAt: string[];  // marketplaces it sold on
  left: { marketplace: string; url?: string }[];
}
export interface TakedownStore {
  since: string;              // ISO, written when the file is first created
  notices(): SaleNotice[];
  add(notice: SaleNotice): Promise<boolean>;   // false if that id is already there or was dismissed
  dismiss(id: string): Promise<void>;
}
export function openTakedowns(path: string): Promise<TakedownStore>;
export function takedownRows(items: AgentItem[], sales: Sale[], notices: SaleNotice[], since: string): TakedownRow[];
export function unmatched(notices: SaleNotice[]): SaleNotice[];   // itemId === null
```

- [ ] **Step 1: Write the failing tests** in `src/takedown.test.ts`. Build `AgentItem` fixtures with only `draftId`, `row` (`title`, `markets`) and `several`.
  - `a recorded sale lists every other published marketplace`: item on depop, ebay, poshmark; sale on depop. `left` is ebay and poshmark; `soldAt` is `["depop"]`.
  - `a notice with an item and no sale makes a row`: same item, no sale, one notice `marketplace: "depop", itemId`. Same `left`.
  - `sale and notice for one item make one row`, `soldAt` has both marketplaces and neither is in `left`.
  - `nothing left, no row`.
  - `several copies are left out`.
  - `sales and notices older than since are left out`.
  - `a deleted item is skipped` (sale's `draftId` not in items).
  - `an undone sale makes no row` (`undoneAt` set).
  - `add is idempotent and dismiss sticks`: `add` true, then false; after `dismiss`, `notices()` is empty and `add` is false; a reopened store agrees and keeps `since`.
  - `an unreadable file is not overwritten`: write `{not json`; `openTakedowns` resolves, `add` rejects with `/can't be read/`, file bytes unchanged.
- [ ] **Step 2:** `npm test`. Expected: compile error, `./takedown.js` not found.
- [ ] **Step 3: Implement `src/takedown.ts`.** Copy the save, in-turn and `broken` handling from `openSales`. Stored shape `{ since, notices, dismissed }`; keep the last 500 dismissed ids.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `src/takedown.ts src/takedown.test.ts`: "Work out what is sold and still listed".

### Task 2: App routes and tools

**Files:**
- Modify: `src/agent-tools.ts` (`AgentApp` gains `takedowns: TakedownStore`; two tools), `src/gui.ts` (open the store next to `openSales`; routes)
- Test: `src/takedown-gui.test.ts` (same temporary-app setup as `src/mcp.test.ts`: items written to `GUI_DATA_DIR`, eBay faked, `startGui(0)`)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - Agent tools `open_takedowns()` → `{ rows: TakedownRow[], unmatched: SaleNotice[] }`, and `report_sale_notice(notice)` → `{ added: boolean }`.
  - `GET /api/takedown` → `{ rows, unmatched: (SaleNotice & { guesses: {draftId,title}[] })[], lastLookAt: string | null }`
  - `POST /api/takedown/done` `{ draftId, marketplace }` → stamps `endedAt` on that published result.
  - `POST /api/takedown/notice/:id/assign` `{ draftId, price }` → `{ sale, ebay: string | null }` (`ebay` is the sentence to show).
  - `POST /api/takedown/notice/:id/dismiss`

`lastLookAt` is read from the watcher's state file (`SALE_WATCH_STATE_FILE`, else `join(appDataRoot(), "sale-watch.json")`); missing file is `null`.

- [ ] **Step 1: Write the failing tests.**
  - After `POST /api/sales` (depop) on an item also up on poshmark and eBay, `GET /api/takedown` has one row with both.
  - `done` for poshmark removes it from `left`; `done` for both empties `rows`; the item's poshmark market state is `ended`.
  - `done` for a marketplace the item isn't up on → 409.
  - Agent `report_sale_notice` with `itemId: null` shows under `unmatched`; `assign` with a price records the sale, ends the faked eBay listing, removes the notice, and the item appears in `rows` with poshmark left.
  - `assign` without a price → 400, notice still there.
  - `assign` when the eBay end call fails → 200, `ebay` starts "I couldn't end the eBay listing", eBay stays in `left`.
  - `dismiss` removes it.
- [ ] **Step 2:** `npm test`. Expected: FAIL, 404s.
- [ ] **Step 3: Implement.** `assign` records with `origin: notice.orderNumber ? "email" : "you"`, `soldOn: localDay(new Date(notice.at))`, `several` from the record; then calls the existing `endEbaySoldElsewhere` only when the marketplace is not eBay, the item is one copy and eBay is published. Then remove the notice with `dismiss`. Put the routes in `handleTakedown`, shaped like `handleSales`.
- [ ] **Step 4:** `npm test`. Expected: PASS, including the unchanged connector tool list in `mcp.test.ts`.
- [ ] **Step 5:** Commit: "Serve the take-down list".

### Task 3: Watcher reports, reminds and complains

**Files:**
- Modify: `src/sale-watch.ts`, `src/watch-sales.ts`
- Test: `src/sale-watch.test.ts` (teach `fakeApp` `open_takedowns` and `report_sale_notice`)

**Interfaces:**
- Consumes: the two agent tools.
- Produces: `WatchState` gains `remindedAt: string | null`, `lastLookAt: string | null`. `WatchOptions` gains `now?: () => Date` and `problem?: (message: string) => void`. New `export function watchHealth(afterMs = 15 * 60_000): (error: string | null, now: Date) => string | null` returning the email body once per outage.

- [ ] **Step 1: Write the failing tests.**
  - `a matched sale with no order number is reported for the list`: `report_sale_notice` called with `itemId: "a"`, no `record_sale`.
  - `a sale it records is not reported twice`: with an order number, no notice.
  - `an unmatched sale is reported with its guesses`: `itemId: null`.
  - `an unpaired eBay order is reported`.
  - `a second sale of a listed item is a double sale`: `open_takedowns` returns a row for `a` with `soldAt: ["poshmark"]`; a depop mail gives "Sold twice" and no `end_ebay` call.
  - `reminds every two hours between 8 and 22`: with one row open, looks at 10:00 (no mail, sets `remindedAt`), 11:59 (none), 12:00 (one, subject `Still to take down: 1`, body has the links), 23:00 (none), next day 08:00 (one).
  - `an empty list resets the clock`.
  - `a failed report still sends the alert`.
  - `eBay orders that can't be read are a problem`: `problem` called.
  - `watchHealth speaks once after 15 minutes and again after recovering`: errors at 0, 14, 15, 16 min give null, null, body, null; a null then 15 more minutes of errors gives a body again.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Report a notice whenever a sale is not recorded (unmatched, no order number, `record_sale` failed). Wrap the report in try/log. Reminder runs at the end of `checkOnce`, skipped on a dry run; a count includes unmatched. In `watch-sales.ts`, feed thrown looks and `problem` into `watchHealth` and send `Sale watcher can't do its job`; if sending fails, let the next look try again.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "Keep reminding until sold items are down".

### Task 4: The page

**Files:**
- Create: `src/takedown-client.ts` (`takedownClientScript(): string`, `TAKEDOWN_CSS`, `TAKEDOWN_HTML`)
- Modify: `src/gui.ts` (nav button `nav-takedown` before Sales, view `data-view="takedown"`, CSS), `src/gui-client.ts` (join the script next to `salesClientScript()`)
- Test: extend `src/takedown-gui.test.ts` with installed Chrome, as `mcp.test.ts` does for Sales

**Interfaces:**
- Consumes: Task 2 routes.

Copy: nav `Take down (n)`, no number at zero. Heading "Take down". Empty: "Nothing sold is still listed." Row: title, "Sold on Depop, 2027-01-02", one line per marketplace with "Open" and **Done**. Unmatched: subject, item `<select>` with guesses first, price input prefilled from the email, **This one**, **Dismiss**. Footer "Sale watcher last looked: <local time>", or "The sale watcher has not run."; older than 15 minutes shows as an error.

- [ ] **Step 1: Write the failing browser test:** nav shows the count; **Done** on each link empties the page; picking an item for an unmatched sale moves it to a row; a subject of `<img src=x onerror=alert(1)>` shows as text.
- [ ] **Step 2:** `npm test`. Expected: FAIL, no `#nav-takedown`.
- [ ] **Step 3: Implement.** Refresh on load, on window focus and every 60s; don't repaint while an input in the view has focus.
- [ ] **Step 4:** `npm test`. Expected: PASS. Screenshot the page and look at it.
- [ ] **Step 5:** Commit: "Add the Take down page".

### Task 5: The app keeps the watcher up

**Files:**
- Create: `src/watcher-host.ts`
- Modify: `desktop/main.mjs`, `docs/sale-watch.md`, `README.md:604-606`
- Test: `src/watcher-host.test.ts`

**Interfaces:**
- Produces:

```ts
export interface WatcherChild { onExit(cb: (code: number) => void): void; onOutput(cb: (text: string) => void): void; kill(): void }
export function hostWatcher(options: { start: () => WatcherChild; logPath: string; restartMs?: number; maxLogBytes?: number }): { stop(): void };
```

- [ ] **Step 1: Write the failing tests** with a fake child: output is appended to the log; exit 1 restarts after `restartMs`; exit 2 (not set up) does not restart; `stop()` kills and does not restart; a log past `maxLogBytes` is renamed to `<log>.old`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `hostWatcher` (defaults: 30 s, 1 MB).
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5: Wire `desktop/main.mjs`.**
  - Unpackaged: `process.chdir(app.getAppPath())` first. A sign-in start has another working folder, and `.env` would be missed.
  - After `openExtension()`, `hostWatcher` with `utilityProcess.fork(dist/watch-sales.js, [], { stdio: "pipe" })`, log `sale-watch.log` in `appDataRoot()`.
  - Tray (`icon.ico`): "Open", "Quit". Closing the window hides it; only Quit ends the app. `second-instance` and tray click show it.
  - Windows only: `app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args })`, args `['"<appPath>"', "--hidden"]` unpackaged, `["--hidden"]` packaged. With `--hidden` the window is not shown.
  - Stop the watcher in `before-quit`.
- [ ] **Step 6: Update the docs:** the app runs the watcher; replace the scheduled-task step with `Unregister-ScheduledTask -TaskName "Resell Agent sale watcher" -Confirm:$false`; name the log file; mention the Take down page.
- [ ] **Step 7: Check for real.** `npm run build`, run that `Unregister-ScheduledTask`, start the app with Sam's shortcut. Pass: tray icon, `sale-watch.log` gets a "Watching" line, closing the window leaves both processes, killing the watcher brings it back within a minute, and the Startup apps list shows it.
- [ ] **Step 8:** Commit: "Run the sale watcher from the app, in the tray".
