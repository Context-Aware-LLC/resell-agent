// The page's side of the Items list: the details table, and the switch between it and the cards.
import { MARKET_ICONS } from "./market-icons.js";
import { TOP_TAGS } from "./tags.js";

export const ITEMS_CSS = `
    .view-switch { display: flex; gap: 0.35rem; }
    .view-switch button { padding: 0.45rem 0.8rem; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font-size: 0.72rem; }
    .view-switch button[aria-pressed="true"] { border-color: var(--ink); background: var(--ink); color: var(--surface); }
    .sort-by[hidden] { display: none; }
    .items-grid.is-details { display: block; overflow-x: auto; }
    .items-table { min-width: 34rem; background: var(--surface); }
    .items-table th, .items-table td { padding: 0.5rem 0.75rem; vertical-align: middle; }
    .items-table tbody tr:hover { background: var(--surface-2); }
    .items-table .num { text-align: right; font-variant-numeric: tabular-nums; }
    .items-table td:not(:first-child) { white-space: nowrap; }
    .items-table th button { padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; }
    .items-table th button:hover { color: var(--ink); }
    .items-table .item-link { padding: 0; border: 0; background: none; color: var(--ink); font-size: 0.95rem; font-weight: 600; letter-spacing: 0; text-align: left; text-transform: none; }
    .items-table .item-link:hover { color: var(--plum); text-decoration: underline; }
    .items-table .item-activity { margin: 0; }
    .market-icons { display: flex; gap: 0.5rem; align-items: center; }
    .market-icons a, .market-icons span { display: inline-flex; padding: 0.2rem; }
    .market-icons img { width: 16px; height: 16px; object-fit: contain; }
    .market-icons .is-uncertain { opacity: 0.4; }`;

export const VIEW_SWITCH = `<div id="items-view" class="view-switch" role="group" aria-label="View"><button type="button" data-items-view="details" aria-pressed="true">Details</button><button type="button" data-items-view="cards" aria-pressed="false">Cards</button></div>`;

