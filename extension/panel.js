// One item from the Resell Agent app, beside the crosslister's form. Each Fill is Sam's click on a value he can see;
// nothing fills by itself and nothing here saves or posts a listing.
import { onPage } from "./fill.js";
import { SITES } from "./sites.js";

const APP = "http://127.0.0.1:47615";
const LOOK_MS = 3000;
const ORDER = ["title", "description", "price", "brand", "category", "condition", "size", "color", "labels", "tags"];
/** Both are the app's tags: Vendoo keeps private labels and public tags apart. */
const TAG_ROWS = ["labels", "tags"];
/** "Item" only sorts non-clothing for Sam; it tells a buyer nothing. */
const isPrivate = (tag) => tag.trim().toLowerCase() === "item";
const tagText = (name, tags) => tags.filter((tag) => name === "labels" || !isPrivate(tag)).join(", ");
const CONDITIONS = { NWT: "New with tags", "like-new": "Like new", good: "Good", fair: "Fair" };
const $ = (id) => document.getElementById(id);

let item = null;
let itemKey = "";
let listKey = "";
let busy = 0;
let line = Promise.resolve();
/** One click at a time, in order: a click during another waits for it. */
function inTurn(work) {
  busy++;
  line = line.then(work).catch((error) => say(String(error?.message ?? error))).finally(() => { busy--; });
}
/** What was filled, by item and field, with the value: an edit since then clears the tick. */
const filled = new Map();

async function app(path, init = {}) {
  let response;
  try {
    response = await fetch(APP + path, { ...init, headers: { "X-Resell-Panel": "1", ...(init.body ? { "Content-Type": "application/json" } : {}) } });
  } catch {
    throw new Error("Open the Resell Agent app on this PC.");
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The app could not answer.");
  return response;
}
const say = (text) => { $("status").textContent = text; };

/** The crosslister in the tab beside the panel, or null. */
async function target() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url && URL.canParse(tab.url) ? new URL(tab.url) : null;
  const site = url?.protocol === "https:" && SITES.find((s) => s.host.test(url.hostname));
  return site ? { tab, site } : null;
}
async function run(tab, job) {
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: onPage, args: [job] });
  return answer?.result ?? { ok: false, message: "The page did not answer. Reload it and try again." };
}
async function withPage(work) {
  const at = await target();
  if (!at) return { ok: false, message: "Open a Vendoo listing form in this window first." };
  try { return await work(at); }
  catch (error) { return { ok: false, message: String(error?.message ?? error) }; }
}

const rowsOf = (data) => [
  { name: "title", label: "Title", value: data.general.title },
  { name: "description", label: "Description", value: data.general.description },
  { name: "labels", label: "Labels", value: tagText("labels", data.tags ?? []) },
  { name: "tags", label: "Tags (public)", value: tagText("tags", data.tags ?? []) },
  ...data.fields,
].sort((a, b) => (ORDER.indexOf(a.name) + 1 || 99) - (ORDER.indexOf(b.name) + 1 || 99));

