// The trail under the main menu: where this page sits, and a way back up. Going up never drops an edit or a photo being prepared.

export const CRUMBS_HTML = `<nav id="crumbs" class="crumbs" aria-label="Breadcrumb" hidden><ol></ol></nav>`;

export const CRUMBS_CSS = `
    .crumbs { padding: 0 0 0.6rem; }
    .crumbs ol { display: flex; align-items: center; min-width: 0; margin: 0; padding: 0; list-style: none; font-size: 0.86rem; color: var(--muted); }
    .crumbs li { display: flex; align-items: center; flex: 0 0 auto; }
    .crumbs li.crumb-item { flex: 0 1 auto; min-width: 0; }
    .crumbs li + li::before { content: '/'; margin: 0 0.6rem; color: var(--gold-ink); }
    .crumbs button, .crumbs li > span { display: block; max-width: 26rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .crumbs button { border: 0; background: transparent; padding: 0.25rem 0; font: inherit; letter-spacing: normal; text-transform: none; color: var(--plum); }
    .crumbs button:hover { background: transparent; color: var(--ink); text-decoration: underline; text-underline-offset: 0.2em; }
    .crumbs li > span { color: var(--ink); }`;

export function crumbsClientScript(): string {
  return String.raw`
var itemsScroll = 0;
async function backToItems() {
  try { await flushPendingSave(); }
  catch (error) { setStatus('That edit did not save: ' + String(error && error.message ? error.message : error), 'error'); return; }
  setView('items');
  setStatus('Choose an item to open it.', 'info');
  await loadItems();
  if (viewShown('items')) window.scrollTo(0, itemsScroll);
}
/** The pages above the one showing, then that one. */
function crumbTrail() {
  var items = { label: 'Items', go: backToItems };
  var title = els.itemTitle.textContent || 'Item';
  // Named as its row in Items is.
  var item = { label: itemName({ title: title, brand: state.itemSaved.brand, tags: state.tags }), title: title, go: showItem, item: true };
  var preparing = !prepEls['prepare-step'].hidden;
  // Back to choosing, with the photos so far kept.
  var pick = function () { if (!flow.busy) prepEls['prep-more'].click(); };
  if (viewShown('item')) return [items, item];
  if (viewShown('drafts')) return state.draftId ? [items, item, { label: 'Post' }] : [];
  if (!viewShown('listing')) return [];
  if (flow.addTo) return [items, item, { label: 'Add photos', go: pick }].concat(preparing ? [{ label: 'Prepare' }] : []);
  return preparing ? [{ label: 'New listing', go: pick }, { label: 'Prepare photos' }] : [];
}
function paintCrumbs() {
  var nav = document.getElementById('crumbs');
  var trail = crumbTrail();
  nav.hidden = !trail.length;
  nav.firstElementChild.replaceChildren.apply(nav.firstElementChild, trail.map(function (crumb, index) {
    var last = index === trail.length - 1;
    var li = document.createElement('li');
    var el = document.createElement(last ? 'span' : 'button');
    if (crumb.item) { li.className = 'crumb-item'; el.title = crumb.title; }
    el.textContent = crumb.label;
    if (last) el.setAttribute('aria-current', 'page');
    else { el.type = 'button'; el.addEventListener('click', crumb.go); }
    li.appendChild(el);
    return li;
  }));
}
`;
}
