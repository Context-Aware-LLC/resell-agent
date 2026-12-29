// Browser script for the two steps of New listing (and Add photos): pick from the phone, then crop and cut out.
// Runs after the main script's helpers and uses them (state, els, apiFetch, setStatus...).
import { clampTo, dragBox, fitRatio } from "./crop-box.js";
import { CUT_MODELS } from "./prep-worker.js";
import { GUI_MAX_PHOTO_COUNT } from "./photo-store.js";

const SCRIPT = String.raw`
var CROP_RATIOS = { 'free': null, '1:1': [1, 1], '3:4': [3, 4] };
var INBOX_MS = 3000;
// picks: phone photo ids in tick order. used: the ones already in this prep, which are no longer picks (none for dropped files). prep: the server's view of the photos being prepared. addTo: the item they are for, or null for a new one; addName: its title. filled: the notes text that came from the phone.
var flow = { picks: [], used: [], filled: '', inbox: null, inboxAt: 0, inboxKey: '', inboxBusy: false, showEarlier: false, prep: null, selected: null, addTo: null, addName: '', busy: false, sent: 0, pending: 0, pollTimer: null, drag: null, nudge: null };
var prepEls = {};
['pick-step', 'pick-hero', 'pick-adding', 'pick-cancel', 'inbox-grid', 'inbox-note', 'use-photos', 'hide-photos', 'show-earlier', 'prepare-step', 'prep-title', 'prep-cut', 'prep-more', 'prep-back', 'prep-todo', 'prep-model', 'prep-model-label', 'prep-note', 'prep-strip', 'crop-stage', 'crop-image', 'crop-hole', 'crop-box', 'cutout-image', 'cutout-text', 'photo-note', 'new-item-extras'].forEach(function (id) { prepEls[id] = document.getElementById(id); });

function errorText(error) { return String(error && error.message ? error.message : error); }
function togglePick(picks, id) {
  return picks.indexOf(id) >= 0 ? picks.filter(function (pick) { return pick !== id; }) : picks.concat([id]);
}
/** What the phone app sent, newest item first, each with its photos in the order taken. */
function phoneItems(photos) {
  var items = {};
  photos.forEach(function (p) { if (p.item) (items[p.item.folder] = items[p.item.folder] || { folder: p.item.folder, title: p.item.title, photos: [] }).photos.push(p); });
  return Object.keys(items).sort().reverse().map(function (folder) {
    items[folder].photos.sort(function (a, b) { return a.item.order - b.item.order; });
    return items[folder];
  });
}
/** Picks an item's photos, as many as there is room for, or puts them back when they are picked already. */
function toggleItem(picks, ids, room) {
  var rest = ids.filter(function (id) { return picks.indexOf(id) < 0; }).slice(0, Math.max(0, room - picks.length));
  return rest.length ? picks.concat(rest) : picks.filter(function (id) { return ids.indexOf(id) < 0; });
}
function itemAction(picked, count, room) {
  if (picked === count || picked && room <= 0) return 'Put back';
  if (room <= 0) return 'No room';
  if (count - picked > room) return 'Take the first ' + room + ' of ' + (count - picked);
  return picked ? 'Take the other ' + (count - picked) : 'Take all ' + count;
}
/** The notes with the picked items' typed text. Text Sam wrote himself is kept. */
function fillNotes(current, filled, titles) {
  var text = titles.join('\n');
  if (!current || current === filled) return text;
  return !text || current.indexOf(text) >= 0 ? current : text + '\n' + current;
}
function prepReady(prep) {
  return !!prep && prep.photos.every(function (p) { return p.state === 'done' || p.state === 'failed' || p.state === 'idle' && p.use !== 'cutout'; }) && prep.photos.some(function (p) { return p.use !== 'leave out'; });
}
function usePicks(flow) {
  var used = function (id) { return flow.used.indexOf(id) >= 0; };
  flow.picks = flow.picks.filter(function (id) { return !used(id); });
  if (flow.inbox) flow.inbox.photos.forEach(function (p) { if (used(p.id)) p.earlier = true; });
  flow.used = [];
}
// A photo shows once two looks agree on its size and time, so the looks are kept apart.
function inboxDue(last, now) {
  return now - last >= INBOX_MS - 500;
}
/** Checked, and not sent to be cut yet. */
function cutsHeld(prep) { return prep.photos.filter(function (p) { return p.state === 'idle' && p.use === 'cutout'; }).length; }
function cutsRunning(prep) { return prep.photos.some(function (p) { return p.state === 'waiting' || p.state === 'cutting'; }); }

// ---- Pick
function dayHeading(value) {
  var day = new Date(value), today = new Date(), yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) return 'Today';
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}
function shownInbox() {
  // A ticked photo stays in sight even when the earlier ones are put away.
  return flow.inbox ? flow.inbox.photos.filter(function (p) { return flow.used.indexOf(p.id) < 0 && (flow.showEarlier || !p.earlier || flow.picks.indexOf(p.id) >= 0); }) : [];
}
function paintPicks() {
  prepEls['inbox-grid'].querySelectorAll('[data-inbox-id]').forEach(function (button) {
    var number = flow.picks.indexOf(button.dataset.inboxId) + 1;
    button.setAttribute('aria-pressed', number ? 'true' : 'false');
    button.querySelector('.pick-number').textContent = number || '';
  });
  prepEls['inbox-grid'].querySelectorAll('[data-phone-item]').forEach(function (button) {
    var ids = itemIds(button);
    var picked = ids.filter(function (id) { return flow.picks.indexOf(id) >= 0; }).length;
    button.setAttribute('aria-pressed', picked === ids.length ? 'true' : 'false');
    button.textContent = itemAction(picked, ids.length, photoRoom() - flow.picks.length);
    button.disabled = button.textContent === 'No room';
  });
  prepEls['use-photos'].textContent = 'Use these photos (' + flow.picks.length + ')';
  prepEls['use-photos'].disabled = flow.busy || !flow.picks.length;
  prepEls['hide-photos'].disabled = flow.busy || !flow.picks.length;
}
function itemIds(button) { return Array.from(button.closest('[data-item]').querySelectorAll('[data-inbox-id]'), function (photo) { return photo.dataset.inboxId; }); }
function inboxPhotoHtml(p) {
  return '<button type="button" class="inbox-photo" data-inbox-id="' + escapeHtml(p.id) + '" aria-pressed="false" aria-label="' + escapeHtml(p.name) + '" title="' + escapeHtml(p.name) + '"><img src="' + escapeHtml(p.url) + '" alt="" loading="lazy"><span class="pick-number"></span></button>';
}
function paintInbox() {
  var photos = shownInbox();
  var earlier = flow.inbox ? flow.inbox.photos.filter(function (p) { return p.earlier; }).length : 0;
  prepEls['show-earlier'].hidden = !earlier;
  prepEls['show-earlier'].textContent = flow.showEarlier ? 'Put earlier photos away' : 'Show earlier photos (' + earlier + ')';
  if (flow.inbox) {
    prepEls['inbox-note'].textContent = !flow.inbox.found ? 'The phone folder was not found: ' + flow.inbox.folder
      : photos.length ? 'Click the photos of one item. The first one is the cover.' : 'No new photos. They appear here as they arrive from your phone.';
    if (flow.inbox.phoneError) prepEls['inbox-note'].textContent += ' ' + flow.inbox.phoneError;
  }
  var key = JSON.stringify(photos.map(function (p) { return p.id; }));
  if (key !== flow.inboxKey) {
    flow.inboxKey = key;
    var focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.inboxId : null;
    var day = '', html = phoneItems(photos).map(function (item) {
      return '<section data-item><div class="phone-item"><h3>' + escapeHtml(item.title) + '</h3><button type="button" class="secondary small" data-phone-item></button></div><div class="inbox-day">' + item.photos.map(inboxPhotoHtml).join('') + '</div></section>';
    }).join('');
    photos.filter(function (p) { return !p.item; }).forEach(function (p) {
      var heading = dayHeading(p.takenAt);
      if (heading !== day) { html += (day ? '</div>' : '') + '<h3>' + escapeHtml(heading) + '</h3><div class="inbox-day">'; day = heading; }
      html += inboxPhotoHtml(p);
    });
    prepEls['inbox-grid'].innerHTML = html + (day ? '</div>' : '');
    if (focused) { var again = prepEls['inbox-grid'].querySelector('[data-inbox-id="' + focused + '"]'); if (again) again.focus(); }
  }
  paintPicks();
}
function pickShown() { return viewShown('listing') && !prepEls['pick-step'].hidden && !document.hidden; }
async function loadInbox() {
  if (flow.inboxBusy || !pickShown() || !inboxDue(flow.inboxAt, Date.now())) return;
  flow.inboxBusy = true;
  flow.inboxAt = Date.now();
  try {
    var response = await apiFetch('/api/inbox');
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not read the phone folder');
    flow.inbox = payload;
    if (payload.found) flow.picks = flow.picks.filter(function (id) { return payload.photos.some(function (p) { return p.id === id; }); });
    paintInbox();
  } catch (error) { prepEls['inbox-note'].textContent = errorText(error); }
  finally { flow.inboxBusy = false; }
}
function photoRoom() { return MAX_PHOTOS - (flow.addTo ? (state.photos || []).length : 0) - (flow.prep ? flow.prep.photos.length : 0); }
function onPick(event) {
  var whole = event.target.closest('[data-phone-item]');
  if (whole && !flow.busy) {
    var ids = itemIds(whole);
    flow.picks = toggleItem(flow.picks, ids, photoRoom());
    var taken = ids.filter(function (id) { return flow.picks.indexOf(id) >= 0; }).length;
    if (taken && taken < ids.length) setStatus('An item holds at most ' + MAX_PHOTOS + ' photos, so ' + (ids.length - taken) + ' of these were left.', 'info');
    paintPicks();
    return;
  }
  var button = event.target.closest('[data-inbox-id]');
  if (!button || flow.busy) return;
  var picks = togglePick(flow.picks, button.dataset.inboxId);
  if (picks.length > flow.picks.length && picks.length > photoRoom()) { setStatus('An item holds at most ' + MAX_PHOTOS + ' photos.', 'error'); return; }
  flow.picks = picks;
  paintPicks();
}
async function hidePicked() {
  if (!flow.picks.length || flow.busy) return;
  var ids = flow.picks;
  try {
    var response = await apiFetch('/api/inbox/hide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids }) });
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not hide the photos');
    flow.picks = flow.picks.filter(function (id) { return ids.indexOf(id) < 0; });
    flow.inbox.photos.forEach(function (p) { if (ids.indexOf(p.id) >= 0) p.earlier = true; });
    paintInbox();
    setStatus((ids.length === 1 ? 'Photo' : ids.length + ' photos') + ' put with the earlier ones. The files stay where they are.', 'success');
  } catch (error) { setStatus(errorText(error), 'error'); }
}

// ---- Both steps
function showStep(step) {
  prepEls['pick-step'].hidden = step !== 'pick';
  prepEls['prepare-step'].hidden = step !== 'prepare';
  var adding = !!flow.addTo;
  prepEls['pick-hero'].hidden = adding || !!flow.prep;
  prepEls['pick-adding'].hidden = !adding && !flow.prep;
  prepEls['pick-adding'].querySelector('h2').textContent = flow.prep ? 'Add more photos' : 'Add photos to ' + flow.addName;
  prepEls['pick-cancel'].textContent = flow.prep ? 'Back to your photos (' + flow.prep.photos.length + ')' : 'Back to item';
  prepEls['new-item-extras'].hidden = adding;
  prepEls['prep-title'].textContent = adding ? 'Prepare the new photos' : 'Prepare the photos';
  els.buildButton.textContent = adding ? 'Add to item' : 'Build item';
  setView('listing');
  // Adding photos is part of an item, so the menu points there.
  if (adding) document.querySelectorAll('[data-nav]').forEach(function (button) { if (button.dataset.nav === 'items') button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (step === 'pick') { paintInbox(); loadInbox(); } else { paintPrep(); pollPrep(); }
}
function resetFlow() {
  clearTimeout(flow.pollTimer);
  flow.prep = null; flow.selected = null; flow.addTo = null; flow.drag = null; flow.nudge = null;
  flow.sent += 1;
}
function dropPrep() {
  if (!flow.prep) return;
  apiFetch('/api/prep/' + flow.prep.id, { method: 'DELETE' }).catch(function () {});
  clearTimeout(flow.pollTimer);
  // Its phone photos are picks again.
  flow.picks = flow.used.concat(flow.picks);
  flow.used = [];
  fillFromPhone();
  flow.prep = null; flow.selected = null; flow.drag = null; flow.nudge = null;
  flow.sent += 1;
}
async function startPrep(init, used) {
  if (flow.busy) return;
  sendNudge();
  var into = flow.prep;
  flow.busy = true;
  paintPicks();
  setStatus('Loading the photos...', 'info');
  try {
    var response = await apiFetch('/api/prep' + (into ? '/' + into.id + '/photos' : flow.addTo ? '?item=' + encodeURIComponent(flow.addTo) : ''), init);
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || 'Could not load the photos');
    if (into && (!flow.prep || flow.prep.id !== into.id)) return;
    flow.prep = payload;
    flow.used = flow.used.concat(used);
    fillFromPhone();
    flow.picks = flow.picks.filter(function (id) { return used.indexOf(id) < 0; });
    flow.selected = payload.photos[into ? Math.min(into.photos.length, payload.photos.length - 1) : 0].id;
    flow.sent += 1;
    // Something else may have been opened meanwhile; the photos then wait under New listing.
    if (viewShown('listing')) { showStep('prepare'); window.scrollTo(0, 0); }
    else { prepEls['pick-step'].hidden = true; prepEls['prepare-step'].hidden = false; }
    setStatus(payload.canCut ? 'Uncheck any photo that is ready as it is, then cut out the rest.' : 'Check the photos.', 'info');
  } catch (error) { setStatus(errorText(error), 'error'); loadInbox(); }
  finally { flow.busy = false; els.photoInput.value = ''; paintPicks(); if (flow.prep) { paintPrep(); pollPrep(); } }
}
/** The text typed on the phone goes in the notes, for the items whose photos are being prepared. */
function fillFromPhone() {
  if (flow.addTo) return;
  var photos = flow.inbox ? flow.inbox.photos.filter(function (p) { return flow.used.indexOf(p.id) >= 0; }) : [];
  var titles = phoneItems(photos).map(function (item) { return item.title; }).filter(function (title, i, all) { return all.indexOf(title) === i; });
  els.noteInput.value = fillNotes(els.noteInput.value, flow.filled, titles);
  flow.filled = titles.join('\n');
}
function usePicked() {
  if (flow.picks.length) startPrep({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inbox: flow.picks }) }, flow.picks);
}
function useFiles() {
  var files = Array.from(els.photoInput.files || []);
  if (!files.length) return;
  if (files.length > photoRoom()) { setStatus('An item holds at most ' + MAX_PHOTOS + ' photos.', 'error'); els.photoInput.value = ''; return; }
  var form = new FormData();
  files.forEach(function (file) { form.append('photos', file); });
  startPrep({ method: 'POST', body: form }, []);
}
function backToPick() {
  if (flow.busy) return;
  dropPrep();
  showStep('pick');
  setStatus('Choose photos to begin.', 'info');
  window.scrollTo(0, 0);
}
async function startAdding() {
  if (!state.draftId) return;
  if (flow.addTo !== state.draftId) {
    if (flow.prep && !flow.addTo) { setStatus('Finish the photos under New listing first, or go Back from them.', 'error'); return; }
    dropPrep();
    flow.addTo = state.draftId;
  }
  try { await flushPendingSave(); }
  catch (error) { setStatus('That edit did not save: ' + errorText(error), 'error'); return; }
  flow.addName = els.itemTitle.textContent;
  showStep(flow.prep ? 'prepare' : 'pick');
  setStatus('Choose the photos to add.', 'info');
  window.scrollTo(0, 0);
}
/** For New listing: back to photos already being prepared, or a clean pick step. */
function showNewListing() {
  if (flow.addTo) { dropPrep(); resetFlow(); }
  showStep(flow.prep ? 'prepare' : 'pick');
}

// ---- Prepare
function selectedPhoto() { return flow.prep ? flow.prep.photos.filter(function (p) { return p.id === flow.selected; })[0] : null; }
function photoLabel(photo) {
  if (photo.state === 'waiting') return 'Waiting';
  if (photo.state === 'cutting') return 'Cutting out';
  if (photo.use === 'leave out') return 'Left out';
  if (photo.state === 'idle' && photo.use === 'cutout') return 'Not cut out yet';
  if (photo.state === 'failed' && flow.prep.canCut) return 'Original: cutout failed';
  return photo.use === 'original' ? 'Original' : 'Cutout';
}
function setImage(img, url) {
  if (img.getAttribute('src') === url) return;
  if (url) img.src = url; else img.removeAttribute('src');
}
function paintStrip() {
  var cover = flow.prep.photos.filter(function (p) { return p.use !== 'leave out'; })[0];
  var strip = prepEls['prep-strip'];
  if (strip.children.length !== flow.prep.photos.length || strip.dataset.prep !== flow.prep.id) {
    strip.dataset.prep = flow.prep.id;
    strip.innerHTML = flow.prep.photos.map(function (p) { return '<div class="prep-cell"><button type="button" class="prep-thumb" data-prep-photo="' + escapeHtml(p.id) + '"><img alt=""><span class="prep-thumb-name"></span><span class="prep-thumb-state"></span></button><label class="prep-check"><input type="checkbox" data-cut-photo="' + escapeHtml(p.id) + '"> Cut out</label></div>'; }).join('');
  }
  flow.prep.photos.forEach(function (p, i) {
    var button = strip.children[i].querySelector('.prep-thumb');
    var check = strip.children[i].querySelector('input');
    check.checked = p.use === 'cutout';
    check.disabled = flow.busy;
    check.setAttribute('aria-label', 'Cut out photo ' + (i + 1));
    check.parentNode.hidden = !flow.prep.canCut;
    button.setAttribute('aria-pressed', p.id === flow.selected ? 'true' : 'false');
    button.dataset.state = p.state;
    button.dataset.use = p.use;
    setImage(button.querySelector('img'), p.use === 'cutout' && p.cutoutUrl ? p.cutoutUrl : p.originalUrl.replace('/original?', '/thumb?'));
    button.querySelector('.prep-thumb-name').textContent = p === cover && !flow.addTo ? (i + 1) + ' · Cover' : String(i + 1);
    button.querySelector('.prep-thumb-state').textContent = photoLabel(p);
  });
}
function placeBox(el, box, size) {
  el.style.left = box[0] / size[0] * 100 + '%';
  el.style.top = box[1] / size[1] * 100 + '%';
  el.style.width = (box[2] - box[0]) / size[0] * 100 + '%';
  el.style.height = (box[3] - box[1]) / size[1] * 100 + '%';
}
function paintCrop() {
  var photo = selectedPhoto();
  if (!photo) return;
  var stage = prepEls['crop-stage'];
  stage.style.aspectRatio = photo.size[0] + ' / ' + photo.size[1];
  stage.style.width = 'min(100%, calc(var(--stage-height) * ' + (photo.size[0] / photo.size[1]) + '))';
  setImage(prepEls['crop-image'], photo.originalUrl);
  var box = flow.drag && flow.drag.box ? flow.drag.box : photo.crop;
  var shown = !!box && flow.prep.canCut;
  prepEls['crop-box'].hidden = !shown;
  prepEls['crop-hole'].hidden = !shown;
  if (shown) { placeBox(prepEls['crop-box'], box, photo.size); placeBox(prepEls['crop-hole'], box, photo.size); }
}
function paintPrep() {
  var prep = flow.prep, photo = selectedPhoto();
  if (!photo) return;
  paintStrip();
  paintCrop();
  prepEls['prep-note'].hidden = prep.canCut;
  prepEls['prep-model-label'].hidden = !prep.canCut;
  if (!flow.pending) prepEls['prep-model'].value = prep.model;
  setImage(prepEls['cutout-image'], photo.cutoutUrl || '');
  prepEls['cutout-image'].hidden = !photo.cutoutUrl;
  prepEls['cutout-text'].hidden = !!photo.cutoutUrl;
  prepEls['cutout-text'].textContent = photo.state === 'waiting' ? 'Waiting for its turn...' : photo.state === 'cutting' ? 'Cutting out...' : photo.state === 'idle' && photo.use === 'cutout' ? 'Not cut out yet.' : photo.use === 'leave out' ? 'Left out of the listing.' : 'No cutout. The listing uses the original.';
  prepEls['photo-note'].textContent = photo.note || (photo.crop || photo.state !== 'done' || !prep.canCut ? '' : 'The whole photo is used.');
  prepEls['photo-note'].dataset.kind = photo.state === 'failed' ? 'error' : '';
  document.querySelectorAll('[data-ratio]').forEach(function (button) { button.setAttribute('aria-pressed', button.dataset.ratio === photo.ratio ? 'true' : 'false'); });
  document.querySelectorAll('[data-use]').forEach(function (button) { if (button.closest('#prep-strip')) return; button.setAttribute('aria-pressed', button.dataset.use === photo.use ? 'true' : 'false'); });
  document.querySelectorAll('#prepare-step [data-cut-only], #photo-controls [data-use="cutout"]').forEach(function (el) { el.hidden = !prep.canCut; });
  document.querySelectorAll('#prepare-step button, #prepare-step select').forEach(function (el) { el.disabled = flow.busy; });
  var held = cutsHeld(prep);
  prepEls['prep-cut'].hidden = !prep.canCut;
  prepEls['prep-cut'].textContent = 'Cut out checked photos (' + held + ')';
  prepEls['prep-cut'].disabled = flow.busy || flow.pending > 0 || !held;
  prepEls['prep-todo'].hidden = !held;
  els.buildButton.disabled = flow.busy || flow.pending > 0 || !prepReady(prep);
}
function pollPrep() {
  clearTimeout(flow.pollTimer);
  if (flow.prep && !flow.busy && cutsRunning(flow.prep)) flow.pollTimer = setTimeout(refreshPrep, 1000);
}
async function refreshPrep() {
  if (!flow.prep) return;
  var at = flow.sent;
  try {
    var response = await apiFetch('/api/prep/' + flow.prep.id);
    var payload = await responsePayload(response);
    // A change sent since then has the newer answer.
    if (at !== flow.sent || flow.pending) return;
    if (response.status === 404) { dropPrep(); if (viewShown('listing')) showStep('pick'); setStatus(payload.error, 'error'); return; }
    if (response.ok) { flow.prep = payload; paintPrep(); }
  } catch (_) {}
  pollPrep();
}
async function sendChange(path, body) {
  if (!flow.prep || flow.busy) return;
  var id = flow.prep.id;
  var at = ++flow.sent;
  flow.pending += 1;
  paintPrep();
  var payload = null;
  try {
    var response = await apiFetch('/api/prep/' + id + path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    payload = await responsePayload(response);
    if (!response.ok) { var message = payload.error || 'Could not change the photo'; payload = null; throw new Error(message); }
  } catch (error) { if (flow.prep && flow.prep.id === id) setStatus(errorText(error), 'error'); }
  flow.pending -= 1;
  if (!flow.prep || flow.prep.id !== id) return;
  // Only the newest answer is shown: an older one would put an earlier crop back for a moment.
  if (at !== flow.sent) { paintPrep(); return; }
  if (payload) { flow.prep = payload; paintPrep(); pollPrep(); } else refreshPrep();
}
function changePhoto(body) { sendNudge(); if (flow.selected) return sendChange('/photo/' + flow.selected, body); }
function setCrop(photo, box) { photo.crop = box; photo.manual = true; paintCrop(); }

// ---- Crop box: drag a handle, drag inside to move, drag outside or hold Shift to draw, Escape to cancel, arrow keys to nudge
function photoPoint(event) {
  var rect = prepEls['crop-stage'].getBoundingClientRect();
  var size = selectedPhoto().size;
  return [(event.clientX - rect.left) / rect.width * size[0], (event.clientY - rect.top) / rect.height * size[1]];
}
function beginDrag(event) {
  var photo = selectedPhoto();
  if (!photo || event.button !== 0 || flow.busy || !flow.prep.canCut) return;
  event.preventDefault();
  sendNudge();
  var handle = event.target.closest('[data-handle]');
  var mode = event.shiftKey || !photo.crop ? 'draw' : handle ? handle.dataset.handle : event.target.closest('#crop-box') ? 'move' : 'draw';
  flow.drag = { mode: mode, start: photoPoint(event), original: photo.crop, box: null, photo: photo.id, pointer: event.pointerId };
  prepEls['crop-stage'].setPointerCapture(event.pointerId);
  if (mode !== 'draw') prepEls['crop-box'].focus({ preventScroll: true });
}
function moveDrag(event) {
  var photo = selectedPhoto();
  if (!flow.drag || !photo || event.pointerId !== flow.drag.pointer) return;
  flow.drag.box = dragBox(flow.drag.mode, flow.drag.start, photoPoint(event), flow.drag.original, photo.size, CROP_RATIOS[photo.ratio]);
  paintCrop();
}
function endDrag(event) {
  if (!flow.drag || event.pointerId !== flow.drag.pointer) return;
  moveDrag(event);
  var drag = flow.drag, photo = selectedPhoto();
  flow.drag = null;
  if (photo && photo.id === drag.photo && drag.box && String(drag.box) !== String(drag.original)) { setCrop(photo, drag.box); changePhoto({ crop: drag.box }); }
  else paintCrop();
}
function cancelDrag() { if (flow.drag) { flow.drag = null; paintCrop(); } }
function nudgeBox(event) {
  var step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  var photo = selectedPhoto();
  if (!step || !photo || !photo.crop || flow.busy || flow.drag) return;
  event.preventDefault();
  var by = event.shiftKey ? 10 : 1;
  var box = dragBox('move', [0, 0], [step[0] * by, step[1] * by], photo.crop, photo.size, null);
  if (String(box) === String(photo.crop)) return;
  setCrop(photo, box);
  if (flow.nudge) clearTimeout(flow.nudge.timer);
  // Holds polls back, so an answer from before the key press cannot move the box.
  flow.sent += 1;
  flow.nudge = { photo: photo.id, box: box, timer: setTimeout(sendNudge, 400) };
}
function sendNudge() {
  var nudge = flow.nudge;
  if (!nudge) return;
  clearTimeout(nudge.timer);
  flow.nudge = null;
  return sendChange('/photo/' + nudge.photo, { crop: nudge.box });
}

// ---- Build or add
async function buildFromPrep(event) {
  event.preventDefault();
  if (!flow.prep || flow.busy) return;
  if (flow.nudge || flow.pending || !prepReady(flow.prep)) { sendNudge(); setStatus(cutsHeld(flow.prep) ? 'Cut out the checked photos first, or uncheck them.' : 'Still cutting out photos. Wait a moment.', 'info'); return; }
  if (!flow.addTo && !selectedPlatforms().length) { setStatus('Select at least one platform before building an item.', 'error'); return; }
  var token = state.viewToken;
  var formData = new FormData(els.form);
  formData.set('prep', flow.prep.id);
  flow.busy = true;
  paintPrep();
  try {
    if (flow.addTo) { await addFromPrep(formData); return; }
    formData.set('settings', JSON.stringify(collectRuntimeSettings()));
    setStatus('Building the item...', 'info');
    var response = await apiFetch('/api/draft', { method: 'POST', body: formData });
    var payload = await responsePayload(response);
    if (!response.ok) throw new Error(payload.error || payload.message || 'The item could not be built');
    var here = viewShown('listing');
    resetFlow();
    usePicks(flow);
    els.form.reset();
    flow.filled = '';
    updatePlatformModeNote();
    if (token !== state.viewToken) { if (here) showStep('pick'); setStatus('The new item is ready; it is under Items.', 'info'); loadDrafts(); return; }
    renderDraft(payload);
    if (here) { setView('item'); window.scrollTo(0, 0); }
    setStatus(payload.filing || 'Item ready. Check the details, then post it.', payload.filing ? 'error' : 'success');
    els.publishButton.disabled = false;
    loadDrafts();
  } catch (error) { setStatus('The item was not built: ' + errorText(error) + ' Its photos are still here under New listing.', 'error'); }
  finally { flow.busy = false; if (flow.prep) { paintPrep(); pollPrep(); } }
}
async function addFromPrep(formData) {
  var listed = flow.prep.photos.filter(function (p) { return p.use !== 'leave out'; }).length;
  var added = await changePhotos({ method: 'POST', body: formData }, listed === 1 ? 'Photo added.' : listed + ' photos added.');
  if (!added) return;
  var here = viewShown('listing');
  resetFlow();
  usePicks(flow);
  if (here) { setView('item'); window.scrollTo(0, 0); }
}

prepEls['inbox-grid'].addEventListener('click', onPick);
prepEls['use-photos'].addEventListener('click', usePicked);
prepEls['hide-photos'].addEventListener('click', hidePicked);
prepEls['show-earlier'].addEventListener('click', function () { flow.showEarlier = !flow.showEarlier; paintInbox(); });
prepEls['pick-cancel'].addEventListener('click', function () { if (flow.busy) return; if (flow.prep) { showStep('prepare'); return; } resetFlow(); showItem(); });
prepEls['prep-back'].addEventListener('click', backToPick);
prepEls['prep-more'].addEventListener('click', function () { sendNudge(); showStep('pick'); setStatus('Choose more photos. The ones you have stay as they are.', 'info'); window.scrollTo(0, 0); });
prepEls['prep-cut'].addEventListener('click', function () { sendNudge(); sendChange('', { cut: true }); });
prepEls['prep-strip'].addEventListener('change', function (event) {
  var id = event.target.dataset.cutPhoto;
  var photo = id && flow.prep.photos.filter(function (p) { return p.id === id; })[0];
  if (!photo) return;
  sendNudge();
  // Shown at once, so ticking several quickly does not flicker.
  photo.use = event.target.checked ? 'cutout' : 'original';
  sendChange('/photo/' + id, { use: photo.use });
});
prepEls['prep-model'].addEventListener('change', function () { sendNudge(); sendChange('', { model: prepEls['prep-model'].value }); });
prepEls['prep-strip'].addEventListener('click', function (event) {
  var button = event.target.closest('[data-prep-photo]');
  if (!button || flow.drag) return;
  sendNudge();
  flow.selected = button.dataset.prepPhoto;
  paintPrep();
});
document.getElementById('photo-controls').addEventListener('click', function (event) {
  var button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.ratio) changePhoto({ ratio: button.dataset.ratio });
  else if (button.dataset.use) changePhoto({ use: button.dataset.use });
  else if (button.dataset.turn) changePhoto({ turn: Number(button.dataset.turn) });
  else if (button.hasAttribute('data-suggestion')) changePhoto({ suggestion: true });
  else if (button.hasAttribute('data-whole')) changePhoto({ crop: null });
});
prepEls['crop-stage'].addEventListener('pointerdown', beginDrag);
prepEls['crop-stage'].addEventListener('pointermove', moveDrag);
prepEls['crop-stage'].addEventListener('pointerup', endDrag);
prepEls['crop-stage'].addEventListener('pointercancel', cancelDrag);
prepEls['crop-box'].addEventListener('keydown', nudgeBox);
document.addEventListener('keydown', function (event) { if (event.key === 'Escape') cancelDrag(); });
document.addEventListener('visibilitychange', loadInbox);
els.form.addEventListener('submit', buildFromPrep);
els.photoInput.addEventListener('change', useFiles);
els.addPhotos.addEventListener('click', startAdding);
setInterval(loadInbox, INBOX_MS);
`;