function make(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

function rowEl(row) {
  const input = row.name === "condition"
    ? make("select", {}, ...Object.entries(CONDITIONS).map(([value, text]) => make("option", { value, textContent: text })))
    : make("textarea", { rows: 1, placeholder: "Blank" });
  input.value = row.value;
  input.setAttribute("aria-label", row.label);
  const fill = make("button", { type: "button", className: "fill", textContent: "Fill" });
  fill.setAttribute("aria-label", `Fill ${row.label}`);
  const note = make("p", { className: "note" });
  const clicked = make("button", { type: "button", textContent: "Put it in the field I clicked" });
  const copy = make("button", { type: "button", textContent: "Copy" });
  const help = make("div", { className: "help", hidden: true }, clicked, copy);
  const label = make("span", { className: "label", textContent: row.label });
  if (row.source === "guessed") label.append(" ", make("em", { textContent: "guessed" }));
  const el = make("div", { className: "row" }, make("div", { className: "head" }, label, fill), input, note, help);
  const key = `${item.draftId} ${row.name}`;
  let saved = row.value;

  const paint = () => {
    const done = filled.get(key) === input.value.trim() && input.value.trim() !== "";
    el.toggleAttribute("data-done", done);
    fill.textContent = done ? "✓ Filled" : "Fill";
    fill.disabled = !input.value.trim();
  };
  async function save() {
    if (input.value.trim() === saved.trim()) return;
    const value = input.value.trim();
    const change = TAG_ROWS.includes(row.name) ? null : row.name === "title" || row.name === "description" ? { general: { [row.name]: value } } : { fields: { [row.name]: value } };
    // The public row does not show a private tag, so saving it must not lose one.
    const kept = row.name === "tags" ? (item.tags ?? []).filter(isPrivate) : [];
    const answer = await app(`/item/${item.draftId}`, { method: "PATCH", body: JSON.stringify(change ? { item: change } : { tags: [...kept, ...value.split(",")] }) });
    // Tags come back tidied and in order.
    if (!change) {
      item.tags = (await answer.json()).tags;
      input.value = tagText(row.name, item.tags);
    }
    saved = change ? value : input.value;
  }
  async function send(useClicked) {
    try {
      await save();
      const value = input.value.trim();
      const answer = await withPage(({ tab, site }) => run(tab, { do: "fill", labels: site.labels[row.name] ?? [], value, choices: site.words[row.name]?.[value] ?? [value], useClicked, ...(TAG_ROWS.includes(row.name) ? { each: value.split(", ") } : {}) }));
      if (answer.ok) filled.set(key, value);
      note.textContent = answer.message ?? "";
      help.hidden = answer.ok;
    } catch (error) { note.textContent = error.message; }
    paint();
  }
  input.addEventListener("input", paint);
  input.addEventListener("change", () => inTurn(() => save().catch((error) => { note.textContent = `Not saved: ${error.message}`; })));
  fill.addEventListener("click", () => { note.textContent = ""; inTurn(() => send(false)); });
  clicked.addEventListener("click", () => { note.textContent = ""; inTurn(() => send(true)); });
  copy.addEventListener("click", () => navigator.clipboard.writeText(input.value.trim()).then(() => { note.textContent = "Copied."; }, (error) => { note.textContent = error.message; }));
  paint();
  return el;
}

async function photoBlob(draftId, index) {
  return (await app(`/item/${draftId}/photo/${index}`)).blob();
}
async function paintPhotos() {
  const shown = item;
  $("photos").querySelectorAll("img").forEach((img) => URL.revokeObjectURL(img.src));
  $("photos").replaceChildren();
  $("put-photos").hidden = !item.photos.length;
  $("photos-note").textContent = "";
  $("put-photos").textContent = filled.get(`${item.draftId} photos`) === item.photos.join() ? "✓ Photos added. Add again" : `Add ${item.photos.length === 1 ? "the photo" : `all ${item.photos.length} photos`}`;
  for (const [i] of item.photos.entries()) {
    const blob = await photoBlob(shown.draftId, i).catch(() => null);
    if (item !== shown) return;
    if (blob) $("photos").append(make("img", { src: URL.createObjectURL(blob), alt: `Photo ${i + 1}` }));
  }
}
async function base64(blob) {
  const url = await new Promise((done, fail) => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.onerror = () => fail(reader.error); reader.readAsDataURL(blob); });
  return url.slice(url.indexOf(",") + 1);
}
$("put-photos").addEventListener("click", () => inTurn(async () => {
  $("put-photos").disabled = true;
  $("photos-note").textContent = "";
  const { draftId, photos } = item;
  const answer = await withPage(async ({ tab }) => {
    await run(tab, { do: "dropPhotos" });
    for (const [i] of photos.entries()) {
      const sent = await run(tab, { do: "addPhoto", photo: { name: `photo-${i + 1}.jpg`, base64: await base64(await photoBlob(draftId, i)) } });
      if (!sent.ok) return sent;
    }
    return run(tab, { do: "putPhotos" });
  });
  if (answer.ok) { filled.set(`${draftId} photos`, photos.join()); $("put-photos").textContent = "✓ Photos added. Add again"; }
  $("photos-note").textContent = answer.message ?? "";
  $("put-photos").disabled = false;
}));

$("names").addEventListener("click", async () => {
  const answer = await withPage(({ tab }) => run(tab, { do: "names" }));
  if (!answer.ok) { say(answer.message); return; }
  await navigator.clipboard.writeText(answer.names.join("\n"));
  say(`Copied the names of ${answer.names.length} fields.`);
});

async function look() {
  // Never repaint under a click or a half-typed edit.
  if (busy || document.activeElement?.closest?.(".row textarea, .row select, #items")) return;
  try {
    const { items } = await (await app("/items")).json();
    if ($("status").textContent.startsWith("Look") || $("status").textContent.startsWith("Open the") || $("status").textContent.startsWith("No items")) say("");
    const key = JSON.stringify(items);
    if (key !== listKey) {
      const now = $("items").value;
      $("items").replaceChildren(...items.map((i) => make("option", { value: i.draftId, textContent: i.title })));
      if (items.some((i) => i.draftId === now)) $("items").value = now;
      listKey = key;
    }
    $("item").hidden = !items.length;
    if (!items.length) { say("No items yet. Build one in the app."); return; }
    const data = await (await app(`/item/${$("items").value}`)).json();
    const newKey = JSON.stringify(data);
    if (busy || newKey === itemKey || data.draftId !== $("items").value) return;
    const photosChanged = !item || item.draftId !== data.draftId || item.photos.join() !== data.photos.join();
    item = data;
    itemKey = newKey;
    $("rows").replaceChildren(...rowsOf(data).map(rowEl));
    if (photosChanged) void paintPhotos();
  } catch (error) { say(error.message); }
}
$("items").addEventListener("change", () => { $("items").blur(); void look(); });
setInterval(look, LOOK_MS);
void look();
