# Sale watcher: setup on the PC

When an item sells, the watcher ends its eBay listing and emails you where else it is still up, within about a minute.

## What it does

- Every minute it reads new mail from Depop, Poshmark and Mercari in your selling Gmail, and new eBay orders.
- A mail counts only when Gmail confirms the marketplace really sent it, and its subject says something sold.
- It works out which item sold. It acts only when it is certain: the same listing link, or the exact title on one item.
- Then it records the sale (when the mail has an order number), **ends the eBay listing**, and emails you
  "Delist now", naming every other marketplace the item is still up on, with links.
- If it isn't certain which item sold, it ends nothing and emails you the sale, with its best guesses.
- If the item is already recorded as sold somewhere else, or eBay says it sold there too, it emails "Sold twice".

What it can't do: take down Depop, Poshmark or Mercari listings. Depop refuses the automated browser since
2026-11-27, and Poshmark's terms ban bots, so those stay yours. Vendoo's Sale Detection and Auto-Delist covers them
while a Vendoo tab stays open on a computer that's on.

## Setup

1. Get the new code and build it, in the resell-agent folder:

   ```
   git pull
   npm install
   npm run build
   ```

2. Make a Google app password for the Gmail your sales emails go to. It needs 2-Step Verification on that account.
   Go to https://myaccount.google.com/apppasswords, name it "Resell Agent watcher", and copy the 16 letters.

3. Add these lines to the `.env` file in the resell-agent folder (it is never committed):

   ```
   SALE_MAIL_USER=your selling Gmail address
   SALE_MAIL_APP_PASSWORD=the 16 letters
   SALE_ALERT_TO=the address you want alerts at
   ```

   `SALE_ALERT_TO` is optional; alerts go to `SALE_MAIL_USER` without it. Gmail may not notify you about mail you
   send yourself, so an address on another account is safer.

4. Check it against real mail first. This changes nothing and sends nothing; it prints what it would do with the
   last 3 days of sales:

   ```
   npm run watch-sales -- --dry-run --once --since-days 3
   ```

5. Start it, with Resell Agent open:

   ```
   npm run watch-sales
   ```

   To start it each time you sign in to Windows, run this once in PowerShell from the resell-agent folder:

   ```
   Register-ScheduledTask -TaskName "Resell Agent sale watcher" `
     -Action (New-ScheduledTaskAction -Execute "npm.cmd" -Argument "run watch-sales" -WorkingDirectory (Get-Location).Path) `
     -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) `
     -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries)
   ```

## Settings

All optional, in `.env`:

| Setting | What it does |
|---|---|
| `SALE_WATCH_END_EBAY=0` | Don't end eBay listings; list eBay in the alert instead. |
| `SALE_WATCH_EBAY=0` | Don't look at eBay orders. |
| `SALE_WATCH_INTERVAL_SECONDS` | How often it looks. 60 by default, 30 at least. |
| `SALE_MAIL_FOLDER` | The mail folder to read. `INBOX` by default; use `[Gmail]/All Mail` if a filter archives sale mail. |
| `SALE_WATCH_STATE_FILE` | Where it keeps what it has seen. In the app's data folder by default. |

## Notes

- The first run starts from now: mail and eBay orders from before it started are left alone.
- If Resell Agent is closed, it still emails you about each sale, but can't match the item or end anything.
- If a look fails (no network, Gmail down), nothing is saved and the same mail is looked at again next time.
- The app itself never gets mailbox access; the watcher is a separate program that talks to the app the way the
  MCP connector does. The eBay ending tool is not offered to agents over MCP.
- Sale email wording is not published by the marketplaces, so the patterns are a best guess. If the dry run in
  step 4 misses a sale, its log line says "Not a sale email" with the subject; send that subject to Claude.