export function prepClientScript(): string {
  return [clampTo, fitRatio, dragBox].map(String).join("\n") + `\nvar MAX_PHOTOS = ${GUI_MAX_PHOTO_COUNT};` + SCRIPT;
}

const RATIO_LABELS = [["free", "Free"], ["1:1", "1:1 eBay / Depop / Mercari / Grailed"], ["3:4", "3:4 Poshmark"]];
const USE_LABELS = [["cutout", "Cutout"], ["original", "Original"], ["leave out", "Leave out"]];
const toggles = (name: string, options: string[][]) =>
  options.map(([value, label]) => `<button type="button" class="secondary small" data-${name}="${value}" aria-pressed="false">${label}</button>`).join("");

/** The phone photos, in the pick step. */
export const INBOX_HTML = `
        <div class="inbox-head">
          <h2>From your phone</h2>
          <div class="actions">
            <button id="use-photos" type="button" disabled>Use these photos (0)</button>
            <button id="hide-photos" class="secondary small" type="button" disabled>Hide</button>
            <button id="show-earlier" class="secondary small" type="button" hidden>Show earlier photos</button>
          </div>
        </div>
        <p id="inbox-note" class="muted" aria-live="polite">Looking for photos...</p>
        <div id="inbox-grid" class="inbox-grid"></div>`;

