# Settings page and photo folders (2026-12-28)

## Why

Once the app has processed the photos and built a draft, Sam wants them moved somewhere he chooses.

## Design

- **Gear**, top right on every screen except Settings.
- **Settings page**, saved on this PC and kept across restarts:
  - **Incoming photos:** the folder New listing reads and the phone app delivers into. Default: today's
    (`Downloads\Mobile Devices`). A saved choice wins over `PHONE_PHOTOS_DIR`.
  - **Outgoing photos:** after a draft is built, the listed photos are copied there, one folder per item,
    in listing order. Empty (default) copies nothing.
  - **Folder name:** a pattern for those item folders, from `{date}` (the day built, YYYY-MM-DD), `{brand}`,
    `{category}`, `{title}` and `{sku}`, with other text kept. Default `{date} {brand} {category}`. A live example shows under the field.
    Moved originals use the same name. An empty value drops out; characters Windows refuses are removed;
    a name already taken gets " 2", " 3".
  - **Originals:**
    - **Leave** (default).
    - **Move** to a chosen folder: every photo picked for the item, left-out ones included.
    - **Overwrite:** each cut-out photo's incoming file is replaced by its finished version. The original
      is gone for good. Photos not cut out are not touched.
  - The collapsed API key and eBay box from New listing moves here and behaves as it does now.
- Folder fields have a Browse button in the desktop app and accept a typed path.

## Rules

- Originals are touched only after the draft is saved and any outgoing copy has succeeded. A failure leaves
  them where they are and says so.
- The same applies to photos added to an existing item.
- Dropped files (not from the incoming folder) are copied to outgoing but never moved or overwritten.
- A move or copy never overwrites a different file of the same name.
- An overwritten photo stays marked as used. One that was not a JPEG becomes a `.jpg`.

## Skipping background removal

Already built: untick **Cut out** under a photo, or choose **Original**. No change.

## Approaches

- **A page inside the app, saved to a file in the app's data folder (picked).** Works in the desktop app and
  the browser GUI.
- **Electron's own settings window.** Native pickers for free, but missing from the browser GUI.
- **`.env` entries.** Least code, but no page, which is what was asked for.

## Left to the builder

Layout of the page, file format, and how the phone receiver picks up a changed folder.