// No backslashes or template marks below: it is pasted into the page as it stands.
export const ITEMS_SCRIPT = `
var MARKET_ICONS = ${JSON.stringify(MARKET_ICONS)};
var TOP_TAG_KEYS = ${JSON.stringify(TOP_TAGS.map((tag) => tag.toLowerCase()))};
var itemsView = 'details';
var itemsOrder = { key: 'posted', down: true };
// Brand and narrowest tag. Without a tag that says what the thing is, its title.
function itemName(row) {
  var tag = rowTags(row).slice().sort(compareTags).pop();
  if (!tag || TOP_TAG_KEYS.indexOf(tagKey(tag)) !== -1) return row.title;
  return (row.brand ? row.brand + ' ' : '') + tag;
}
// When it first went up anywhere; 0 when that is not known.
function postedTime(row) {
  var times = (row.markets || []).filter(function (m) { return m.state === 'published'; }).map(function (m) { return Date.parse(m.postedAt) || 0; }).filter(Boolean);
  return times.length ? Math.min.apply(null, times) : 0;
}
// eBay's own count of what is left wins over the saved one.
function itemQty(row) {
  if (row.sale && row.quantity <= 1) return 0;
  return typeof row.liveQuantity === 'number' ? row.liveQuantity : row.quantity;
}
// The markets it is up on, or may be.
function itemMarkets(row) {
  return (row.markets || []).filter(function (m) { return m.state === 'published' || m.state === 'unknown'; }).sort(function (a, b) { return a.platform.localeCompare(b.platform); });
}
function orderItems(rows, order) {
  var value = function (row) {
    if (order.key === 'item') return itemName(row).toLowerCase();
    if (order.key === 'price') return row.price > 0 ? row.price : null;
    if (order.key === 'qty') return itemQty(row);
    if (order.key === 'markets') return itemMarkets(row).map(function (m) { return m.platform; }).join(' ') || null;
    return postedTime(row) || null;
  };
  return rows.slice().sort(function (a, b) {
    var x = value(a), y = value(b);
    // Blanks go last either way.
    if (x === null || y === null) return (x === null) - (y === null);
    var by = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return (order.down ? -by : by) || String(a.title).localeCompare(String(b.title));
  });
}
function shortDate(time) { return new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
function marketIcon(market) {
  var name = PLATFORM_LABELS[market.platform] || market.platform;
  var time = Date.parse(market.postedAt);
  var says = market.state === 'unknown' ? name + ': needs confirmation' : name + (time ? ', posted ' + shortDate(time) : '');
  var href = market.state === 'published' && market.url ? safeHttpUrl(market.url) : '#';
  var img = '<img src="' + MARKET_ICONS[market.platform] + '" alt="' + escapeHtml(says) + '">';
  if (href === '#') return '<span' + (market.state === 'unknown' ? ' class="is-uncertain"' : '') + ' title="' + escapeHtml(says + (market.state === 'published' ? ' (no link saved)' : '')) + '">' + img + '</span>';
  return '<a href="' + escapeHtml(href) + '" target="_blank" rel="noreferrer" title="' + escapeHtml(says) + '">' + img + '</a>';
}
function itemsTable(rows) {
  var head = function (key, label, cls) {
    var on = itemsOrder.key === key;
    return '<th scope="col"' + (cls ? ' class="' + cls + '"' : '') + (on ? ' aria-sort="' + (itemsOrder.down ? 'descending' : 'ascending') + '"' : '') + '><button type="button" data-items-sort="' + key + '">' + label + (on ? (itemsOrder.down ? ' &#9662;' : ' &#9652;') : '') + '</button></th>';
  };
  return '<table class="table items-table"><thead><tr>' + head('item', 'Item') + head('price', 'Price', 'num') + head('markets', 'Markets') + head('posted', 'Posted') + head('qty', 'Qty', 'num') + '</tr></thead><tbody>' + rows.map(function (row) {
    var markets = itemMarkets(row);
    var time = postedTime(row);
    var live = markets.some(function (m) { return m.state === 'published'; });
    return '<tr><td><button type="button" class="item-link" data-item-open="' + escapeHtml(row.draftId) + '" title="' + escapeHtml(row.title) + '">' + escapeHtml(itemName(row)) + '</button><div class="item-activity"></div></td>' +
      '<td class="num">' + (row.price > 0 ? '$' + row.price.toFixed(2) : '<span class="muted">Not set</span>') + '</td>' +
      '<td><div class="market-icons">' + (markets.length ? markets.map(marketIcon).join('') : '<span class="muted">None</span>') + '</div></td>' +
      '<td>' + (time ? shortDate(time) : '<span class="muted">' + (live ? 'Unknown' : 'Not posted') + '</span>') + '</td>' +
      '<td class="num">' + itemQty(row) + '</td></tr>';
  }).join('') + '</tbody></table>';
}
// Takes in what eBay just said about each listing. True when a row changed.
function takeLiveValues(rows, entries) {
  var changed = false;
  rows.forEach(function (row) {
    var data = entries[row.draftId] && entries[row.draftId].data;
    if (!data) return;
    var ebay = (row.markets || []).filter(function (m) { return m.platform === 'ebay' && m.state === 'published'; })[0];
    if (ebay && !ebay.postedAt && data.postedAt) { ebay.postedAt = data.postedAt; changed = true; }
    if (typeof data.quantity === 'number' && data.quantity !== row.liveQuantity) { row.liveQuantity = data.quantity; changed = true; }
  });
  return changed;
}
function paintItemsView() {
  document.querySelectorAll('[data-items-view]').forEach(function (button) { button.setAttribute('aria-pressed', String(button.dataset.itemsView === itemsView)); });
  document.getElementById('items-grid').classList.toggle('is-details', itemsView === 'details');
  // The details table sorts from its own headings.
  document.getElementById('items-sort').closest('label').hidden = itemsView === 'details';
}
document.getElementById('items-view').addEventListener('click', function (event) {
  var button = event.target.closest('[data-items-view]');
  if (!button) return;
  itemsView = button.dataset.itemsView;
  repaintItems();
});
document.getElementById('items-grid').addEventListener('click', function (event) {
  var button = event.target.closest('[data-items-sort]');
  if (!button) return;
  var key = button.dataset.itemsSort;
  itemsOrder = { key: key, down: itemsOrder.key === key ? !itemsOrder.down : key !== 'item' && key !== 'markets' };
  repaintItems();
  document.querySelector('[data-items-sort="' + key + '"]').focus();
});
`;
