// The Settings page: the photo folders, and the gear that leads to it.
import { folderName } from "./folders.js";

export const GEAR_HTML = `<button id="nav-settings" class="gear" type="button" aria-label="Settings" title="Settings">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M10.3 2.5h3.4l.5 2.6 1.7.7 2.2-1.5 2.4 2.4-1.5 2.2.7 1.7 2.6.5v3.4l-2.6.5-.7 1.7 1.5 2.2-2.4 2.4-2.2-1.5-1.7.7-.5 2.6h-3.4l-.5-2.6-1.7-.7-2.2 1.5-2.4-2.4 1.5-2.2-.7-1.7-2.6-.5v-3.4l2.6-.5.7-1.7-1.5-2.2 2.4-2.4 2.2 1.5 1.7-.7z"/></svg>
      </button>`;

export const SETTINGS_CSS = `
    .gear { border: 1px solid transparent; background: transparent; color: var(--muted); padding: 0.45rem; line-height: 0; }
    .gear:hover { color: var(--ink); border-color: var(--line); background: transparent; }
    .gear[hidden] { display: none; }
    .topbar .app-nav { margin-left: auto; }
    .folder-row { display: flex; gap: 0.5rem; }
    .folder-row input { flex: 1; min-width: 0; }`;

const folderField = (id: string, label: string, help: string, placeholder = "") => `
          <label>${label} <span class="field-help">${help}</span>
            <span class="folder-row"><input id="${id}" type="text" spellcheck="false" placeholder="${placeholder}" /><button type="button" class="secondary small" data-browse="${id}" hidden>Browse</button></span>
          </label>`;

export const SETTINGS_HTML = `
        <h2>Photo folders</h2>
        <form id="folders-form" class="settings-body">${folderField("folder-incoming", "Incoming photos", "where New listing and the phone app put them")}${folderField("folder-outgoing", "Outgoing photos", "finished photos are copied here, one folder per item", "Blank: no copies")}
          <label>Folder name <span class="field-help">{date} {brand} {category} {title} {sku}</span><input id="folder-name" type="text" spellcheck="false" /><span id="folder-example" class="field-help"></span></label>
          <label>Original photos
            <select id="folder-originals">
              <option value="leave">Leave them in the incoming folder</option>
              <option value="move">Move them to another folder</option>
              <option value="overwrite">Overwrite them with the cutouts</option>
            </select>
          </label>
          <div id="folder-move-field">${folderField("folder-move", "Move originals to", "one folder per item")}</div>
          <p id="folder-overwrite-note" class="field-help" hidden>Each cut-out photo replaces its original. The original is gone for good, so a bad cutout cannot be redone.</p>
          <div class="actions"><button type="submit">Save</button></div>
        </form>`;

export function settingsClientScript(): string {
  return `${String(folderName)}\n` + String.raw`
var folderInputs = { incoming: document.getElementById('folder-incoming'), outgoing: document.getElementById('folder-outgoing'), originals: document.getElementById('folder-originals'), moveTo: document.getElementById('folder-move'), folderName: document.getElementById('folder-name') };
function paintFolderForm() {
  document.getElementById('folder-move-field').hidden = folderInputs.originals.value !== 'move';
  document.getElementById('folder-overwrite-note').hidden = folderInputs.originals.value !== 'overwrite';
  var now = new Date();
  var two = function (n) { return String(n).padStart(2, '0'); };
  var values = { date: now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()), brand: 'Coach', category: 'Messenger bag', title: 'Coach leather messenger bag', sku: 'resale-gui-1a2b' };
  document.getElementById('folder-example').textContent = 'Example: ' + folderName(folderInputs.folderName.value || '{date} {brand} {category}', values);
}
function fillFolders(payload) {
  Object.keys(folderInputs).forEach(function (key) { folderInputs[key].value = payload.settings[key]; });
  folderInputs.incoming.placeholder = payload.standardIncoming;
  paintFolderForm();
}
async function showSettings() {
  try { await flushPendingSave(); }
  catch (error) { setStatus('That edit did not save: ' + String(error && error.message ? error.message : error), 'error'); return; }
  setView('settings');
  setStatus('Choose where photos come from and where they go.', 'info');
  window.scrollTo(0, 0);
  try {
    var response = await apiFetch('/api/folders');
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not read the settings');
    fillFolders(payload);
  } catch (error) { setStatus(String(error && error.message ? error.message : error), 'error'); }
}
async function saveFolders(event) {
  event.preventDefault();
  var body = {};
  Object.keys(folderInputs).forEach(function (key) { body[key] = folderInputs[key].value.trim(); });
  try {
    var response = await apiFetch('/api/folders', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not save the settings');
    fillFolders(payload);
    setStatus(payload.warning || 'Settings saved.', payload.warning ? 'error' : 'success');
  } catch (error) { setStatus(String(error && error.message ? error.message : error), 'error'); }
}
document.getElementById('nav-settings').addEventListener('click', showSettings);
document.getElementById('folders-form').addEventListener('submit', saveFolders);
document.getElementById('folders-form').addEventListener('input', paintFolderForm);
if (window.resellDesktop && window.resellDesktop.pickFolder) document.querySelectorAll('[data-browse]').forEach(function (button) {
  button.hidden = false;
  button.addEventListener('click', async function () {
    var input = document.getElementById(button.dataset.browse);
    var chosen = await window.resellDesktop.pickFolder(input.value || input.placeholder);
    if (chosen) { input.value = chosen; paintFolderForm(); }
  });
});
`;
}
