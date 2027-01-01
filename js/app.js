// Raise the ?v= here and in index.html with each release, so that a phone never
// mixes cached old files with new ones.
import { Logs, replay, cents, BANK, POT, COLORS, MAX_AMOUNT } from './ledger.js?v=9';
import { CHANCE, pickCard } from './chance.js?v=9';
import { PLACES } from './places.js?v=9';
import { Sync } from './net.js?v=9';
import qrcode from '../vendor/qrcode.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const sheet = $('#sheet');
const toasts = $('#toasts');

const NOTES = [1, 5, 10, 20, 50, 100, 500];
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const COLOR_NAMES = { red: 'Red', navy: 'Dark blue', green: 'Green', yellow: 'Yellow', orange: 'Orange', pink: 'Pink', sky: 'Light blue', brown: 'Brown' };
const EVERYONE = 'everyone';

/* ---------- small helpers ---------- */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const newId = () => crypto.randomUUID().slice(0, 18);
const cleanCode = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
const isCode = (s) => s.length === 6 && [...s].every((c) => ALPHABET.includes(c));
function newCode() {
  let code = '';
  while (code.length < 6) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 248) code += ALPHABET[b % 31];
  }
  return code;
}
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or full */ } },
  del(key) { try { localStorage.removeItem(key); } catch { /* same */ } },
};
const device = store.get('tb:device') ?? newId();
store.set('tb:device', device);

/* ---------- the open game ---------- */

let game = null; // { code, logs, sync, state, me, online, seen, screen, draft, showAll }

// "M" is written after the number (0.6M), other currencies before it ($1,500).
function format(n, cur) {
  const digits = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cur !== 'M' && cents(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return `${n < 0 ? '−' : ''}${cur === 'M' ? digits + cur : cur + digits}`;
}
const symbolLast = () => game?.state.game?.cur === 'M';
const money = (n) => format(n, game?.state.game?.cur ?? '$');

// Editions that count in millions start with 15M, not 1500, and every price is
// a hundredth of the classic one. The starting money tells us which it is.
const scaleFor = (start, cur) => ((start > 0 ? start < 100 : cur === 'M') ? 0.01 : 1);
/** A classic price (Norrmalmstorg 400, GO 200...) in this game's money. */
const price = (classic) => cents(classic * scaleFor(S().game.start, S().game.cur));
const S = () => game.state;
const me = () => S().players.get(game.me);
/** The owner is whoever created the game. They confirm for everyone. */
const isOwner = () => S().game.by === game.me;
const ownerName = () => S().players.get(S().game.by)?.name ?? 'The owner';
const active = () => [...S().players.values()].filter((p) => !p.out);
function nameOf(id, { caps = false } = {}) {
  if (id === game.me) return caps ? 'You' : 'you';
  if (id === BANK) return caps ? 'The bank' : 'the bank';
  if (id === POT) return 'Free Parking';
  return S().players.get(id)?.name ?? 'someone';
}

function save() {
  if (!game) return;
  // Another tab on this device may have written since we last looked.
  const old = store.get(`tb:game:${game.code}`);
  for (const [d, events] of Object.entries(old?.logs ?? {})) game.logs.merge(d, events);
  store.set(`tb:game:${game.code}`, { logs: game.logs, me: game.me ?? old?.me ?? null, used: Date.now() });
  if (game.me) try { sessionStorage.setItem(`tb:me:${game.code}`, game.me); } catch { /* fine */ }
}

/** Add events to this device's log, show them at once, then send them. */
async function commit(...events) {
  const g = game;
  let t = Math.max(Date.now(), g.state.lastT + 1);
  const full = events.map((e) => ({ id: newId(), by: g.me, at: Date.now(), t: t++, ...e }));
  g.logs.merge(device, full);
  for (const e of full) g.seen.add(e.id);
  g.state = replay(g.logs.events());
  save();
  render();
  g.sync?.publishLog(device);
  return full;
}

function openGame(code, { me: mine = null, events = [] } = {}) {
  closeGame();
  const saved = store.get(`tb:game:${code}`);
  let tabMe = null;
  try { tabMe = sessionStorage.getItem(`tb:me:${code}`); } catch { /* fine */ }
  const logs = new Logs(saved?.logs);
  if (events.length) logs.merge(device, events);
  const state = replay(logs.events());
  game = {
    code, logs, state, me: mine ?? tabMe ?? saved?.me ?? null, online: false,
    seen: new Set(logs.events().map((e) => e.id)), screen: 'table', draft: {}, showAll: false, lost: false,
  };
  const g = game;
  g.sync = new Sync({
    code, logs, device,
    onChange: () => { if (game === g) remoteChange(); },
    onStatus: (online) => { if (game === g) { g.online = online; renderStatus(); } },
  });
  g.sync.start().catch(() => toast('This browser can’t encrypt the game, so it can’t connect. Open the site over https.'));
  g.lostTimer = setTimeout(() => { g.lost = true; if (game === g && !g.state.game) render(); }, 12_000);
  if (events.length) save();
  if (location.hash !== `#${code}`) history.pushState(null, '', `#${code}`);
  render();
}

function closeGame() {
  if (!game) return;
  game.sync.stop();
  clearTimeout(game.lostTimer);
  closeSheet();
  game = null;
}

function goHome() {
  closeGame();
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  renderHome();
}

function remoteChange() {
  const fresh = game.logs.events().filter((e) => !game.seen.has(e.id));
  for (const e of fresh) game.seen.add(e.id);
  const before = new Set(S().history.map((h) => h.id));
  const drawsBefore = new Map(S().draws.map((d) => [d.id, d]));
  const asksBefore = new Map(S().asks.map((a) => [a.id, a]));
  game.state = replay(game.logs.events());
  save();
  render();
  refreshSheet();
  if (!me()) return;

  const paid = S().history.filter((h) => h.k === 'pay' && !before.has(h.id) && !h.undone && h.to === game.me && h.by !== game.me);
  if (paid.length > 1) {
    toast(`You received ${money(paid.reduce((n, p) => n + p.amt, 0))} in ${paid.length} payments`, { money: true });
  } else {
    for (const p of paid) toast(`${nameOf(p.from, { caps: true })} paid you ${money(p.amt)}${p.note ? ` for ${p.note}` : ''}`, { money: true });
  }
  for (const e of fresh) {
    const a = e.k === 'no' && e.by !== game.me && asksBefore.get(e.ref);
    if (a && a.to === game.me) toast(`${nameOf(e.by, { caps: true })} declined your ${money(a.amt)}`);
    if (e.k === 'no' && e.by !== game.me && drawsBefore.get(e.ref)?.p === game.me) toast(`${nameOf(e.by, { caps: true })} declined your Chance card`);
  }
  const asked = S().asks.filter((a) => !asksBefore.has(a.id) && canAnswer(a));
  if (asked.length && sheet.open) toast(`${nameOf(asked[0].to, { caps: true })} asked for ${money(asked[0].amt)}`);
  const drawing = S().draws.filter((d) => !drawsBefore.has(d.id) && canConfirmDraw(d));
  if (drawing.length && sheet.open) toast(`${nameOf(drawing[0].p, { caps: true })} wants a Chance card`);
  const drawn = S().history.filter((h) => h.k === 'card' && !before.has(h.id));
  // Your own card is already on screen, unless a sheet is covering it.
  for (const h of drawn.filter((x) => x.p !== game.me || sheet.open).slice(0, 1)) toast(`${nameOf(h.p, { caps: true })} drew ${CHANCE[h.card].title}`);
  if (paid.length || asked.length || drawing.length || drawn.some((h) => h.p === game.me)) navigator.vibrate?.(60);
}

/* ---------- toasts ---------- */

function toast(text, { money: isMoney = false, undo = null } = {}) {
  const el = document.createElement('div');
  el.className = `toast${isMoney ? ' money' : ''}`;
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  const remove = () => { el.remove(); if (!toasts.childElementCount) toasts.hidePopover(); };
  if (undo) {
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = 'Undo';
    b.onclick = () => { undo(); remove(); };
    el.append(b);
  }
  // Only the latest message shows. Older undos are still in the history below.
  el.classList.toggle('can-undo', !!undo);
  toasts.replaceChildren(el);
  // Re-open so toasts sit above a sheet that opened after them.
  if (toasts.matches(':popover-open')) toasts.hidePopover();
  toasts.showPopover();
  setTimeout(() => { if (el.isConnected) remove(); }, undo ? 7000 : 4500);
}

/* ---------- home ---------- */

function savedGames() {
  const list = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key.startsWith('tb:game:')) continue;
    const g = store.get(key);
    const state = replay(new Logs(g?.logs).events());
    if (state.game) list.push({ code: key.slice(8), used: g.used ?? 0, names: [...state.players.values()].map((p) => p.name) });
  }
  return list.sort((a, b) => b.used - a.used);
}

