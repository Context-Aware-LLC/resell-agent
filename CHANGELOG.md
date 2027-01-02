# Changelog

What changed for people using the app. Format based on [Keep a Changelog](https://keepachangelog.com/).

## [0.1.0] - 2027-01-01

### Added
- A sale watcher (`npm run watch-sales`): when an item sells on Depop, Poshmark, Mercari or eBay, it ends the item's
  eBay listing and emails you where else it is still up, within about a minute. Setup is in `docs/sale-watch.md`.
- Items show an eBay listing the watcher ended as Ended.
- The Items table can be sorted by marketplace.

### Fixed
- On PCs running WSL in mirrored networking mode, the sale watcher, agent connector and browser panel can reach the
  app again. Reload the browser extension after updating.

## [0.1.0] - 2026-12-30

### Added
- Photos that come in sideways or upside down are turned upright when the app is fairly sure. It does not level a slight tilt.
- Saving an item keeps a copy of its original photos and how they were turned, for training a better model later.

## [0.1.0] - 2026-12-30

### Added
- Delete an item from its page, and optionally send its original photos to the Recycle Bin.
- Open the side panel from the posting page.

### Changed
- Used items are priced at least 20% under what they sell for new.
- Listings say nothing about flaws when there are none, never mention missing measurements, and give buyers no advice.

## [0.1.0] - 2026-12-30

### Changed
- Listings give measurements and material only when you noted them or a label shows them.
- Only damage a buyer would care about is listed as a flaw.
- Listings say nothing about you, your home or the price.

## [0.1.0] - 2026-12-29

### Added
- Agents can prepare an item's phone photos (cut out, rotate, keep the original or leave one out) and make the item from them.

### Fixed
- Phone photos over 10 MB no longer stop an item from being prepared.

## [0.1.0] - 2026-12-28

### Added
- A Settings page (gear, top right): choose where incoming photos are read from and where finished photos are copied, name the item folders, and keep, move or overwrite the originals.
- Send photos from the phone app, sorted by item with what you typed on the phone.
- Tags on items, with ready-made choices, to filter and sort.
- Bring in eBay listings made outside the app.
- Agents can add items and photos, and record listings posted by hand.
- A breadcrumb trail for going back up a page.

### Changed
- Items opens as a details table with real posted dates.
- The API key and eBay settings moved from New listing to Settings.

## [0.1.0] - 2026-12-26

### Added
- Start an item from your phone: new photos in the phone folder show up by themselves, and the order you click is the photo order.
- Crop photos and cut out their backgrounds in the app, with 1:1 and 3:4 locks, turning, and a choice of cutout models.
- Photos wait until you press Cut out, so you can add more from other folders first. Uncheck a photo that is ready as it is and it is left untouched.
- A Chrome panel beside Vendoo's form: check each value and click to fill it, and add all the photos at once. It never presses Save.
- A crop shape you pick (1:1 or 3:4) stays for the whole item, including photos you add later.
- Choose per photo whether the listing gets the cutout or the original, or leaves it out. The writer still reads every original, so tags count.
- Keep an item beside any crosslister's form in a side panel: click a value to copy it, and drag its photos in, one or all at once.
- Pull one edge of a locked crop box anywhere in the photo to make it bigger.
- A Sales page: what sold, where, and what you kept after fees, shipping and cost. Mark an item sold on its page, and undo it if it was a mistake.
- Agents such as Claude and Codex can connect to the app to find items, read eBay orders and record sales.
- An item page with one general title and description to copy anywhere, and every detail marked with where it came from.
- eBay and Poshmark sold-search buttons for each item.
- Update a live eBay listing from its item, including its photos, and pick which changes to send.
- Add, remove and reorder an item's photos.
- Copy buttons and a photo folder for posting to Poshmark, Depop, OfferUp and Nextdoor by hand.

### Changed
- New titles capitalize every word, and a title that is too long is cut between words, never inside one.
- Saved items stay until you delete them. Unpublished ones used to disappear after a day.
- Items and Drafts & posting are separate pages.
- Every marketplace is drafted by default, and Publish starts with only the ones that can post automatically.
