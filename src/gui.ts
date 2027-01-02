import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { buildConsentUrl, exchangeCode } from "./ebay/auth.js";
import { isReviseField, previewRevision, REVISE_FIELDS, reviseBlocked, reviseListing } from "./ebay/revise.js";
import { buildDraft } from "./pipeline.js";
import {
  isBrowserMarket,
  mergePublishResults,
  publishDraftBundle,
  skipReason,
  validateHttpsImageUrls,
  type BrowserMarket,
  type EbayPublishSettings,
  type FillRecorder,
  type PlatformPublishResult,
} from "./publish.js";
import { ensureAgentKey, LOCAL_PORT, phoneKeyPath } from "./agent-link.js";
import { agentTools, liveOn, type AgentItem, type HandListing } from "./agent-tools.js";
import { draftFromListing, listingPhotos } from "./ebay/import.js";
import type { EbayActivity } from "./ebay/activity.js";
import { readLiveListing } from "./ebay/live.js";
import { readEbayOrders } from "./ebay/orders.js";
import { endEbayListing, type EndOutcome } from "./ebay/end.js";
import { cfg } from "./config.js";
import { openSales, SALE_MARKETS, type SalesStore } from "./sales.js";
import { applyMark, CliError, settleFill, type MarkAction } from "./draft-file.js";
import { appDataRoot, expectedHost, isExpectedPlatformUrl } from "./browser-automation.js";
import { prefillStock, RESELL_DIR, type PrefillStock } from "./batch.js";
import { lazyDepopSession } from "./depop-fill.js";
import { CRUMBS_CSS, CRUMBS_HTML } from "./crumbs-client.js";
import { buildGuiScript, type GuiBootState } from "./gui-client.js";
import { ACTIVITY_POLL_MS, createItemActivityReader } from "./gui-activity.js";
import { createInbox, phoneFolder, type Inbox } from "./inbox.js";
import { loadFolderSettings, removeIfEmptied, saveFolderSettings, type FolderSettings } from "./folders.js";
import { filePhotos, type Filed } from "./filing.js";
import { GEAR_HTML, SETTINGS_CSS, SETTINGS_HTML, settingsClientScript } from "./settings-client.js";
import { configuredPhonePort, startPhoneUpload, type PhoneUpload } from "./phone-upload.js";
import { ITEMS_CSS, VIEW_SWITCH } from "./items-client.js";
import { draftListRow, draftListRows, isGuiDraftId, unmappedByMarket } from "./gui-drafts.js";
import { applyItemEdits, generalListing, itemFields, soldSearches } from "./item-fields.js";
import { estimatedItemDimensions, ITEM_TYPES, ITEM_TYPE_LABELS } from "./item-type.js";
import { API_PLATFORMS, GUI_PLATFORMS, mergeEditableListingFields, stableGuiSku, validatePlatformSelection } from "./gui-validation.js";
import { applyRuntimeSettings, resetRuntimeSettings, RUNTIME_SECRET_KEYS } from "./runtime-settings.js";
import {
  GUI_MAX_IMAGE_PIXELS, GUI_MAX_PHOTO_COUNT, GUI_MAX_TOTAL_PHOTO_BYTES, HttpError, storePhotos, type UploadedPhoto,
} from "./photo-store.js";
import { renderPanel } from "./panel.js";
import { allTags, cleanTags, compareTags } from "./tags.js";
import { sortSelect, TAGS_CSS } from "./tags-client.js";
import { createPrepStore, isCropRatio, type CropRatio, type PrepSource, type PrepStore } from "./prep.js";
import { INBOX_HTML, PREP_CSS, PREPARE_HTML } from "./prep-client.js";
import { createOrienter, type Orienter } from "./orientation.js";
import { createOrientationKeeper } from "./orientation-set.js";
import { createPrepWorker, findPrepCommand, type PrepWorker } from "./prep-worker.js";
import { PLATFORM_NAMES, type DraftBundle, type Platform } from "./types.js";

interface DraftRecord {
  draftId: string;
  draft: DraftBundle;
  photoPaths: string[];
  photos: UploadedPhoto[];
  createdAt: string;
  updatedAt: string;
  publishResults: PlatformPublishResult[];
  ebay?: EbayPublishSettings;
  guiSkuPrefix?: string;
  /** The photo files eBay's listing was made or last updated with. Unset until the photos are edited. */
  ebayPhotos?: string[];
  /** The crop shape Sam chose for this item, kept for photos added later. */
  cropRatio?: CropRatio;
  /** Sam's own labels, for filtering and sorting. */
  tags?: string[];
  /** Where this item's finished photos and moved originals went. */
  outFolder?: string;
  originalsFolder?: string;
  originals?: string[];
}

const drafts = new Map<string, DraftRecord>();
const DATA_DIR = process.env.GUI_DATA_DIR?.trim() || join(appDataRoot(), "gui-data");
export const GUI_MAX_REQUEST_BYTES = 40 * 1024 * 1024;
const ABANDONED_BUILD_MS = 24 * 60 * 60 * 1000;
const GUI_MAX_JSON_BYTES = 2 * 1024 * 1024;
let activeGuiServer: ReturnType<typeof createServer> | null = null;
export const activePublishes = new Set<string>();
/** The phone's photo folder; set when the GUI starts. */
let inbox: Inbox;
/** Why the phone app cannot send, for the page to say; unset while it can. */
let phoneError: string | undefined;
/** Photos being cropped and cut out; set when the GUI starts. */
let preps: PrepStore;
/** Where photos come from and go to; read at start, changed on the Settings page. */
let folders: FolderSettings;
const foldersPath = () => join(DATA_DIR, "folders.json");
const incomingFolder = () => folders.incoming || phoneFolder();
/** Points the phone receiver at the incoming folder again. Set while the GUI runs. */
let moveReceiver: () => Promise<void> = async () => {};
/** What sold, where and for how much; opened when the GUI starts. */
let sales: SalesStore;
/** Writes the item. An object so tests can swap it. */
export const draftBuilder = { build: buildDraft };
/** The cutout process, or null where Listing Prep or ComfyUI is missing. An object so tests can swap it. */
export const prepWorkers = {
  create(): PrepWorker | null {
    const command = findPrepCommand();
    return command && createPrepWorker(command);
  },
};
/** What turns sideways photos upright. An object so tests can swap it. */
export const orienters = {
  create: (dir: string): Orienter | null => createOrienter(dir),
};
/** Drafts Sam deleted this process: a save still in flight for one must not re-create its folder. */
const deletedDrafts = new Set<string>();
/** Sends a file or folder to the Recycle Bin. Only the desktop app has one to give. */
let trashFile: ((path: string) => Promise<void>) | undefined;

class BodyTooLargeError extends HttpError {
  constructor() {
    super(413, "Request body exceeds the GUI limit.");
  }
}

async function collectBody(req: IncomingMessage, limit = GUI_MAX_REQUEST_BYTES): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw new BodyTooLargeError();
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) {
      req.resume();
      throw new BodyTooLargeError();
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function headersToWebHeaders(headers: IncomingMessage["headers"]): Headers {
  const out = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out.set(key, value);
    } else if (Array.isArray(value)) {
      out.set(key, value.join(", "));
    }
  }
  return out;
}

async function parseJsonBody(req: IncomingMessage): Promise<any> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (contentType.split(";", 1)[0].trim() !== "application/json") throw new HttpError(415, "Expected an application/json request.");
  const body = await collectBody(req, GUI_MAX_JSON_BYTES);
  if (!body.length) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    throw new HttpError(400, "Malformed JSON request.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON request must be an object.");
  }
  return parsed;
}

async function parseFormData(req: IncomingMessage): Promise<FormData> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (contentType.split(";", 1)[0].trim() !== "multipart/form-data") {
    throw new HttpError(415, "Expected a multipart/form-data request.");
  }
  const body = await collectBody(req);
  try {
    const request = new Request("http://localhost/", {
      method: req.method ?? "POST",
      headers: headersToWebHeaders(req.headers),
      body: new Blob([new Uint8Array(body)]),
    });
    return await request.formData();
  } catch {
    throw new HttpError(400, "Malformed multipart form data.");
  }
}

