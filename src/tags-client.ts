// The page's side of tags: the editor on each item, and the tag filter and sorting on Items and Drafts.
import { MAX_TAG_LENGTH, PRESET_TAGS } from "./tags.js";

export const TAGS_CSS = `
    .tag-editor, .tag-filters { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: center; }
    .item-details .tag-editor { margin-top: 0.8rem; }
    .tag { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.15rem 0.25rem 0.15rem 0.55rem; border: 1px solid var(--gold-ink); border-radius: 999px; color: var(--ink); font-size: 0.8rem; overflow-wrap: anywhere; }
    .tag button, .item-details .tag button { margin: 0; padding: 0 0.35rem; min-height: 0; border: 0; background: none; color: var(--muted); font-size: 1rem; line-height: 1.2; letter-spacing: 0; }
    .tag button:hover { color: var(--red); background: none; }
    .tag-editor input { width: 7.5rem; padding: 0.25rem 0.55rem; font-size: 0.8rem; border-radius: 999px; }
    .tag-filters button { margin: 0; padding: 0.25rem 0.7rem; min-height: 0; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--ink); font-size: 0.8rem; font-weight: 500; letter-spacing: 0; text-transform: none; }
    .tag-filters button[aria-pressed="true"] { border-color: var(--ink); background: var(--ink); color: var(--surface); }
    .items-tools { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 1rem; margin: 0.75rem 0 1.25rem; }
    .items-tools .tag-filters { flex: 1 1 18rem; }
    .sort-by { display: flex; align-items: center; gap: 0.5rem; white-space: nowrap; }
    .sort-by select { width: auto; }`;

export const sortSelect = (id: string): string =>
  `<label class="sort-by">Sort<select id="${id}"><option value="new">Newest first</option><option value="old">Oldest first</option><option value="title">Title A to Z</option>` +
  `<option value="low">Price, low to high</option><option value="high">Price, high to low</option><option value="tag">Tags</option></select></label>`;