function renderHome() {
  let games = [];
  try { games = savedGames(); } catch { /* storage blocked */ }
  view.innerHTML = `
  <div class="home">
    <div class="fan" aria-hidden="true">${NOTES.map((n, i) => `<div class="note" style="--paper:var(--n${n});--r:${(i - 3) * 15}deg"><b>${n}</b></div>`).join('')}</div>
    <div class="stack">
      <h1>Board game money, on everyone’s phone</h1>
      <p>Leave the paper money in the box. Pay rent, collect from the bank and see who’s winning. No accounts, nothing to install.</p>
    </div>
    <button class="btn wide" data-go="new">Start a new game</button>
    <form id="join" class="stack" style="gap:.3rem" novalidate>
      <label for="code" style="font-weight:600">Joining a game?</label>
      <div class="joinbar">
        <input id="code" name="code" class="code-input" placeholder="6-letter game code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9">
        <button class="btn soft">Join</button>
      </div>
      <p class="error" role="alert"></p>
    </form>
    ${games.length ? `<section><h2>Games on this phone</h2><ul class="games" style="margin-top:.6rem">${games.map((g) => `
      <li><button data-open="${esc(g.code)}"><strong class="num">${esc(g.code)}</strong> <span class="muted">${esc(g.names.join(', '))}</span></button>
      <button class="link" data-forget="${esc(g.code)}" aria-label="Remove game ${esc(g.code)}">Remove</button></li>`).join('')}</ul></section>` : ''}
  </div>`;
  $('[data-go=new]').onclick = renderNew;
  $('#join').onsubmit = (ev) => {
    ev.preventDefault();
    const code = cleanCode(ev.target.code.value);
    if (!isCode(code)) { $('.error', ev.target).textContent = 'Game codes are 6 letters and numbers, without 0, O, 1, I or L.'; ev.target.code.focus(); return; }
    openGame(code);
  };
  for (const b of view.querySelectorAll('[data-open]')) b.onclick = () => openGame(b.dataset.open);
  for (const b of view.querySelectorAll('[data-forget]')) b.onclick = () => {
    const key = `tb:game:${b.dataset.forget}`;
    const old = store.get(key);
    store.del(key);
    renderHome();
    toast('Removed from this phone', { undo: () => { store.set(key, old); if (!game) renderHome(); } });
  };
  window.scrollTo(0, 0);
}

const swatches = (picked, taken = new Set()) => `
  <fieldset><legend>Your color</legend><div class="swatches">${COLORS.map((c) => `
    <label class="${taken.has(c) ? 'taken' : ''}" title="${COLOR_NAMES[c]}"><input type="radio" name="color" value="${c}" aria-label="${COLOR_NAMES[c]}${taken.has(c) ? ', taken' : ''}" ${c === picked ? 'checked' : ''} ${taken.has(c) ? 'disabled' : ''}><span style="--c:var(--${c})"></span></label>`).join('')}</div></fieldset>`;
const nameField = (value = '') => `<label class="field"><span>Your name</span><input name="name" maxlength="20" autocomplete="given-name" value="${esc(value)}"></label>`;

