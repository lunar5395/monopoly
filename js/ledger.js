// The game's bookkeeping. No network or page code in here.
//
// Every device appends events to its own log and never edits them. Everyone
// merges all logs and replays them in the same order, so all phones arrive at
// the same balances without any one of them being in charge.

import { CHANCE_IDS } from './chance.js?v=8';

export const BANK = 'bank';
export const POT = 'pot';
export const COLORS = ['red', 'navy', 'green', 'yellow', 'orange', 'pink', 'sky', 'brown'];
export const MAX_AMOUNT = 10_000_000;

const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v, max) => v === undefined || (typeof v === 'string' && v.length <= max);
/** Round to whole cents, so sums like 0.1 + 0.2 come out exact. */
export const cents = (v) => Math.round(v * 100) / 100;
const amount = (v, min = 0.01) => Number.isFinite(v) && v >= min && v <= MAX_AMOUNT && cents(v) === v;

const CHECKS = {
  create: (e) => amount(e.start, 0) && amount(e.go, 0) && typeof e.pot === 'boolean'
    && (e.bank === 'open' || e.bank === 'banker') && str(e.cur, 3),
  join: (e) => str(e.p, 40) && e.p !== BANK && e.p !== POT && str(e.name, 20) && COLORS.includes(e.color),
  pay: (e) => str(e.from, 40) && str(e.to, 40) && e.from !== e.to && amount(e.amt)
    && optStr(e.note, 60) && optStr(e.req, 40),
  ask: (e) => str(e.from, 40) && str(e.to, 40) && e.from !== e.to && amount(e.amt) && optStr(e.note, 60)
    && optStr(e.group, 40),
  no: (e) => str(e.ref, 40),
  void: (e) => str(e.ref, 40),
  out: (e) => str(e.p, 40),
  // Chance: ask to draw, someone else turns over a card, the player acts on it.
  draw: (e) => str(e.p, 40) && e.deck === 'chance',
  card: (e) => str(e.ref, 40) && CHANCE_IDS.includes(e.card),
  done: (e) => str(e.ref, 40),
};

/** An event from a newer version of the app: kept and passed on, but not used. */
function isFromNewerApp(e) {
  return !!e && typeof e === 'object' && str(e.id, 40) && str(e.by, 40) && str(e.k, 12)
    && Number.isFinite(e.t) && Number.isFinite(e.at) && !(e.k in CHECKS) && JSON.stringify(e).length < 600;
}

/** True if something that arrived from the network is an event we understand. */
export function isEvent(e) {
  return !!e && typeof e === 'object' && str(e.id, 40) && str(e.by, 40)
    && Number.isFinite(e.t) && Number.isFinite(e.at)
    && Object.hasOwn(CHECKS, e.k) && CHECKS[e.k](e);
}

