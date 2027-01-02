# Phone capture: listing photos sorted and sent while Sam shoots

2026-12-28. Status: built. The phone app is `Documents\projects\listing-capture` (`Context-Aware-LLC/listing-capture`, private).

## Why

Sam wants to stop using Windows Phone Link to get photos into Resell Agent: a picture taken for a listing should get
there by itself, already sorted by item.

## What it does

1. Open the app, type the item ("Kyodan - Jacket"), tap **Start**. The Pixel camera opens with a small bar on top showing
   the item, its photo count and **Next**. It starts just under the status bar (Sam: "better a bit
   further up" than the test's) and stays where it was last dragged.
2. Shoot in any mode and zoom.
3. **Next** finishes and sends the item, then asks for the next one. **Finished** in that prompt ends the session.
4. With no new photo for 10 minutes, the item finishes and sends itself. (Sam forgot to press Done in the first test.)

Folders are `2026-12-28_12-34-56_001\Kyodan - Jacket-001.jpg`: session start, item number, then photos in the order taken.
The date is added to Sam's format because times repeat.

## Approaches

- **Own camera screen.** Sam's first idea. Dropped: he uses Photo, Portrait and the zoom buttons, and Portrait is not
  something our camera could match. The test app also picked the ultrawide lens by default.
- **Floating button over the Pixel camera.** Chosen by Sam. Keeps every camera mode.
- **Sharing by hand, or syncing the whole camera roll.** Dropped: the first is not automatic, the second sends personal photos.

## Phone app

- Native Android (Kotlin), its own repo, installed directly, not on Play.
- Only photos in `DCIM/Camera` taken between Start and Finished are used. Originals are never changed or deleted.
- A photo belongs to the item that was open **when it was taken**. Portrait shots took about 7 seconds to save, so sending
  waits 20 seconds for late ones, and one that comes later still, up to an hour, goes to its own item, numbered last.
- The prompt for the next item covers the camera, so no photo can be taken while there is no item for it.
- `X.PORTRAIT.jpg` is preferred over `X.PORTRAIT.ORIGINAL.jpg`; the original is used when it is the only one.
- Characters Windows does not allow in file names are replaced; the typed text travels unchanged beside the photos.
- Copies wait in a queue on the phone until the PC confirms each file (size and SHA-256). It retries by itself and
  survives a restart. The app shows what is waiting.
- It tries again every 15 minutes, when the app is opened, and with **Send now**.
- Destination: the PC. Google Drive can come later; it needs its own sign-in.

## PC side (this repo)

- A separate small listener that only accepts photo uploads. It never exposes the rest of the app.
- Reached through Tailscale on its own port (8447, to local port 47616 by default; RESELL_PHONE_PORT can override the local port), tailnet only. Requests that came through Funnel are refused. **Trap:** this PC already has a public Funnel on the default
  port; the listener must never be put behind it.
- The phone is paired once with a key. Uploads are limited in size and type, names are made safe, and a file appears in
  the folder only once complete.
- Uploads work while Resell Agent is open; otherwise they wait on the phone.
- Item folders go in the existing phone folder. An item shows once its `item.json` is there, which is after its last photo.
- **New listing** shows each received item as one group: **Take all** picks its photos in order, and the typed text goes in
  the notes. Loose photos and Phone Link keep working.

## Not in this version

Creating listings automatically, Google Drive, Play Store, iPhone.

## Tested 2026-12-28

Floating bar over the Pixel camera: 5 of 5 photos under the right item, Photo and Portrait, no crash.
That was the throwaway test app. The real one: its queue and rules by unit tests, and the PC side with real uploads over Tailscale.
First real item from Sam's phone: 4 of 4 photos, Photo and Portrait, in order, sent about 40 seconds after the last shot.
Android blanks the GPS location in the copies (no location permission is asked for); the pictures are identical.
Not tested on the phone yet: several items in one session, long sessions, Next pressed before a Portrait shot has saved.