function renderNew() {
  view.innerHTML = `
  <form class="narrow stack" id="new" novalidate>
    <h1>New game</h1>
    ${nameField(store.get('tb:name') ?? '')}
    ${swatches('red')}
    <div class="pair">
      <label class="field"><span>Starting money</span><input name="start" inputmode="decimal" value="15"></label>
      <label class="field"><span>For passing GO</span><input name="go" inputmode="decimal" value="2"></label>
    </div>
    <p class="muted" id="prices" aria-live="polite"></p>
    <label class="field"><span>Currency</span><select name="cur"><option value="M">M (millions)</option><option>$</option><option>€</option><option>£</option><option>¥</option><option>₩</option></select></label>
    <label class="option"><input type="checkbox" name="pot"><span>Free Parking jackpot<small>House rule: fines go in a pot, and whoever lands on Free Parking takes it.</small></span></label>
    <p>You’ll confirm money from the bank and Chance cards for the other players.</p>
    <p class="error" role="alert"></p>
    <button class="btn wide">Create game</button>
    <button type="button" class="link" data-back>Back</button>
  </form>`;
  const form = $('#new');
  $('[data-back]').onclick = goHome;
  const { start: startField, go: goField, cur: curField } = form.elements;
  const showPrices = () => {
    const start = parseAmount(startField.value);
    const scale = scaleFor(start, curField.value);
    $('#prices').textContent = start === null ? '' : `Places cost ${format(cents(60 * scale), curField.value)} to ${format(400 * scale, curField.value)}.`;
  };
  curField.onchange = () => {
    // Switch to the usual amounts, unless you've typed your own.
    const usual = curField.value === 'M' ? ['15', '2'] : ['1500', '200'];
    if (['15', '1500'].includes(startField.value)) startField.value = usual[0];
    if (['2', '200'].includes(goField.value)) goField.value = usual[1];
    showPrices();
  };
  startField.oninput = showPrices;
  showPrices();
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const fail = (msg, field) => { $('.error', form).textContent = msg; field.focus(); };
    const name = form.name.value.trim();
    const start = parseAmount(form.elements.start.value);
    const go = parseAmount(form.elements.go.value);
    if (!name) return fail('Enter your name so the others know who they’re paying.', form.elements.name);
    if (start === null) return fail('Enter starting money like 1500 or 15.50.', form.elements.start);
    if (go === null) return fail('Enter the amount for passing GO like 200 or 2.50.', form.elements.go);
    store.set('tb:name', name);
    const id = newId();
    const now = Date.now();
    const base = { by: id, at: now };
    openGame(newCode(), { me: id, events: [
      { ...base, id: newId(), t: now, k: 'create', start, go, pot: form.pot.checked, bank: 'banker', cur: form.cur.value },
      { ...base, id: newId(), t: now + 1, k: 'join', p: id, name, color: form.color.value },
    ] });
    openInvite();
  };
  window.scrollTo(0, 0);
  if (matchMedia('(pointer: fine)').matches) form.elements.name.focus();
}

function parseAmount(text) {
  let t = text.replace(/\s/g, '');
  // "1,500" is fifteen hundred, but "0,6" and "2,50" have a decimal comma.
  t = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(t)) return null;
  const n = Number(t);
  return n <= MAX_AMOUNT ? n : null;
}

/* ---------- joining ---------- */

function renderWaiting() {
  view.innerHTML = `<div class="wait">${game.lost ? `
    <h1>No answer from ${esc(game.code)}</h1>
    <p>Check the code, and ask someone in the game to open it on their phone.<br>Still looking.</p>` : `
    <h1>Finding game ${esc(game.code)}</h1><p>This takes a few seconds.</p>`}
    <div><button class="btn soft" data-back>Back</button></div></div>`;
  $('[data-back]').onclick = goHome;
}

function renderJoin() {
  const d = game.draft;
  const old = $('#joinform');
  if (old) { d.name = old.elements.name.value; d.color = old.color.value; }
  const focused = old && document.activeElement === old.elements.name ? old.elements.name.selectionStart : null;
  const players = [...S().players.values()];
  const taken = new Set(players.map((p) => p.color));
  if (taken.size >= COLORS.length) taken.clear();
  if (!d.color || taken.has(d.color)) d.color = COLORS.find((c) => !taken.has(c));
  view.innerHTML = `
  <div class="narrow stack">
    <h1>Join game ${esc(game.code)}</h1>
    <p>You’ll start with ${money(S().game.start)}.</p>
    <form id="joinform" class="stack" novalidate>
      ${nameField(d.name ?? store.get('tb:name') ?? '')}
      ${swatches(d.color, taken)}
      <p class="error" role="alert"></p>
      <button class="btn wide">Join game</button>
    </form>
    ${players.length ? `<section class="stack" style="gap:.6rem;margin-top:1rem"><h2>Already playing?</h2><p class="muted">Pick yourself to carry on from this phone.</p>
      <ul class="people">${players.map((p) => `<li><button class="person" data-be="${esc(p.id)}">${deed(p)}<span class="who">${esc(p.name)}</span><span class="num">${money(p.balance)}</span></button></li>`).join('')}</ul></section>` : ''}
    <button class="link" data-back>Back</button>
  </div>`;
  const form = $('#joinform');
  if (focused !== null) { form.elements.name.focus(); form.elements.name.setSelectionRange(focused, focused); }
  $('[data-back]').onclick = () => { if (me()) { game.screen = 'table'; render(); } else goHome(); };
  for (const b of view.querySelectorAll('[data-be]')) b.onclick = () => become(b.dataset.be);
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const name = form.elements.name.value.trim();
    const fail = (msg) => { $('.error', form).textContent = msg; form.elements.name.focus(); };
    if (!name) return fail('Enter your name so the others know who they’re paying.');
    if (players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return fail(`There’s already a ${name} in this game. If that’s you, pick yourself below.`);
    store.set('tb:name', name);
    const id = newId();
    const color = form.color.value || d.color;
    become(id);
    commit({ k: 'join', p: id, name, color });
  };
}

function become(id) {
  game.me = id;
  game.screen = 'table';
  game.draft = {};
  save();
  render();
  window.scrollTo(0, 0);
}

/* ---------- the table ---------- */

const deed = (p) => `<span class="deed" style="--c:var(--${p.color})" aria-hidden="true">${esc([...p.name][0].toUpperCase())}</span>`;
const plainDeed = (ch) => `<span class="deed plain" aria-hidden="true">${ch}</span>`;
const paperFor = (n) => NOTES.findLast((v) => n >= price(v)) ?? 1;

// Engraved rosette, like the background of a banknote.
const ROSETTE = (() => {
  const ring = (R, r, d, sx) => {
    let path = '';
    for (let i = 0; i <= 720; i++) {
      const a = (i / 720) * Math.PI * 2;
      const rad = R + d * Math.sin(a * r);
      path += `${i ? 'L' : 'M'}${(205 + Math.cos(a) * rad * sx).toFixed(1)} ${(100 + Math.sin(a) * rad).toFixed(1)}`;
    }
    return path;
  };
  let d = '';
  for (let i = 0; i < 9; i++) d += ring(74 + i * 9, 24, i % 2 ? 9 : -9, 1.35);
  return `<svg viewBox="0 0 410 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width=".8"/></svg>`;
})();

