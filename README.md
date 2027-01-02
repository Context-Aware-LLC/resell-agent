# resell-agent

> Forked from [wuisabel-gif/resell-agent](https://github.com/wuisabel-gif/resell-agent)
> by Isabel Wu, who wrote the original tool. This fork adds eBay publishing from local
> photos, package weights and item specifics eBay accepts, batch listing, a filterable
> drafts view, and Depop copy that fits Depop's box; see the commit history from
> 2026-11-25 on.

A resale agent for the pieces worth selling well. Point it at photographs of a
garment or accessory, it identifies the piece, prices it against the market,
writes considered listings for eBay, Poshmark, Depop, OfferUp, and Nextdoor, and can
place the eBay listing for you.

Two halves:

- **Brain** (read-only, safe): photos → attributes → comps → price → listing copy.
  Comps are gathered in parallel across sources (eBay by default; Poshmark, ThredUp,
  The RealReal, Mercari optional), and the draft shows a per-platform price
  comparison. Only eBay is a sanctioned API, the rest are opt-in, ToS-risky
  scrapers, off unless you set their `ENABLE_*` flag. The suggested price stays
  eBay-anchored, since that's where `post` lists.
- **Hands** (eBay API): publishes a real listing via the eBay Sell API, photos
  uploaded from your own files.

Poshmark and Depop have no public API. The tool writes you ready-to-paste listing
blocks for both, sized to each site's description limit. A Depop assisted fill
(filled sell form, you click Post) is built, but since 2026-11-27 Depop's bot check
refuses the browser it drives, so Depop is copy and paste for now (see "Depop
assisted fill" below). Poshmark assisted fill isn't built. OfferUp and Nextdoor are
copy and paste too. The optional Poshmark
*price* source above only reads asking prices for comparison, and carries the same
risk, hence off by default.

## Why

A wardrobe accumulates value it rarely realises. The bag that's fallen out of
rotation, the barely-worn designer coat, the watch kept in a drawer, each is worth
real money to the right buyer. But selling it well is its own discipline: knowing the
honest market price rather than a lowball, writing a listing that reads as considered
rather than eager, and placing it where those buyers actually look.

resell·agent does that work. Photograph a piece and it returns a priced, polished
  draft, attributes, comparables, and listing copy for eBay, Poshmark, and Depop, so the value
in a closet is realised, not stored.

## The market

Those closet pieces sit inside a fast-growing market. Second-hand luxury is now worth
roughly **$40B to $63B** globally and growing about **8 to 10% a year**, on track
toward **$70B to $160B+ by the early 2030s**, expanding around three times faster than
the primary luxury market. North America is the largest region (about 38 to 40%),
then Europe (about 30%).

- **Handbags and leather goods** are roughly 34% of sales, driven by repeated
  first-hand price hikes; **watches and jewellery** are nearly 28%, on strong value
  retention; apparel keeps growing steadily.
- **72 to 80%** of buyers cite lower prices and value retention as the reason to buy
  pre-owned; **40 to 52%** cite sustainability and circular fashion.
- Counterfeit anxiety touches about **46%** of shoppers, and **64%+** of resale
  platforms have adopted AI and digital authentication in response.

resell·agent is a personal tool for that shift: it reads a piece, prices it from
comparables, drafts the listing, and identifies the house from the photo as a lead to
verify (identification, not authentication, see "what it won't do").

Sources: [Towards Consumer Goods](https://www.towardsconsumergoods.com/insights/second-hand-luxury-goods-market),
[Research and Markets](https://www.researchandmarkets.com/reports/6111024/secondhand-luxury-global-strategic-business),
[BCG](https://www.bcg.com/publications/2025/how-fashion-luxury-brands-can-win-secondhand-market),
[P&C Global](https://www.pandcglobal.com/research-insights/expansion-of-second-hand-luxury-market/).

## Seeing it detect

Point it at a whole outfit and it separates the pieces, the dress, the bag, the
sunglasses, the heels, reading, pricing, and matching each to a brand where its
design gives it away (a lead to verify, never a claim). Generic pieces honestly
come back "no confident match".

This is a real command: `npm run outfit -- --photos look.jpg` runs Claude vision as
the detector (a bounding box per sellable piece), crops each region, runs the normal
single-item pipeline on it, and writes `outfit.svg` (a detection overlay built from
the actual boxes) plus a paste sheet per piece. The three graphics below are
illustrative examples of that output.

Left: photographed from behind, the bag still reads Dior from its hardware and charm.
Right: in a toy shop, the pendant is named Van Cleef from the clover alone, and the
sunglasses honestly come back "no confident match". More scenes on the
[site](https://wuisabel-gif.github.io/resell-agent/case.html).

## How it works

![resell·agent flow: photographs to a published eBay listing](docs/flow.svg)

### Cutting the item out (`--clean`)

Two steps, both in [`src/brain/bgremove.ts`](src/brain/bgremove.ts):

1. **Remove the background.** `@imgly/background-removal-node` runs a U²-Net
   segmentation model that classifies each pixel as subject or background, and
   erases the background, leaving a transparent PNG with just the item.
2. **Auto-crop to the item.** Because everything outside the item is now
   transparent, its bounding box *is* the non-transparent pixels. `sharp.trim()`
   removes the transparent border (cropping tight to the item), then a small
   transparent pad is added back so it isn't flush to the edge.

The result is a centered, tight, transparent cutout, cleaner input for the vision
step and listing-ready (eBay composites transparent PNGs onto white). The crop is
best-effort: if `sharp` is unavailable it falls back to the uncropped cutout.

A visual operating guide lives in [`docs/index.html`](docs/index.html), serve it
(`python3 -m http.server -d docs`) or publish the `docs/` folder to GitHub Pages.
The walkthrough section has placeholder slots to drop your own photos and listing
screenshots into.

## Setup

1. Install and build: `npm install && npm run build` (rebuild after any code change;
   `npm test` builds and runs the tests)
2. Create a `.env` (gitignored) with `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`
   for a gateway, or `CLAUDE_BACKEND=subscription` to run locally on your Claude
   subscription; see below) and any eBay keys. Every other variable named in this README is
   optional.
   - `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` from developer.ebay.com when using eBay
   - keep `EBAY_ENV=sandbox` until you are ready to list for real

For GUI drafts that leave out eBay, eBay client credentials
are not needed: uncheck eBay and use copy/paste mode. The GUI Settings panel can
provide runtime credentials for a local process instead of putting them in `.env`.

### For pricing only

Nothing else needed. The Browse API uses an app token that the tool fetches
automatically. You do need production Browse access approved on your eBay app if you
set `EBAY_ENV=production`.

### Using your Claude subscription (local only)

On your own machine the app can run on your Claude Pro/Max subscription instead
of an API key. It calls the Claude Code CLI (`claude -p`, signed in once with
`claude`) in a bare session: no tools, MCP servers, hooks or CLAUDE.md. Each call
takes about 4-6 seconds and counts against your subscription's usage limits.

```
# .env
CLAUDE_BACKEND=subscription   # or "api" to force the key; unset = subscription only when no key is set
CLAUDE_CLI_MODEL=sonnet       # optional; any `claude --model` value
CLAUDE_CLI_PATH=...           # optional; when `claude` is not on PATH
```

Anthropic's terms allow a personal subscription only in Claude Code on your own
machine, so this mode refuses to run on Render (`RENDER` set); a hosted deploy
keeps `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`.

### Using an Anthropic-compatible gateway

The app uses the Anthropic Messages API directly. A third-party gateway can be
used if it supports `POST /v1/messages`, Anthropic message/image blocks, and the
response shape `{ "content": [{ "text": "..." }] }`. Put the host, model and
token in `.env` (without `ANTHROPIC_MODEL` the app uses `claude-sonnet-5-5`).
Claude Code's `~/.claude/settings.json` is not read by this Node app:

```
# .env
ANTHROPIC_BASE_URL=https://api.chr1.com
ANTHROPIC_MODEL=[xy8-按量计费]claude-sonnet-5
ANTHROPIC_AUTH_TOKEN=<gateway token>
```

The gateway URL may include `/v1`; the app avoids adding that path twice. Do not
paste the token into chat or commit `.env`. Confirm that the provider supports
image input because the photo-to-attributes step sends base64 image blocks. A
third-party gateway also has its own privacy, reliability, billing, and terms-of-
service implications.

### For posting (one-time)

Posting needs a user token plus a few account identifiers:

1. Register a redirect (RuName) on your eBay app and put it in `EBAY_REDIRECT_URI`.
2. `npm run auth-url`, open the printed URL, approve, copy the `code` from the redirect.
3. `npm run auth-exchange -- <code>`, paste the printed `EBAY_USER_REFRESH_TOKEN` into `.env`.
4. Create business policies (payment, return, fulfillment) and a merchant location once,
   via Seller Hub or the eBay Account API. Note the four IDs. You pass them to `post`.

## Usage

Draft (no posting):

```
npm run draft -- --photos front.jpg,back.jpg,tag.jpg --notes "small stain on left cuff"
```

Writes `draft.json` (data) and `draft.md`, a paste sheet with eBay, Poshmark, OfferUp, Nextdoor, and
Depop blocks (title, price range, description, item specifics) plus the photo
references. The price is shown as a **range with a suggested starting point**, not a
single number, since it's comp-derived. Send the `.md` to whoever's listing the item;
they copy the block into their own account. Review before sharing.

Descriptions fit each site's box: Depop 1,000 characters, Poshmark 1,500. Depop copy
follows a template (a summary, up to four details, one line per flaw, a closing) that
the code lays out; over the cap it gets one rewrite, then loses the closing, then
details from the end. Flaws are never dropped. Each item also gets a top-level type
(clothing, shoes, bags, accessories, jewelry, home, electronics, other).

Add `--clean` to remove photo backgrounds first (via `@imgly/background-removal-node`),
then auto-crop tight to the item (`sharp` trims the transparent margin, leaving a small
pad). It writes a transparent `*.clean.png` next to each photo, cleaner, centered input
for attribute extraction, and listing-ready (eBay composites transparent PNGs onto white).
`post` uploads the draft's photos to eBay itself. Note: the remover and crop
pull native deps (`sharp`, `onnxruntime-node`) whose install scripts you must approve on
`npm install`, and the remover downloads its model on first run. Auto-crop is best-effort:
if `sharp` is unavailable it falls back to the uncropped cutout.

The draft step also resolves the eBay leaf category and fills item specifics
automatically (Taxonomy API), so `post` no longer needs `--category`.

### A whole outfit at once

```
npm run outfit -- --photos look.jpg
```

Detects every sellable piece in one photo (Claude vision returns a box per item),
crops each region, and drafts them separately, so a full look becomes one paste sheet
per piece plus `outfit.svg`, a detection overlay drawn from the real boxes with each
piece's brand and price. Each crop runs the same pipeline as `draft` (attributes,
brand match, comps, price, copy).

### The dashboard

```
npm run gui
```

Starts a local review-and-publish dashboard on `http://127.0.0.1:3000` (the
printed port follows `GUI_PORT`). The top navigation switches between **New
listing**, **Items** and **Drafts & posting**. Pick photos, check the crops and cutouts, enter
notes, choose the platforms to draft for (all are ticked by default), build the item,
edit the copy, then click **Publish**. Its own **Publish to** boxes start with only the markets that have an API
(eBay); post the others by hand from their cards.
eBay publishes through the API; Depop would open its sell form filled in Chrome (see
"Depop assisted fill"). Each Depop and Poshmark card counts characters against its
cap: an over-long description still saves, but stops only that market at publish.
Publish results show under the Publish button. If eBay is unchecked, the pipeline skips eBay
active and sold comps and the review becomes copy/paste mode: set a manual price
and use each listing's **Copy listing** button. The GUI binds to loopback by default. A
`GUI_HOST` override is ignored unless `GUI_ALLOW_REMOTE=1` is explicitly set.

#### From phone photos to an item

**New listing** has two steps:

1. **Pick.** New photos in the phone folder (`Downloads\Mobile Devices`, where Windows Phone Link
   saves them) appear by themselves. Click the photos of one item; the order you click is the photo
   order. **Hide** puts photos with the earlier ones. Photos are only read, unless **Settings** says otherwise. Photos from
   anywhere else can be dropped in. Items sent by the phone app (below) come first, each as one group: **Take all**
   picks its photos in the order taken, and the text typed on the phone goes in the notes.
2. **Prepare.** Nothing is cut out until you press **Cut out checked photos**. Until then (or later) **Add more
   photos** brings in others, from any folder. Uncheck a photo that is ready as it is: it goes in the listing
   untouched. Checked ones get a suggested crop and a cutout on white, 1280 × 1280. Drag the crop
   box, lock every photo of the item to 1:1 or 3:4, turn the photo, or choose per photo between **Cutout**, **Original**
   and **Leave out**. The listing gets what you choose; the writer always reads the originals, so
   a tag lost in a cutout still counts.

A photo that comes in sideways or upside down is turned upright by a small local model
([tinylens/image-orientation-small](https://huggingface.co/tinylens/image-orientation-small), Apache-2.0,
22 MB, downloaded the first time). It acts only when it is fairly sure, so some are left for the turn button;
it does not level a slight tilt. Each saved item also adds its originals, and how they ended up turned, to
`orientation-set` in the app's data folder, to train on later. These copies stay when an item is deleted.

**Add photos** on an item uses the same two steps. Photos being prepared are not kept when the app closes.

**Settings** (the gear, top right) sets the incoming folder, an outgoing folder that gets each built item's photos in a
folder of its own (named from `{date}`, `{brand}`, `{category}`, `{title}`, `{sku}`), and what happens to the originals:
left there, moved, or overwritten with their cutouts. Overwriting cannot be undone.

#### The phone app

[Listing Capture](https://github.com/Context-Aware-LLC/listing-capture) puts a small **Next** button over the Pixel camera. It
sorts photos by item while you shoot and sends each finished item here. While this app is open it receives them on
`127.0.0.1:47616` (`src/phone-upload.ts`), into a folder per item in the phone folder. That listener accepts paired phones' photos
and nothing else. Set it up once, with Tailscale on both devices:

1. `tailscale serve --bg --https=8447 http://127.0.0.1:47616`. Never use `tailscale funnel` for it: that is public. The listener
   also turns away anything that came through Funnel.
   If the default local port is unavailable, set `RESELL_PHONE_PORT=48800` (or another free port) in the desktop's
   `.env`, restart Resell Agent, and change the Serve target to that port while keeping HTTPS 8447 unchanged.
2. Open this app once, which makes the key (`%LOCALAPPDATA%\resell-agent\phone-key`).
3. Plug the phone in and run `scripts\pair.ps1` from the Listing Capture repo, then tap **Pair** on the phone. Deleting the key file
   and restarting this app unpairs every phone.

Cutouts come from [Listing Prep](https://github.com/Context-Aware-LLC/listing-prep), a separate GPL-3.0
program that this app runs in the background, with ComfyUI's Python and your GPU. Without it, photos are
used as they are. Settings, in `.env`:

| Setting | Default |
| --- | --- |
| `PHONE_PHOTOS_DIR` | `Downloads\Mobile Devices` in your user folder; the Settings page wins |
| `LISTING_PREP_DIR` | `Documents\projects\listing-prep` in your user folder |
| `COMFY_HOME` | the first `%LOCALAPPDATA%\ComfyUI\*\ComfyUI` that has a `.venv` |

Double-clickable apps:

```
npm run desktop
npm run desktop:dist
```

`desktop` opens the dashboard in a window. `desktop:dist` builds a macOS `.dmg`
on a Mac, or a Windows installer plus portable `.exe` on a Windows machine.
GitHub Actions (`Desktop` workflow) can build both. The installers are unsigned,
so macOS Gatekeeper and Windows SmartScreen will warn on first open. They do not
include `.env`; use the in-app Settings panel, or put a `.env` in the app data
folder (`~/Library/Application Support/Resell Agent/` on macOS,
`%APPDATA%\Resell Agent\` on Windows). Native modules such as `sharp` are built
per OS, so a Windows `.exe` should be produced on Windows (or CI), not copied
out of a Mac build. The packaged app keeps draft/publish, eBay API posting and
Depop assisted fill (it ships `playwright-core` and drives your installed Chrome, so no
browser is bundled); it does not bundle background removal or local CLIP brand matching.

The page receives a private, HttpOnly per-process session cookie automatically;
there is no token to type into the normal local URL. API and photo routes reject
requests without that cookie, and state-changing requests also check their
same-origin `Origin` when a browser supplies one. If remote access is deliberately
enabled, the server prints a one-time token URL; prefer setting a long
`GUI_AUTH_TOKEN` instead of exposing the random token in shell history or logs.

The website in `docs/` is a static GitHub Pages guide. It can call a hosted
live-draft API so a visitor can upload a photo without putting the model key in
the browser. Deploy `render.yaml` on Render. Host and model are already in that
file (`https://api.chr1.com` and the Claude sonnet channel). In the Render
dashboard, set only `ANTHROPIC_AUTH_TOKEN` (the chr1 key). Keep
`SITE_ALLOWED_ORIGINS=https://wuisabel-gif.github.io`.
Local check: `npm run site-api`, then open `docs/example.html#live`. The sample
page talks to `https://resell-agent.onrender.com` unless you set
`localStorage.resell-agent-api` to your service URL.

The website must not receive credentials. Run `npm run gui` separately and open the printed
`http://127.0.0.1:<port>` URL. The GUI's collapsed Settings panel accepts
Anthropic gateway/native values and eBay account values for that process only.
They are sent to the protected local API on draft and publish, applied in memory,
and are never put in `draft.json`, DraftRecord, API responses, or localStorage.
Remote GUI access requires a deliberately configured public server, HTTPS, and
real authentication; the loopback HTTP server is intended for local use only.

To obtain the eBay refresh token without leaving the GUI: enter the eBay client ID,
client secret, environment, and registered redirect/RuName in Settings; click
**Create eBay sign-in link**, approve access in eBay, paste the returned code, then
click **Exchange code for refresh token**. The refresh token is placed in the
current process's memory and is not written to disk. You still need an eBay
Developer account, an app keyset, and a registered RuName. For copy/paste-only
drafts, uncheck eBay and none of those eBay credentials are needed.

The dashboard limits each request to 40 MiB, each upload to 10 MiB, each draft
to 12 photos and 30 MiB total. Uploaded files are decoded and re-encoded as
private JPEGs with `sharp`; SVG, HTML, malformed files and non-raster inputs are
rejected. Draft metadata, edits, photos and per-platform results are kept in a
private folder: `gui-data` under the app's own user data (`%LOCALAPPDATA%\resell-agent`
on Windows; the desktop app uses its Electron data folder), or `GUI_DATA_DIR`.
Saved items stay until you delete them. Only the leftovers of a build that never
finished are cleaned up. A draft ID is saved in browser local storage so a refresh
can recover it.

Building a listing opens its **item page**: photos, one marketplace-neutral title and
description to copy into a crosslister, and the item's details (category, brand, size,
color, material, condition, flaws, measurements, weight, retail, price). Each detail
shows where it came from: you, photo, looked up or guessed. One with no basis stays
blank, and size is never guessed. Editing a detail also updates the marketplace cards
that still had the old value. **eBay sold** and **Poshmark sold** open a search for
what the item has sold for.

**Side panel** opens the item in a narrow window that stays on top, to keep beside a
crosslister's form. Click a value to copy it (a tick marks what you have copied) and drag
the photos, one or all, onto the form. It never reads or touches the other site. Dragging
needs the desktop app; with `npm run gui`, use **Folder**.

#### Browser panel

The `extension` folder is a Chrome extension that docks an item beside Vendoo's form. Each value has its own **Fill**
button: check it, fix it if needed (the item keeps the change), and click. **Add photos** hands over all the item's photos.
**Labels** and **Tags** are both the item's tags, added one by one; one the page neither has nor offers to make is left to you.
A dropdown is set only when an option matches exactly. If a field is not found, click into it on the page and use **Put it in
the field I clicked**. The panel never presses Save.

To install: open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `extension`
folder. The app must be running; the panel reaches it on `127.0.0.1:27615`. Another crosslister is an entry in
`extension/sites.js` and its address in `extension/manifest.json`.

#### Sales

Mark an item sold in the **Sale** section of its page, or let an agent record it (below). The **Sales** page shows totals by month and
marketplace, and lets you fill in fees, shipping and what you paid. A blank means not known, so net stays high until it is filled in.
Undo takes a sale back. A sold item can't be published until its sale is undone. Sales live in `sales.json` beside the items, so
deleting an item keeps its sale.

#### Agents

`dist/mcp.js` is an MCP connector: an agent can find and read items, read eBay orders, and record, correct and total sales. It talks to
the app on `127.0.0.1:27615`, and opens the app if it is closed. It can't post, change or end a listing. A key in
`%LOCALAPPDATA%\resell-agent\agent-key` keeps websites out. To add it:

```
claude mcp add --scope user resell-agent -- node <this folder>/dist/mcp.js
codex mcp add resell-agent -- node <this folder>/dist/mcp.js
```

**Items** opens as a table: Item (brand and narrowest tag), Price, Markets (each icon opens the post), Posted and Qty. Click a name to
open the item, or a heading to sort. **Cards** switches to photos, tags and eBay activity. Posted is the earliest date known: eBay's
own start date, or the day you published or marked it posted here.

Tags are your own labels: add them on an item's card or page, then filter and sort by them on Items and Drafts & posting. Agents can
set them with `set_tags`. They also fill Vendoo's Labels, and its Tags, which buyers can see ("Item" is left out of those).

`mark_listed` records an item you posted by hand, with its date and link when known. `add_item` adds one the app never had, from its text and
without photos. `add_photos` gives an item with none its photos, from files on your computer.
`phone_items`, `cut_photos`, `adjust_photo` (rotate, or keep the original) and `create_item` take a folder of photos to a saved draft.

An agent can also bring in eBay listings made outside the app: `ebay_missing` lists them, and `import_ebay` saves one as an item with its
text, price and photos, or attaches it to an item already here. Those listings can only be changed on eBay.

Reading eBay orders needs one more eBay sign-in, because an older sign-in did not ask for it: `npm run auth-url`, approve, then
`npm run auth-exchange -- <code>`, and replace `EBAY_USER_REFRESH_TOKEN` in `.env`. Publishing works either way.

Marketplace cards and publishing are on **Drafts & posting**. Its list shows every stored GUI draft, newest first, with its first
photo, title, price, created time and each market's state (a published one links
to the listing). **Open** loads a draft back into the review view to edit and
publish; it keeps its draft ID, so its eBay SKU is unchanged and a published
market is not posted twice. A draft already live on eBay has an **Update eBay listing**
button on its eBay card: it compares the draft with the live listing, shows each
difference, and sends only the ones you leave ticked (photos, title, description,
price, category, weight, item specifics). Policies and the listing URL stay the same.
Add, remove and reorder a draft's photos in its **Photos** section; the first is the cover.
eBay allows this only through the API; its own site refuses to edit these listings.
Every card but eBay has **Post it yourself** buttons: open the marketplace, open a
folder of the draft's photos numbered in order, and copy each form field (Poshmark prices
are rounded to whole dollars). Poshmark's rules bar automation, so nothing there is automatic.
eBay item specifics are editable there (add, change
or remove a name and value) and save to the draft. A Depop listing lists the
fields the tool could not map, to fill in yourself. **Delete** removes the
draft's folder after a confirm; deleting a draft never ends its eBay listing.
A filter column narrows the list by platform (only where the listing is live or
marked posted) and by item type; each box shows how many drafts it would match.
Drafts made before item types existed are sorted by keyword from their category and
product name.

The publish endpoint accepts only a stored `draftId`. It merges the reviewable
title, description, finite price (a positive price is required for external
publishing), eBay category and eBay item specifics into the server's
stored draft; it does not trust a client-supplied full `DraftBundle`. Select at
least one of `ebay`, `poshmark`, `depop`, `offerup`, or `nextdoor`. eBay uploads the draft's photos through
eBay's Media API; pasted image URLs are optional and must be public HTTPS URLs. GUI eBay SKUs are stable for a draft
(derived from its draft ID), successful platform results are persisted, and a
retry skips those successful targets. The UI reports all/some/none explicitly;
failed and unknown results remain visible. A Depop tab where a submit was seen
but no listing URL was captured is `unknown`: check it before retrying to avoid duplicates.

Useful GUI defaults are `GUI_DEFAULT_SKU` (an optional stable SKU prefix),
`GUI_DEFAULT_MERCHANT_LOCATION_KEY`, `GUI_DEFAULT_FULFILLMENT_POLICY_ID`,
`GUI_DEFAULT_PAYMENT_POLICY_ID`, and `GUI_DEFAULT_RETURN_POLICY_ID`, set in
`.env`. Do not expose the GUI remotely unless you
understand the risk and deliberately opt in.

### Batch: a folder of items

Put one subfolder per item in a batch folder, its photos at the top level:

```
closet/
  green-fleece/
    1.jpg 2.jpg 3.jpg   the item's photos (.jpg .jpeg .png .webp, top level only)
    draft.json          written by the first run, then resumed
    .resell/            run.log (every state change) and error screenshots; never counted as photos
  boots/ ...
  batch.json            index of every item's per-market state, rebuilt each run
```

The night run drafts every item (eBay and Depop listings both) and publishes eBay
unattended, then exits:

```
node dist/cli.js post-batch closet
```

Later, at the computer, the Depop run fills each item's sell form for you to post
(see "Depop assisted fill"); `--tabs N` sets how many filled tabs are open at once (default 3):

```
node dist/cli.js post-batch closet --markets depop --tabs 3
```

Re-runs resume: an existing `draft.json` is never rebuilt or overwritten, and a
published market is skipped. The eBay SKU comes from the photos' bytes and is
saved in `draft.json`, so a retry publishes under the same SKU. A re-created
`draft.json` computes it again from the photos and the current `GUI_DEFAULT_SKU`
prefix: the same SKU as long as that prefix is unchanged. Two folders with identical
photos would share it: the one already holding a draft with results (else a draft,
else the first by name) proceeds, and each other one is an error row ("same photos
as <folder>; reshoot one photo or delete the copy"). Photos are re-read from the item folder at publish, so the batch folder can
move between runs.

A draft is **held** when its brand was inferred rather than read off a label, or
its price rests on fewer than 3 comps. No market publishes a held draft until you
check it and release it with `mark --approve`.

`node dist/cli.js status --batch closet` shows every item and market in a table and
flags `UNKNOWN`, `HELD` and unmapped Depop fields; add `--json` for the index itself.
Resolve a flagged item by hand with `mark`:

- `mark --draft closet/boots/draft.json --market depop --posted <url>`: you checked
  Depop and it is live (the URL must be on depop.com); the market becomes `published`.
- `mark --draft closet/boots/draft.json --market depop --not-posted`: it isn't; the
  next Depop run fills it again.
- `mark --draft closet/boots/draft.json --approve`: release a held draft.

eBay is never marked by hand: a re-run retries it under the same SKU. Exit codes:
`2` usage (no batch folder, no item subfolders, a bad flag), `3` incomplete (an item
not drafted, held, unknown or errored, or a requested market not published; `--json`
still carries the full outcome).

### Depop assisted fill

**Blocked since 2026-11-27.** Depop answers the tool's Chrome with a "Sorry, not
authorized" 403 page, while the same sell page loads in an everyday Chrome, so it
is the automated browser Depop refuses, not the network. The tool does not try to
get past that check. The session stops at start, quotes the page it saw, and saves
a screenshot and the page's HTML beside the draft. Until Depop's Partner API is an
option, paste the Depop block from the draft instead. The rest of this section
describes the fill as built.

Depop has no posting API, so the tool fills the sell form and you click Post:

```
npm run build && node dist/cli.js post-batch <dir> --markets depop [--tabs 3]
```

- It starts your installed Google Chrome with its own profile,
  `%LOCALAPPDATA%\resell-agent\profiles\depop` (macOS: `~/Library/Application Support/resell-agent/profiles/depop`;
  `BROWSER_AUTOMATION_PROFILE_DIR` moves the root). It never uses your everyday
  Chrome profile. The first time, sign in to Depop in that window; the session
  continues once the sell form loads.
- Chrome listens on a random debug port on 127.0.0.1 only while the session runs, and
  the session closes that Chrome when it ends. If Chrome isn't found, install it or set
  `CHROME_PATH`. If that profile's Chrome is already open without the port, close it and re-run.
- Up to 3 filled tabs are open at once (`--tabs N`); the next item fills when you post
  or close one. Fields the tool couldn't map are outlined in the tab and named in its banner.
- Before each fill it checks the item's eBay listing: sold or ended is skipped. While a
  tab waits it re-checks every 10 minutes and when you come back to the tab after 5+
  minutes, and puts up a red "SOLD ON EBAY, don't post" banner if it sold.
- What a tab ends as is saved per item: listing URL captured is `published`; tab closed
  with no submit is `not_posted` (filled again next run); a submit with no URL (a click on
  Post counts as one), or the window closing, is `unknown` (check Depop, then `mark --posted <url>` or `--not-posted`).
- A captcha, a policy or restriction notice, or being signed out stops the Depop session
  with the reason; nothing retries on its own. Each item's run log and any error
  screenshot are in `<item>/.resell/`.

`ENABLE_BROWSER_AUTOMATION` and the `*_BROWSER_FLOW` JSON flows are gone; a leftover
value in `.env` is ignored.

### The reference library

`npm run index -- --dir refs` embeds your own photos into a small local library;
every later draft is matched against it by nearest neighbour (CLIP embeddings,
no keys, offline). The same cream bag, two outings apart:

### Posting to several platforms

```
npm run post -- --draft draft.json --platforms ebay,poshmark,depop \
  --location my-location-key \
  --fulfillment <id> --payment <id> --return <id>
```

`post` runs the same publish engine as the GUI's **Publish**: eBay through the
Sell API, Depop through one assisted-fill tab (blocked, see above; Poshmark isn't built
yet). Each platform's
result is saved back into `draft.json`, so re-running `post` retries only what
failed. eBay settings are saved too, and the four eBay IDs fall back to the
`GUI_DEFAULT_*` values in `.env`. A platform reported `unknown` may already be
live: check it before retrying. `npm run status -- --draft draft.json` shows where
each platform stands.

`--category <id>` is optional, pass it only to override the auto-resolved one.
eBay needs a package weight (item plus box, in lb) for calculated shipping. The draft
estimates one; check it on a scale and pass `--weight <lb>` or edit it on the GUI's
eBay card. A draft with no weight stops before anything reaches eBay.
eBay photos upload from the draft through eBay's Media API (the user token needs the
`sell.inventory` scope). `--images` is optional: public HTTPS URLs used instead of uploading.
Edit titles, descriptions or prices by editing `draft.json` before posting.

### For agents

Every command takes `--json`: stdout then carries exactly one envelope,
`{ "ok", "command", "data", "error": { "code", "message", "hint" } }`, and all
logging goes to stderr. Call `node dist/cli.js <command> --json` directly (it loads
`.env` itself); `npm run` prints a banner on stdout that breaks parsing.

- `help --json` lists every command, flag and exit code.
- Exit codes: `0` ok, `1` error, `2` usage, `3` publish incomplete (`data` still
  holds the per-platform results).
- `post` takes a lock on the draft, so two agents can't publish it at once.
- `outfit` writes one postable `outfit-N.json` draft per detected piece.

### When something sells

`npm run watch-sales` watches your selling Gmail and eBay orders. When an item sells, it ends the item's eBay
listing and emails you every other marketplace it is still up on, within about a minute. Depop, Poshmark and
Mercari listings stay yours to take down. Setup: [docs/sale-watch.md](docs/sale-watch.md).

## Design notes

- Pricing uses sold comps when available. Sold data needs the Marketplace Insights API,
  which is separately gated. `getSoldComps` in `src/ebay/browse.ts` is fully wired but
  dormant: once eBay approves the `buy.marketplace.insights` scope for your app, set
  `EBAY_INSIGHTS=1` and it turns on with no code change. Until then the tool falls back
  to active-listing asks discounted 15 percent.
- Cross-platform price comparison: the draft shows a trimmed median + range per
  source (eBay sold, eBay active, Poshmark). Only eBay has a sanctioned API. The
  Poshmark, ThredUp, The RealReal, and Mercari sources (`src/poshmark.ts`,
  `thredup.ts`, `therealreal.ts`, `mercari.ts`, sharing `src/sources.ts`) hit
  unofficial internal endpoints, each is against that platform's ToS, fragile, and
  off unless you set its `ENABLE_*` flag; account/IP-ban risk is yours. Each yields
  `[]` when off or blocked, so the draft never depends on them. The suggested price
  stays eBay-anchored (post lists to eBay); other platforms only inform the
  comparison. Add another source behind the same `Comp[]` shape with a new `source`
  value and an `ENABLE_*` gate.
- When a piece is a specific model the vision step recognises, it names the exact
  product (`productName`, never invented, always flagged to verify). With
  `ENABLE_RETAIL=1`, the draft then looks up where that exact piece sells NEW
  (`src/retail.ts`, an unofficial Google Shopping scrape, same ToS caveats as the
  other scrapers) and lists retailer, price, and link on the paste sheet, so a
  Valentino midi prices like a Valentino midi, not like "a yellow dress".
- Brand is identified from the photo: read off a visible label, or inferred from
  design signatures when there's none (the draft flags an inferred brand to verify).
  Two optional brand-lead sources feed the vision step (both off by default, both a
  lead to confirm, never proof):
  - `ENABLE_BRAND_MATCH=1` runs a **local CLIP visual match** (`src/brandvision.ts`,
    transformers.js) over the photo bytes. Ours, no scraping/key/ToS risk; first run
    downloads a ~150MB model (`npm i @huggingface/transformers`). Two modes:
    - **Nearest-neighbour over your own catalog** (the durable core). Drop reference
      photos into `refs/<Brand>/*.jpg` (or `refs/Brand__desc.jpg`), then
      `npm run index -- --dir refs` builds `brand-index.json` (`src/nnindex.ts`, brute-force
      cosine). Each draft embeds the photo and matches it against the index, so it knows
      *your* brands and can be extended to full photo-to-listing matching.
    - **Zero-shot fallback** when no index exists: classifies against a curated house
      list, so it only names brands on that list.
  - `ENABLE_IMAGE_SEARCH=1` with `--image-url https://<public-photo>` runs an unofficial
    Google reverse-image lookup (`src/imagesearch.ts`). Same caveats as the scrapers:
    against Google's ToS, fragile, often blocked, needs a public URL.
- Category and item specifics are resolved at draft time via the Taxonomy API
  (`src/ebay/taxonomy.ts` + `src/brain/aspects.ts`). Best-effort: if eBay can't suggest
  a category, the draft still builds and you pass `--category` on `post`. Item specific
  values snap to the category's own value lists, the condition is one the category
  allows, and a publish stops before any eBay call when a required specific is missing.
- All the publish routing lives in `src/publish.ts`: eBay uses the API path in
  `src/ebay/sell.ts`; Depop fills run in a session from `src/depop-fill.ts` (the form
  script, its selector map and submit detection) on the Chrome that
  `src/browser-automation.ts` starts or attaches to.
- The brain modules only depend on the Anthropic client, so you can reuse them headless.

## Layout

```
desktop/
  main.mjs          Electron shell that opens the local GUI in a window
src/
  cli.ts            command line (human or --json): draft | outfit | status | post-batch | mark | post | index | gui | auth-url | auth-exchange | help
  batch.ts          post-batch runner: intake, night eBay phase, Depop phase, batch.json index, run log
  draft-file.ts     draft.json: stable id and SKU, photos, saved publish results, post lock, mark
  load-env.ts       loads ./.env for the CLI
  gui.ts            local dashboard: draft review + publish orchestration
  gui-client.ts     the dashboard's browser script: views, cards, Drafts filters
  item-type.ts      top-level item type, with a keyword fallback for older drafts
  detect.ts         outfit detection: a box per sellable piece
  outfit.ts         outfit runner: crop each piece, draft it, write outfit.svg
  sheet.ts          the draft.md paste sheet
  publish.ts        publish routing: eBay API + Depop session
  depop-fill.ts     Depop sell-form script, selector map, submit detection, session
  browser-automation.ts  installed Chrome on a dedicated profile, over CDP
  gui-validation.ts  GUI boundary validation, editable-field merge, stable SKU
  mcp.ts            MCP connector: tool descriptions, passes calls to the app
  agent-tools.ts    what those tools do, inside the app
  agent-link.ts     the port and key between the two
  find-item.ts      matches a sale email to an item
  sales.ts          the sales record (sales.json)
  sales-client.ts   browser script for the Sales page
  gui-drafts.ts     GUI Drafts list rows, draft-id format
  item-fields.ts    an item's fields, where each value came from, edits, sold-search links
  env.ts            shared truthy environment-flag parser
  pipeline.ts       photos -> priced listings
  types.ts
  config.ts         .env loader + eBay endpoint derivation
  brain/
    anthropic.ts    tiny Messages API client
    claude-cli.ts   local-only backend: same calls via `claude -p` on your subscription
    extract.ts      photos -> attributes (vision)
    price.ts        comps -> price (trimmed stats)
    listing.ts      attributes -> platform-tuned copy
    aspects.ts      attributes -> eBay item specifics
    market-fields.ts  attributes -> Depop form fields (category, size, condition, ...), unmapped ones flagged
  ebay/
    auth.ts         app token (per-scope), user consent, refresh
    browse.ts       active comps + sold comps (dormant, EBAY_INSIGHTS)
    taxonomy.ts     category suggestion + required aspects
    media.ts        local photos -> eBay Media API image URLs
    sell.ts         inventory item -> offer -> publish
    orders.ts       read-only orders, without the buyer
    revise.ts       compare a draft with its live listing, update the chosen fields
```

## Roadmap

- Facebook Marketplace, starting with better support for items that aren't clothing
- Depop through its Partner API, which would replace the blocked form fill
- Marketplace Insights for real sold comps
- Poshmark read-only comps via a scraper, for cross-platform pricing
- Poshmark assisted fill on the same contract as Depop
