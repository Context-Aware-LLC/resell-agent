import { cfg } from "../config.js";

const OAUTH_TOKEN_PATH = "/identity/v1/oauth2/token";

function basicAuth(): string {
  return Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
}

const BASE_SCOPE = "https://api.ebay.com/oauth/api_scope";
/** Reading orders. Asked for at sign-in, but never mixed into the publishing token: a sign-in from before it was added would then be refused. */
export const ORDERS_SCOPE = "https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly";
const appTokenCache = new Map<string, { token: string; exp: number }>();

// App token (client credentials). Used for Browse / Taxonomy / Insights. No user login.
// Cached per scope — Marketplace Insights needs a different (gated) scope than Browse.
export async function getAppToken(scope: string = BASE_SCOPE): Promise<string> {
  const hit = appTokenCache.get(scope);
  if (hit && Date.now() < hit.exp) return hit.token;

  const body = new URLSearchParams({ grant_type: "client_credentials", scope });

  const res = await fetch(`${cfg.apiBase}${OAUTH_TOKEN_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basicAuth()}`,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(`app token failed: ${res.status} ${await res.text()}`);
  }
  const j = (await res.json()) as { access_token: string; expires_in: number };
  const entry = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  appTokenCache.set(scope, entry);
  return entry.token;
}

// Step 1 of user consent: build the URL the human opens in a browser.
export function buildConsentUrl(): string {
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: [...cfg.sellScopes, ORDERS_SCOPE].join(" "),
  });
  return `${cfg.authBase}/oauth2/authorize?${p.toString()}`;
}

// Step 2: eBay redirects back with ?code=... . Exchange it for tokens.
export async function exchangeCode(code: string): Promise<{
  access_token: string;
  refresh_token: string;
  expires_in: number;
}> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
  });
  const res = await fetch(`${cfg.apiBase}${OAUTH_TOKEN_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basicAuth()}`,
    },
    body,
  });
  if (!res.ok) throw new Error(`code exchange failed: ${res.status} ${await res.text()}`);
  return res.json() as Promise<{ access_token: string; refresh_token: string; expires_in: number }>;
}

const userTokenCache = new Map<string, { key: string; token: string; exp: number }>();

// The GUI can switch eBay credentials at runtime.
export function ebaySessionKey(): string {
  return JSON.stringify([cfg.apiBase, process.env.EBAY_CLIENT_ID, process.env.EBAY_CLIENT_SECRET, cfg.userRefreshToken]);
}

// User token (Sell APIs). Refreshed from the stored refresh token.
export async function getUserToken(scope: string = cfg.sellScopes.join(" ")): Promise<string> {
  if (!cfg.userRefreshToken) {
    throw new Error(
      "EBAY_USER_REFRESH_TOKEN not set. Run `npm run auth-url`, approve, then `npm run auth-exchange -- <code>`."
    );
  }
  const key = ebaySessionKey();
  const hit = userTokenCache.get(scope);
  if (hit?.key === key && Date.now() < hit.exp) return hit.token;

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: cfg.userRefreshToken,
    scope,
  });
  const res = await fetch(`${cfg.apiBase}${OAUTH_TOKEN_PATH}`, {
    method: "POST",
    signal: AbortSignal.timeout(12_000),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basicAuth()}`,
    },
    body,
  });
  if (!res.ok) {
    const reason = await res.text();
    if (scope === ORDERS_SCOPE && reason.includes("invalid_scope")) {
      throw new Error("eBay has not allowed this app to read orders yet. Sam needs to sign in to eBay again (README, \"Agents\").");
    }
    throw new Error(`user token refresh failed: ${res.status} ${reason}`);
  }
  const j = (await res.json()) as { access_token: string; expires_in: number };
  userTokenCache.set(scope, { key, token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 });
  return j.access_token;
}