const statusHtml = () => `<span class="dot"></span><span>${game.online ? `Game <span class="num">${esc(game.code)}</span>` : 'Offline. Payments will send when you’re back.'}</span>`;
function renderStatus() {
  const el = $('.status');
  if (!el) return;
  el.innerHTML = statusHtml();
  el.classList.toggle('offline', !game.online);
}

let shown = null; // { key, value } of the balance now on screen
function countTo(el, key, value) {
  const from = shown?.key === key ? shown.value : value;
  shown = { key, value };
  if (from === value || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const start = performance.now();
  const step = (now) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (now - start) / 600);
    const current = from + (value - from) * (1 - (1 - k) ** 3);
    el.textContent = money(k < 1 ? (price(1) < 1 ? cents(current) : Math.round(current)) : value);
    if (k < 1) requestAnimationFrame(step);
  };
  el.textContent = money(from);
  requestAnimationFrame(step);
}

function render() {
  if (!game) return renderHome();
  if (!S().game) return renderWaiting();
  if (!me() || game.screen === 'join') return renderJoin();
  renderTable();
}

// Only the owner confirms money from the bank and Chance cards. The owner's own
// go straight through.
const canAnswer = (a) => a.from === game.me || (a.from === BANK && isOwner());

const NOTICES_SHOWN = 2;
/** Requests and cards, most urgent first. Only the top ones show until you ask for the rest. */
function noticesHtml() {
  const { asks, draws, cards } = S();
  const mine = (d) => d.p === game.me;
  const kept = (d) => d.card === 'jailfree';
  const button = (label, attr, id, soft) => `<button class="${soft === 'link' ? 'link' : `btn small${soft ? ' soft' : ''}`}" data-key="${attr}${esc(id)}" data-${attr}="${esc(id)}">${label}</button>`;
  const waitingFor = (text, id) => `<div class="ask waiting"><p>Waiting for ${text}</p>${button('Cancel', 'no', id, 'link')}</div>`;
  const all = [
    ...cards.filter((d) => mine(d) && !kept(d)).map(cardHtml),
    ...draws.filter(canConfirmDraw).map((d) => `<div class="ask"><p><strong>${esc(nameOf(d.p, { caps: true }))}</strong> ${mine(d) ? 'want' : 'wants'} to take a <strong>Chance</strong> card</p>
      <div class="row">${button('Confirm', 'draw', d.id)}${button('Decline', 'no', d.id, true)}</div></div>`),
    ...asks.filter(canAnswer).map((a) => `<div class="ask"><p><strong>${esc(nameOf(a.to, { caps: true }))}</strong> ${a.to === game.me ? 'want' : a.from === BANK ? 'wants' : 'asks for'} <strong class="num">${money(a.amt)}</strong>${a.from === BANK ? ' from the bank' : ''}${a.note ? ` for ${esc(a.note)}` : ''}</p>
      <div class="row">${button(`${a.from === BANK ? 'Confirm' : 'Pay'} ${money(a.amt)}`, 'yes', a.id)}${button('Decline', 'no', a.id, true)}</div></div>`),
    ...cards.filter((d) => !mine(d) && !kept(d)).map(cardHtml),
    ...draws.filter((d) => mine(d) && !isOwner()).map((d) => waitingFor(`${esc(ownerName())} to confirm your Chance card`, d.id)),
    ...asks.filter((a) => a.to === game.me && !canAnswer(a)).map((a) => waitingFor(`${a.from === BANK ? `${esc(ownerName())} to confirm` : `${esc(nameOf(a.from))} to pay`} ${money(a.amt)}`, a.id)),
    ...cards.filter((d) => mine(d) && kept(d)).map(cardHtml),
  ];
  if (!all.length) return '';
  const more = all.length - NOTICES_SHOWN;
  if (more <= 0) game.allNotices = false;
  const shownNow = game.allNotices ? all : all.slice(0, NOTICES_SHOWN);
  return `<div class="asks">${shownNow.join('')}${more > 0 ? `<button class="btn soft small" data-key="notices" data-act="notices" aria-expanded="${!!game.allNotices}">${game.allNotices ? 'Show less' : `Show ${more} more`}</button>` : ''}</div>`;
}

function renderTable() {
  const my = me();
  const g = S().game;
  const jailFree = S().cards.find((d) => d.card === 'jailfree')?.p;
  const others = [...S().players.values()].filter((p) => p.id !== game.me).sort((a, b) => a.out - b.out);
  const bankRow = isOwner() ? 'You confirm payouts' : `${esc(ownerName())} confirms payouts`;
  const focusKey = document.activeElement?.closest?.('#view [data-key]')?.dataset.key;
  const text = money(my.balance);

  view.innerHTML = `
  <div class="top">
    <div class="status ${game.online ? '' : 'offline'}" role="status">${statusHtml()}</div>
    <button class="btn soft small" data-key="invite" data-act="invite">Invite</button>
    <button class="btn soft small" data-key="menu" data-act="menu">Menu</button>
  </div>
  <div class="table">
    <section class="mine" aria-label="Your money">
      <div class="note hero" style="--paper:var(--n${paperFor(my.balance)})">${ROSETTE}
        <span class="corner tl">${esc(my.name)}</span><span class="corner br" aria-hidden="true">${esc(game.code)}</span>
        <h1 class="amount num${text.length > 7 ? ' long' : ''}">${text}</h1>
      </div>
      ${my.out ? '<p>You’re out of the game. You can still follow along here.</p>' : `
      <div class="spaces">${g.go ? `<button class="btn go" data-key="go" data-act="go"><span>Passed GO, collect ${money(g.go)}</span>
        <svg viewBox="0 0 68 26" aria-hidden="true"><path d="M0 13 20 0v8h48v10H20v8z" fill="currentColor"/></svg></button>` : ''}<button class="btn chance" data-key="chance" data-act="chance"><span>Chance</span><b aria-hidden="true">?</b></button></div>`}
      ${noticesHtml()}
    </section>
    <section class="others" aria-label="Pay someone">
      <ul class="people">
        ${others.map((p) => {
          const inner = `${deed(p)}<span class="who">${esc(p.name)}${p.out ? '<small>Out of the game</small>' : p.id === jailFree ? '<small>Has Get Out of Jail Free</small>' : ''}</span><span class="num">${money(p.balance)}</span>`;
          return `<li>${p.out || my.out ? `<div class="person ${p.out ? 'out' : ''}">${inner}</div>` : `<button class="person" data-key="${esc(p.id)}" data-pay="${esc(p.id)}">${inner}</button>`}</li>`;
        }).join('')}
        ${others.length ? '' : '<li><button class="person" data-key="invite2" data-act="invite"><span class="who">Nobody else is here yet<small>Invite players to join this game</small></span></button></li>'}
        ${my.out ? '' : `<li><button class="person" data-key="bank" data-pay="bank">${plainDeed(esc(g.cur))}<span class="who">Bank<small>${bankRow}</small></span></button></li>`}
        ${my.out ? '' : `
        ${g.pot ? `<li><button class="person" data-key="pot" data-pay="pot">${plainDeed('P')}<span class="who">Free Parking<small>Pay fines in, or take the jackpot</small></span><span class="num">${money(S().pot)}</span></button></li>` : ''}
        ${active().length > 2 ? `<li><button class="person" data-key="everyone" data-pay="everyone">${plainDeed('∗')}<span class="who">Everyone<small>Pay or collect from each player</small></span></button></li>` : ''}`}
      </ul>
    </section>
    <section class="history"><h2>What’s happened</h2>${historyHtml()}</section>
  </div>`;

  countTo($('.hero .amount'), `${game.code}${game.me}`, my.balance);
  if (focusKey) [...view.querySelectorAll('[data-key]')].find((b) => b.dataset.key === focusKey)?.focus({ preventScroll: true });
}