async function ensureDraftDir(draftId: string): Promise<string> {
  const dir = join(DATA_DIR, draftId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

function platformLabels(platforms: Platform[]): Record<Platform, string> {
  return Object.fromEntries(platforms.map((platform) => [platform, PLATFORM_NAMES[platform]])) as Record<Platform, string>;
}

/** A Drafts filter group: one checkbox per value, with a count the client fills in. */
function filterChecks(group: "platform" | "type", options: [string, string][]): string {
  return options
    .map(
      ([value, label]) => `
          <label class="check filter-check">
            <input type="checkbox" data-filter="${group}" value="${value}">
            <span>${label}</span><span class="filter-count" data-filter-count="${group}:${value}"></span>
          </label>`
    )
    .join("");
}

function renderPage(boot: GuiBootState): string {
  const labels = platformLabels(boot.platforms);
  const platformChecks = boot.platforms
    .map(
      (platform) => `
        <label class="check">
          <input type="checkbox" name="platforms" value="${platform}" checked>
          <span>${labels[platform]}</span>
        </label>`
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>resell-agent GUI</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Bodoni+Moda:opsz,wght@6..96,500;6..96,600;6..96,700&family=Hanken+Grotesk:wght@400;500;600;700&display=swap');
    :root {
      --bg: oklch(0.972 0.006 312);
      --surface: oklch(0.995 0.003 312);
      --surface-2: oklch(0.955 0.008 312);
      --ink: oklch(0.235 0.028 312);
      --ink-soft: oklch(0.34 0.026 310);
      --muted: oklch(0.47 0.022 308);
      --plum: oklch(0.43 0.13 305);
      --aubergine: oklch(0.205 0.034 313);
      --aubergine-2: oklch(0.26 0.04 312);
      --gold: oklch(0.80 0.085 80);
      --gold-soft: oklch(0.86 0.06 82);
      --gold-ink: oklch(0.56 0.085 72);
      --line: oklch(0.88 0.01 310);
      --line-dark: oklch(0.34 0.03 312);
      --green: oklch(0.48 0.12 148);
      --red: oklch(0.52 0.16 25);
      --blue: oklch(0.45 0.12 250);
      --serif: 'Bodoni Moda', Georgia, 'Times New Roman', serif;
      --sans: 'Hanken Grotesk', system-ui, -apple-system, sans-serif;
      --ease: cubic-bezier(0.16, 1, 0.3, 1);
      --radius: 2px;
    }
    *, *::before, *::after { box-sizing: border-box; }
    * { margin: 0; }
    html { -webkit-text-size-adjust: 100%; }
    body {
      margin: 0;
      font-family: var(--sans);
      font-size: clamp(0.98rem, 0.94rem + 0.2vw, 1.06rem);
      line-height: 1.6;
      color: var(--ink-soft);
      background: var(--bg);
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    a { color: inherit; text-decoration: none; }
    button, input, select, textarea { font: inherit; color: inherit; }
    h1, h2, h3, h4 { font-family: var(--serif); color: var(--ink); font-weight: 600; line-height: 1.08; letter-spacing: -0.015em; text-wrap: balance; }
    p { text-wrap: pretty; max-width: 68ch; }
    :focus-visible { outline: 2px solid var(--plum); outline-offset: 3px; border-radius: var(--radius); }
    header {
      position: sticky;
      top: 0;
      z-index: 5;
      background: color-mix(in oklch, var(--bg) 88%, transparent);
      backdrop-filter: saturate(140%) blur(12px);
      border-bottom: 1px solid var(--line);
    }
    .wrap { width: 100%; max-width: 1200px; margin-inline: auto; padding-inline: clamp(1.25rem, 5vw, 4rem); }
    .topbar { display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; min-height: 78px; }
    .brand { display: flex; flex-direction: column; line-height: 1; letter-spacing: 0.01em; }
    .brand b { font-family: var(--serif); font-weight: 600; font-size: 1.32rem; color: var(--ink); letter-spacing: 0.02em; }
    .app-nav { display: flex; gap: 0.35rem; }
    .app-nav button { border: 1px solid transparent; background: transparent; color: var(--muted); padding: 0.55rem 0.95rem; font-size: 0.72rem; letter-spacing: 0.14em; }
    .app-nav button:hover { color: var(--ink); border-color: var(--line); background: transparent; }
    .app-nav button[aria-current="page"] { color: var(--ink); border-color: var(--line-dark); }
    [data-view][hidden] { display: none !important; }
    .brand span { font-size: 0.6rem; letter-spacing: 0.34em; text-transform: uppercase; color: var(--gold-ink); margin-top: 5px; }
    main { padding: clamp(1rem, 3vw, 2rem) 0 clamp(3.5rem, 7vw, 7rem); }
    .grid { display: grid; gap: clamp(1rem, 2vw, 1.5rem); grid-template-columns: minmax(0, 1.15fr) minmax(17rem, 0.85fr); align-items: start; }
    #delete-dialog { margin: auto; max-width: min(32rem, 92vw); }
    #delete-dialog::backdrop { background: oklch(0.2 0.03 312 / 0.45); }
    #delete-photos-row:not([hidden]) { display: flex; gap: 0.5rem; align-items: center; margin-bottom: 1rem; }
    #delete-photos { width: auto; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: clamp(1.05rem, 2vw, 1.55rem); box-shadow: 0 18px 40px -32px oklch(0.2 0.03 312 / 0.35); }
    .grid > .card:first-child { background: var(--aubergine); color: oklch(0.9 0.01 312); border-color: var(--aubergine); box-shadow: 0 30px 60px -36px oklch(0.1 0.04 312 / 0.65); }
    .grid > .card:first-child h1, .grid > .card:first-child h2, .grid > .card:first-child h3 { color: oklch(0.97 0.01 312); }
    .grid > .card:first-child p, .grid > .card:first-child .muted { color: oklch(0.82 0.015 312); }
    #publish-panel { margin-top: clamp(1rem, 2vw, 1.5rem); }
    h1 { font-size: clamp(1.65rem, 2.4vw, 2.45rem); font-weight: 500; }
    h1 em { color: var(--gold); font-style: italic; font-weight: 500; }
    h2 { font-size: clamp(1.55rem, 2.5vw, 2.25rem); }
    h3 { font-size: 1.28rem; }
    p { margin: 0.55rem 0 1rem; }
    .eyebrow { display: block; margin-bottom: 0.85rem; color: var(--gold); font-size: 0.72rem; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; }
    form { display: grid; gap: 0.95rem; }
    label { display: grid; gap: 0.4rem; font-size: 0.88rem; font-weight: 600; letter-spacing: 0.02em; }
    input:not([type]), input[type="text"], input[type="url"], input[type="number"], input[type="password"], select, textarea {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: var(--radius);
      background: var(--surface);
      color: var(--ink);
      padding: 0.78rem 0.9rem;
      font: inherit;
    }
    .grid > .card:first-child input[type="text"], .grid > .card:first-child input[type="url"], .grid > .card:first-child input[type="number"], .grid > .card:first-child input[type="password"], .grid > .card:first-child select, .grid > .card:first-child textarea { background: var(--aubergine-2); color: oklch(0.97 0.01 312); border-color: var(--line-dark); }
    input[readonly] { opacity: 0.82; }
    input[type="file"] { width: 100%; border: 1px dashed var(--gold-ink); border-radius: var(--radius); background: var(--surface); color: var(--ink-soft); padding: 0.72rem; }
    input[type="file"]::file-selector-button { margin-right: 0.7rem; border: 1px solid var(--ink); border-radius: var(--radius); padding: 0.45rem 0.7rem; background: var(--ink); color: var(--bg); font-weight: 600; cursor: pointer; }
    .photo-block { display: grid; gap: 0.65rem; }
    .dropzone { position: relative; min-height: 7.25rem; display: flex; align-items: center; justify-content: center; text-align: center; border: 1px dashed var(--gold-ink); border-radius: var(--radius); background: color-mix(in oklch, var(--aubergine-2) 76%, var(--aubergine)); overflow: hidden; cursor: pointer; }
    .dropzone:hover, .dropzone:focus-within { border-color: var(--gold); background: var(--aubergine-2); }
    .dropzone input[type="file"] { position: absolute; inset: 0; z-index: 2; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
    .dropzone-copy { position: relative; z-index: 1; display: grid; gap: 0.15rem; pointer-events: none; }
    .dropzone-mark { color: var(--gold); font-family: var(--serif); font-size: 1.7rem; line-height: 1; }
    .dropzone-title { color: oklch(0.97 0.01 312); font-family: var(--serif); font-size: 1.1rem; }
    .dropzone-note { color: oklch(0.78 0.02 312); font-size: 0.72rem; letter-spacing: 0.08em; text-transform: uppercase; }
    .field-help { color: oklch(0.75 0.02 312); font-size: 0.78rem; font-weight: 400; letter-spacing: 0; }
    textarea { resize: vertical; }
    fieldset { border: 1px solid var(--line-dark); border-radius: var(--radius); padding: 1rem; margin: 0; display: grid; gap: 0.7rem; }
    legend { padding: 0 0.4rem; color: var(--gold); font-size: 0.72rem; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; }
    .settings-panel { border-top: 1px solid var(--line-dark); border-bottom: 1px solid var(--line-dark); padding: 0.8rem 0; }
    .settings-panel summary { color: var(--gold); cursor: pointer; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.14em; list-style-position: inside; text-transform: uppercase; }
    .settings-panel summary span { color: oklch(0.73 0.02 312); font-size: 0.72rem; font-weight: 400; letter-spacing: 0; text-transform: none; }
    .settings-body { display: grid; gap: 0.8rem; padding-top: 1rem; }
    .settings-note { color: oklch(0.78 0.02 312); font-size: 0.78rem; font-weight: 400; letter-spacing: 0; }
    .settings-note strong { color: var(--gold-soft); }
    .auth-tools { display: grid; gap: 0.7rem; border-top: 1px solid var(--line-dark); padding-top: 0.8rem; }
    .auth-tools .actions { gap: 0.55rem; }
    .auth-link { color: var(--gold); font-size: 0.8rem; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
    .checks { display: flex; flex-wrap: wrap; gap: 0.65rem 1.25rem; }
    .check { display: inline-flex; align-items: center; gap: 0.5rem; color: inherit; font-size: 0.92rem; font-weight: 500; }
    .check input { width: 1rem; height: 1rem; accent-color: var(--gold); }
    .two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
    .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; }
    button { border: 1px solid transparent; border-radius: var(--radius); padding: 0.82rem 1.45rem; background: var(--gold-ink); color: oklch(0.99 0.01 90); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; cursor: pointer; transition: all 0.35s var(--ease); }
    button.small { padding: 0.55rem 0.75rem; font-size: 0.68rem; }
    button:hover { background: var(--ink); }
    button.secondary { background: transparent; color: var(--ink); border-color: var(--ink); }
    button.secondary:hover { background: var(--ink); color: var(--bg); }
    .grid > .card:first-child button.secondary { color: var(--gold); border-color: var(--gold); }
    .grid > .card:first-child button.secondary:hover { background: var(--gold); color: var(--aubergine); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    #global-status { padding-bottom: 0.7rem; color: var(--muted); font-size: 0.88rem; overflow-wrap: anywhere; }
    #global-status[data-kind="success"] { color: var(--green); }
    #global-status[data-kind="error"] { color: var(--red); }
    .item-page:not([hidden]) { display: grid; gap: clamp(1rem, 2vw, 1.5rem); }
    .item-page .drafts-head { margin: 0; }
    #sold-searches { margin: 0.9rem 0 1.2rem; }
    #summary h3 { margin: 1.4rem 0 0.6rem; font-size: 1.1rem; }
    .item-general { display: grid; gap: 0.9rem; }
    .item-general > div { display: grid; gap: 0.5rem; justify-items: start; }
    .item-general label { width: 100%; }
    .item-fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); gap: 1rem; align-items: start; }
    .field-head { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem; }
    .source { color: var(--muted); font-size: 0.7rem; font-weight: 500; }
    .source[data-source="guessed"] { color: var(--gold-ink); }
    .source[data-source="you"] { color: var(--green); }
    .thumb { margin: 0; border: 1px solid var(--line-dark); border-radius: var(--radius); overflow: hidden; background: var(--aubergine-2); }
    .thumb img { width: 100%; aspect-ratio: 1; height: auto; object-fit: cover; display: block; }
    .thumb figcaption { padding: 0.28rem 0.4rem; font-size: 0.62rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--gold); }
    .summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 0.65rem; margin-bottom: 1.25rem; }
    .summary-item { border-top: 1px solid var(--line); padding: 0.7rem 0; display: grid; gap: 0.2rem; }
    .summary-item span { color: var(--muted); font-size: 0.76rem; letter-spacing: 0.08em; text-transform: uppercase; }
    .summary-item strong { color: var(--ink); font-size: 0.98rem; font-weight: 500; }
    .table { width: 100%; border-collapse: collapse; border-top: 1px solid var(--line); }
    .table th, .table td { padding: 0.7rem 0.5rem; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; }
    .table th { color: var(--gold-ink); font-size: 0.74rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
    .sales-scroll { overflow-x: auto; margin-top: 1.4rem; }
    .sales-scroll input { width: 6.2rem; padding: 0.4rem 0.5rem; }
    .sale-form { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 11rem), 1fr)); gap: 1rem; align-items: end; }
    .retail-list { margin: 0.4rem 0 0; padding-left: 1.1rem; }
    .retail-list a { color: var(--gold-ink); font-weight: 600; }
    .listing-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem; }
    .listing-card { border: 1px solid var(--line); border-top: 2px solid var(--gold-ink); border-radius: var(--radius); background: var(--surface); padding: 1rem; display: grid; gap: 0.8rem; }
    .listing-card header { position: static; border: 0; background: transparent; backdrop-filter: none; display: flex; justify-content: space-between; gap: 1rem; padding: 0; }
    .listing-card h3 { color: var(--ink); font-size: 1.35rem; }
    .publish-status { padding: 0.3rem 0.5rem; border: 1px solid var(--line); border-radius: var(--radius); color: var(--muted); align-self: start; font-size: 0.68rem; letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
    .publish-status[data-kind="published"] { border-color: var(--green); color: var(--green); }
    .publish-status[data-kind="error"], .publish-status[data-kind="unknown"] { border-color: var(--red); color: var(--red); }
    .publish-status[data-kind="skipped"] { border-color: var(--blue); color: var(--blue); }
    .listing-card details { border-top: 1px solid var(--line); padding-top: 0.65rem; }
    .listing-card pre { margin: 0.5rem 0 0; white-space: pre-wrap; word-break: break-word; font-size: 0.84rem; color: var(--muted); }
    .copy-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0.65rem; }
    .copy-status { color: var(--muted); font-size: 0.76rem; }
    .copy-status[data-kind="success"] { color: var(--green); }
    .copy-status[data-kind="error"] { color: var(--red); }
    [data-desc-count][data-over="true"] { color: var(--red); }
    .results { display: grid; gap: 0.55rem; margin-top: 1rem; }
    .result { border-left: 3px solid var(--line); padding: 0.7rem 0.8rem; background: var(--surface-2); }
    .result.published { border-color: var(--green); }
    .result.error, .result.unknown { border-color: var(--red); }
    .result.skipped { border-color: var(--blue); }
    .result.filling { border-color: var(--red); }
    .result.not_posted, .result.held { border-color: var(--line); }
    .mark-row { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.6rem; }
    .mark-row input { flex: 1 1 14rem; }
    .card-mark { margin-top: 0.75rem; }
    .card-mark[hidden] { display: none; }
    .draft-photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: 0.75rem; margin: 0.75rem 0; }
    .draft-photos .photo-tools { display: flex; gap: 0.3rem; padding: 0.4rem; }
    .draft-photos .photo-tools button { flex: 1 1 auto; padding: 0.35rem 0.4rem; background: var(--paper, #fff); }
    .hand-post { display: grid; gap: 0.65rem; margin-top: 0.9rem; padding-top: 0.9rem; border-top: 1px solid var(--line); }
    .button-link { display: inline-block; padding: 0.55rem 0.75rem; border-radius: var(--radius); background: var(--aubergine); color: #fff; font-size: 0.68rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; text-decoration: none; }
    .hand-post button[data-copied] { color: var(--green); }
    .hand-details { display: grid; gap: 0.4rem; margin: 0; }
    .hand-details > div { display: grid; grid-template-columns: 5.5rem 1fr auto; gap: 0.5rem; align-items: center; }
    .hand-details dt { color: var(--muted); font-size: 0.76rem; }
    .hand-details dd { margin: 0; font-size: 0.88rem; overflow-wrap: anywhere; }
    .update-change { margin-top: 0.75rem; }
    .update-change label { display: flex; align-items: center; gap: 0.5rem; }
    .update-change input { width: auto; }
    .update-value { margin: 0.3rem 0 0; max-height: 9rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.85rem; }
    .publish-status[data-kind="filling"] { border-color: var(--red); color: var(--red); }
    .drafts-layout { display: grid; grid-template-columns: 13rem minmax(0, 1fr); gap: clamp(1rem, 2vw, 1.5rem); align-items: start; margin-top: clamp(1rem, 2vw, 1.5rem); }
    .drafts-filters { display: grid; gap: 1rem; position: sticky; top: 5.6rem; }
    .drafts-filters fieldset { gap: 0.55rem; border: 0; padding: 0; }
    .drafts-filters legend { padding: 0 0 0.5rem; }
    .filter-check { display: flex; }
    .filter-count { margin-left: auto; color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
    .drafts-filters #clear-filters { justify-self: start; }
    .drafts-filters #clear-filters[hidden] { display: none; }
    @media (max-width: 760px) { .drafts-layout { grid-template-columns: 1fr; } .drafts-filters { position: static; } }
    .drafts-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 1rem; margin-bottom: 0.9rem; }
    .drafts-list { display: grid; }
    .items-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 1.25rem; padding-bottom: 2rem; }
    .item-card { border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; background: var(--surface); }
    .item-photo { width: 100%; aspect-ratio: 1; object-fit: contain; display: grid; place-items: center; background: var(--surface-2); color: var(--muted); }
    .item-details { padding: 1rem; }
    .item-details h3 { margin: 0 0 0.75rem; overflow-wrap: anywhere; }
    .item-details button { margin-top: 1rem; }
    .item-activity { margin-top: 0.8rem; font-size: 0.85rem; }
    .item-activity p { margin: 0.25rem 0; }
    .item-activity strong { color: var(--gold-ink); }
    .draft-row { display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; gap: 0.9rem; align-items: center; border-top: 1px solid var(--line); padding: 0.75rem 0.5rem; }
    .draft-row.is-open { background: var(--surface-2); box-shadow: inset 3px 0 0 var(--gold-ink); }
    .draft-thumb { width: 56px; height: 56px; object-fit: cover; display: block; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface-2); }
    .draft-info strong { display: block; color: var(--ink); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .draft-info p { margin: 0.1rem 0 0; color: var(--muted); font-size: 0.82rem; }
    .market-chips { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.35rem; }
    .chip { padding: 0.12rem 0.45rem; border: 1px solid var(--line); border-radius: var(--radius); color: var(--muted); font-size: 0.64rem; letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
    .chip[data-kind="published"] { border-color: var(--green); color: var(--green); }
    a.chip:hover { background: var(--green); color: var(--surface); }
    .chip[data-kind="error"], .chip[data-kind="unknown"] { border-color: var(--red); color: var(--red); }
    .draft-actions { display: flex; gap: 0.45rem; }
    .spec-rows { display: grid; gap: 0.45rem; margin-top: 0.4rem; }
    .spec-row { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr) auto; gap: 0.45rem; align-items: center; }
    .spec-row input[type="text"] { padding: 0.5rem 0.6rem; font-size: 0.9rem; }
    .unmapped-note { border-left: 3px solid var(--gold-ink); padding: 0.6rem 0.75rem; background: var(--surface-2); font-size: 0.88rem; }
    .unmapped-note strong { color: var(--ink); }
    @media (max-width: 560px) { .draft-row { grid-template-columns: 48px minmax(0, 1fr); } .draft-thumb { width: 48px; height: 48px; } .draft-actions { grid-column: 1 / -1; } .spec-row { grid-template-columns: 1fr 1fr; } .spec-row button { grid-column: 1 / -1; justify-self: start; } }
    .form-note { border: 1px dashed var(--gold-ink); border-radius: var(--radius); padding: 1rem; margin-top: 1.25rem; background: var(--surface-2); }
    .copy-mode-note { border-color: var(--blue); }
    #publish-panel[hidden] { display: none; }
    .grid.solo { grid-template-columns: 1fr; }
${PREP_CSS}${TAGS_CSS}${ITEMS_CSS}${CRUMBS_CSS}${SETTINGS_CSS}
    .new-item-extras { display: grid; gap: 0.95rem; }
    @media (max-width: 960px) { .grid { grid-template-columns: 1fr; }.two-col { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <header>
    <div class="wrap topbar">
      <div class="brand">
        <b>resell·agent</b>
        <span>Resale, considered</span>
      </div>
      <nav class="app-nav" aria-label="Main">
        <button id="nav-new" type="button" data-nav="listing">New listing</button>
        <button id="nav-items" type="button" data-nav="items">Items</button>
        <button id="nav-drafts" type="button" data-nav="drafts">Drafts &amp; posting</button>
        <button id="nav-sales" type="button" data-nav="sales">Sales</button>
      </nav>
      ${GEAR_HTML}
    </div>
    <div class="wrap">${CRUMBS_HTML}<div id="global-status" data-kind="info" role="status">Choose photos to begin.</div></div>
  </header>
  <main>
    <div class="wrap grid solo" data-view="settings" hidden>
      <section class="card">${SETTINGS_HTML}
        <details id="settings-panel" class="settings-panel">
          <summary>Accounts and keys <span>Anthropic gateway / native API and eBay account</span></summary>
          <div class="settings-body">
            <p class="settings-note"><strong>Private runtime settings.</strong> Values are sent only over this protected local GUI API for draft/publish, applied to <code>process.env</code> in memory, and never saved in a draft, response, or browser storage. Blank fields leave the process-start environment unchanged. Do not deploy this HTTP GUI publicly; use a private HTTPS server for remote access.</p>
            <div class="two-col">
              <label>Anthropic auth token<input id="setting-anthropic-auth-token" type="password" autocomplete="off" placeholder="gateway bearer token" /></label>
              <label>Anthropic API key <span class="field-help">optional native mode</span><input id="setting-anthropic-api-key" type="password" autocomplete="off" placeholder="sk-ant-..." /></label>
            </div>
            <div class="two-col">
              <label>Anthropic base URL<input id="setting-anthropic-base-url" type="url" placeholder="https://api.anthropic.com" /></label>
              <label>Anthropic model<input id="setting-anthropic-model" type="text" placeholder="claude-sonnet-5-5" /></label>
            </div>
            <div class="two-col">
              <label>eBay client ID<input id="setting-ebay-client-id" type="text" autocomplete="off" /></label>
              <label>eBay client secret<input id="setting-ebay-client-secret" type="password" autocomplete="off" /></label>
            </div>
            <div class="two-col">
              <label>eBay environment<select id="setting-ebay-env"><option value="">Use process environment</option><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
              <label>eBay redirect / RuName <span class="field-help">optional for auth flow</span><input id="setting-ebay-redirect-uri" type="text" placeholder="Your eBay RuName" /></label>
            </div>
            <div class="auth-tools">
              <div class="actions">
                <button id="ebay-auth-url" class="secondary small" type="button">Create eBay sign-in link</button>
                <a id="ebay-auth-link" class="auth-link" href="#" target="_blank" rel="noopener noreferrer" hidden>Open eBay authorization</a>
              </div>
              <label>eBay authorization code <span class="field-help">paste the code from the redirect</span><input id="ebay-auth-code" type="text" autocomplete="off" placeholder="code..." /></label>
              <button id="ebay-exchange" class="secondary small" type="button">Exchange code for refresh token</button>
            </div>
            <label>eBay user refresh token <span class="field-help">optional if already configured in .env</span><input id="setting-ebay-user-refresh-token" type="password" autocomplete="off" /></label>
            <label>Google Vision API key <span class="field-help">optional reverse-image</span><input id="setting-google-vision-api-key" type="password" autocomplete="off" placeholder="AIza..." /></label>
            <label>Bing Visual Search key <span class="field-help">optional reverse-image</span><input id="setting-bing-visual-search-key" type="password" autocomplete="off" /></label>
            <label>You.com API key <span class="field-help">web lookup after the piece is named</span><input id="setting-you-api-key" type="password" autocomplete="off" /></label>
            <div class="actions"><button id="clear-runtime-settings" class="secondary small" type="button">Clear in-memory settings</button><span class="settings-note">Restores process-start values; nothing is written to disk.</span></div>
          </div>
        </details>
      </section>
    </div>
    <div class="wrap grid solo" data-view="listing">
      <section class="card">
        <div id="pick-step">
        <div id="pick-hero">
        <span class="eyebrow">Resale, considered</span>
        <h1>Photograph the piece.<br><em>Receive the listing.</em></h1>
        <p>Read the item once, then carry its considered listing wherever its buyers already are.</p>
        </div>
        <div id="pick-adding" hidden>
          <div class="inbox-head"><h2>Add photos</h2><button id="pick-cancel" class="secondary small" type="button">Back to item</button></div>
        </div>${INBOX_HTML}
        <div class="photo-block">
          <label class="dropzone">
            <span class="dropzone-copy">
              <span class="dropzone-mark">+</span>
              <span class="dropzone-title">Or drop photographs here</span>
              <span class="dropzone-note">from anywhere else · jpeg · png · webp</span>
            </span>
            <input id="photos" type="file" accept="image/*" multiple />
          </label>
        </div>
        </div>
        <div id="prepare-step" hidden>${PREPARE_HTML}
        <form id="draft-form">
          <div id="new-item-extras" class="new-item-extras">
          <label>
            Seller notes
            <textarea id="notes" name="notes" rows="3" placeholder="Flaws, fit notes, measurements, condition."></textarea>
          </label>
          <fieldset>
            <legend>Draft for</legend>
            <div class="checks">
              ${platformChecks}
            </div>
            <p id="platform-mode-note" class="field-help">Choose eBay to use eBay pricing and publishing. Without eBay, this is copy/paste mode for the selected marketplaces.</p>
          </fieldset>
          </div>
          <div class="actions">
            <button id="build-draft" type="submit">Build item</button>
          </div>
        </form>
        </div>
      </section>

    </div>
    <section class="wrap" data-view="items" hidden aria-labelledby="items-heading">
      <div class="drafts-head">
        <div><span class="eyebrow">Your inventory</span><h2 id="items-heading">Items</h2><p class="muted">One item, everywhere you listed it. Based on saved publishing records.</p></div>
        <button id="refresh-items" class="secondary small" type="button">Refresh</button>
      </div>
      <p id="items-count" class="muted" aria-live="polite"></p>
      <div>
        <span id="items-activity-status" class="muted" role="status"></span>
        <button id="clear-item-alerts" class="secondary small" type="button" hidden>Clear alerts</button>
      </div>
      <div class="items-tools"><div id="items-tags" class="tag-filters" role="group" aria-label="Filter by tag"></div>${sortSelect("items-sort")}${VIEW_SWITCH}</div>
      <div id="items-grid" class="items-grid is-details" aria-live="polite"></div>
    </section>
    <div class="wrap item-page" data-view="item" hidden>
      <div class="drafts-head">
        <div><span class="eyebrow">Item</span><h2 id="item-title"></h2></div>
        <div class="copy-actions">
          <button id="delete-item" class="secondary" type="button">Delete</button>
          <button id="open-panel" class="secondary" type="button">Side panel</button>
          <button id="go-posting" type="button">Post to marketplaces</button>
        </div>
      </div>
      <section class="card">
        <h3>Tags</h3>
        <p class="muted">For filtering and sorting here. In Vendoo they can fill both Labels and Tags, and buyers can see Vendoo's Tags. "Item" stays out of those.</p>
        <div id="item-tags"></div>
      </section>
      <section class="card">
        <h3>Photos</h3>
        <p class="muted">The first photo is the cover. If this item is already on eBay, changes here reach it when you use <strong>Update eBay listing</strong>.</p>
        <div id="draft-photos" class="draft-photos"></div>
        <button id="add-photos" class="secondary small" type="button">Add photos</button>
      </section>
      <section class="card">
        <h3>Listing</h3>
        <p class="muted">One text for any marketplace or crosslister. Each marketplace has its own version under Drafts &amp; posting.</p>
        <div id="item-general" class="item-general"></div>
      </section>
      <section class="card">
        <h3>Details</h3>
        <p class="muted">Each shows where it came from. Changing one updates the marketplace cards, but not the wording of a title or description.</p>
        <div id="item-fields" class="item-fields"></div>
      </section>
      <section class="card">
        <h3>What it sells for</h3>
        <div id="sold-searches" class="copy-actions"></div>
        <div id="summary"></div>
      </section>
      <section class="card">
        <h3>Sale</h3>
        <div id="item-sale"></div>
      </section>
    </div>
    <dialog id="delete-dialog" class="card">
      <form method="dialog">
        <p id="delete-text" style="white-space: pre-line"></p>
        <label id="delete-photos-row"><input id="delete-photos" type="checkbox" /> <span></span></label>
        <div class="copy-actions">
          <button value="cancel" class="secondary">Cancel</button>
          <button value="delete">Delete</button>
        </div>
      </form>
    </dialog>
    <section class="wrap" data-view="sales" hidden aria-labelledby="sales-heading">
      <div class="drafts-head">
        <div><span class="eyebrow">What sold</span><h2 id="sales-heading">Sales</h2></div>
        <label>Show<select id="sales-range"><option value="month">This month</option><option value="last">Last month</option><option value="year">This year</option><option value="all">All time</option></select></label>
      </div>
      <div class="card">
        <div id="sales-totals" class="summary-grid" aria-live="polite"></div>
        <p id="sales-missing" class="muted"></p>
        <div id="sales-markets"></div>
        <div id="sales-list" class="sales-scroll"></div>
      </div>
    </section>
    <div class="wrap" data-view="drafts" hidden>
      <section id="publish-panel" class="card" hidden>
        <div class="drafts-head">
          <div><span class="eyebrow">Post</span><h2 id="draft-meta"></h2></div>
          <div class="copy-actions">
            <button id="open-panel-post" class="secondary small" type="button">Side panel</button>
            <button id="edit-item" class="secondary small" type="button">Edit item</button>
          </div>
        </div>
        <div id="copy-mode-note" class="form-note copy-mode-note" hidden><strong>Copy/paste mode.</strong> eBay was not selected, so no eBay credentials or eBay comps were used. Set a price manually if needed, then use each platform's <strong>Copy listing</strong> button to paste the title, description, price, and condition into its marketplace.</div>
        <div id="listing-cards" class="listing-grid"></div>
        <section id="ebay-section" class="form-note" hidden>
          <h3>eBay publish settings</h3>
          <p class="muted">Your photos upload to eBay when you publish. eBay still needs your saved account policy IDs.</p>
          <div class="two-col">
            <label>SKU (stable for this draft)<input id="ebay-sku" name="ebay-sku" type="text" placeholder="resale-..." readonly /></label>
            <label>Merchant location key<input id="ebay-location" name="ebay-location" type="text" /></label>
          </div>
          <div class="two-col">
            <label>Fulfillment policy ID<input id="ebay-fulfillment" name="ebay-fulfillment" type="text" /></label>
            <label>Payment policy ID<input id="ebay-payment" name="ebay-payment" type="text" /></label>
          </div>
          <label>Return policy ID<input id="ebay-return" name="ebay-return" type="text" /></label>
          <label>
            Public image URLs for eBay, one per line <span class="field-help">optional; leave blank to upload your photos</span>
            <textarea id="ebay-image-urls" name="ebay-image-urls" rows="4" placeholder="https://...\nhttps://..."></textarea>
          </label>
        </section>
        <div style="margin-top:1rem;">
          <strong>Publish to</strong>
          <div class="checks" style="margin-top:0.5rem;">${boot.platforms.map((p) => `<label class="check"><input type="checkbox" name="publish-platforms" value="${p}"${API_PLATFORMS.includes(p) ? " checked" : ""}> <span>${labels[p]}</span></label>`).join("")}</div>
          <p class="field-help">Only markets with an API start ticked. Post the others yourself with the buttons on their cards.</p>
        </div>
        <div class="actions" style="margin-top:1rem;">
          <button id="publish-all" type="button">Publish</button>
        </div>
        <div id="publish-results" class="results"></div>
      </section>
    </div>
    <div class="wrap drafts-layout" data-view="drafts" hidden>
      <aside id="drafts-filters" class="card drafts-filters" aria-label="Filter drafts">
        <fieldset>
          <legend>Platform</legend>
          ${filterChecks("platform", boot.platforms.map((p) => [p, labels[p]]))}
        </fieldset>
        <fieldset>
          <legend>Item type</legend>
          ${filterChecks("type", ITEM_TYPES.map((t) => [t, ITEM_TYPE_LABELS[t]]))}
        </fieldset>
        <fieldset>
          <legend>Tags</legend>
          <div id="drafts-tags" class="tag-filters"></div>
        </fieldset>
        <button id="clear-filters" class="secondary small" type="button" hidden>Clear filters</button>
      </aside>
      <section id="drafts-panel" class="card" aria-labelledby="drafts-heading">
        <div class="drafts-head">
          <div><span class="eyebrow">Saved</span><h2 id="drafts-heading">Drafts</h2></div>
          <div class="copy-actions">${sortSelect("drafts-sort")}<button id="refresh-drafts" class="secondary small" type="button">Refresh</button></div>
        </div>
        <div id="drafts-list" class="drafts-list"><p class="muted">Loading drafts...</p></div>
      </section>
    </div>
  </main>
  <datalist id="all-tags"></datalist>
  <script>${buildGuiScript(boot)}</script>
</body>
</html>`;
}

const PAGE_CSP = "default-src 'self'; img-src 'self' blob: data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";

function securityHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    ...extra,
  });
  let body = JSON.stringify(payload, null, 2) ?? "null";
  // A provider error should not be able to reflect a credential back to the
  // browser if it happens to include request details in its response text.
  for (const key of RUNTIME_SECRET_KEYS) {
    const value = process.env[key]?.trim();
    if (value) body = body.split(value).join("[redacted]");
  }
  res.end(body);
}

function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  contentType = "text/plain; charset=utf-8",
  extra: Record<string, string> = {}
): void {
  res.writeHead(status, { ...securityHeaders(), "Content-Type": contentType, ...extra });
  res.end(text);
}

/** `fixed`: this address always shows the same picture, so the browser may keep it. */
function sendImage(res: ServerResponse, bytes: Buffer, contentType: string, fixed = false): void {
  res.writeHead(200, {
    ...securityHeaders(),
    ...(fixed ? { "Cache-Control": "private, max-age=86400, immutable" } : {}),
    "Content-Type": contentType,
    "Content-Length": String(bytes.length),
  });
  res.end(bytes);
}

function isSafeDraftId(value: string): boolean {
  return isGuiDraftId(value);
}

function draftRecordPath(draftId: string): string {
  if (!isSafeDraftId(draftId)) throw new HttpError(400, "Invalid draft id.");
  return join(DATA_DIR, draftId, "draft.json");
}

const draftWrites = new Map<string, Promise<void>>();

/** One write at a time per item: the app and the browser panel can both save it, and Windows refuses overlapping renames. */
function persistDraft(record: DraftRecord): Promise<void> {
  const write = (draftWrites.get(record.draftId) ?? Promise.resolve()).catch(() => undefined).then(() => writeDraft(record));
  draftWrites.set(record.draftId, write);
  const forget = () => { if (draftWrites.get(record.draftId) === write) draftWrites.delete(record.draftId); };
  write.then(forget, forget);
  return write;
}

async function writeDraft(record: DraftRecord): Promise<void> {
  if (deletedDrafts.has(record.draftId)) return;
  const dir = await ensureDraftDir(record.draftId);
  const temporaryPath = join(dir, `.draft-${randomUUID()}.tmp`);
  const metadata = JSON.stringify(record, null, 2);
  try {
    await writeFile(temporaryPath, metadata, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, draftRecordPath(record.draftId));
    await chmod(draftRecordPath(record.draftId), 0o600);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

function serializedRecord(record: DraftRecord): Record<string, unknown> {
  return {
    draftId: record.draftId,
    draft: {
      ...record.draft,
      attributes: { ...record.draft.attributes, dimensions: estimatedItemDimensions(record.draft.attributes) },
    },
    photos: record.photos.map((photo, index) => ({
      id: basename(photo.path),
      name: photo.name,
      // The file name in the URL makes a moved photo a new address, so no stale image shows.
      url: `/api/draft/${record.draftId}/photo/${index}?v=${encodeURIComponent(basename(photo.path))}`,
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    publishResults: record.publishResults,
    ebay: record.ebay,
    guiSkuPrefix: record.guiSkuPrefix,
    unmapped: unmappedByMarket(record.draft),
    fields: itemFields(record.draft),
    general: generalListing(record.draft),
    tags: record.tags ?? [],
    soldSearches: soldSearches(record.draft.attributes),
    sale: sales.forItem(record.draftId),
  };
}

async function loadDraftRecords(): Promise<void> {
  let entries;
  try {
    entries = await readdir(DATA_DIR, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeDraftId(entry.name)) continue;
    try {
      const metadata = JSON.parse(await readFile(draftRecordPath(entry.name), "utf8")) as Partial<DraftRecord>;
      if (!metadata.draft || !Array.isArray(metadata.photos) || !metadata.createdAt) continue;
      const lexicalRoot = `${resolve(join(DATA_DIR, entry.name))}${sep}`;
      const root = `${await realpath(resolve(join(DATA_DIR, entry.name)))}${sep}`;
      const photos = metadata.photos.filter((photo): photo is UploadedPhoto => {
        if (!photo || typeof photo !== "object") return false;
        const candidate = photo as UploadedPhoto;
        return typeof candidate.name === "string" && typeof candidate.path === "string" && resolve(candidate.path).startsWith(lexicalRoot) && candidate.mimeType === "image/jpeg";
      });
      const photoPaths = photos.map((photo) => photo.path);
      const record: DraftRecord = {
        draftId: entry.name,
        draft: metadata.draft,
        photos,
        photoPaths,
        createdAt: metadata.createdAt,
        updatedAt: metadata.updatedAt ?? metadata.createdAt,
        publishResults: Array.isArray(metadata.publishResults) ? metadata.publishResults : [],
        ebay: metadata.ebay,
        guiSkuPrefix: metadata.guiSkuPrefix,
        ...(Array.isArray(metadata.ebayPhotos) ? { ebayPhotos: metadata.ebayPhotos } : {}),
        ...(isCropRatio(metadata.cropRatio) ? { cropRatio: metadata.cropRatio } : {}),
        ...(typeof metadata.outFolder === "string" ? { outFolder: metadata.outFolder } : {}),
        ...(typeof metadata.originalsFolder === "string" ? { originalsFolder: metadata.originalsFolder } : {}),
        ...(Array.isArray(metadata.originals) ? { originals: metadata.originals.filter((path) => typeof path === "string") } : {}),
        ...(Array.isArray(metadata.tags) ? { tags: metadata.tags.filter((tag) => typeof tag === "string").sort(compareTags) } : {}),
      };
      const present: UploadedPhoto[] = [];
      for (const photo of record.photos) {
        try {
          const info = await stat(photo.path);
          const target = await realpath(photo.path);
          if (info.isFile() && target.startsWith(root)) present.push(photo);
        } catch {
          // A photo that is gone drops out; the draft (and any live-listing record in it) still opens.
        }
      }
      record.photos = present;
      record.photoPaths = present.map((photo) => photo.path);
      drafts.set(record.draftId, record);
    } catch {
      // A draft that can't be read is left on disk and out of the list; it must not stop the GUI from starting.
    }
  }
}

/**
 * Saved items are never deleted here: only Sam's Delete does that. This removes what a build that died
 * part-way left behind, which is a folder with photos and no `draft.json`, a day after it was last touched.
 */
export async function cleanupAbandonedBuilds(now = Date.now()): Promise<void> {
  let entries;
  try {
    entries = await readdir(DATA_DIR, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeDraftId(entry.name) || drafts.has(entry.name)) continue;
    const dir = join(DATA_DIR, entry.name);
    try {
      if ((await readdir(dir)).includes("draft.json")) continue;
      if (now - (await stat(dir)).mtimeMs > ABANDONED_BUILD_MS) await rm(dir, { recursive: true, force: true });
    } catch {
      // A folder that can't be read or removed now is left for the next sweep.
    }
  }
}

async function draftIdToRecord(draftId: string): Promise<DraftRecord | null> {
  if (!isSafeDraftId(draftId)) return null;
  return drafts.get(draftId) ?? null;
}

function validateClientPlatforms(value: unknown): Platform[] {
  try {
    return validatePlatformSelection(value);
  } catch (error) {
    throw new HttpError(400, String(error instanceof Error ? error.message : error));
  }
}

function applyGuiRuntimeSettings(value: unknown): void {
  try {
    applyRuntimeSettings(value);
  } catch (error) {
    throw new HttpError(400, String(error instanceof Error ? error.message : error));
  }
}

function parseGuiRuntimeSettings(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return {};
  if (typeof value !== "string") throw new HttpError(400, "settings must be JSON text.");
  if (value.length > 30_000) throw new HttpError(413, "settings are too large.");
  try {
    return JSON.parse(value);
  } catch {
    throw new HttpError(400, "settings must be valid JSON.");
  }
}

function mergeClientEdits(draft: DraftBundle, edits: unknown): DraftBundle {
  try {
    return mergeEditableListingFields(draft, edits);
  } catch (error) {
    throw new HttpError(400, String(error instanceof Error ? error.message : error));
  }
}

function normalizedEbaySettings(value: unknown): EbayPublishSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "eBay settings must be an object.");
  }
  const input = value as Record<string, unknown>;
  const text = (key: string): string => {
    const candidate = input[key];
    if (candidate === undefined || candidate === null) return "";
    if (typeof candidate !== "string" || candidate.length > 256) throw new HttpError(400, `eBay ${key} must be short text.`);
    return candidate.trim();
  };
  const imageUrls = input.imageUrls === undefined
    ? []
    : Array.isArray(input.imageUrls)
      ? input.imageUrls.map((url) => {
          if (typeof url !== "string" || url.length > 2_048) throw new HttpError(400, "eBay image URLs must be short text.");
          return url.trim();
        }).filter(Boolean)
      : (() => { throw new HttpError(400, "eBay imageUrls must be an array."); })();
  if (imageUrls.length > 20) throw new HttpError(400, "eBay accepts at most 20 image URLs here.");
  const quantity = input.quantity === undefined ? undefined : Number(input.quantity);
  if (quantity !== undefined && (!Number.isInteger(quantity) || quantity < 1 || quantity > 100)) {
    throw new HttpError(400, "eBay quantity must be an integer between 1 and 100.");
  }
  const uniqueImageUrls = [...new Set(imageUrls)];
  if (uniqueImageUrls.length) {
    try {
      validateHttpsImageUrls(uniqueImageUrls);
    } catch (error) {
      throw new HttpError(400, String(error instanceof Error ? error.message : error));
    }
  }
  return {
    sku: text("sku"),
    imageUrls: uniqueImageUrls,
    quantity,
    categoryId: text("categoryId") || undefined,
    merchantLocationKey: text("merchantLocationKey"),
    fulfillmentPolicyId: text("fulfillmentPolicyId"),
    paymentPolicyId: text("paymentPolicyId"),
    returnPolicyId: text("returnPolicyId"),
  };
}

function defaultEbaySettings(boot: GuiBootState): EbayPublishSettings {
  return {
    sku: boot.ebayDefaults.sku,
    imageUrls: [],
    merchantLocationKey: boot.ebayDefaults.merchantLocationKey,
    fulfillmentPolicyId: boot.ebayDefaults.fulfillmentPolicyId,
    paymentPolicyId: boot.ebayDefaults.paymentPolicyId,
    returnPolicyId: boot.ebayDefaults.returnPolicyId,
  };
}

function authorizationCode(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "eBay authorization code must be text.");
  const candidate = value.trim();
  if (!candidate || candidate.length > 8_192 || /[\u0000-\u001f\u007f]/.test(candidate)) {
    throw new HttpError(400, "eBay authorization code is invalid.");
  }
  try {
    const parsed = new URL(candidate);
    const code = parsed.searchParams.get("code");
    if (code) return code;
  } catch {
    // The normal input is the raw code; a full redirect URL is accepted too.
  }
  return decodeURIComponent(candidate);
}

async function handleEbayAuthUrl(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await parseJsonBody(req);
  applyGuiRuntimeSettings(body.settings);
  const url = buildConsentUrl();
  sendJson(res, 200, { url });
}

async function handleEbayExchange(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await parseJsonBody(req);
  applyGuiRuntimeSettings(body.settings);
  const token = await exchangeCode(authorizationCode(body.code));
  // Keep the refresh token available to the current GUI process without
  // returning or persisting the short-lived access token.
  applyGuiRuntimeSettings({ EBAY_USER_REFRESH_TOKEN: token.refresh_token });
  sendJson(res, 200, { refreshToken: token.refresh_token });
}

async function handleDraft(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const form = await parseFormData(req);
  const notes = String(form.get("notes") ?? "");
  if (notes.length > 20_000) throw new HttpError(400, "Seller notes are too long.");
  applyGuiRuntimeSettings(parseGuiRuntimeSettings(form.get("settings")));
  const platforms = validateClientPlatforms(form.getAll("platforms").map((value) => String(value).trim()));
  const prepId = form.get("prep");
  if (typeof prepId === "string") {
    const { record, filing } = await buildFromPrep(prepId, notes, platforms);
    sendJson(res, 200, { ...serializedRecord(record), filing });
    return;
  }
  const inputs = await uploadedPhotos(form, "Choose at least one photo before building a draft.");
  sendJson(res, 200, serializedRecord(await buildItem((dir) => storePhotos(inputs, dir, 0), notes, platforms)));
}

/** Turns prepared photos into a saved item. */
async function buildFromPrep(prepId: string, notes: string, platforms: Platform[]): Promise<{ record: DraftRecord; filing: string }> {
  let filing = "";
  const record = await preps.handOver(prepId, async (prep) => {
    const saved = await buildItem((dir) => prep.store(dir, 0), notes, platforms, prep.originals, prep.ratio);
    await markInboxUsed(prep.inboxIds);
    filing = await fileItem(saved, 0, prep.picks);
    return saved;
  });
  return { record, filing };
}

/** The files of a form, within the count and size limits. */
async function uploadedPhotos(form: FormData, noneMessage: string): Promise<Buffer[]> {
  const files = form.getAll("photos").filter((value): value is File => value instanceof File);
  if (!files.length) throw new HttpError(400, noneMessage);
  if (files.length > GUI_MAX_PHOTO_COUNT) throw new HttpError(413, `Choose no more than ${GUI_MAX_PHOTO_COUNT} photos.`);
  return Promise.all(files.map(async (file) => Buffer.from(await file.arrayBuffer())));
}

/** The item is saved by now, so a failure here only means its photos still show as new. */
async function markInboxUsed(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await inbox.markUsed(ids).catch((error) => console.warn(`Could not mark phone photos as used: ${error}`));
}

/** Sends a saved item's photos where the settings say. Returns what went wrong, or "". */
async function fileItem(record: DraftRecord, first: number, picks: Parameters<typeof filePhotos>[0]["picks"]): Promise<string> {
  const { attributes } = record.draft;
  const now = new Date();
  const item: Filed = { outFolder: record.outFolder, originalsFolder: record.originalsFolder, originals: record.originals };
  const note = await filePhotos({
    settings: folders,
    item,
    values: {
      // The day here, not in UTC.
      date: [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-"),
      brand: attributes.brand ?? "",
      category: attributes.category ?? "",
      title: generalListing(record.draft).title,
      sku: record.ebay?.sku || stableGuiSku(record.draftId, record.guiSkuPrefix),
    },
    listed: record.photos.slice(first).map((photo) => photo.path),
    first,
    picks,
    originals: async (ids) => (await inbox.find(ids)).map((photo) => photo.path),
    written: (paths) => inbox.markPaths(paths),
  });
  if (item.outFolder !== record.outFolder || item.originalsFolder !== record.originalsFolder || item.originals !== record.originals) {
    Object.assign(record, item);
    await persistDraft(record);
  }
  return note;
}

async function sendFolders(res: ServerResponse, warning = ""): Promise<void> {
  sendJson(res, 200, { settings: folders, standardIncoming: phoneFolder(), warning });
}

async function handleSaveFolders(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const before = incomingFolder();
  folders = await saveFolderSettings(foldersPath(), await parseJsonBody(req), phoneFolder());
  let warning = "";
  if (incomingFolder() !== before) {
    inbox = createInbox(incomingFolder(), join(DATA_DIR, "inbox.json"));
    await moveReceiver().catch((error) => { warning = `Saved, but restart the app before sending from the phone: ${error.message}`; });
  }
  await sendFolders(res, warning);
}

/** Writes and saves a new item. `readFrom` is what the writer looks at when that is not the listing's own photos. */
async function buildItem(
  store: (dir: string) => Promise<UploadedPhoto[]>, notes: string, platforms: Platform[], readFrom?: string[], cropRatio?: CropRatio
): Promise<DraftRecord> {
  const draftId = randomUUID();
  const dir = await ensureDraftDir(draftId);
  try {
    const photos = await store(dir);
    const photoPaths = photos.map((photo) => photo.path);
    const draft = await draftBuilder.build(readFrom ?? photoPaths, notes, platforms, undefined, { general: true });
    const now = new Date().toISOString();
    const record: DraftRecord = {
      draftId,
      draft,
      photoPaths,
      photos,
      createdAt: now,
      updatedAt: now,
      publishResults: [],
      cropRatio,
    };
    drafts.set(draftId, record);
    await persistDraft(record);
    return record;
  } catch (error) {
    drafts.delete(draftId);
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const importing = new Map<string, Promise<string>>();

/** Saves an eBay listing made outside the app as an item, or onto one Sam already had. Changes nothing on eBay. */
function importEbay(listingId: string, draftId?: string): Promise<string> {
  const running = importing.get(listingId);
  if (running) return running;
  const work = saveListing(listingId, draftId).finally(() => importing.delete(listingId));
  importing.set(listingId, work);
  return work;
}

async function saveListing(listingId: string, existingId?: string): Promise<string> {
  // No offer id: eBay lets the app update only listings the app made.
  const result: PlatformPublishResult = {
    platform: "ebay", status: "published", listingId, env: cfg.env === "production" ? "production" : "sandbox",
    message: `Listing ${listingId} was made outside Resell Agent. Change it on eBay.`,
  };
  const live = await readLiveListing(listingId);
  const now = new Date().toISOString();
  if (existingId) {
    const record = drafts.get(existingId);
    if (!record) throw new HttpError(404, "That item was deleted.");
    if (activePublishes.has(existingId)) throw new HttpError(409, "That item is being published. Wait for that to finish.");
    // The price buyers see is the item's price (Sam, 2026-12-28); its text and photos stay as he had them.
    if (live.price !== undefined) record.draft = applyItemEdits(record.draft, { fields: { price: String(live.price) } });
    record.publishResults = [...record.publishResults.filter((r) => r.platform !== "ebay"), result];
    record.updatedAt = now;
    await persistDraft(record);
    return existingId;
  }
  const draft = draftFromListing(live);
  const inputs = await listingPhotos(live.imageUrls.slice(0, GUI_MAX_PHOTO_COUNT));
  const id = randomUUID();
  const dir = await ensureDraftDir(id);
  try {
    const photos = await storePhotos(inputs, dir, 0);
    const record: DraftRecord = {
      draftId: id, draft, photos, photoPaths: photos.map((photo) => photo.path), createdAt: now, updatedAt: now, publishResults: [result],
      ...(live.quantity > 1 ? { ebay: { ...defaultEbaySettings(bootState()), quantity: live.quantity } } : {}),
    };
    drafts.set(id, record);
    await persistDraft(record);
    return id;
  } catch (error) {
    drafts.delete(id);
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** The photos of a request: uploaded files, or ids of phone photos. */
async function prepSources(req: IncomingMessage): Promise<PrepSource[]> {
  if (String(req.headers["content-type"] ?? "").toLowerCase().startsWith("multipart/form-data")) {
    const inputs = await uploadedPhotos(await parseFormData(req), "Choose at least one photo.");
    return inputs.map((input) => ({ input }));
  }
  const ids = inboxIds((await parseJsonBody(req)).inbox);
  if (ids.length > GUI_MAX_PHOTO_COUNT) throw new HttpError(413, `Choose no more than ${GUI_MAX_PHOTO_COUNT} photos.`);
  try {
    const photos = await inbox.find(ids);
    return await Promise.all(photos.map(async ({ id, path }) => ({ inboxId: id, input: await readFile(path) })));
  } catch (error) {
    throw new HttpError(409, error instanceof Error ? error.message : String(error));
  }
}

/** Routes under /api/prep/:id. False when there is no such route. */
async function handlePrep(req: IncomingMessage, res: ServerResponse, method: string, parts: string[]): Promise<boolean> {
  const [id, photoWord, photoId, kind] = parts;
  const count = parts.length;
  if (count === 1 && method === "GET") sendJson(res, 200, preps.view(id));
  else if (count === 1 && method === "PATCH") {
    const body = await parseJsonBody(req);
    sendJson(res, 200, body.cut === true ? await preps.cut(id) : await preps.setModel(id, body.model));
  } else if (count === 2 && photoWord === "photos" && method === "POST") sendJson(res, 200, await preps.addPhotos(id, await prepSources(req)));
  else if (count === 1 && method === "DELETE") {
    await preps.remove(id);
    sendJson(res, 200, { deleted: id });
  } else if (count === 3 && photoWord === "photo" && method === "PATCH") {
    sendJson(res, 200, await preps.changePhoto(id, photoId, await parseJsonBody(req)));
  } else if (count === 4 && photoWord === "photo" && method === "GET") {
    const { bytes, mimeType } = await preps.image(id, photoId, kind);
    sendImage(res, bytes, mimeType, true);
  } else return false;
  return true;
}

async function handleGetDraft(draftId: string, res: ServerResponse): Promise<void> {
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  sendJson(res, 200, serializedRecord(record));
}

async function handleDraftEdit(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  const body = await parseJsonBody(req);
  const edits = body.edits === undefined ? [] : body.edits;
  let merged = mergeClientEdits(record.draft, edits);
  if (body.item !== undefined) {
    try {
      merged = applyItemEdits(merged, body.item);
    } catch (error) {
      throw new HttpError(400, String(error instanceof Error ? error.message : error));
    }
  }
  const ebay = body.ebay === undefined ? undefined : normalizedEbaySettings(body.ebay);
  if (body.tags !== undefined) await setTags(record, body.tags);
  record.draft = merged;
  if (ebay !== undefined) record.ebay = ebay;
  record.updatedAt = new Date().toISOString();
  await persistDraft(record);
  sendJson(res, 200, serializedRecord(record));
}

/** A GUI Depop fill writes `filling` before its tab waits, so a GUI that dies mid-wait leaves verify-first, not a re-fill. */
export function guiFillRecorder(record: DraftRecord): FillRecorder {
  return {
    async begin(platform) {
      const stored = record.publishResults.find((r) => r.platform === platform);
      const skip = skipReason(platform, stored);
      if (skip) return { skipped: { ...stored!, status: "skipped", message: skip } };
      const attemptId = randomUUID();
      record.publishResults = mergePublishResults(record.publishResults, [
        { platform, status: "filling", message: `${platform} tab filled; waiting for Post.`, attemptId },
      ]);
      await persistDraft(record);
      return { attemptId };
    },
    // handlePublish merges every result once the run ends. A mark Sam made while the tab waited stands (E7),
    // unless the Post was seen (shared settleFill with the CLI).
    finish: async (platform, attemptId, result, opts) =>
      settleFill(platform, record.publishResults.find((r) => r.platform === platform), attemptId, result, opts.submitSeen),
  };
}

async function handlePublish(req: IncomingMessage, boot: GuiBootState, res: ServerResponse): Promise<void> {
  const body = await parseJsonBody(req);
  applyGuiRuntimeSettings(body.settings);
  if (typeof body.draftId !== "string" || !body.draftId.trim()) throw new HttpError(400, "A stored draftId is required.");
  const draftId = body.draftId.trim();
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found. Build a new draft." });
    return;
  }
  const sale = severalCopies(record) ? null : sales.forItem(draftId);
  if (sale) throw new HttpError(409, `This item is recorded as sold on ${SALE_MARKETS[sale.marketplace]}. If that is wrong, undo the sale before posting it.`);
  if (activePublishes.has(draftId)) throw new HttpError(409, "This draft is already being published. Wait for the current result before retrying.");
  activePublishes.add(draftId);
  try {
    const platforms = validateClientPlatforms(body.platforms);
    const includesEbay = platforms.includes("ebay");
    const edits = body.edits === undefined ? [] : body.edits;
    const merged = mergeClientEdits(record.draft, edits);
    const ebay = includesEbay
      ? (body.ebay === undefined ? (record.ebay ?? defaultEbaySettings(boot)) : normalizedEbaySettings(body.ebay))
      : undefined;
    record.draft = merged;
    if (ebay) {
      record.ebay = ebay;
      record.guiSkuPrefix ??= boot.ebayDefaults.sku;
    }
    record.updatedAt = new Date().toISOString();
    await persistDraft(record);

    // Depop: O4 eBay check first (sold or ended is skipped), then one assisted-fill tab that waits for Sam's Post.
    let stock: PrefillStock = {};
    if (platforms.includes("depop") && !skipReason("depop", record.publishResults.find((r) => r.platform === "depop"))) {
      stock = await prefillStock(record.publishResults, "depop");
    }
    const sold = "sold" in stock ? stock.sold : null;
    const targets = sold ? platforms.filter((p) => p !== "depop") : platforms;
    const depop = lazyDepopSession({ logDir: join(DATA_DIR, draftId, RESELL_DIR), ...("sold" in stock ? {} : stock) });
    const result = targets.length
      ? await publishDraftBundle(
          {
            draft: record.draft,
            photoPaths: record.photoPaths,
            platforms: targets,
            ebay,
            draftId,
            guiSkuPrefix: record.guiSkuPrefix,
            previousResults: record.publishResults,
          },
          { browserSession: depop.session, fillRecorder: guiFillRecorder(record) }
        ).finally(depop.close)
      : { results: [] as PlatformPublishResult[] };
    if (sold) result.results.push({ platform: "depop", status: "skipped", message: sold });
    record.publishResults = mergePublishResults(record.publishResults, result.results);
    record.updatedAt = new Date().toISOString();
    await persistDraft(record);
    sendJson(res, 200, {
      results: result.results,
      publishResults: record.publishResults,
    });
  } finally {
    activePublishes.delete(draftId);
  }
}

/**
 * Updates a published draft's live eBay listing. Without `fields` it only reports where the saved
 * draft differs from eBay; with them it sends those fields.
 */
async function handleEbayUpdate(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  const body = await parseJsonBody(req);
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  const fields: unknown = body.fields;
  if (fields !== undefined && (!Array.isArray(fields) || !fields.length || !fields.every(isReviseField))) {
    throw new HttpError(400, "Choose at least one valid field to update.");
  }
  applyGuiRuntimeSettings(body.settings);
  const prior = record.publishResults.find((r) => r.platform === "ebay");
  const blocked = reviseBlocked(prior);
  const listing = record.draft.listings.find((l) => l.platform === "ebay");
  if (blocked || !prior?.offerId || !listing) throw new HttpError(409, blocked ?? "This draft has no eBay listing to update.");
  if (fields === undefined) {
    sendJson(res, 200, { changes: await previewRevision(listing, prior.offerId, { current: record.photoPaths, sent: record.ebayPhotos }) });
    return;
  }
  if (activePublishes.has(draftId)) throw new HttpError(409, "This draft is already being published or updated. Wait for that to finish.");
  activePublishes.add(draftId);
  try {
    const sending = [...record.photoPaths];
    const { listingId, updated } = await reviseListing(listing, prior.offerId, fields, { current: sending, sent: record.ebayPhotos });
    if (updated.length) {
      if (updated.includes("photos")) record.ebayPhotos = sending;
      const names = updated.map((f) => REVISE_FIELDS[f].toLowerCase()).join(", ");
      record.publishResults = mergePublishResults(record.publishResults, [
        { ...prior, message: `eBay listing ${listingId} updated: ${names}.` },
      ]);
      record.updatedAt = new Date().toISOString();
      await persistDraft(record);
    }
    sendJson(res, 200, { updated, publishResults: record.publishResults });
  } finally {
    activePublishes.delete(draftId);
  }
}

/** Replaces an item's tags. `updatedAt` stays: nothing about the listing changed. */
async function setTags(record: DraftRecord, tags: unknown): Promise<string[]> {
  let clean: string[];
  try {
    clean = cleanTags(tags, allTags(drafts.values()));
  } catch (error) {
    throw new HttpError(400, String(error instanceof Error ? error.message : error));
  }
  record.tags = clean;
  await persistDraft(record);
  return clean;
}

/** Sam's hand resolution of a browser market on a GUI draft (O7): the CLI `mark` rules, on the stored record. */
async function handleMark(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  const body = await parseJsonBody(req);
  const market = body.market;
  if (typeof market !== "string" || !isBrowserMarket(market as Platform)) {
    throw new HttpError(400, "market must be a marketplace you post to by hand (not eBay).");
  }
  let action: MarkAction;
  if (body.action === "posted") {
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) throw new HttpError(400, "Paste the listing URL to mark it posted.");
    if (!isExpectedPlatformUrl(market as BrowserMarket, url)) {
      throw new HttpError(400, `The listing URL must be an https address on ${expectedHost(market as BrowserMarket)}.`);
    }
    action = { kind: "posted", market: market as BrowserMarket, url };
  } else if (body.action === "not_posted") {
    action = { kind: "not_posted", market: market as BrowserMarket };
  } else {
    throw new HttpError(400, 'action must be "posted" or "not_posted".');
  }
  let out;
  try {
    out = applyMark(record.publishResults, action);
  } catch (error) {
    if (error instanceof CliError) throw new HttpError(409, error.message);
    throw error;
  }
  record.publishResults = out.publishResults;
  record.updatedAt = new Date().toISOString();
  await persistDraft(record);
  sendJson(res, 200, { publishResults: record.publishResults, changes: out.changes });
}

/** An item from Sam's own words, already up somewhere. Its photos come later, if at all. */
async function addItem(draft: DraftBundle, tags: string[], listing: HandListing): Promise<string> {
  const draftId = randomUUID();
  const now = new Date().toISOString();
  const record: DraftRecord = {
    draftId, draft, photos: [], photoPaths: [], createdAt: now, updatedAt: now, tags,
    publishResults: [{ ...listing, status: "published", message: "Marked posted by hand." }],
  };
  await persistDraft(record);
  drafts.set(draftId, record);
  return draftId;
}

async function markListed(record: DraftRecord, listing: HandListing): Promise<void> {
  if (activePublishes.has(record.draftId)) throw new HttpError(409, "That item is being published. Wait for that to finish.");
  record.publishResults = mergePublishResults(record.publishResults, [{ ...listing, status: "published", message: "Marked posted by hand." }]);
  record.updatedAt = new Date().toISOString();
  await persistDraft(record);
}

/** Ends the item's eBay listing because it sold somewhere else, and notes it so the app no longer counts it as up. */
async function endEbaySoldElsewhere(record: DraftRecord): Promise<EndOutcome> {
  if (activePublishes.has(record.draftId)) throw new HttpError(409, "That item is being published. Wait for that to finish.");
  const listing = record.publishResults.find((r) => r.platform === "ebay" && r.status === "published" && !r.endedAt);
  if (!listing) throw new HttpError(409, "That item is not listed on eBay.");
  const env = cfg.env === "production" ? "production" : "sandbox";
  if ((listing.env ?? "production") !== env) throw new HttpError(409, `That eBay listing is in eBay's other environment, not ${env}.`);
  const outcome = await endEbayListing(listing);
  if (outcome.ended) {
    const endedAt = new Date().toISOString();
    record.publishResults = record.publishResults.map((r) => (r === listing ? { ...r, endedAt } : r));
    record.updatedAt = endedAt;
    await persistDraft(record);
  }
  return outcome;
}

/** Keeps the date eBay gives for a listing whose posting the app did not record. */
async function savePostedDates(items: Record<string, { listingKey: string; data: EbayActivity | null }>): Promise<void> {
  for (const [draftId, { listingKey, data }] of Object.entries(items)) {
    const record = drafts.get(draftId);
    const listing = record?.publishResults.find((r) => r.platform === "ebay" && r.status === "published");
    if (!record || !listing || listing.postedAt || !data?.postedAt || !listingKey.endsWith(`:${listing.listingId}`)) continue;
    const { postedAt } = data;
    record.publishResults = record.publishResults.map((r) => (r === listing ? { ...r, postedAt } : r));
    await persistDraft(record).catch((error) => console.warn(`Could not save a posted date: ${error}`));
  }
}

/** The Drafts list: every draft in the in-memory store (the same records open/publish/mark use), newest first. */
function handleListDrafts(res: ServerResponse): void {
  sendJson(res, 200, { drafts: draftListRows(drafts.values()).map((row) => ({ ...row, sale: sales.forItem(row.draftId) })) });
}

const severalCopies = (record: DraftRecord): boolean => (record.ebay?.quantity ?? 1) > 1;

function agentItem(record: DraftRecord): AgentItem {
  return {
    draftId: record.draftId, row: draftListRow(record), draft: record.draft, photoCount: record.photos.length, publishResults: record.publishResults,
    sku: stableGuiSku(record.draftId, record.guiSkuPrefix ?? ""), several: severalCopies(record),
  };
}

/** A photo small enough for an agent to look at. */
async function agentPhoto(draftId: string, index: number): Promise<{ data: string; mimeType: string }> {
  const sharp = (await import("sharp")).default;
  const bytes = await sharp(drafts.get(draftId)!.photos[index].path).resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return { data: bytes.toString("base64"), mimeType: "image/jpeg" };
}

/** The Sales page: GET lists, POST records Sam's own entry, PATCH fills in numbers, and POST :id/undo takes one back. */
async function handleSales(req: IncomingMessage, res: ServerResponse, method: string, parts: string[], params: URLSearchParams): Promise<boolean> {
  const [id, word] = parts;
  if (!id && method === "GET") {
    const range = { from: params.get("from") || undefined, to: params.get("to") || undefined };
    sendJson(res, 200, { sales: sales.list(range), summary: sales.summary(range) });
  } else if (!id && method === "POST") {
    const body = await parseJsonBody(req);
    const record = typeof body.draftId === "string" ? drafts.get(body.draftId) : undefined;
    if (!record) throw new HttpError(404, "That item was deleted.");
    const { sale } = await sales.record({
      draftId: record.draftId, title: generalListing(record.draft).title || draftListRow(record).title, marketplace: body.marketplace,
      orderNumber: body.orderNumber, price: body.price, fees: body.fees, shipping: body.shipping, cost: body.cost, soldOn: body.soldOn,
      origin: "you", bundle: true, several: severalCopies(record),
    });
    sendJson(res, 200, { sale, stillListedOn: severalCopies(record) ? [] : liveOn(draftListRow(record), sale.marketplace) });
  } else if (id && !word && method === "PATCH") sendJson(res, 200, { sale: await sales.amend(id, await parseJsonBody(req)) });
  else if (id && word === "undo" && parts.length === 2 && method === "POST") {
    await parseJsonBody(req);
    sendJson(res, 200, { sale: await sales.undo(id) });
  } else return false;
  return true;
}

/**
 * The photos outside the app that belong only to this item: the ones it was made from, and the folders
 * made for it in the outgoing and moved-originals places.
 */
async function outsidePhotos(record: DraftRecord): Promise<{ paths: string[]; count: number }> {
  const others = new Set([...drafts.values()].filter((other) => other !== record).flatMap((other) => other.originals ?? []));
  const folders = [record.outFolder, record.originalsFolder].filter((path): path is string => Boolean(path));
  const paths: string[] = [];
  let count = 0;
  for (const folder of folders) {
    const names = await readdir(folder).catch(() => null);
    if (!names) continue;
    paths.push(folder);
    count += names.length;
  }
  for (const path of record.originals ?? []) {
    if (others.has(path) || folders.some((folder) => resolve(path).startsWith(`${resolve(folder)}${sep}`))) continue;
    if (!(await stat(path).catch(() => null))?.isFile()) continue;
    paths.push(path);
    count++;
  }
  return { paths, count };
}

/** How many photos "also delete the original photos" would take; 0 when this app has no Recycle Bin to use. */
async function handleOutsidePhotos(draftId: string, res: ServerResponse): Promise<void> {
  const record = await draftIdToRecord(draftId);
  if (!record) throw new HttpError(404, "Draft not found.");
  sendJson(res, 200, { count: trashFile ? (await outsidePhotos(record)).count : 0 });
}

/** Removes a draft's stored folder. The client confirms first; a live eBay listing is not ended by this. */
async function handleDeleteDraft(draftId: string, res: ServerResponse, withPhotos: boolean): Promise<void> {
  if (!isSafeDraftId(draftId)) throw new HttpError(400, "Invalid draft id.");
  const record = drafts.get(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  if (activePublishes.has(draftId)) throw new HttpError(409, "This draft is being published. Wait for the result before deleting it.");
  const root = resolve(DATA_DIR);
  const dir = resolve(root, draftId);
  if (!dir.startsWith(`${root}${sep}`)) throw new HttpError(400, "Invalid draft id.");
  if (withPhotos && !trashFile) throw new HttpError(400, "Photos can only be deleted from the desktop app.");
  deletedDrafts.add(draftId);
  drafts.delete(draftId);
  try {
    if (withPhotos) {
      // First, so a photo that will not go leaves the item there to try again.
      const { paths } = await outsidePhotos(record);
      for (const path of paths) await trashFile!(path);
      for (const folder of new Set((record.originals ?? []).map((path) => resolve(path, "..")))) {
        await removeIfEmptied(folder).catch(() => undefined);
      }
    }
    await rm(dir, { recursive: true, force: true });
  } catch (error) {
    deletedDrafts.delete(draftId);
    drafts.set(draftId, record);
    throw error;
  }
  sendJson(res, 200, { deleted: draftId });
}

/** Stores an edited photo set. A draft already on eBay first notes which photos eBay has, so the change can be seen and sent. */
async function setPhotos(record: DraftRecord, photos: UploadedPhoto[]): Promise<void> {
  const onEbay = record.publishResults.some((r) => r.platform === "ebay" && (r.status === "published" || r.status === "unknown"));
  if (onEbay) record.ebayPhotos ??= record.photoPaths;
  record.photos = photos;
  record.photoPaths = photos.map((photo) => photo.path);
  record.updatedAt = new Date().toISOString();
  await persistDraft(record);
}

function assertPhotosEditable(draftId: string): void {
  if (activePublishes.has(draftId)) throw new HttpError(409, "This draft is being published or updated. Change its photos once that finishes.");
}

/** Adds `count` photos, which `store` writes, to the end of a stored draft. */
async function appendPhotos(record: DraftRecord, count: number, store: (dir: string, firstIndex: number) => Promise<UploadedPhoto[]>): Promise<void> {
  const check = () => {
    assertPhotosEditable(record.draftId);
    if (record.photos.length + count > GUI_MAX_PHOTO_COUNT) {
      throw new HttpError(413, `A draft holds at most ${GUI_MAX_PHOTO_COUNT} photos; this one has ${record.photos.length}. Remove some first.`);
    }
  };
  check();
  const added = await store(await ensureDraftDir(record.draftId), record.photos.length);
  try {
    let total = 0;
    for (const photo of [...record.photos, ...added]) total += (await stat(photo.path)).size;
    if (total > GUI_MAX_TOTAL_PHOTO_BYTES) throw new HttpError(413, "The draft's photos exceed the total size limit.");
    // Saving takes a moment; check again against whatever happened meanwhile.
    check();
  } catch (error) {
    for (const photo of added) await rm(photo.path, { force: true });
    throw error;
  }
  await setPhotos(record, [...record.photos, ...added]);
}

/** Adds photos to the end of a stored draft. */
async function handleAddPhotos(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  const form = await parseFormData(req);
  const prepId = form.get("prep");
  let filing = "";
  if (typeof prepId === "string") {
    await preps.handOver(prepId, async (prep) => {
      record.cropRatio = prep.ratio;
      const first = record.photos.length;
      await appendPhotos(record, prep.listedCount, prep.store);
      await markInboxUsed(prep.inboxIds);
      filing = await fileItem(record, first, prep.picks);
    });
  } else {
    const inputs = await uploadedPhotos(form, "Choose at least one photo to add.");
    await appendPhotos(record, inputs.length, (dir, firstIndex) => storePhotos(inputs, dir, firstIndex));
  }
  sendJson(res, 200, { ...serializedRecord(record), filing });
}

/** Reorders a draft's photos; one left out of `order` is removed from the draft (its file stays in the draft's folder). */
async function handlePhotoOrder(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  const body = await parseJsonBody(req);
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  const order: unknown = body.order;
  if (!Array.isArray(order) || new Set(order).size !== order.length) throw new HttpError(400, "order must list each photo id once.");
  if (!order.length) throw new HttpError(400, "A draft needs at least one photo. Add the new one before removing this one.");
  const byId = new Map(record.photos.map((photo) => [basename(photo.path), photo]));
  const photos = order.map((id) => {
    const photo = byId.get(id);
    if (!photo) throw new HttpError(400, "That photo is no longer in this draft. Reopen the draft and try again.");
    return photo;
  });
  assertPhotosEditable(draftId);
  await setPhotos(record, photos);
  sendJson(res, 200, serializedRecord(record));
}

/** The side panel's page for one item. */
function handlePanel(draftId: string, res: ServerResponse): void {
  const record = drafts.get(draftId);
  if (!record) {
    sendText(res, 404, "That item was deleted.");
    return;
  }
  const { photos } = serializedRecord(record) as { photos: { url: string }[] };
  const page = renderPanel({ draftId, general: generalListing(record.draft), fields: itemFields(record.draft), tags: record.tags, photos });
  sendText(res, 200, page, "text/html; charset=utf-8", { "Content-Security-Policy": PAGE_CSP });
}

/** Shows a folder in the system file manager. An object so tests can swap it. */
export const folderOpener = {
  open(dir: string): Promise<void> {
    const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    return new Promise((done, fail) => {
      const child = spawn(command, [dir], { detached: true, stdio: "ignore" });
      child.once("error", fail);
      // Explorer exits 1 even when the folder opens, so only a failure to start counts.
      child.once("spawn", () => {
        child.unref();
        done();
      });
    });
  },
};

/** Copies the draft's current photos, numbered in listing order, into one folder and opens it for posting by hand. */
async function handleOpenPhotos(req: IncomingMessage, draftId: string, res: ServerResponse): Promise<void> {
  await parseJsonBody(req);
  if (process.env.GUI_ALLOW_REMOTE?.trim() === "1") throw new HttpError(409, "The folder would open on the computer running the app, so this is off when remote access is on.");
  const record = await draftIdToRecord(draftId);
  if (!record) {
    sendJson(res, 404, { error: "Draft not found." });
    return;
  }
  if (!record.photoPaths.length) throw new HttpError(409, "This draft has no photos.");
  const paths = [...record.photoPaths];
  const dir = join(await ensureDraftDir(draftId), "photos-to-post");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Emptied, not deleted: the folder may still be open in a window from last time.
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
  for (const [i, path] of paths.entries()) await copyFile(path, join(dir, `${String(i + 1).padStart(2, "0")}.jpg`));
  await folderOpener.open(resolve(dir));
  sendJson(res, 200, { count: paths.length });
}

async function handleDraftPhoto(res: ServerResponse, draftId: string, indexStr: string): Promise<void> {
  const record = drafts.get(draftId);
  if (!record) {
    sendText(res, 404, "Draft not found");
    return;
  }
  const index = Number(indexStr);
  if (!Number.isInteger(index) || index < 0 || index >= record.photos.length) {
    sendText(res, 404, "Photo not found");
    return;
  }
  const photo = record.photos[index];
  let bytes: Buffer;
  try {
    bytes = await readFile(photo.path);
  } catch {
    sendText(res, 404, "Photo not found");
    return;
  }
  sendImage(res, bytes, photo.mimeType);
}

async function handleInbox(res: ServerResponse): Promise<void> {
  const folder = incomingFolder();
  const found = await stat(folder).then((info) => info.isDirectory(), () => false);
  const photos = (await inbox.list()).map(({ id, name, takenAt, earlier, item }) => ({ id, name, takenAt, earlier, item, url: `/api/inbox/photo/${id}` }));
  sendJson(res, 200, { folder, found, photos, phoneError });
}

async function handleInboxPhoto(res: ServerResponse, id: string): Promise<void> {
  let bytes: Buffer;
  try {
    const [photo] = await inbox.find([id]);
    const sharp = (await import("sharp")).default;
    bytes = await sharp(photo.path, { limitInputPixels: GUI_MAX_IMAGE_PIXELS }).rotate().resize(360, 360, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
  } catch {
    sendText(res, 404, "Photo not found");
    return;
  }
  sendImage(res, bytes, "image/jpeg", true);
}

async function handleInboxHide(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await inbox.markUsed(inboxIds((await parseJsonBody(req)).ids));
  sendJson(res, 200, { ok: true });
}

function inboxIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || !value.every((id) => typeof id === "string" && /^[0-9a-f]{40}$/.test(id))) {
    throw new HttpError(400, "Pick at least one photo from the phone folder.");
  }
  return [...new Set(value as string[])];
}

function bootState(): GuiBootState {
  return {
    platforms: [...GUI_PLATFORMS],
    ebayDefaults: {
      sku: process.env.GUI_DEFAULT_SKU ?? "",
      merchantLocationKey: process.env.GUI_DEFAULT_MERCHANT_LOCATION_KEY ?? "",
      fulfillmentPolicyId: process.env.GUI_DEFAULT_FULFILLMENT_POLICY_ID ?? "",
      paymentPolicyId: process.env.GUI_DEFAULT_PAYMENT_POLICY_ID ?? "",
      returnPolicyId: process.env.GUI_DEFAULT_RETURN_POLICY_ID ?? "",
    },
  };
}

function cookieToken(req: IncomingMessage): string | undefined {
  const cookies = String(req.headers.cookie ?? "").split(";");
  for (const cookie of cookies) {
    const [key, ...rest] = cookie.trim().split("=");
    if (key === "gui_token") return rest.join("=");
  }
  return undefined;
}

function authorized(req: IncomingMessage, apiToken: string): boolean {
  return req.headers["x-gui-token"] === apiToken || cookieToken(req) === apiToken;
}

function urlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function originAllowed(req: IncomingMessage, host: string, port: number): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  const expected = new Set([`http://${urlHost(host).toLowerCase()}:${port}`]);
  if (host === "127.0.0.1") {
    expected.add(`http://localhost:${port}`);
    expected.add(`http://127.0.0.1:${port}`);
  }
  return expected.has(parsed.origin);
}

export interface GuiHandle {
  url: string;
  port: number;
  host: string;
  /** An item's photo files in listing order, for the desktop app to drag. Empty when there is no such item. */
  photoPaths(draftId: string): string[];
  /** Starts answering the browser panel (the extension folder) and the agent connector (mcp.ts), and gives the port. */
  openExtension(port?: number): Promise<number>;
  /** Starts receiving photos from the phone app, and gives the port. */
  openPhone(port?: number): Promise<number>;
  close(): Promise<void>;
}

type ToolRunner = (req: IncomingMessage, name: string) => Promise<unknown>;

/** Runs an agent's call. The key, which a website cannot read, is what lets it in. */
function toolRunner(key: string, tools: ReturnType<typeof agentTools>): ToolRunner {
  const expected = Buffer.from(key);
  return async (req, name) => {
    const given = Buffer.from(String(req.headers["x-resell-agent-key"] ?? ""));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HttpError(403, "Only the Resell Agent connector may ask.");
    if (req.method !== "POST" || !Object.hasOwn(tools, name)) throw new HttpError(404, "There is no such tool.");
    return tools[name](await parseJsonBody(req));
  };
}

/**
 * What the browser panel may do: list items, read one with its photos, and save an edit to one. A website cannot use it: the header
 * makes a browser ask first, which is never answered, and the Host check stops a site that points its own name at this computer.
 */
async function handleExtension(req: IncomingMessage, res: ServerResponse, port: number, runTool: ToolRunner): Promise<void> {
  const origin = req.headers.origin;
  if (req.url?.startsWith("/agent/")) {
    if (req.headers.host !== `127.0.0.1:${port}` || origin) throw new HttpError(403, "Only the Resell Agent connector may ask.");
    sendJson(res, 200, await runTool(req, req.url.slice("/agent/".length)));
    return;
  }
  if (req.headers.host !== `127.0.0.1:${port}` || req.headers["x-resell-panel"] !== "1" || (origin && !origin.startsWith("chrome-extension://"))) {
    throw new HttpError(403, "Only the Resell Agent browser panel may ask.");
  }
  const parts = new URL(req.url ?? "/", "http://localhost").pathname.split("/").filter(Boolean);
  if (req.method === "GET" && parts.length === 1 && parts[0] === "items") {
    sendJson(res, 200, { items: draftListRows(drafts.values()).map(({ draftId, title }) => ({ draftId, title })) });
    return;
  }
  const record = parts[0] === "item" ? drafts.get(parts[1] ?? "") : undefined;
  if (!record) throw new HttpError(404, "That item was deleted.");
  if (parts.length === 2 && req.method === "GET") {
    sendJson(res, 200, {
      draftId: record.draftId, general: generalListing(record.draft), fields: itemFields(record.draft), tags: record.tags ?? [],
      photos: record.photos.map((photo) => basename(photo.path)),
    });
  } else if (parts.length === 2 && req.method === "PATCH") await handleDraftEdit(req, record.draftId, res);
  else if (parts.length === 4 && parts[2] === "photo" && req.method === "GET") await handleDraftPhoto(res, record.draftId, parts[3]);
  else throw new HttpError(404, "Not found");
}

export async function startGui(
  port = Number(process.env.GUI_PORT ?? "3000"),
  options: { trash?: (path: string) => Promise<void> } = {}
): Promise<GuiHandle> {
  trashFile = options.trash;
  const allowRemote = process.env.GUI_ALLOW_REMOTE?.trim() === "1";
  const configuredHost = process.env.GUI_HOST?.trim();
  if (configuredHost && /[\r\n]/.test(configuredHost)) throw new Error("GUI_HOST contains invalid control characters.");
  const host = allowRemote && configuredHost ? configuredHost : "127.0.0.1";
  if (configuredHost && !allowRemote) {
    console.warn("GUI_HOST is ignored unless GUI_ALLOW_REMOTE=1 is set; binding to 127.0.0.1.");
  }
  const listenPort = Number.isInteger(port) && port >= 0 && port <= 65_535 ? port : 3000;
  const configuredToken = process.env.GUI_AUTH_TOKEN?.trim();
  if (configuredToken && configuredToken.length < 24) throw new Error("GUI_AUTH_TOKEN must be at least 24 characters.");
  const apiToken = configuredToken || randomBytes(32).toString("base64url");

  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await chmod(DATA_DIR, 0o700);
  await cleanupAbandonedBuilds();
  await loadDraftRecords();
  sales = await openSales(join(DATA_DIR, "sales.json"));
  folders = await loadFolderSettings(foldersPath());
  inbox = createInbox(incomingFolder(), join(DATA_DIR, "inbox.json"));
  const prepDir = join(DATA_DIR, "prep");
  await rm(prepDir, { recursive: true, force: true });
  preps = createPrepStore(prepDir, prepWorkers.create(), {
    orient: orienters.create(join(DATA_DIR, "models")),
    keep: createOrientationKeeper(join(DATA_DIR, "orientation-set")),
  });
  const startedPreps = preps;
  const boot = bootState();
  const readActivity = createItemActivityReader();
  const readItemActivity = async (records: Iterable<DraftRecord>) => {
    const snapshot = await readActivity(records);
    await savePostedDates(snapshot.items);
    return snapshot;
  };
  let actualPort = listenPort;
  let cleanupTimer: NodeJS.Timeout | undefined;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";
      if (method === "GET" && url.pathname === "/") {
        if (allowRemote && !authorized(req, apiToken)) {
          if (url.searchParams.get("gui_token") !== apiToken) {
            sendJson(res, 401, { error: "Open the GUI URL printed by the server, or provide the configured GUI token." });
            return;
          }
          res.writeHead(302, {
            ...securityHeaders(),
            Location: "/",
            "Set-Cookie": `gui_token=${apiToken}; Path=/; HttpOnly; SameSite=Strict`,
          });
          res.end();
          return;
        }
        sendText(res, 200, renderPage(boot), "text/html; charset=utf-8", {
          "Set-Cookie": `gui_token=${apiToken}; Path=/; HttpOnly; SameSite=Strict`,
          "Content-Security-Policy": PAGE_CSP,
        });
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        if (!authorized(req, apiToken)) {
          sendJson(res, 401, { error: "Unauthorized GUI API request." });
          return;
        }
        if (method !== "GET" && !originAllowed(req, host, actualPort)) {
          sendJson(res, 403, { error: "Request origin is not allowed." });
          return;
        }
      }

      if (method === "GET" && url.pathname === "/panel") {
        if (!authorized(req, apiToken)) {
          sendText(res, 401, "Open the side panel from the app.");
          return;
        }
        handlePanel(url.searchParams.get("id") ?? "", res);
        return;
      }
      if (method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, drafts: drafts.size });
        return;
      }
      if (url.pathname === "/api/folders" && (method === "GET" || method === "PUT")) {
        await (method === "GET" ? sendFolders(res) : handleSaveFolders(req, res));
        return;
      }
      if (method === "POST" && url.pathname === "/api/settings/clear") {
        await parseJsonBody(req);
        resetRuntimeSettings();
        sendJson(res, 200, { ok: true, message: "GUI runtime settings cleared from process memory." });
        return;
      }
      if (method === "POST" && url.pathname === "/api/ebay/auth-url") {
        await handleEbayAuthUrl(req, res);
        return;
      }
      if (method === "POST" && url.pathname === "/api/ebay/exchange") {
        await handleEbayExchange(req, res);
        return;
      }
      if (method === "POST" && url.pathname === "/api/draft") {
        await handleDraft(req, res);
        return;
      }
      if (method === "GET" && url.pathname === "/api/drafts") {
        handleListDrafts(res);
        return;
      }
      if (method === "GET" && url.pathname === "/api/items/activity") {
        sendJson(res, 200, { ...await readItemActivity(drafts.values()), pollMs: ACTIVITY_POLL_MS });
        return;
      }
      if (method === "POST" && url.pathname === "/api/publish") {
        await handlePublish(req, boot, res);
        return;
      }
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] === "api" && parts[1] === "sales" && await handleSales(req, res, method, parts.slice(2), url.searchParams)) return;
      if (parts[0] === "api" && parts[1] === "prep") {
        if (parts.length === 2 && method === "POST") {
          sendJson(res, 200, await preps.create(await prepSources(req), drafts.get(url.searchParams.get("item") ?? "")?.cropRatio));
          return;
        }
        if (parts.length > 2 && await handlePrep(req, res, method, parts.slice(2))) return;
      }
      if (parts[0] === "api" && parts[1] === "inbox") {
        if (parts.length === 2 && method === "GET") {
          await handleInbox(res);
          return;
        }
        if (parts.length === 3 && parts[2] === "hide" && method === "POST") {
          await handleInboxHide(req, res);
          return;
        }
        if (parts.length === 4 && parts[2] === "photo" && method === "GET") {
          await handleInboxPhoto(res, parts[3]);
          return;
        }
      }
      if (parts[0] === "api" && parts[1] === "draft" && parts.length >= 3) {
        let draftId: string;
        try {
          draftId = decodeURIComponent(parts[2]);
        } catch {
          throw new HttpError(400, "Malformed draft id.");
        }
        if (parts.length === 3 && method === "GET") {
          await handleGetDraft(draftId, res);
          return;
        }
        if (parts.length === 3 && method === "PATCH") {
          await handleDraftEdit(req, draftId, res);
          return;
        }
        if (parts.length === 4 && parts[3] === "originals" && method === "GET") {
          await handleOutsidePhotos(draftId, res);
          return;
        }
        if (parts.length === 3 && method === "DELETE") {
          await handleDeleteDraft(draftId, res, url.searchParams.get("photos") === "1");
          return;
        }
        if (parts.length === 4 && parts[3] === "tags" && method === "PUT") {
          const { tags } = await parseJsonBody(req);
          const record = await draftIdToRecord(draftId);
          if (!record) throw new HttpError(404, "That item was deleted.");
          sendJson(res, 200, { tags: await setTags(record, tags), all: allTags(drafts.values()) });
          return;
        }
        if (parts.length === 4 && parts[3] === "mark" && method === "POST") {
          await handleMark(req, draftId, res);
          return;
        }
        if (parts.length === 4 && parts[3] === "ebay-update" && method === "POST") {
          await handleEbayUpdate(req, draftId, res);
          return;
        }
        if (parts.length === 4 && parts[3] === "photos" && method === "POST") {
          await handleAddPhotos(req, draftId, res);
          return;
        }
        if (parts.length === 4 && parts[3] === "photos" && method === "PATCH") {
          await handlePhotoOrder(req, draftId, res);
          return;
        }
        if (parts.length === 4 && parts[3] === "open-photos" && method === "POST") {
          await handleOpenPhotos(req, draftId, res);
          return;
        }
        if (parts.length === 5 && parts[3] === "photo" && method === "GET") {
          await handleDraftPhoto(res, draftId, parts[4]);
          return;
        }
      }
      sendText(res, 404, "Not found");
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      sendJson(res, status, { error: String(error instanceof Error ? error.message : error) });
    }
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  activeGuiServer = server;

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(listenPort, host, () => resolveListen());
  });
  const address = server.address();
  if (address && typeof address === "object") actualPort = address.port;

  cleanupTimer = setInterval(() => {
    void cleanupAbandonedBuilds().catch(() => undefined);
  }, 60 * 60 * 1000);
  cleanupTimer.unref();
  let extension: Server | undefined;
  const openExtension = async (wanted = LOCAL_PORT): Promise<number> => {
    const runTool = toolRunner(await ensureAgentKey(), agentTools({
      items: () => draftListRows(drafts.values()).map((row) => agentItem(drafts.get(row.draftId)!)),
      sales, photo: agentPhoto, activity: () => readItemActivity(drafts.values()), ebayOrders: readEbayOrders, importEbay,
      setTags: (draftId, tags) => setTags(drafts.get(draftId)!, tags),
      addItem, markListed: (draftId, listing) => markListed(drafts.get(draftId)!, listing),
      addPhotos: (draftId, inputs) => appendPhotos(drafts.get(draftId)!, inputs.length, (dir, firstIndex) => storePhotos(inputs, dir, firstIndex)),
      endEbay: (draftId) => endEbaySoldElsewhere(drafts.get(draftId)!),
      prep: {
        preps: () => preps, inbox: () => inbox,
        build: async (prepId, notes) => {
          const { record, filing } = await buildFromPrep(prepId, notes, [...GUI_PLATFORMS]);
          return { draftId: record.draftId, filing };
        },
      },
    }));
    const bridge = createServer((request, response) => {
      const { port } = bridge.address() as AddressInfo;
      handleExtension(request, response, port, runTool).catch((error) => {
        sendJson(response, error instanceof HttpError ? error.status : 500, { error: String(error instanceof Error ? error.message : error) });
      });
    });
    bridge.requestTimeout = 120_000;
    await new Promise<void>((done, fail) => {
      bridge.once("error", fail);
      bridge.listen(wanted, "127.0.0.1", done);
    });
    extension = bridge;
    return (bridge.address() as AddressInfo).port;
  };
  let phoneUpload: PhoneUpload | undefined;
  phoneError = undefined;
  const openPhone = async (wanted?: number): Promise<number> => {
    try {
      const upload = await startPhoneUpload({ folder: incomingFolder(), key: await ensureAgentKey(phoneKeyPath()), port: wanted ?? configuredPhonePort() });
      phoneUpload = upload;
      return upload.port;
    } catch (error) {
      phoneError = `This app cannot receive from the phone app: ${error instanceof Error ? error.message : error}`;
      throw error;
    }
  };
  moveReceiver = async () => {
    if (!phoneUpload) return;
    const { port } = phoneUpload;
    await phoneUpload.close();
    phoneUpload = undefined;
    await openPhone(port);
  };
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = undefined;
    }
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    extension?.closeAllConnections();
    extension?.close();
    await phoneUpload?.close();
    await startedPreps.close();
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
    });
  };
  const shutdown = () => {
    void close().catch(() => undefined);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.once("close", () => {
    if (cleanupTimer) clearInterval(cleanupTimer);
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    if (activeGuiServer === server) activeGuiServer = null;
  });

  const accessUrl = allowRemote
    ? `http://${urlHost(host)}:${actualPort}/?gui_token=${encodeURIComponent(apiToken)}`
    : `http://${urlHost(host)}:${actualPort}`;
  console.log(`GUI listening on ${accessUrl}`);
  const photoPaths = (draftId: string) => (drafts.get(draftId)?.photos ?? []).map((photo) => resolve(photo.path));
  return { url: accessUrl, port: actualPort, host, photoPaths, openExtension, openPhone, close };
}