/** Everything in the prepare step above the item form. */
export const PREPARE_HTML = `
        <div class="inbox-head">
          <h2 id="prep-title">Prepare the photos</h2>
          <div class="actions">
            <label id="prep-model-label" class="prep-model">Cutout model<select id="prep-model">${CUT_MODELS.map((m) => `<option value="${m}">${m === "BEN2 refined" ? "BEN2, refined edges" : m}</option>`).join("")}</select></label>
            <button id="prep-more" class="secondary small" type="button">Add more photos</button>
            <button id="prep-back" class="secondary small" type="button">Start over</button>
          </div>
        </div>
        <p id="prep-note" class="prep-note" hidden>Listing Prep or ComfyUI was not found on this computer, so photos are used as they are, without cutouts.</p>
        <div id="prep-strip" class="prep-strip"></div>
        <div class="actions prep-go"><button id="prep-cut" type="button">Cut out checked photos (0)</button><span id="prep-todo" class="muted" hidden>Unchecked photos go in the listing as they are.</span></div>
        <div class="prep-panes">
          <div class="prep-pane">
            <h3>Photo</h3>
            <div class="stage-room">
              <div id="crop-stage" class="crop-stage">
                <img id="crop-image" alt="The selected photo" draggable="false">
                <div class="crop-shade"><div id="crop-hole"></div></div>
                <div id="crop-box" tabindex="0" role="group" aria-label="Crop box. Arrow keys move it, with Shift by 10 pixels." hidden>${["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((h) => `<span class="crop-handle" data-handle="${h}"></span>`).join("")}</div>
              </div>
            </div>
          </div>
          <div class="prep-pane" data-cut-only>
            <h3>Cutout</h3>
            <div class="stage-room"><div class="cutout-stage"><img id="cutout-image" alt="The cutout" hidden><p id="cutout-text"></p></div></div>
          </div>
        </div>
        <p id="photo-note" class="photo-note" aria-live="polite"></p>
        <div id="photo-controls" class="photo-controls">
          <div data-cut-only><span>All photos</span>${toggles("ratio", RATIO_LABELS)}</div>
          <div data-cut-only><span>This crop</span><button type="button" class="secondary small" data-suggestion>Use suggestion</button><button type="button" class="secondary small" data-whole>Whole photo</button></div>
          <div><span>Turn</span><button type="button" class="secondary small" data-turn="-1">&#8634; Left</button><button type="button" class="secondary small" data-turn="1">&#8635; Right</button></div>
          <div><span>In the listing</span>${toggles("use", USE_LABELS)}</div>
        </div>`;

