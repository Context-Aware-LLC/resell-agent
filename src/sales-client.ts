// The browser script for the Sales page and an item's Sale section. Joined into the page by gui-client.ts, whose helpers it uses.
import { SALE_MARKETS } from "./sales.js";

export function salesClientScript(): string {
  return `var SALE_MARKETS = ${JSON.stringify(SALE_MARKETS)};` + String.raw`
var itemSale = document.getElementById('item-sale');
var salesRange = document.getElementById('sales-range');
var salesRequest = 0;
function dollars(value) { return (value < 0 ? '-$' : '$') + Math.abs(value).toFixed(2); }
function marketName(market) { return SALE_MARKETS[market] || market; }
function dayText(date) { return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); }
async function salesCall(path, method, body) {
  var response = await apiFetch('/api/sales' + path, method ? { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) } : {});
  var payload = await responsePayload(response);
  if (!response.ok) throw new Error(payload.error || 'That did not work.');
  return payload;
}
function salesError(error) { setStatus(String(error && error.message ? error.message : error), 'error'); }

function paintItemSale(sale) {
  itemSale.dataset.saleId = sale ? sale.id : '';
  if (sale) {
    itemSale.innerHTML = '<p><strong>Sold</strong> on ' + escapeHtml(marketName(sale.marketplace)) + ' for ' + dollars(sale.price) + ', ' + escapeHtml(sale.soldOn) + '.</p>' +
      '<button type="button" class="secondary small" data-sale-undo="' + escapeHtml(sale.id) + '">Undo sale</button>';
    return;
  }
  itemSale.innerHTML = '<form id="sale-form" class="sale-form">' +
    '<label>Sold on<select name="marketplace">' + Object.keys(SALE_MARKETS).map(function (m) { return '<option value="' + m + '">' + escapeHtml(SALE_MARKETS[m]) + '</option>'; }).join('') + '</select></label>' +
    '<label>Price ($)<input name="price" type="number" min="0.01" step="0.01" required></label>' +
    '<label>Date<input name="soldOn" type="text" placeholder="YYYY-MM-DD" required value="' + dayText(new Date()) + '"></label>' +
    '<label>Fees ($)<input name="fees" type="number" min="0" step="0.01"></label>' +
    '<label>Shipping you paid ($)<input name="shipping" type="number" min="0" step="0.01"></label>' +
    '<label>What you paid for it ($)<input name="cost" type="number" min="0" step="0.01"></label>' +
    '<label>Order number<input name="orderNumber" type="text" maxlength="100"></label>' +
    '<button type="submit">Mark sold</button></form>';
}
itemSale.addEventListener('submit', async function (event) {
  event.preventDefault();
  var draftId = state.draftId, button = event.target.querySelector('button');
  var body = Object.fromEntries(new FormData(event.target));
  body.draftId = draftId;
  button.disabled = true;
  try {
    var done = await salesCall('', 'POST', body);
    if (state.draftId === draftId) paintItemSale(done.sale);
    var left = done.stillListedOn.map(function (m) { return marketName(m.marketplace); });
    setStatus('Marked sold.' + (left.length ? ' Still listed on ' + left.join(', ') + ': take it down there.' : ''), 'success');
  } catch (error) { button.disabled = false; salesError(error); }
});
async function undoSale(id) {
  await salesCall('/' + encodeURIComponent(id) + '/undo', 'POST');
  setStatus('Sale undone. The item counts as unsold.', 'success');
}
itemSale.addEventListener('click', async function (event) {
  var button = event.target.closest('[data-sale-undo]');
  if (!button) return;
  var draftId = state.draftId;
  button.disabled = true;
  try { await undoSale(button.dataset.saleUndo); if (state.draftId === draftId) paintItemSale(null); }
  catch (error) { button.disabled = false; salesError(error); }
});

function salesSpan() {
  var now = new Date(), y = now.getFullYear(), m = now.getMonth();
  if (salesRange.value === 'month') return '?from=' + dayText(new Date(y, m, 1)) + '&to=' + dayText(new Date(y, m + 1, 0));
  if (salesRange.value === 'last') return '?from=' + dayText(new Date(y, m - 1, 1)) + '&to=' + dayText(new Date(y, m, 0));
  if (salesRange.value === 'year') return '?from=' + y + '-01-01&to=' + y + '-12-31';
  return '';
}
function paintSalesTotals(sum) {
  document.getElementById('sales-totals').innerHTML = [['Items sold', sum.count], ['Sales', dollars(sum.sales)], ['Fees', dollars(sum.fees)], ['Shipping', dollars(sum.shipping)], ['Cost', dollars(sum.cost)], ['Net', dollars(sum.net)]]
    .map(function (row) { return summaryRow(row[0], row[1]); }).join('');
  var gaps = [['fees', 'fees'], ['shipping', 'shipping'], ['cost', 'what you paid']].filter(function (g) { return sum.missing[g[0]]; }).map(function (g) { return g[1] + ' on ' + sum.missing[g[0]]; });
  document.getElementById('sales-missing').textContent = gaps.length ? 'Net is high until you fill in: ' + gaps.join(', ') + '.' : '';
  var markets = Object.keys(sum.byMarketplace).sort(function (a, b) { return sum.byMarketplace[b].sales - sum.byMarketplace[a].sales; });
  document.getElementById('sales-markets').innerHTML = markets.length ? '<table class="table"><thead><tr><th>Marketplace</th><th>Sold</th><th>Sales</th><th>Net</th></tr></thead><tbody>' + markets.map(function (m) {
    var t = sum.byMarketplace[m];
    return '<tr><td>' + escapeHtml(marketName(m)) + '</td><td>' + t.count + '</td><td>' + dollars(t.sales) + '</td><td>' + dollars(t.net) + '</td></tr>';
  }).join('') + '</tbody></table>' : '';
}
function salesInput(sale, key, label) {
  return '<td><input type="number" min="0" step="0.01" data-sale-field="' + key + '" aria-label="' + label + ' for ' + escapeHtml(sale.title) + '" value="' + (sale[key] === null ? '' : sale[key]) + '"></td>';
}
async function loadSales(totalsOnly) {
  var request = ++salesRequest;
  try {
    var data = await salesCall(salesSpan());
    if (request !== salesRequest) return;
    paintSalesTotals(data.summary);
    if (totalsOnly === true) return;
    document.getElementById('sales-list').innerHTML = data.sales.length ? '<table class="table"><thead><tr><th>Date</th><th>Item</th><th>Where</th><th>Price</th><th>Fees</th><th>Shipping</th><th>You paid</th><th></th></tr></thead><tbody>' + data.sales.map(function (s) {
      return '<tr data-sale-row="' + escapeHtml(s.id) + '"><td>' + escapeHtml(s.soldOn) + '</td><td>' + escapeHtml(s.title) + '</td><td>' + escapeHtml(marketName(s.marketplace)) + '</td>' +
        salesInput(s, 'price', 'Price') + salesInput(s, 'fees', 'Fees') + salesInput(s, 'shipping', 'Shipping') + salesInput(s, 'cost', 'What you paid') +
        '<td><button type="button" class="secondary small" data-sale-undo="' + escapeHtml(s.id) + '">Undo</button></td></tr>';
    }).join('') + '</tbody></table>' : '<p class="muted">Nothing sold in this time. Mark an item sold on its page.</p>';
  } catch (error) { if (request === salesRequest) salesError(error); }
}
document.getElementById('nav-sales').addEventListener('click', function () { setView('sales'); loadSales(); window.scrollTo(0, 0); });
salesRange.addEventListener('change', loadSales);
document.getElementById('sales-list').addEventListener('change', async function (event) {
  var field = event.target.dataset.saleField, row = event.target.closest('[data-sale-row]');
  if (!field || !row) return;
  var change = {};
  change[field] = event.target.value;
  try {
    var done = await salesCall('/' + encodeURIComponent(row.dataset.saleRow), 'PATCH', change);
    event.target.value = done.sale[field] === null ? '' : done.sale[field];
    setStatus('Saved.', 'success');
    loadSales(true);
  } catch (error) { salesError(error); }
});
document.getElementById('sales-list').addEventListener('click', async function (event) {
  var button = event.target.closest('[data-sale-undo]');
  if (!button) return;
  button.disabled = true;
  try { await undoSale(button.dataset.saleUndo); loadSales(); } catch (error) { button.disabled = false; salesError(error); }
});
// An agent may have recorded sales while Sam was elsewhere; a box being typed in is left alone.
window.addEventListener('focus', function () { if (viewShown('sales')) loadSales(Boolean(document.activeElement && document.activeElement.dataset.saleField)); });
`;
}