// No backslashes or template marks below: it is pasted into the page as it stands.
export const TAGS_SCRIPT = `
var TAG_MAX = ${MAX_TAG_LENGTH};
var PRESET_TAGS = ${JSON.stringify(PRESET_TAGS)};
function tagKey(tag) { return tag.toLowerCase(); }
var PRESET_KEYS = PRESET_TAGS.map(tagKey);
function compareTags(a, b) {
  var x = PRESET_KEYS.indexOf(tagKey(a)), y = PRESET_KEYS.indexOf(tagKey(b));
  return (x < 0 ? PRESET_KEYS.length : x) - (y < 0 ? PRESET_KEYS.length : y) || a.localeCompare(b);
}
function rowTags(row) { return Array.isArray(row.tags) ? row.tags : []; }
function knownTags(rows) {
  var found = new Map();
  rows.forEach(function (row) { rowTags(row).forEach(function (tag) { if (!found.has(tagKey(tag))) found.set(tagKey(tag), tag); }); });
  return Array.from(found.values()).sort(compareTags);
}
function offerTags(tags) {
  document.getElementById('all-tags').innerHTML = PRESET_TAGS.concat(tags.filter(function (tag) { return PRESET_KEYS.indexOf(tagKey(tag)) === -1; })).map(function (tag) { return '<option value="' + escapeHtml(tag) + '"></option>'; }).join('');
}
function tagEditor(draftId, tags) {
  return '<div class="tag-editor" data-tag-item="' + escapeHtml(draftId) + '">' + tags.map(function (tag) {
    return '<span class="tag" data-tag="' + escapeHtml(tag) + '">' + escapeHtml(tag) + '<button type="button" data-tag-remove aria-label="Remove tag ' + escapeHtml(tag) + '">&times;</button></span>';
  }).join('') + '<input type="text" data-tag-add list="all-tags" maxlength="' + TAG_MAX + '" placeholder="Add tag" aria-label="Add tag"></div>';
}
function paintItemTags(data) { state.tags = data.tags || []; paintCrumbs(); document.getElementById('item-tags').innerHTML = tagEditor(data.draftId, data.tags || []); }
async function saveTags(editor, tags, typing) {
  var draftId = editor.dataset.tagItem;
  var controls = editor.querySelectorAll('input, button');
  controls.forEach(function (el) { el.disabled = true; });
  try {
    var response = await apiFetch('/api/draft/' + encodeURIComponent(draftId) + '/tags', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: tags }) });
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not save the tags');
    itemRows.concat(state.draftRows || []).forEach(function (row) { if (row.draftId === draftId) row.tags = payload.tags; });
    if (state.draftId === draftId) { state.tags = payload.tags; paintCrumbs(); }
    offerTags(payload.all);
    var box = document.createElement('div');
    box.innerHTML = tagEditor(draftId, payload.tags);
    var fresh = box.firstChild;
    editor.replaceWith(fresh);
    if (typing) fresh.querySelector('input').focus();
    // The card stays until the next filter or sort, so it does not vanish while its tags are being changed.
    paintTagFilters('items', itemRows, itemRows);
  } catch (error) {
    controls.forEach(function (el) { el.disabled = false; });
    setStatus(String(error && error.message ? error.message : error), 'error');
  }
}
function editorTags(editor) { return Array.from(editor.querySelectorAll('[data-tag]'), function (el) { return el.dataset.tag; }); }
document.addEventListener('change', function (event) {
  var input = event.target;
  if (!input.matches || !input.matches('[data-tag-add]') || !input.value.trim()) return;
  var editor = input.closest('[data-tag-item]');
  saveTags(editor, editorTags(editor).concat(input.value), document.activeElement === input);
});
document.addEventListener('click', function (event) {
  var button = event.target.closest ? event.target.closest('[data-tag-remove]') : null;
  if (!button) return;
  var editor = button.closest('[data-tag-item]');
  var gone = button.closest('[data-tag]').dataset.tag;
  saveTags(editor, editorTags(editor).filter(function (tag) { return tag !== gone; }), false);
});
// Picked tags per page. An item must have every picked tag; '' is "No tags" and stands alone.
var pickedTags = { items: [], drafts: [] };
function hasTags(row, picked) {
  var tags = rowTags(row).map(tagKey);
  return picked.every(function (tag) { return tag === '' ? !tags.length : tags.indexOf(tag) !== -1; });
}
// "all" is every row, for the names; "rows" is what the page's other filters let through, for the counts.
function paintTagFilters(page, all, rows) {
  var names = knownTags(all);
  var keys = names.map(tagKey);
  pickedTags[page] = pickedTags[page].filter(function (tag) { return tag === '' ? names.length : keys.indexOf(tag) !== -1; });
  var picked = pickedTags[page];
  var others = picked.filter(function (tag) { return tag !== ''; });
  var pill = function (tag, label) {
    var n = rows.filter(function (row) { return hasTags(row, tag === '' ? [''] : others.concat(tag)); }).length;
    return '<button type="button" data-tag-pick="' + escapeHtml(tag) + '" aria-pressed="' + (picked.indexOf(tag) !== -1) + '">' + escapeHtml(label) + ' (' + n + ')</button>';
  };
  document.getElementById(page + '-tags').innerHTML = names.length
    ? names.map(function (name) { return pill(tagKey(name), name); }).join('') + pill('', 'No tags')
    : '<span class="muted">No tags yet. Add one on any item to filter by it.</span>';
}
function onTagPick(page, repaint) {
  document.getElementById(page + '-tags').addEventListener('click', function (event) {
    var button = event.target.closest('[data-tag-pick]');
    if (!button) return;
    var tag = button.dataset.tagPick;
    var picked = pickedTags[page];
    if (picked.indexOf(tag) !== -1) pickedTags[page] = picked.filter(function (t) { return t !== tag; });
    else pickedTags[page] = tag === '' ? [''] : picked.filter(function (t) { return t !== ''; }).concat(tag);
    repaint();
    var again = Array.from(document.querySelectorAll('#' + page + '-tags [data-tag-pick]')).filter(function (el) { return el.dataset.tagPick === tag; })[0];
    if (again) again.focus();
  });
}
function sortRows(rows, how) {
  var time = function (row) { return Date.parse(row.createdAt) || 0; };
  var title = function (a, b) { return String(a.title).localeCompare(String(b.title)); };
  var priced = function (row) { return typeof row.price === 'number' && row.price > 0; };
  var ways = {
    new: function (a, b) { return time(b) - time(a); },
    old: function (a, b) { return time(a) - time(b); },
    title: title,
    // Blank prices and untagged items go last either way.
    low: function (a, b) { return priced(b) - priced(a) || a.price - b.price; },
    high: function (a, b) { return priced(b) - priced(a) || b.price - a.price; },
    tag: function (a, b) {
      var x = rowTags(a), y = rowTags(b);
      if (!x.length || !y.length) return y.length - x.length || title(a, b);
      for (var i = 0; i < x.length && i < y.length; i++) { var order = compareTags(x[i], y[i]); if (order) return order; }
      return x.length - y.length || title(a, b);
    }
  };
  return rows.slice().sort(ways[how] || ways.new);
}
`;