function historyHtml() {
  const rows = game.showAll ? S().history : S().history.slice(0, 12);
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return `<ul class="ledger">${rows.map((h) => {
    let text;
    let undo = false;
    if (h.k === 'join') text = `${esc(nameOf(h.p, { caps: true }))} joined with ${money(S().game.start)}`;
    else if (h.k === 'card') text = `${esc(nameOf(h.p, { caps: true }))} drew <strong>${esc(CHANCE[h.card].title)}</strong>`;
    else {
      text = h.k === 'out' ? `${esc(nameOf(h.p, { caps: true }))} went bankrupt`
        : `${esc(nameOf(h.from, { caps: true }))} paid ${esc(nameOf(h.to))} <strong class="num">${money(h.amt)}</strong>${h.note ? ` for ${esc(h.note)}` : ''}`;
      undo = !h.undone && (h.by === game.me || (h.from === BANK && h.to === game.me) || isOwner());
    }
    return `<li><time>${time(h.at)}</time><span class="${h.undone ? 'undone' : ''}">${text}</span>${undo ? `<button class="link" data-key="u${esc(h.id)}" data-undo="${esc(h.id)}">Undo</button>` : '<span></span>'}</li>`;
  }).join('')}</ul>${S().history.length > rows.length ? `<button class="link" data-key="all" data-act="all">Show all ${S().history.length}</button>` : ''}`;
}

const voidAll = (events) => () => { if (game) commit(...events.map((e) => ({ k: 'void', ref: e.id }))); };

const MAX_REQUESTS = 3;
/** True, with a message, if you already have as many open requests as allowed. */
function tooManyRequests() {
  // Asking everyone at once is one request, however many players there are.
  const open = new Set(S().asks.filter((a) => a.to === game.me).map((a) => a.group ?? a.id));
  for (const d of S().draws) if (d.p === game.me) open.add(d.id);
  if (open.size < MAX_REQUESTS) return false;
  toast(`You already have ${MAX_REQUESTS} requests waiting. Cancel one or wait for an answer.`);
  return true;
}

async function passGo() {
  const amt = S().game.go;
  if (!isOwner() && tooManyRequests()) return;
  const done = await commit({ k: isOwner() ? 'pay' : 'ask', from: BANK, to: game.me, amt, note: 'passing GO' });
  if (isOwner()) toast(`Collected ${money(amt)}`, { money: true, undo: voidAll(done) });
  else toast(`${ownerName()} needs to confirm your ${money(amt)}`);
}

/* ---------- Chance ---------- */

const canConfirmDraw = () => isOwner();
const fineTo = () => (S().game.pot ? POT : BANK);

/** A card that's been turned over. Everyone sees it, but only its player gets buttons. */
function cardHtml(d) {
  const mine = d.p === game.me;
  const c = CHANCE[d.card];
  const amt = c.amt ? price(c.amt) : 0;
  const go = S().game.go;
  const id = esc(d.id);
  const act = (label, what, soft) => `<button class="btn small${soft ? ' soft' : ''}" data-key="${what}${id}" data-card="${id}" data-what="${what}">${label}</button>`;
  if (c.does === 'keep') return `<div class="ask waiting"><p>You have a <strong>Get Out of Jail Free</strong> card</p>${act('Use it', 'done', true)}</div>`;
  let text = c.text ?? '';
  let buttons = act('Done', 'done');
  const others = active().length - 1;
  if (c.does === 'collectGo' && go) { text = `Collect ${money(go)}.`; buttons = act(`Collect ${money(go)}`, 'go'); }
  if (c.does === 'maybeGo' && go) text = `If you pass GO, collect ${money(go)}.`; // with the usual GO button
  if (c.does === 'collect') { text = `Collect ${money(amt)}.`; buttons = act(`Collect ${money(amt)}`, 'collect'); }
  if (c.does === 'pay') { text = `Pay ${money(amt)}.`; buttons = act(`Pay ${money(amt)}`, 'pay'); }
  if (c.does === 'payEach' && others) { text = `Pay each player ${money(amt)}.`; buttons = act(`Pay ${money(cents(amt * others))} in total`, 'payEach'); }
  if (c.does === 'repairs') { text = `Pay ${money(price(c.house))} for each house and ${money(price(c.hotel))} for each hotel.`; buttons = act('Count houses and hotels', 'repairs'); }
  return `<article class="chance-card"><p class="deck">${mine ? 'Chance' : `${esc(nameOf(d.p))} drew a Chance card`}</p><h2>${esc(c.title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${mine ? `<div class="row">${buttons}</div>` : ''}</article>`;
}

async function drawChance() {
  if (S().draws.some((d) => d.p === game.me)) { toast('You’re already waiting for a Chance card'); return; }
  if (!isOwner() && tooManyRequests()) return;
  const [d] = await commit({ k: 'draw', p: game.me, deck: 'chance' });
  if (isOwner()) confirmDraw(d.id);
}

