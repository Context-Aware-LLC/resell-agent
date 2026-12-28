// The side panel: one item in a narrow window to keep beside a crosslister's form. Sam copies and drags from it;
// it never reads or touches the other site.
import type { ItemField } from "./item-fields.js";
import type { FieldSource, GeneralListing } from "./types.js";

export interface PanelItem {
  draftId: string;
  general: GeneralListing;
  fields: ItemField[];
  tags?: string[];
  photos: { url: string }[];
}

export interface PanelRow {
  name: string;
  label: string;
  value: string;
  source: FieldSource | null;
}

const CONDITION_WORDS: Record<string, string> = { NWT: "New with tags", "like-new": "Like new", good: "Good", fair: "Fair" };
const FIRST = ["price", "brand", "category"];

/** What there is to copy, in the order most sell forms ask for it, and the labels of what is blank. */
export function panelRows(general: GeneralListing, fields: ItemField[], tags: string[] = []): { rows: PanelRow[]; blank: string[] } {
  const rank = (name: string) => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length);
  const all: PanelRow[] = [
    { name: "title", label: "Title", value: general.title, source: null },
    { name: "description", label: "Description", value: general.description, source: null },
    ...[...fields].sort((a, b) => rank(a.name) - rank(b.name)).map((field) => ({
      ...field,
      value: field.name === "condition" ? (CONDITION_WORDS[field.value] ?? field.value) : field.value,
    })),
    // Vendoo has both. "Item" only sorts non-clothing for Sam, so buyers don't get it.
    { name: "labels", label: "Labels", value: tags.join(", "), source: null },
    { name: "tags", label: "Tags (public)", value: tags.filter((tag) => tag.toLowerCase() !== "item").join(", "), source: null },
  ];
  return { rows: all.filter((row) => row.value), blank: all.filter((row) => !row.value).map((row) => row.label) };
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function renderPanel(item: PanelItem): string {
  const { rows, blank } = panelRows(item.general, item.fields, item.tags);
  const rowHtml = rows.map((row) => `
    <button type="button" class="row" data-copy="${escapeHtml(row.name)}" data-value="${escapeHtml(row.value)}">
      <span class="label">${escapeHtml(row.label)}${row.source === "guessed" ? ' <em>guessed</em>' : ""}</span>
      <span class="value">${escapeHtml(row.value)}</span>
    </button>`).join("");
  const photoHtml = item.photos.map((photo, i) => `
    <img src="${escapeHtml(photo.url)}" alt="Photo ${i + 1}" draggable="true" data-photo="${i}">`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(item.general.title || "Item")}</title>
  <style>
    * { box-sizing: border-box; margin: 0; }
    body { font: 14px/1.4 'Hanken Grotesk', system-ui, sans-serif; color: oklch(0.34 0.026 310); background: oklch(0.972 0.006 312); padding: 12px; }
    #photos { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    #photos img { width: 100%; aspect-ratio: 1; object-fit: cover; cursor: grab; border: 1px solid oklch(0.88 0.01 310); background: white; }
    .bar { display: flex; gap: 6px; margin: 8px 0 12px; }
    #all-photos, #open-photos, .row { font: inherit; color: inherit; background: oklch(0.995 0.003 312); border: 1px solid oklch(0.88 0.01 310); border-radius: 2px; }
    #all-photos { flex: 1; padding: 8px; text-align: center; cursor: grab; border-style: dashed; user-select: none; }
    #open-photos { padding: 8px; cursor: pointer; }
    .row { display: block; width: 100%; text-align: left; padding: 7px 10px; margin-bottom: 6px; cursor: pointer; }
    .row:hover, #open-photos:hover { border-color: oklch(0.43 0.13 305); }
    .row[data-copied] { background: oklch(0.95 0.04 148); }
    .row[data-copied] .label::before { content: "✓ "; }
    .label { display: block; font-size: 12px; color: oklch(0.47 0.022 308); }
    .label em { color: oklch(0.56 0.085 72); }
    .value { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; white-space: pre-line; overflow-wrap: anywhere; }
    .note { font-size: 12px; color: oklch(0.47 0.022 308); }
    :focus-visible { outline: 2px solid oklch(0.43 0.13 305); outline-offset: 2px; }
  </style>
</head>
<body>
  ${item.photos.length ? `<div id="photos">${photoHtml}</div>
  <div class="bar"><div id="all-photos" draggable="true">Drag all ${item.photos.length} photos</div><button type="button" id="open-photos">Folder</button></div>` : ""}
  <div id="rows">${rowHtml}</div>
  ${blank.length ? `<p class="note">Blank: ${escapeHtml(blank.join(", "))}</p>` : ""}
  <p class="note" id="status" role="status"></p>
  <script>${panelScript(item.draftId)}</script>
</body>
</html>`;
}

/** `draftId` is a checked GUI id (a UUID), so it is safe inside the script. */
function panelScript(draftId: string): string {
  return `
const ID = ${JSON.stringify(draftId)};
const KEY = 'panel.copied.' + ID;
const status = document.getElementById('status');
// Ticks are kept with the value copied, so a value edited since loses its tick.
let copied = {};
try { copied = JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch (_) {}
document.querySelectorAll('.row').forEach((row) => {
  if (copied[row.dataset.copy] === row.dataset.value) row.dataset.copied = '';
  row.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(row.dataset.value); }
    catch (error) { status.textContent = 'Could not copy: ' + error.message; return; }
    status.textContent = '';
    row.dataset.copied = '';
    copied[row.dataset.copy] = row.dataset.value;
    sessionStorage.setItem(KEY, JSON.stringify(copied));
  });
});
// The desktop app hands over the real files. In a plain browser only the folder button can.
const dragFiles = (el, index) => el.addEventListener('dragstart', (event) => {
  event.preventDefault();
  if (window.resellDesktop) window.resellDesktop.dragPhotos(ID, index);
  else status.textContent = 'Dragging photos needs the desktop app. Use Folder instead.';
});
document.querySelectorAll('[data-photo]').forEach((img) => dragFiles(img, Number(img.dataset.photo)));
const all = document.getElementById('all-photos');
if (all) dragFiles(all, null);
const folder = document.getElementById('open-photos');
if (folder) folder.addEventListener('click', async () => {
  try {
    const response = await fetch('/api/draft/' + ID + '/open-photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!response.ok) throw new Error((await response.json()).error);
    status.textContent = '';
  } catch (error) { status.textContent = String(error.message || error); }
});
new BroadcastChannel('resell-item').addEventListener('message', (event) => { if (event.data === ID) location.reload(); });
`;
}
