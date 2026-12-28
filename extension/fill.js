// Runs in the crosslister's page, for one click in the panel at a time. It fills a field; it never presses the page's buttons,
// except to open a dropdown and choose from it. Chrome copies the function in, so it may use nothing outside itself.

/**
 * job.do: "fill" (labels, value, choices, useClicked, and `each` for a field that takes several values), "addPhoto" (photo), "dropPhotos" (forget the ones sent), "putPhotos", or "names".
 * Answers { ok, message }, and for "names" the field names on the page, without what is typed in them.
 */
export async function onPage(job) {
  const FIELDS = 'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="search"]), textarea, select, [contenteditable="true"], [role="combobox"], button[aria-haspopup="listbox"]';
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const plain = (text) => String(text ?? "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/\b(optional|required)\b/g, " ").replace(/\d+\s*\/\s*\d+/g, " ").replace(/[*:]/g, " ").replace(/\s+/g, " ").trim();
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const usable = (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const fieldsIn = (root) => [...root.querySelectorAll(FIELDS)].filter((el) => shown(el) && !(el.matches('[role="combobox"]') && el.querySelector("input, select")));

  function namesOf(el) {
    const names = [el.getAttribute("aria-label")];
    for (const id of (el.getAttribute("aria-labelledby") ?? "").split(/\s+/)) if (id) names.push(document.getElementById(id)?.textContent);
    for (const label of el.labels ?? []) names.push(label.innerText);
    names.push(el.getAttribute("placeholder"), el.getAttribute("data-placeholder"));
    for (const word of [el.getAttribute("name"), el.id]) names.push(word?.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.-]+/g, " "));
    // A label that is only text near the field: the first line of each box around it that holds no other field.
    for (let box = el.parentElement, up = 0; box && up < 6 && fieldsIn(box).length <= 1; box = box.parentElement, up++) names.push(box.innerText?.trim().split("\n")[0]);
    return [...new Set(names.map(plain).filter((name) => name && name.length <= 60))];
  }

  function find(labels) {
    const all = fieldsIn(document).filter(usable).map((el) => ({ el, names: namesOf(el) }));
    for (const label of labels) {
      const hit = all.find(({ names }) => names.includes(label));
      if (hit) return hit.el;
    }
    return null;
  }

  function mark(el) {
    el.scrollIntoView({ block: "center" });
    const before = el.style.outline;
    el.style.outline = "3px solid #8a5fc7";
    setTimeout(() => { el.style.outline = before; }, 1500);
  }

  function type(el, value) {
    el.focus();
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.execCommand("insertText", false, value);
      return;
    }
    // The prototype's own setter, so a page that watches its field sees the change.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function press(el) {
    const how = { bubbles: true, cancelable: true, composed: true, button: 0 };
    el.dispatchEvent(new PointerEvent("pointerdown", how));
    el.dispatchEvent(new MouseEvent("mousedown", how));
    el.dispatchEvent(new PointerEvent("pointerup", how));
    el.dispatchEvent(new MouseEvent("mouseup", how));
    el.click();
  }

  const isPicker = (el) => el.tagName === "BUTTON" || el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox"
    || ["list", "both"].includes(el.getAttribute("aria-autocomplete")) || el.readOnly === true;

  async function pick(el, wanted) {
    const match = (options, text) => wanted.map(plain).map((want) => options.find((option) => plain(text(option)) === want)).find(Boolean);
    if (el instanceof HTMLSelectElement) {
      const option = match([...el.options].filter((o) => !o.disabled), (o) => o.text);
      if (!option) return { ok: false, message: "No option matches exactly. Pick it on the page." };
      el.value = option.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true };
    }
    const input = el instanceof HTMLInputElement ? el : el.querySelector("input");
    (input ?? el).focus();
    if (el.getAttribute("aria-expanded") !== "true") press(el);
    if (input && !input.readOnly) type(input, wanted[0]);
    for (let tries = 0; tries < 30; tries++) {
      await wait(100);
      const list = document.getElementById(el.getAttribute("aria-controls") ?? "") ?? document;
      const option = match([...list.querySelectorAll('[role="option"]')].filter((o) => shown(o) && usable(o)), (o) => o.innerText);
      if (!option) continue;
      press(option);
      await wait(150);
      return { ok: true };
    }
    return { ok: false, message: "No option matches exactly. Pick it on the page." };
  }

  /** A field that holds several values, like labels: each is picked from its list, or made when the list offers to. */
  async function pickEach(el, values) {
    const listed = () => [...(document.getElementById(el.getAttribute("aria-controls") ?? "") ?? document).querySelectorAll('[role="option"]')].filter((o) => shown(o) && usable(o));
    const makes = (text, want) => new RegExp(`^(create|add|new)( new)?( label| tag)?:? ?["'“]?${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'”]?$`).test(text);
    // The box around the field that holds no other field: a label already there shows in it as text.
    let box = el;
    while (box.parentElement && box.parentElement !== document.body && fieldsIn(box.parentElement).length <= 1) box = box.parentElement;
    const has = (want) => [...box.querySelectorAll("*")].some((node) => !node.closest('[role="option"], [role="listbox"], select') && node.children.length <= 1 && plain(node.innerText).replace(/\s*[×✕x]$/, "") === want);
    const input = el instanceof HTMLInputElement ? el : el.querySelector("input");
    const left = [];
    for (const value of values) {
      const want = plain(value);
      if (has(want)) continue;
      (input ?? el).focus();
      if (el.getAttribute("aria-expanded") !== "true") press(el);
      if (input && !input.readOnly) type(input, value);
      let option;
      for (let tries = 0; tries < 20 && !option; tries++) {
        await wait(100);
        const options = listed();
        option = options.find((o) => plain(o.innerText) === want)
          // Making one waits a moment longer, in case the label itself is still loading.
          ?? (tries > 7 ? options.find((o) => makes(plain(o.innerText), want)) : undefined);
      }
      // A ticked one in a list of ticks would be taken off by a press.
      if (option && option.getAttribute("aria-selected") !== "true" && option.getAttribute("aria-checked") !== "true") press(option);
      if (!option) left.push(value);
      await wait(150);
      if (input && !input.readOnly && input.value) type(input, "");
    }
    return left.length ? { ok: false, message: `Not offered by the page: ${left.join(", ")}. Add ${left.length === 1 ? "it" : "them"} there.` } : { ok: true };
  }

  if (job.do === "names") return { ok: true, names: fieldsIn(document).map((el) => `${el.tagName.toLowerCase()}${isPicker(el) ? " (picker)" : ""}: ${namesOf(el).join(" | ") || "no name"}`).concat([...document.querySelectorAll('input[type="file"]')].map((el) => `file: accept=${el.accept || "any"}${el.multiple ? ", several" : ""}`)) };

  if (job.do === "dropPhotos") { globalThis.resellPhotos = []; return { ok: true }; }
  if (job.do === "addPhoto") {
    const bytes = Uint8Array.from(atob(job.photo.base64), (c) => c.charCodeAt(0));
    (globalThis.resellPhotos ??= []).push(new File([bytes], job.photo.name, { type: "image/jpeg" }));
    return { ok: true };
  }
  if (job.do === "putPhotos") {
    const files = globalThis.resellPhotos ?? [];
    globalThis.resellPhotos = [];
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter((el) => usable(el) && (!el.accept || /image|\.jpe?g/i.test(el.accept)));
    const input = inputs.find((el) => el.multiple) ?? inputs[0];
    if (!input) return { ok: false, message: "No photo upload found on this page. Drag them from the app's side panel." };
    if (files.length > 1 && !input.multiple) return { ok: false, message: "This page takes one photo at a time. Drag them from the app's side panel." };
    const data = new DataTransfer();
    for (const file of files) data.items.add(file);
    input.files = data.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }

  let el = null;
  if (job.useClicked) {
    el = document.activeElement?.closest(FIELDS);
    if (!el || !usable(el)) return { ok: false, message: "Click into a field on the page first." };
  } else {
    el = find(job.labels);
    if (!el) return { ok: false, missing: true, message: "Did not find this field on the page." };
  }
  mark(el);
  if (job.each && !(el instanceof HTMLSelectElement) && isPicker(el)) return pickEach(el, job.each);
  if (el instanceof HTMLSelectElement || isPicker(el)) return pick(el, job.choices ?? [job.value]);
  if (el.maxLength > 0 && job.value.length > el.maxLength) return { ok: false, message: `Too long: ${job.value.length} characters, and the page takes ${el.maxLength}. Shorten it here first.` };
  type(el, job.value);
  await wait(150);
  if (!(el.isContentEditable ? el.innerText : el.value).trim()) return { ok: false, message: "The page did not keep it. Paste it instead." };
  return job.each ? { ok: false, message: "Typed in, but the page may want them one at a time. Check them there." } : { ok: true };
}
