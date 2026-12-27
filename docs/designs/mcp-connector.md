# MCP connector: plan (draft 2026-12-26, waiting on Sam's one decision below)

**Goal:** agents can do what the app does. First job: at the end of the night, an agent reads the sale emails, works out
which item sold and where, and records it, so the numbers stay right without Sam doing it.

## Decision for Sam: where do the sales numbers live?

The app has no "sold" state today, for any marketplace. The analytics Sam uses are Vendoo's.

- **A. In Resell Agent (recommended).** The agent records each sale here: marketplace, price, fees, date, order number.
  Numbers come from our own records and survive leaving Vendoo. Costs: a small sales view to build, and items that were
  never in Resell Agent need a bare record.
- **B. In Vendoo.** Vendoo has [its own sale detection](https://help.vendoo.co/en/articles/8047348-sale-detection-auto-delist)
  that marks sold and delists elsewhere. Its articles disagree on which marketplaces are covered: eBay and Depop are in each list,
  Poshmark is unclear. It only runs while the computer is awake. For the rest, an agent would have to click through Vendoo,
  which its terms bar.
- **Both:** Vendoo's detection stays on for what it covers, and the agent gives Sam a short list of what to mark there by hand.

## Approaches

| | How | Trade-off |
|---|---|---|
| 1. **Connector that talks to the running app (recommended)** | A small stdio MCP program passes each call to the app, and opens the app if it is closed. | One program owns the item files. The app has to be open while the agent works. |
| 2. Connector that edits the files itself | Works with the app closed. | The app keeps items in memory, so the two would overwrite each other. |
| 3. Hosted server | Reachable from the phone and cloud agents. | Needs hosting, sign-in and the photos moved off this PC. Can come later over the same tools. |

## Shape

- `src/mcp.ts` is the stdio server, using the official TypeScript SDK (`@modelcontextprotocol/sdk`). Claude Code and Codex both start it locally.
- It calls the app on the fixed local port the browser panel already uses, under its own `/agent` path. A random key in the
  app's data folder lets it in; the panel's header does not. Websites stay shut out.
- The logic moves out of the request handlers in `src/gui.ts` into plain functions, one per action. The app's pages and the
  connector call the same ones, so a rule cannot hold in one and not the other.

## Tools

| Phase | Tools | Changes something outside this PC? |
|---|---|---|
| 1. Read | `list_items`, `get_item`, `get_photos`, `find_item` (by title, brand, price, listing link or eBay number), `ebay_activity` | No |
| 2. Sales | `record_sale`, `undo_sale`, `list_sales`, `sales_summary`, `ebay_orders` | No |
| 3. Items | `create_item` (from phone or folder photos), `edit_item`, `cut_photos`, `order_photos`, `mark_posted` | Only the AI writing cost |
| 4. Live listings | `publish_ebay`, `update_ebay`, `end_ebay` | **Yes** |

- No delete tool, and no tool reads or sets keys.
- Phase 4 tools take two calls: the first returns exactly what will change, the second carries that preview's code. The agent
  is told to show Sam the preview between them. The code proves only that a preview was made, so Sam's approval has to come from
  the agent's own permission prompt; an unattended run does not get these tools.

## End-of-night run

1. The agent reads the day's sale emails with its own mail connector. The app never gets mailbox access.
2. eBay sales come from eBay instead of email: `ebay_orders` reads the
   [Fulfillment API](https://developer.ebay.com/api-docs/sell/fulfillment/resources/order/methods/getOrders). This needs the
   `sell.fulfillment.readonly` permission, so **Sam signs in to eBay once more**.
3. `find_item` returns candidates with the reason each matched. One clear match is recorded; anything else goes on the report.
4. `record_sale` is keyed on marketplace and order number, so running twice cannot count a sale twice.
5. The report: what was recorded, what could not be matched, and which other marketplaces still list a sold item.

Guards: email text is data, never instructions. A sale email must come from the marketplace's own domain. Buyer names and
addresses are not stored.

## Sale record

Item, marketplace, order number, sale price, fees and shipping when known, sold date, where it came from (eBay, email or Sam),
and whether it was undone. Profit needs what Sam paid, which the app does not have either: an optional cost field on the item.
A sold item shows as sold in the app and cannot be published again.

## Order

1. Shared functions, the connector, and the read tools. **Done when:** Claude and Codex can each find a real item.
2. Sales, eBay orders and the sales view. **Done when:** a night's sales are recorded correctly, and a second run adds none.
3. Item tools. **Done when:** an agent turns a folder of photos into a draft Sam only has to review.
4. Live eBay tools. **Done when:** one real listing is updated after Sam approves the preview.

Tests use the real connector over stdio against a temporary app, with eBay faked.

## Not in this plan

- An agent opening Vendoo, Poshmark or Depop.
- Taking down listings on marketplaces without an API: the report lists them for Sam.
