// Run with: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { Logs, replay, isEvent, BANK, POT } from '../js/ledger.js';
import { CHANCE_IDS, pickCard } from '../js/chance.js';
import { PLACES } from '../js/places.js';

let n = 0;
const ev = (k, by, rest) => ({ id: `e${++n}`, by, at: n, t: n, k, ...rest });
const create = () => ev('create', 'a', { start: 1500, go: 200, pot: true, bank: 'open', cur: '$' });
const join = (p) => ev('join', p, { p, name: p.toUpperCase(), color: 'red' });
const pay = (from, to, amt, rest) => ev('pay', from, { from, to, amt, ...rest });
const balances = (s) => Object.fromEntries([...s.players].map(([id, p]) => [id, p.balance]));

test('payments move money between players, bank and pot', () => {
  const s = replay([create(), join('a'), join('b'), pay('a', 'b', 100), pay(BANK, 'a', 200), pay('b', POT, 50)]);
  assert.deepEqual(balances(s), { a: 1600, b: 1550 });
  assert.equal(s.pot, 50);
});

test('the order events arrive in does not matter', () => {
  const events = [create(), join('a'), join('b'), pay('a', 'b', 100), pay('b', 'a', 30), pay(BANK, 'b', 7)];
  const want = JSON.stringify(replay(events).history);
  for (let i = 0; i < 50; i++) {
    const mixed = events.map((e) => [Math.random(), e]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    assert.equal(JSON.stringify(replay(mixed).history), want);
  }
});

test('undo restores the money and keeps the line in the history', () => {
  const p = pay('a', 'b', 100);
  const s = replay([create(), join('a'), join('b'), p, ev('void', 'a', { ref: p.id })]);
  assert.deepEqual(balances(s), { a: 1500, b: 1500 });
  assert.equal(s.history.find((h) => h.id === p.id).undone, true);
});

test('a request answered on two phones is paid once', () => {
  const ask = ev('ask', 'b', { from: 'a', to: 'b', amt: 60 });
  const base = [create(), join('a'), join('b'), ask];
  assert.equal(replay(base).asks.length, 1);
  const s = replay([...base, pay('a', 'b', 60, { req: ask.id }), pay('a', 'b', 60, { req: ask.id })]);
  assert.deepEqual(balances(s), { a: 1440, b: 1560 });
  assert.equal(s.asks.length, 0);
});

test('a declined request disappears', () => {
  const ask = ev('ask', 'b', { from: 'a', to: 'b', amt: 60 });
  assert.equal(replay([create(), join('a'), join('b'), ask, ev('no', 'a', { ref: ask.id })]).asks.length, 0);
});

test('bankruptcy can be undone', () => {
  const out = ev('out', 'a', { p: 'a' });
  const base = [create(), join('a'), out];
  assert.equal(replay(base).players.get('a').out, true);
  assert.equal(replay([...base, ev('void', 'a', { ref: out.id })]).players.get('a').out, false);
});

test('bad events from the network are dropped', () => {
  for (const bad of [null, 5, {}, pay('a', 'b', -5), pay('a', 'b', 1.555), pay('a', 'b', Infinity), pay('a', 'b', NaN), pay('a', 'a', 5), pay('a', 'b', '5'),
    ev('constructor', 'a', {}), ev('join', 'a', { p: 'a', name: 'x'.repeat(21), color: 'red' }),
    ev('join', 'a', { p: 'a', name: 'x', color: 'red;}' }), ev('join', 'a', { p: 'bank', name: 'x', color: 'red' })]) {
    assert.equal(isEvent(bad), false);
  }
  const logs = new Logs();
  assert.equal(logs.merge('d', 'nope'), false);
  assert.equal(logs.merge('d', [pay('a', 'b', 0)]), false);
});

test('logs merge as a union and matching logs have matching fingerprints', () => {
  const [x, y, z] = [create(), join('a'), join('b')];
  const one = new Logs({ d: [x, y] });
  const two = new Logs({ d: [z, x] });
  assert.notEqual(one.digest('d'), two.digest('d'));
  one.merge('d', two.log('d'));
  two.merge('d', one.log('d'));
  assert.equal(one.digest('d'), two.digest('d'));
  assert.equal(one.events().length, 3);
  assert.equal(one.merge('d', [x]), false);
});

test('two players who picked the same color end up with different ones', () => {
  const s = replay([create(), join('a'), join('b')]);
  assert.notEqual(s.players.get('a').color, s.players.get('b').color);
});

test('cents add up exactly', () => {
  const tenths = Array.from({ length: 30 }, () => pay('a', 'b', 0.1));
  assert.ok(tenths.every(isEvent));
  const s = replay([create(), join('a'), join('b'), ...tenths, pay('b', POT, 0.2), pay('a', POT, 12.55)]);
  assert.deepEqual(balances(s), { a: 1484.45, b: 1502.8 });
  assert.equal(s.pot, 12.75);
});

test('every amount with two decimals is accepted', () => {
  for (let i = 1; i < 200_000; i += 7) assert.ok(isEvent(pay('a', 'b', Number((i / 100).toFixed(2)))));
});

const draw = (p) => ev('draw', p, { p, deck: 'chance' });
const turn = (by, d, card) => ev('card', by, { ref: d.id, card });

test('a draw waits for a card, and only the first confirmation counts', () => {
  const base = [create(), join('a'), join('b')];
  const d = draw('a');
  assert.equal(replay([...base, d]).draws.length, 1);
  const s = replay([...base, d, turn('b', d, 'loan'), turn('c', d, 'jail')]);
  assert.equal(s.draws.length, 0);
  assert.deepEqual(s.cards.map((c) => c.card), ['loan']);
  assert.equal(s.pile.includes('loan'), false);
  assert.equal(replay([...base, d, turn('b', d, 'loan'), ev('done', 'a', { ref: d.id })]).cards.length, 0);
  assert.equal(replay([...base, d, ev('no', 'b', { ref: d.id }), turn('c', d, 'loan')]).cards.length, 0);
});

test('a full deck has no repeats, then reshuffles without the kept jail card', () => {
  const events = [create(), join('a'), join('b')];
  const seen = [];
  for (let i = 0; i < 16; i++) {
    const d = { ...draw('a'), id: crypto.randomUUID() };
    const card = pickCard(replay([...events, d]).pile, d.id);
    seen.push(card);
    events.push(d, turn('b', d, card));
    if (card !== 'jailfree') events.push(ev('done', 'a', { ref: d.id }));
  }
  assert.equal(new Set(seen).size, 16);
  const s = replay(events);
  assert.equal(s.pile.length, 15);
  assert.equal(s.pile.includes('jailfree'), false);
});

test('picks are spread evenly over the deck', () => {
  const hits = {};
  for (let i = 0; i < 16_000; i++) { const c = pickCard(CHANCE_IDS, crypto.randomUUID().slice(0, 18)); hits[c] = (hits[c] ?? 0) + 1; }
  for (const c of CHANCE_IDS) assert.ok(hits[c] > 800 && hits[c] < 1200, `${c} ${hits[c]}`);
});

test('a card pays once, and can be paid again after undo', () => {
  const base = [create(), join('a'), join('b')];
  const p = pay(BANK, 'a', 50, { req: 'd1:bank' });
  const q = pay(BANK, 'a', 50, { req: 'd1:bank' });
  assert.equal(balances(replay([...base, p, q])).a, 1550);
  assert.equal(balances(replay([...base, p, ev('void', 'a', { ref: p.id }), q])).a, 1550);
});

test('events from a newer app are kept but not used', () => {
  const logs = new Logs({ d: [create(), join('a')] });
  assert.equal(logs.merge('d', [ev('teleport', 'a', { x: 1 })]), true);
  assert.deepEqual(balances(replay(logs.events())), { a: 1500 });
});

test('the board has 28 places at the standard total price', () => {
  const all = PLACES.flatMap((s) => s.places);
  assert.equal(all.length, 28);
  assert.equal(new Set(all.map(([name]) => name)).size, 28);
  assert.equal(all.reduce((n, [, price]) => n + price, 0), 5690);
});