export const byOrder = (a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Replay events into the current state of the table. */
export function replay(events) {
  const sorted = [...events].sort(byOrder);
  const voided = new Set(sorted.filter((e) => e.k === 'void').map((e) => e.ref));
  const game = sorted.find((e) => e.k === 'create') ?? null;
  const players = new Map();
  const state = { game, players, pot: 0, asks: [], draws: [], cards: [], pile: [], history: [], lastT: sorted.at(-1)?.t ?? 0 };
  if (!game) return state;

  for (const e of sorted) {
    if (e.k === 'join' && !players.has(e.p)) {
      // Two people joining at once can pick the same color. The later one moves on.
      const taken = new Set([...players.values()].map((p) => p.color));
      const color = taken.has(e.color) ? COLORS.find((c) => !taken.has(c)) ?? e.color : e.color;
      players.set(e.p, { id: e.p, name: e.name, color, balance: game.start, out: false });
    }
  }

  const known = (id) => id === BANK || id === POT || players.has(id);
  const move = (id, by) => {
    if (id === POT) state.pot = cents(state.pot + by);
    else if (id !== BANK) players.get(id).balance = cents(players.get(id).balance + by);
  };
  const asks = new Map();
  const answered = new Set();
  const joined = new Set();
  const draws = new Map();
  const finished = new Set(sorted.filter((e) => e.k === 'done' && !voided.has(e.id)).map((e) => e.ref));
  const used = new Set(); // cards turned over since the last shuffle

  for (const e of sorted) {
    if (e.k === 'join') {
      if (!joined.has(e.p)) state.history.push(e);
      joined.add(e.p);
    } else if (e.k === 'pay') {
      if (!known(e.from) || !known(e.to)) continue;
      if (e.req) {
        // Two phones can answer the same request at once. Only the first counts.
        if (answered.has(e.req)) continue;
        // An undone Chance payment can be made again, since the card comes back.
        if (!(voided.has(e.id) && e.req.includes(':'))) answered.add(e.req);
      }
      const undone = voided.has(e.id);
      if (!undone) { move(e.from, -e.amt); move(e.to, e.amt); }
      state.history.push({ ...e, undone });
    } else if (e.k === 'ask') {
      if (known(e.from) && known(e.to)) asks.set(e.id, e);
    } else if (e.k === 'out' && players.has(e.p)) {
      const undone = voided.has(e.id);
      if (!undone) players.get(e.p).out = true;
      state.history.push({ ...e, undone });
    } else if (e.k === 'draw' && players.has(e.p)) {
      draws.set(e.id, { id: e.id, p: e.p, card: null, declined: false });
    } else if (e.k === 'no' && draws.has(e.ref)) {
      const d = draws.get(e.ref);
      if (!d.card) d.declined = true;
    } else if (e.k === 'card' && draws.has(e.ref)) {
      const d = draws.get(e.ref);
      if (d.card || d.declined) continue;
      d.card = e.card;
      if (used.has(e.card)) used.clear(); // the deck ran out and was reshuffled
      used.add(e.card);
      state.history.push({ ...e, p: d.p });
    }
  }
  for (const e of sorted) if (e.k === 'no') answered.add(e.ref);

  state.asks = [...asks.values()].filter((a) => !answered.has(a.id)
    && !players.get(a.from)?.out && !players.get(a.to)?.out);
  const live = [...draws.values()].filter((d) => !d.declined && !players.get(d.p).out);
  state.draws = live.filter((d) => !d.card);
  state.cards = live.filter((d) => d.card && !finished.has(d.id));
  // A kept Get Out of Jail Free card stays out of the deck until it's used.
  const deck = CHANCE_IDS.filter((c) => c !== 'jailfree' || !state.cards.some((d) => d.card === c));
  state.pile = deck.filter((c) => !used.has(c));
  if (!state.pile.length) state.pile = deck;
  state.history.reverse();
  return state;
}

/** The logs of every device in one game. */
export class Logs {
  constructor(saved = {}) {
    this.byDevice = new Map();
    for (const [device, events] of Object.entries(saved)) this.merge(device, events);
  }

  /** Add events to a device's log. Returns true if any of them were new. */
  merge(device, events) {
    if (!Array.isArray(events)) return false;
    const log = this.byDevice.get(device) ?? new Map();
    const before = log.size;
    for (const e of events) if ((isEvent(e) || isFromNewerApp(e)) && !log.has(e.id)) log.set(e.id, e);
    if (log.size === before) return false;
    this.byDevice.set(device, log);
    return true;
  }

  log(device) { return [...(this.byDevice.get(device)?.values() ?? [])].sort(byOrder); }

  events() {
    const all = new Map();
    for (const log of this.byDevice.values()) for (const [id, e] of log) all.set(id, e);
    return [...all.values()];
  }

  /** Short fingerprint of one log, so phones can spot what they are missing. */
  digest(device) {
    const log = this.byDevice.get(device);
    if (!log) return '';
    let h = 0;
    for (const id of log.keys()) {
      let x = 2166136261;
      for (let i = 0; i < id.length; i++) x = Math.imul(x ^ id.charCodeAt(i), 16777619);
      h = (h + (x >>> 0)) >>> 0;
    }
    return `${log.size}.${h.toString(36)}`;
  }

  digests() { return Object.fromEntries([...this.byDevice.keys()].map((d) => [d, this.digest(d)])); }

  toJSON() { return Object.fromEntries([...this.byDevice.keys()].map((d) => [d, this.log(d)])); }
}
