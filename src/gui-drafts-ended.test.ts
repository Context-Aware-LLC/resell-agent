// A listing the sale watcher ended stops counting as up, everywhere the app asks where an item is listed.
import assert from "node:assert";
import { test } from "node:test";
import { liveOn } from "./agent-tools.js";
import { draftListRow, type StoredGuiDraft } from "./gui-drafts.js";

test("an ended eBay listing shows as ended, with no link, and is not where the item is up", () => {
  const record = {
    draftId: "d1", photos: [], createdAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-31T00:00:00Z",
    draft: { attributes: { productName: "Levi's 501" }, price: { suggested: 40 }, listings: [{ platform: "ebay", title: "Levi's 501", description: "", price: 40 }] },
    publishResults: [
      { platform: "ebay", status: "published", message: "", listingId: "123", env: "production", endedAt: "2026-12-31T18:00:00Z" },
      { platform: "poshmark", status: "published", message: "", url: "https://poshmark.com/listing/x" },
    ],
  } as unknown as StoredGuiDraft;
  const row = draftListRow(record);
  assert.deepEqual(row.markets.find((m) => m.platform === "ebay"), { platform: "ebay", state: "ended" });
  assert.deepEqual(liveOn(row), [{ marketplace: "poshmark", url: "https://poshmark.com/listing/x" }]);
});