async function confirmDraw(id) {
  const d = S().draws.find((x) => x.id === id);
  if (!d) return;
  const card = pickCard(S().pile, id);
  await commit({ k: 'card', ref: id, card });
  if (d.p !== game.me) toast(`${nameOf(d.p, { caps: true })} drew ${CHANCE[card].title}`);
}

/** Settle a card: move the money it calls for and put it away. */
async function settleCard(id, pays = []) {
  if (!S().cards.some((d) => d.id === id)) return;
  const out = cents(pays.reduce((n, p) => n + (p.from === game.me ? p.amt : 0), 0));
  if (out > me().balance) {
    toast(`You’re ${money(out - me().balance)} short. Raise some money, or declare bankruptcy in the menu.`);
    return;
  }
  // `req` makes sure a card pays only once, even if settled on two phones.
  const done = await commit(
    ...pays.map((p) => ({ k: 'pay', note: 'Chance', ...p, req: `${id}:${p.from === BANK ? BANK : p.to}` })),
    { k: 'done', ref: id },
  );
  if (!pays.length) return;
  const got = pays[0].to === game.me;
  toast(got ? `Collected ${money(pays[0].amt)}` : `Paid ${money(out)}`, { money: got, undo: voidAll(done) });
}

function playCard(id, what) {
  const d = S().cards.find((x) => x.id === id);
  if (!d) return;
  const amt = price(CHANCE[d.card].amt ?? 0);
  if (what === 'done') settleCard(id);
  else if (what === 'go') settleCard(id, [{ from: BANK, to: game.me, amt: S().game.go, note: 'passing GO' }]);
  else if (what === 'collect') settleCard(id, [{ from: BANK, to: game.me, amt }]);
  else if (what === 'pay') settleCard(id, [{ from: game.me, to: fineTo(), amt }]);
  else if (what === 'payEach') settleCard(id, active().filter((p) => p.id !== game.me).map((p) => ({ from: game.me, to: p.id, amt })));
  else if (what === 'repairs') openRepairs(id);
}

function openRepairs(id) {
  const house = price(CHANCE.repairs.house);
  const hotel = price(CHANCE.repairs.hotel);
  const count = { house: 0, hotel: 0 };
  const line = (what, label, each) => `<div class="stepper"><span>${label}<small>${money(each)} each</small></span>
    <button type="button" class="btn soft" data-step="-1" data-of="${what}" aria-label="One less">−</button><output class="num" data-count="${what}">0</output><button type="button" class="btn soft" data-step="1" data-of="${what}" aria-label="One more">+</button></div>`;
  openSheet(`${head('Repairs')}${line('house', 'Houses', house)}${line('hotel', 'Hotels', hotel)}<button class="btn wide" data-pay-repairs></button>`);
  const pay = $('[data-pay-repairs]', sheet);
  const total = () => cents(count.house * house + count.hotel * hotel);
  const update = () => {
    for (const o of sheet.querySelectorAll('[data-count]')) o.textContent = count[o.dataset.count];
    pay.textContent = total() ? `Pay ${money(total())}` : 'No buildings, nothing to pay';
  };
  for (const b of sheet.querySelectorAll('[data-step]')) b.onclick = () => {
    const max = b.dataset.of === 'house' ? 32 : 12; // all there are in the box
    count[b.dataset.of] = Math.min(max, Math.max(0, count[b.dataset.of] + Number(b.dataset.step)));
    update();
  };
  pay.onclick = () => { closeSheet(); settleCard(id, total() ? [{ from: game.me, to: fineTo(), amt: total(), note: 'repairs' }] : []); };
  update();
}

const paidText = (from, to, amt) => `${from === BANK ? 'The bank paid' : 'Paid'} ${to} ${money(amt)}`;

async function answer(id) {
  const a = S().asks.find((x) => x.id === id);
  if (!a) return;
  if (a.from === game.me && a.amt > me().balance) {
    toast(`You’re ${money(a.amt - me().balance)} short. Raise some money, or declare bankruptcy in the menu.`);
    return;
  }
  const done = await commit({ k: 'pay', from: a.from, to: a.to, amt: a.amt, note: a.note, req: a.id });
  toast(paidText(a.from, nameOf(a.to), a.amt), { undo: voidAll(done) });
}

view.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || !game) return;
  const d = b.dataset;
  if (d.pay) openPay(d.pay);
  else if (d.yes) answer(d.yes);
  else if (d.no) commit({ k: 'no', ref: d.no });
  else if (d.undo) commit({ k: 'void', ref: d.undo });
  else if (d.draw) confirmDraw(d.draw);
  else if (d.card) playCard(d.card, d.what);
  else if (d.act === 'go') passGo();
  else if (d.act === 'chance') drawChance();
  else if (d.act === 'invite') openInvite();
  else if (d.act === 'menu') openMenu();
  else if (d.act === 'notices') { game.allNotices = !game.allNotices; render(); }
  else if (d.act === 'all') { game.showAll = true; render(); }
});

/* ---------- sheets ---------- */

let refreshSheet = () => {};
function openSheet(html) {
  refreshSheet = () => {};
  sheet.innerHTML = `<div class="sheet">${html}</div>`;
  for (const b of sheet.querySelectorAll('[data-close]')) b.onclick = closeSheet;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  $('#sheet-title', sheet)?.focus();
}
function closeSheet() { refreshSheet = () => {}; if (sheet.open) sheet.close(); }
sheet.addEventListener('close', () => { refreshSheet = () => {}; });
sheet.addEventListener('click', (ev) => {
  if (ev.target !== sheet) return;
  const r = sheet.getBoundingClientRect();
  if (ev.clientY < r.top || ev.clientY > r.bottom || ev.clientX < r.left || ev.clientX > r.right) closeSheet();
});
const head = (title, icon = '') => `<header>${icon}<h2 id="sheet-title" tabindex="-1">${title}</h2><button type="button" class="btn soft small" data-close>Close</button></header>`;

// Long street names may only break between their parts: Kungs-trädgårds-gatan.
const softHyphens = (name) => name.replace(/(?<=\S)(gatan|vägen|torg|staden|verket|station|trädgårds|lång(?=g))/g, '\u00AD$1');

