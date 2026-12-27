# Listing studio: build plan (approved 2026-12-25)

**Goal:** phone photos become a finished listing (clean photos, every field filled) that lands in Vendoo's form.

**Shape:** resell-agent's local app is the engine and holds one record per item. A side panel feeds the
crosslister by copy and drag. Nothing is tied to Vendoo, because it is on trial (and owns posting for now).

## Decisions

- Writing runs on our own API key, because Vendoo's AI allowance is very small.
- Price research is optional. Without sold-match data it is poor; sold-search buttons replace it.
- Any field inferable from input or outside sources is filled, and marked with where it came from.
  No basis means blank. Size is never guessed without a label.
- Drafts and posting live on their own page.

## Phases

Each phase is usable on its own and gets its own task-level plan before it is built.

### 1. Complete, lasting items (built 2026-12-25)
- Unpublished drafts no longer expire; they used to be deleted 24 hours after the last change.
- One general listing (title, description) for the crosslister, beside the per-market ones.
- Full field set: category, brand, size, color, material, condition, flaws, measurements, weight, retail, price.
  Each carries a source: you / photo / looked up / guessed.
- eBay and Poshmark sold-search buttons (plain links).
- Drafts and posting move to their own page.

**Done when:** an item from a few photos shows every fillable field with its source and is still there next week.

**Order (Sam, 2026-12-26):** 3 and 4 were built together, then 2.

### 2. Side panel (built 2026-12-26)
- A narrow always-on-top window of the desktop app, beside Vendoo's form: click a value to copy it, drag the photos.
  Blank fields are listed. It never touches Vendoo's page. Works for any crosslister.
- **Why not the Chrome extension that fills the form:** [Vendoo's terms](https://www.vendoo.co/terms) (updated 2023-11-02)
  bar access "through automated or non-human means, whether through a bot, script or otherwise", with no exception for a
  person pressing Save, and let Vendoo close an account without warning. Sam chose the panel, and to ask Vendoo.
  A yes in writing reopens the extension; until then no agent opens Vendoo in Sam's browser either.
- **2026-12-26, Vendoo's AI support agent replied (email "Permission to autofill my own listings"):** no CSV import. Its
  documentation does not say whether a form-filling extension is allowed; it called a tool "reasonable" if Sam reviews and
  finalizes each listing, and "mostly manual" the safest. No person at Vendoo has answered, so this is not permission
  under the terms. It does not cover agents browsing Vendoo.
- **Browser panel (built 2026-12-26, `extension/`):** Sam accepted that risk and chose to build. One click fills one field, so
  each click is his review; there is no fill-all, and nothing presses Save. It finds fields by their labels because the real
  form has not been seen: **Copy this page's field names** gives what is needed to tune `extension/sites.js`.

**Done when:** a real item reaches a saved Vendoo listing without retyping.

### 3. Phone inbox (built 2026-12-26)
- Settings: `PHONE_PHOTOS_DIR`, `LISTING_PREP_DIR`, `COMFY_HOME` (README, "From phone photos to an item").
- The app shows new arrivals in `Downloads\Mobile Devices`; tick the photos that make one item.

**Done when:** an item starts without a file picker.

### 4. Fold in Listing Prep (built 2026-12-26)
- Listing Prep is a windowless worker (photos and crops in, cutouts out) that the app runs.
  It stays in its own repo: it is GPL-3.0, resell-agent is MIT.
- Crop editor and 1:1 / 3:4 locks are in the app. The old window and its folder watcher were removed 2026-12-26, after Sam took a real item through.

**Done when:** photo to listing happens in one window.

## Not in this plan

- Automated price research.
- Replacing Vendoo (posting, delisting, sales and profit tracking).
- Running without the desktop PC, or distributing to other people (needs a hosted backend).