export const PREP_CSS = `
    .grid > .card [hidden] { display: none !important; }
    .inbox-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: end; gap: 0.75rem 1.5rem; margin-top: 1.4rem; }
    #prepare-step .inbox-head { margin-top: 0; }
    .inbox-grid h3 { margin: 1rem 0 0.5rem; font-size: 1.05rem; }
    .phone-item { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin: 1rem 0 0.5rem; }
    .phone-item h3 { margin: 0; overflow-wrap: anywhere; }
    .inbox-day { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); }
    .grid > .card button.inbox-photo, .grid > .card button.prep-thumb { position: relative; padding: 0; background: var(--aubergine-2); border: 1px solid var(--line-dark); overflow: hidden; color: inherit; letter-spacing: 0; text-transform: none; }
    .inbox-photo img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; }
    .grid > .card button.inbox-photo:hover, .grid > .card button.prep-thumb:hover { border-color: var(--gold); }
    .grid > .card button.inbox-photo[aria-pressed="true"], .grid > .card button.prep-thumb[aria-pressed="true"] { border-color: var(--gold); box-shadow: 0 0 0 2px var(--gold); }
    .pick-number { position: absolute; top: 0.4rem; right: 0.4rem; min-width: 1.7rem; height: 1.7rem; padding: 0 0.3rem; border-radius: 1rem; display: grid; place-items: center; background: var(--gold); color: var(--aubergine); font-size: 0.9rem; font-weight: 700; }
    .pick-number:empty { background: transparent; border: 2px solid oklch(0.97 0.01 312 / 0.85); box-shadow: 0 0 3px oklch(0.1 0.04 312 / 0.7); min-width: 1.4rem; height: 1.4rem; }
    #pick-step .photo-block { margin-top: 1.4rem; }
    #pick-step .settings-panel { margin-top: 1.4rem; }
    .prep-model { grid-auto-flow: column; align-items: center; gap: 0.6rem; }
    .prep-note { margin-top: 0.9rem; border-left: 3px solid var(--gold); padding-left: 0.75rem; }
    .prep-strip { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); margin: 1rem 0; }
    .prep-cell { display: grid; align-content: start; gap: 0.3rem; }
    .grid > .card .prep-check { display: flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; cursor: pointer; }
    .prep-check input { width: 1.1rem; height: 1.1rem; margin: 0; accent-color: var(--gold); }
    .prep-go { align-items: center; margin-bottom: 1rem; }
    .prep-thumb { display: grid; align-content: start; text-align: left; }
    .prep-thumb img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; background: #fff; }
    .prep-thumb[data-use="leave out"] img { opacity: 0.3; }
    .prep-thumb-name, .prep-thumb-state { padding: 0.25rem 0.45rem 0; font-size: 0.74rem; }
    .prep-thumb-state { padding-top: 0; padding-bottom: 0.35rem; color: oklch(0.78 0.02 312); font-weight: 400; }
    .prep-thumb[data-state="failed"] .prep-thumb-state { color: var(--gold); }
    .prep-panes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; --stage-height: min(58vh, 600px); }
    .prep-pane h3 { margin-bottom: 0.5rem; font-size: 1.05rem; }
    .stage-room { display: grid; place-items: center; }
    .crop-stage { position: relative; touch-action: none; user-select: none; cursor: crosshair; }
    .crop-stage > img { display: block; width: 100%; height: 100%; }
    .crop-shade { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    #crop-hole { position: absolute; box-shadow: 0 0 0 9999px oklch(0.15 0.03 312 / 0.55); }
    #crop-box { position: absolute; border: 2px solid var(--gold); cursor: move; }
    .crop-handle { position: absolute; width: 14px; height: 14px; margin: -7px; background: #fff; border: 2px solid var(--gold-ink); border-radius: 2px; }
    .crop-handle::after { content: ''; position: absolute; inset: -7px; }
    ${["n", "s"].map((h) => `.crop-handle[data-handle="${h}"] { left: 50%; cursor: ns-resize; }`).join(" ")}
    ${["e", "w"].map((h) => `.crop-handle[data-handle="${h}"] { top: 50%; cursor: ew-resize; }`).join(" ")}
    .crop-handle[data-handle^="n"] { top: 0; } .crop-handle[data-handle^="s"] { top: 100%; }
    .crop-handle[data-handle$="w"] { left: 0; } .crop-handle[data-handle$="e"] { left: 100%; }
    .crop-handle[data-handle="nw"], .crop-handle[data-handle="se"] { cursor: nwse-resize; } .crop-handle[data-handle="ne"], .crop-handle[data-handle="sw"] { cursor: nesw-resize; }
    .cutout-stage { width: min(100%, var(--stage-height)); aspect-ratio: 1; display: grid; place-items: center; background: #fff; border: 1px solid var(--line-dark); }
    .cutout-stage img { display: block; width: 100%; height: 100%; object-fit: contain; }
    .grid > .card:first-child .cutout-stage p { margin: 1rem; color: var(--muted); }
    .photo-note { min-height: 1.6em; margin: 0.6rem 0; }
    .grid > .card:first-child .photo-note[data-kind="error"] { color: var(--gold); }
    .photo-controls { display: grid; gap: 0.6rem; margin-bottom: 1.4rem; }
    .photo-controls > div { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; }
    .photo-controls > div > span { min-width: 6.2rem; font-size: 0.82rem; font-weight: 600; }
    .grid > .card:first-child .photo-controls button[aria-pressed="true"] { background: var(--gold); color: var(--aubergine); }`;