/** What you can do with the row you tapped. */
function payModes(id) {
  const mine = game.me;
  const owner = isOwner();
  if (id === BANK) {
    const modes = [];
    if (!me().out) modes.push({ label: 'Pay', k: 'pay', from: mine, to: BANK }, { label: 'Buy a place', buy: true });
    if (!me().out) modes.push({ label: 'Collect', k: owner ? 'pay' : 'ask', from: BANK, to: mine });
    return modes;
  }
  if (id === POT) return [{ label: 'Pay in', k: 'pay', from: mine, to: POT }, { label: 'Take jackpot', k: 'pay', from: POT, to: mine, fill: S().pot }];
  if (id === EVERYONE) return [{ label: 'Pay each', k: 'pay', from: mine, to: EVERYONE }, { label: 'Ask each', k: 'ask', from: EVERYONE, to: mine }];
  const modes = [{ label: 'Pay', k: 'pay', from: mine, to: id }, { label: 'Ask for money', k: 'ask', from: id, to: mine }];
  if (owner) modes.push({ label: 'Bank pays', k: 'pay', from: BANK, to: id });
  return modes;
}

function openPay(id) {
  const modes = payModes(id);
  if (!modes.length) return;
  const p = S().players.get(id);
  const title = id === EVERYONE ? 'Everyone' : id === BANK ? 'Bank' : esc(nameOf(id, { caps: true }));
  const icon = p ? deed(p) : id === BANK ? plainDeed(esc(S().game.cur)) : id === POT ? plainDeed('P') : plainDeed('∗');
  const everyone = id === EVERYONE;
  let mode = modes[0];

  openSheet(`${head(title, icon)}
  <form class="stack" novalidate autocomplete="off">
    <div class="tabs">${modes.map((m, i) => `<button type="button" data-mode="${i}" aria-pressed="${!i}">${m.label}</button>`).join('')}</div>
    ${id === BANK ? `<div class="places" hidden>${PLACES.map((set, s) => `<div class="set${set.places.length % 3 ? ' two' : ''}">${set.places.map(([name, cost], i) => `<button type="button" data-place="${s}.${i}"${set.color ? ` style="--c:var(--${set.color})"` : ' class="plain"'}><span>${softHyphens(esc(name))}</span><b class="num">${money(price(cost))}</b></button>`).join('')}</div>`).join('')}</div>` : ''}
    <div class="pad stack"><div class="amount-box">
      <label class="amount-field${symbolLast() ? ' last' : ''}"><span aria-hidden="true">${esc(S().game.cur)}</span><input name="amount" inputmode="none" placeholder="0" maxlength="13" size="4" aria-label="Amount${everyone ? ' per player' : ''}" aria-describedby="left"></label>
      <button type="button" class="link clear" hidden>Clear</button>
      <p class="left muted" id="left" aria-live="polite"></p>
    </div>
    <div class="notes" role="group" aria-label="Add notes">${NOTES.map((n) => `<button type="button" class="note" data-add="${price(n)}" aria-label="Add ${price(n)}" style="--paper:var(--n${n})">${price(n)}</button>`).join('')}</div>
    <div class="keys" role="group" aria-label="Number pad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'].map((c) => `<button type="button" data-press="${c}"${c === 'back' ? ' aria-label="Delete last digit"' : c === '.' ? ' aria-label="Decimal point"' : ''}>${c === 'back' ? '<svg viewBox="0 0 28 20" aria-hidden="true"><path d="M9 2h16v16H9L2 10zM13 7l6 6m0-6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>' : c}</button>`).join('')}</div>
    <label class="field" id="why" hidden><span>What for? <span class="muted" style="font-weight:450">(optional)</span></span><input name="note" maxlength="40" placeholder="rent, a house, tax…"></label>
    <div class="row"><button type="button" class="btn soft" data-why>Add note</button><button class="btn wide" data-submit></button></div></div>
  </form>`);

  const form = $('form', sheet);
  const input = form.amount;
  const left = $('#left', sheet);
  const submit = $('[data-submit]', sheet);
  const clear = $('.clear', sheet);
  let filled = false; // the amount was filled in for you, so typing replaces it
  let place = ''; // the place being bought, if one was picked
  const targets = () => active().filter((x) => x.id !== game.me).map((x) => x.id);

  const check = () => {
    const raw = input.value.trim();
    const amt = raw === '' ? 0 : parseAmount(raw);
    const people = everyone ? targets().length : 1;
    const total = cents((amt ?? 0) * people);
    let problem = '';
    if (amt === null) problem = 'Enter an amount like 50 or 12.50.';
    else if (mode.from === game.me && total > me().balance) problem = `You’re ${money(total - me().balance)} short.`;
    else if (mode.from === POT && amt > S().pot) problem = `There’s only ${money(S().pot)} in the pot.`;
    return { amt: amt ?? 0, total, people, problem };
  };
  const update = () => {
    const { amt, total, people, problem } = check();
    left.className = `left ${problem ? 'error' : 'muted'}`;
    left.textContent = problem
      || (mode.from === game.me ? `${everyone && amt ? `${money(total)} in total. ` : ''}${place ? `${place}. ` : ''}You’ll have ${money(me().balance - total)} left.`
        : mode.k === 'ask' ? (everyone ? `Each of the ${people} players gets a request.` : mode.from === BANK ? `${ownerName()} has to confirm this.` : `${nameOf(mode.from, { caps: true })} gets a request to approve.`)
          : mode.to === game.me ? `You’ll have ${money(me().balance + amt)}.`
            : `${nameOf(mode.to, { caps: true })} will have ${money((S().players.get(mode.to)?.balance ?? 0) + amt)}.`);
    const verb = mode.from === BANK && mode.to === game.me ? 'Collect' : mode.k === 'ask' ? 'Ask for' : mode.to === game.me ? 'Collect' : 'Pay';
    clear.hidden = !input.value;
    submit.textContent = `${verb} ${money(amt)}${everyone ? ' each' : ''}`;
  };

  const setMode = (m) => {
    mode = m;
    for (const o of sheet.querySelectorAll('[data-mode]')) o.setAttribute('aria-pressed', modes[o.dataset.mode] === m);
    $('.pad', sheet).hidden = !!m.buy;
    if (id === BANK) $('.places', sheet).hidden = !m.buy;
    sheet.scrollTop = 0;
  };
  const forget = () => {
    if (form.note.value === place) form.note.value = '';
    place = '';
    input.value = '';
    filled = false;
  };
  for (const b of sheet.querySelectorAll('[data-place]')) b.onclick = () => {
    const [s, i] = b.dataset.place.split('.');
    const [name, cost] = PLACES[s].places[i];
    setMode(modes[0]);
    place = name;
    form.note.value = name;
    input.value = price(cost);
    filled = true;
    update();
    submit.focus();
  };
  for (const b of sheet.querySelectorAll('[data-mode]')) b.onclick = () => {
    setMode(modes[b.dataset.mode]);
    if (place) forget();
    if (mode.fill) { input.value = mode.fill; filled = true; }
    update();
  };
  for (const b of sheet.querySelectorAll('[data-add]')) b.onclick = () => {
    const base = filled ? 0 : parseAmount(input.value) ?? 0;
    filled = false;
    input.value = Math.min(MAX_AMOUNT, cents(base + Number(b.dataset.add)));
    update();
  };
  for (const b of sheet.querySelectorAll('[data-press]')) b.onclick = () => {
    const key = b.dataset.press;
    const was = filled && key !== 'back' ? '' : input.value;
    filled = false;
    if (key === 'back') input.value = was.slice(0, -1);
    else if (key === '.') input.value = /[.,]/.test(was) ? was : `${was || '0'}.`;
    else {
      const next = was === '0' ? key : was + key;
      if (parseAmount(next) !== null) input.value = next;
    }
    update();
  };
  clear.onclick = () => { forget(); update(); };
  $('[data-why]', sheet).onclick = (ev) => {
    ev.currentTarget.hidden = true;
    $('#why', sheet).hidden = false;
    form.note.focus();
  };
  input.oninput = () => { filled = false; update(); };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (mode.buy) return;
    const { amt, problem, people } = check();
    if (problem || !amt || !people) {
      left.className = 'left error';
      left.textContent = problem || 'Enter an amount, or tap the notes.';
      return;
    }
    const note = form.note.value.trim() || undefined;
    const { k, from, to } = mode;
    if (k === 'ask' && tooManyRequests()) return;
    const group = k === 'ask' && everyone ? newId() : undefined;
    const events = (everyone ? targets() : [null]).map((x) => ({
      k, amt, note, group, from: from === EVERYONE ? x : from, to: to === EVERYONE ? x : to,
    }));
    closeSheet();
    const done = await commit(...events);
    if (k === 'ask' && from === BANK) toast(`${ownerName()} needs to confirm your ${money(amt)}`);
    else if (k === 'ask') toast(`Asked ${everyone ? 'everyone' : nameOf(from)} for ${money(amt)}`, { undo: () => commit(...done.map((e) => ({ k: 'no', ref: e.id }))) });
    else if (to === game.me) toast(`Collected ${money(amt)}`, { money: true, undo: voidAll(done) });
    else toast(paidText(from, everyone ? 'everyone' : nameOf(to), amt) + (everyone ? ' each' : ''), { undo: voidAll(done) });
  };
  refreshSheet = update;
  update();
  // With a mouse there's likely a keyboard too, so let people just type.
  if (matchMedia('(pointer: fine)').matches) input.focus();
}

