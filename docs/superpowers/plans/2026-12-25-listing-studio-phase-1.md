# Listing studio, phase 1: complete, lasting items

**Goal:** an item built from a few photos shows every fillable field with its source, and is still there next week.

**Spec:** `docs/designs/listing-studio.md`, phase 1. **Tech:** TypeScript/Node, `node --test`, no new dependencies.

**Architecture:** each value lives once, in `draft.attributes` (price in `draft.price.suggested`). A `sources` map
beside the attributes says where each came from. `src/item-fields.ts` turns that into the field list, applies edits,
and builds the sold-search links. The GUI gets an item view and a separate drafts-and-posting view.

## Global constraints

- Fields: category, brand, size, color, material, condition, flaws, measurements, weight, retail, price.
- Sources: you / photo / looked up / guessed. No basis means blank. Size is never guessed without a label.
- Drafts saved before this change (25 on disk, all live eBay listings) must open, edit and publish as before.

## Review focus

- An old draft with no `sources`: opens with conservative sources, never "you".
- Changing price, condition or size on the item: marketplace cards must not publish the old value.
- A price Sam set by hand on one marketplace card: an item price change leaves it alone.
- An unreadable `draft.json`: never deleted.
- Saving an unchanged field: its source stays.

## Task 1: items last

**Files:** `src/gui.ts`, `src/gui-drafts.ts`, tests `gui-drafts.test.ts`, `gui-mark.test.ts`, README, TODOS.

- `cleanupAbandonedBuilds(now?)` replaces `cleanupExpiredDrafts`. It removes only folders with no `draft.json`
  (a build that died part-way), a day after they were last touched. `GUI_DRAFT_TTL_MS` and `keepFromSweep` go.
- Without `GUI_DATA_DIR`, store under the user's data folder, not the system temp folder.
- Tests: unpublished and unreadable drafts survive a sweep run years ahead; an old folder with no `draft.json` goes.

## Task 2: fields with sources

**Files:** create `src/item-fields.ts` + test; modify `types.ts`, `brain/extract.ts`, `item-type.ts`, `pipeline.ts`.

- `ItemAttributes.sources?: Partial<Record<FieldName, FieldSource>>`.
- `itemFields(draft): ItemField[]` with `{ name, label, value, source }`; blank value has `source: null`.
- `withSources(attrs, reported, notes)`: maps the model's `notes|photo|guess`; "notes" with no notes written falls
  back to the default; a guessed size is dropped; shoe measurements are kept only from notes.
- `withLookups(attrs, retail)`: median new price becomes `retail`, unless Sam's notes or a tag gave it.
- `priceSource`: comps mean "looked up", otherwise "guessed".

## Task 3: edits and the general listing

**Files:** `item-fields.ts`, `brain/listing.ts`, `pipeline.ts`, `gui.ts`, tests.

- `applyItemEdits(draft, submitted): DraftBundle` takes `{ fields?, general? }`. A changed value gets source "you".
- Marketplace copies follow: condition always; price and weight where they still equal the old item value; matching
  eBay specifics (Brand, Size, Color, Material). Depop brand, condition and color follow; its size and category
  become unmapped, since they need Depop's own wording.
- `DraftBundle.general?: { title, description }`, written by `generateGeneral` only when `buildDraft` is asked
  (the GUI asks). Old drafts show their eBay text there.
- `PATCH /api/draft/:id` accepts `item`. Responses carry `fields`, `general`, `soldSearches`.

## Task 4: pages

**Files:** `gui.ts`, `gui-client.ts`, `gui-client.test.ts`, `gui-server.test.ts`.

- Views: New listing (form), Items, item (photos, general listing with copy buttons, fields with source tags, sold
  searches, price comparison), Drafts and posting (list, marketplace cards, eBay settings, publish).
- One status line visible in every view. Item edits are saved before the posting page shows.
- Verify by driving the real app in a browser on a copy of a stored draft, then one live build from photos.
