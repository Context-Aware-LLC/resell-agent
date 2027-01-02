# Take-down list and a watcher that stays up

2027-01-02. Draft, waiting for Sam's approval.

## Why

Two items sold twice (HULKEN tote, Micro Kickboard), and both second orders were canceled. On 2027-01-02 the sale
watcher was not running. A dry run over 7 days also failed to match all three Depop sales and one Poshmark sale.

## Goals

- A sold item stays in front of Sam until every other listing of it is down. This matters most to him.
- The watcher keeps running without Sam starting it, and he hears when it can't do its job.

## Not doing

- No automated access to Depop or Poshmark. Vendoo's Auto-Delist covers that while Sam keeps Vendoo, so nothing here
  may depend on Vendoo.
- Better Depop matching. Separate work.

## Take-down list

- A "Take down" page, with its count shown in the header.
- A row appears when an item has a sale and is still up somewhere else, however the sale was recorded (watcher,
  agent or by hand).
- Each row: the item, where it sold, and one link per remaining marketplace with its own **Done** button.
- A sale the watcher can't match also gets a row, with the email subject, its best guesses and an item picker.
  Picking the item ends eBay under the same rules as a matched sale and turns it into a normal row.
- Items with several copies are left out, as today.
- It starts with sales recorded after it ships, so old history doesn't flood it.
- A listing Vendoo already removed still needs **Done**: the app can't see that.

## Reminders

One email listing everything still open, every 2 hours from 8am to 10pm, until the list is empty. The first "Delist
now" alert stays immediate.

## Staying up

- The desktop app opens at Windows sign-in, and closing its window leaves it in the tray.
- The app runs the watcher, restarts it if it exits, and writes its output to a log file.
- After 15 minutes of failed looks, it emails Sam once. The Take down page shows the time of the last good look.
- The current scheduled task is removed.

## Approaches to staying up

- **The app runs the watcher (picked, my call).** One thing to keep alive, and the watcher needs the app anyway to
  match items and end eBay listings. If the app is quit, nothing watches and no email says so.
- **Keep the scheduled task, with restart on failure.** Smaller change, and it still emails when the app is closed.
  But there are two programs to keep alive, and with the app closed it can't match anything.

## Left to the builder

Where the list and unmatched sales are stored, page layout, and the log's size limit.
