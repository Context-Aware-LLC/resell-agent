import { randomUUID } from "node:crypto";
import { cfg } from "./config.js";
import { readEbayActivity, type EbayActivity } from "./ebay/activity.js";
import { ebaySessionKey, getUserToken } from "./ebay/auth.js";
import type { StoredGuiDraft } from "./gui-drafts.js";

export const ACTIVITY_POLL_MS = 5 * 60_000;

interface ActivitySnapshot {
  error?: string;
  items: Record<string, { listingKey: string; data: EbayActivity | null }>;
}

export function createItemActivityReader() {
  let cached: { key: string; expiresAt: number; response: Promise<ActivitySnapshot> } | undefined;
  let activeSession: { key: string; id: string } | undefined;

  return async (drafts: Iterable<StoredGuiDraft>): Promise<ActivitySnapshot> => {
    const targets: { draftId: string; listingId: string }[] = [];
    const env = cfg.env;
    const apiBase = cfg.apiBase;
    for (const draft of drafts) {
      const result = draft.publishResults.find((r) => r.platform === "ebay" && r.status === "published");
      const listingId = result?.listingId;
      if (listingId && /^\d+$/.test(listingId) && (result.env ?? "production") === env) {
        targets.push({ draftId: draft.draftId, listingId });
      }
    }

    if (!targets.length) return { items: {} };
    if (!cfg.userRefreshToken) {
      return { items: {}, error: "Connect your eBay seller account in Settings to see activity." };
    }
    const session = ebaySessionKey();
    if (activeSession?.key !== session) activeSession = { key: session, id: randomUUID() };
    const sessionId = activeSession.id;
    const key = JSON.stringify([session, targets]);
    if (cached?.key === key && Date.now() < cached.expiresAt) return cached.response;

    const response = (async (): Promise<ActivitySnapshot> => {
      let token: string;
      try {
        token = await getUserToken();
      } catch {
        return { items: {}, error: "Could not sign in to eBay. Check your seller connection in Settings." };
      }
      const items: ActivitySnapshot["items"] = {};
      const listingIds = [...new Set(targets.map(({ listingId }) => listingId))];
      const readings = new Map<string, EbayActivity | null>();
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(4, listingIds.length) }, async () => {
        while (cursor < listingIds.length && session === ebaySessionKey()) {
          const listingId = listingIds[cursor++];
          const data = await readEbayActivity(listingId, token, apiBase).catch(() => null);
          readings.set(listingId, data);
        }
      }));
      if (session !== ebaySessionKey()) {
        return { items: {}, error: "The eBay connection changed. Refresh Items to check activity." };
      }
      for (const { draftId, listingId } of targets) {
        const listingKey = `${sessionId}:${listingId}`;
        items[draftId] = { listingKey, data: readings.get(listingId) ?? null };
      }
      return { items };
    })();
    const entry = { key, expiresAt: Infinity, response };
    cached = entry;
    void response.then(() => { entry.expiresAt = Date.now() + 60_000; });
    return response;
  };
}