function openInvite() {
  const url = `${location.origin}${location.pathname}#${game.code}`;
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  openSheet(`${head('Invite players')}
    <p>Scan this with a phone camera, or open the site and type the code.</p>
    <div class="qr" role="img" aria-label="QR code for the join link">${qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>
    <p class="bigcode">${esc(game.code)}</p>
    <button class="btn wide" data-share>${navigator.share ? 'Share link' : 'Copy link'}</button>
    <p class="muted">Anyone with this code can join and move money, so only share it with your table.</p>`);
  $('[data-share]', sheet).onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'Table Bank', text: `Join our game: ${game.code}`, url });
      else { await navigator.clipboard.writeText(url); toast('Link copied'); }
    } catch (err) { if (err.name !== 'AbortError') toast(`Couldn’t share it. The code is ${game.code}.`); }
  };
}

function openMenu() {
  openSheet(`${head('Menu')}<div class="menu">
    <button data-do="switch">Switch player<small>Use this phone as someone else</small></button>
    ${me().out ? '' : '<button data-do="bankrupt">Declare bankruptcy<small>Hand over your money and leave the game</small></button>'}
    <button data-do="home">Back to start<small>The game stays saved on this phone</small></button></div>`);
  $('[data-do=switch]', sheet).onclick = () => { closeSheet(); game.screen = 'join'; game.draft = { name: '' }; render(); window.scrollTo(0, 0); };
  $('[data-do=home]', sheet).onclick = goHome;
  const b = $('[data-do=bankrupt]', sheet);
  if (b) b.onclick = openBankrupt;
}

function openBankrupt() {
  const others = active().filter((p) => p.id !== game.me);
  openSheet(`${head('Declare bankruptcy')}
    <p>${me().balance > 0 ? `Who gets your last ${money(me().balance)}?` : 'Who are you out of money to?'}</p>
    <ul class="people" style="background:var(--ground)">${others.map((p) => `<li><button class="person" data-to="${esc(p.id)}">${deed(p)}<span class="who">${esc(p.name)}</span></button></li>`).join('')}
    <li><button class="person" data-to="bank">${plainDeed(esc(S().game.cur))}<span class="who">Bank</span></button></li></ul>`);
  for (const b of sheet.querySelectorAll('[data-to]')) b.onclick = async () => {
    const events = [];
    if (me().balance > 0) events.push({ k: 'pay', from: game.me, to: b.dataset.to, amt: me().balance, note: 'bankruptcy' });
    events.push({ k: 'out', p: game.me });
    closeSheet();
    const done = await commit(...events);
    toast('You’re out of the game', { undo: voidAll(done) });
  };
}

/* ---------- start ---------- */

function route() {
  const code = cleanCode(decodeURIComponent(location.hash.slice(1)));
  if (isCode(code)) { if (game?.code !== code) openGame(code); } else { closeGame(); renderHome(); }
}
window.addEventListener('hashchange', route);
window.addEventListener('popstate', route);
window.addEventListener('storage', (ev) => {
  if (!game || ev.key !== `tb:game:${game.code}` || !ev.newValue) return;
  let changed = false;
  for (const [d, events] of Object.entries(store.get(ev.key)?.logs ?? {})) changed = game.logs.merge(d, events) || changed;
  if (changed) remoteChange();
});
route();
