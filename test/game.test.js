import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, results, stackValue, clock, upgrade, bankedBy, boughtBy, buyIns, buyOuts, inPlay, countValue } from '../public/game.js';
import { STYLES, HANDS, share } from '../public/tips.js';

const H = { host: true, playerId: null };
const run = (s, ...ops) => ops.reduce((g, op) => apply(g, op, H, 0), s);
const chips = [['c1', 1, 10], ['c2', 5, 8], ['c3', 10, 5], ['c4', 25, 4], ['c5', 100, 0]]
  .map(([id, value, stack]) => ({ id, value, stack, name: id, color: '#123456' }));
const table = () => run({ ...newGame(), chips, settings: { ...newGame().settings, levelMin: 20, blind: 25 } }, ...['Ann', 'Bo', 'Cy'].map((name) => ({ type: 'add', name })));

test('profit subtracts every buy-in, not just the first', () => {
  let s = run(table(), { type: 'buyin', id: 'p1', by: 1, amount: 200 });
  assert.equal(stackValue(s), 200);
  s = run(s,
    { type: 'count', id: 'p1', count: { c5: 3, c4: 2 } }, // 350 on 400 in
    { type: 'count', id: 'p2', count: { c4: 10 } },       // 250 on 200 in
    { type: 'count', id: 'p3', count: { c5: 2 } });       // 200 on 200 in
  const r = results(s);
  assert.deepEqual(r.rows.map((x) => [x.name, x.profit, x.rank]), [['Bo', 50, 1], ['Cy', 0, 2], ['Ann', -50, 3]]);
  assert.equal(r.diff, 0);
  assert.ok(r.complete);
});

test('ties share a rank until drawn, and miscounts are reported', () => {
  let s = run(table(), ...['p1', 'p2', 'p3'].map((id) => ({ type: 'count', id, count: { c5: id === 'p3' ? 1 : 2 } })));
  assert.deepEqual(results(s).rows.map((x) => x.rank), [1, 1, 3]);
  assert.equal(results(s).diff, -100);
  s = run(s, { type: 'draw', order: ['p1', 'p2'] });
  assert.deepEqual(results(s).rows.map((x) => [x.id, x.rank]), [['p2', 1], ['p1', 2], ['p3', 3]]);
});

test('guests can count their own chips, and only bankers buy in or bank', () => {
  let s = table();
  const g = { host: false, playerId: 'p1' }, buy = { type: 'buyin', id: 'p2', by: 1, amount: 200 };
  assert.ok(apply(s, { type: 'count', id: 'p1', count: {} }, g, 0).players[0].count);
  const never = [{ type: 'start' }, { type: 'count', id: 'p2', count: {} }, { type: 'remove', id: 'p2' }, { type: 'banker', id: 'p1', on: true }];
  for (const op of [...never, buy, { ...buy, id: 'p1' }, { type: 'bank', id: 'p1', by: 1 }]) assert.throws(() => apply(s, op, g, 0), /Only|your own/);
  s = run(s, { type: 'banker', id: 'p1', on: true });
  const bought = apply(s, buy, g, 0);
  assert.equal(bought.players[1].bought.length, 2);
  assert.equal(apply(bought, { ...buy, by: -1 }, g, 0).players[1].bought.length, 1);
  for (const op of never) assert.throws(() => apply(s, op, g, 0));
  s = run(s, { type: 'banker', id: 'p1', on: false });
  assert.throws(() => apply(s, buy, g, 0), /Only a banker/);
});

test('timer runs, pauses, changes level and ends', () => {
  let s = apply(table(), { type: 'start' }, H, 1000);
  assert.equal(clock(s, 1000 + 25 * 60000).level, 1);
  s = apply(s, { type: 'pause' }, H, 1000 + 25 * 60000);
  assert.equal(clock(s, 9e9).t, 25 * 60000);
  s = apply(s, { type: 'level', by: 1 }, H, 9e9);
  assert.equal(clock(s, 9e9).level, 2);
  s = apply(s, { type: 'start' }, H, 0);
  assert.ok(clock(s, 80 * 60000).over);
});

test('the default buy-in is 10,000 and blinds stay at 50 / 100', () => {
  assert.equal(stackValue(newGame()), 10000);
  assert.equal(clock(newGame(), 0).levels, 1);
  assert.deepEqual(clock(newGame(), 60 * 60000).blinds, [50, 100]);
});

test('top-ups come off profit, banked chips count towards it and leave play', () => {
  let s = run(newGame(), { type: 'add', name: 'Ann' }, { type: 'add', name: 'Bo' }, { type: 'buyin', id: 'p2', by: 1, amount: 5000 }, { type: 'bank', id: 'p1', by: 1 });
  s = run(s, { type: 'count', id: 'p1', count: { c4: 15 } }, { type: 'count', id: 'p2', count: { c4: 5 } });
  const r = results(s);
  assert.deepEqual(r.rows.map((x) => [x.name, x.profit]), [['Ann', 10000], ['Bo', -10000]]);
  assert.equal(r.expected, 20000);
  assert.equal(r.diff, 0);
  s = run(s, { type: 'bank', id: 'p1', by: -1 }, { type: 'buyin', id: 'p2', by: -1 });
  assert.deepEqual([s.players[0].banked, boughtBy(s.players[1]), s.players[0].count], [[], 10000, null]);
  assert.throws(() => apply(s, { type: 'bank', id: 'p2', by: 1 }, { host: false, playerId: 'p1' }, 0));
});

test('changing the starting stack moves starting buy-ins but not top-ups', () => {
  let s = run(newGame(), { type: 'add', name: 'Ann' }, { type: 'buyin', id: 'p1', by: 1, amount: 5000 });
  s = run(s, { type: 'settings', settings: s.settings, chips: s.chips.map((c) => ({ ...c, stack: c.id === 'c4' ? 3 : c.stack })) });
  assert.deepEqual(s.players[0].bought.map((b) => b.paid), [8000, 5000]);
});

test('with fixed blinds, adding time moves the finish and keeps the clock', () => {
  let s = apply(newGame(), { type: 'start' }, H, 0);
  s = apply(s, { type: 'nudge', min: 5 }, H, 60000);
  assert.equal(clock(s, 60000).gameLeft, 124 * 60000);
  assert.throws(() => apply(s, { type: 'level', by: 1 }, H, 0));
});

test('a game saved by the first version still opens', () => {
  const old = { v: 1, settings: { gameMin: 120, levelMin: 20, blind: 25, price: 5, symbol: '£' }, chips: [[25, 8], [100, 8], [500, 4], [1000, 2], [5000, 1]].map(([value, stack], i) => ({ id: 'c' + (i + 1), value, stack, name: 'x', color: '#123456' })), players: [{ id: 'p1', name: 'Ann', buyins: 2, count: null, draw: 0 }], timer: { running: false, elapsed: 0, startedAt: 0 }, log: [], nextId: 2 };
  const s = upgrade(old);
  assert.equal(s.settings.levelMin, 0);
  assert.equal(s.settings.price, 5);
  assert.equal(boughtBy(s.players[0]), 20000);
  assert.equal(s.settings.bankAt, 20000);
  assert.equal(upgrade({ ...old, settings: { ...old.settings, levelMin: 15 } }).settings.levelMin, 15);
  assert.equal(results(run(s, { type: 'count', id: 'p1', count: { c4: 20 } })).rows[0].profit, 0);
});

test('counters move profit by one unit each way and stop at zero', () => {
  const step = (what, by, id = 'p1') => ({ type: 'adjust', id, what, by });
  let s = run(newGame(), { type: 'add', name: 'Ann' }, { type: 'add', name: 'Bo' });
  assert.deepEqual([buyIns(s, s.players[0]), buyOuts(s, s.players[0])], [0, 0]);
  s = run(s, step('in', 1), step('in', 1), step('out', 1));
  const p = s.players[0];
  assert.deepEqual([buyIns(s, p), buyOuts(s, p), boughtBy(p), bankedBy(p), inPlay(s)], [2, 1, 20000, 5000, 25000]);
  s = run(s, { type: 'count', id: 'p1', count: { c4: 20 } });
  assert.equal(results(s).rows[0].profit, 5000); // 20,000 left + 5,000 out - 20,000 bought
  s = run(s, step('in', -1));
  assert.equal(results(s).rows[0].profit, 10000); // a correction keeps the count
  s = run(s, step('in', -1), step('out', -1));
  assert.deepEqual([buyIns(s, s.players[0]), buyOuts(s, s.players[0]), boughtBy(s.players[0])], [0, 0, 10000]);
  assert.throws(() => run(s, step('in', -1)), /no buy-ins/);
  assert.throws(() => run(s, step('out', -1)), /no buy-outs/);
  assert.throws(() => apply(s, step('in', 1), { host: false, playerId: 'p1' }, 0), /Only a banker/);
});

test('games from before the counters carry on with the same totals', () => {
  let s = run(newGame(), { type: 'add', name: 'Ann' }, { type: 'add', name: 'Bo' });
  s = run(s, { type: 'bank', id: 'p1', by: 1 }, { type: 'buyin', id: 'p1', by: 1, amount: 10000 });
  assert.deepEqual(s.players[0].bought[1], { paid: 5000, bank: 5000 });
  assert.deepEqual([buyIns(s, s.players[0]), buyOuts(s, s.players[0]), inPlay(s)], [2, 1, 25000]);
  s = run(s, { type: 'adjust', id: 'p1', what: 'in', by: -1 });
  assert.deepEqual([buyIns(s, s.players[0]), inPlay(s)], [1, 20000]);
});

test('nobody can bank until enough chips are on the table', () => {
  const bank = { type: 'bank', id: 'p1', by: 1 };
  let s = run(newGame(), { type: 'add', name: 'Ann' });
  assert.throws(() => run(s, bank), /10,000 is on the table/);
  s = run(s, { type: 'add', name: 'Bo' }, bank);
  assert.equal(inPlay(s), 15000);
  assert.throws(() => run(s, bank));
});

test('bank chips are left out of the count, and a running game picks that up', () => {
  const count = (c) => ({ type: 'count', id: 'p1', count: c });
  let s = run(newGame(), { type: 'add', name: 'Ann' }, { type: 'add', name: 'Bo' }, { type: 'bank', id: 'p1', by: 1 });
  s = run(s, count({ c4: 5, c5: 1 })); // the 5,000 bought out is not counted twice
  assert.equal(results(s).rows[0].chips, 5000);
  assert.equal(results(s).rows[0].profit, 0);

  const v3 = { ...s, v: 3, chips: s.chips.map(({ bank, ...c }) => c) };
  assert.equal(upgrade(v3).chips[4].bank, true);
  assert.deepEqual(upgrade(v3).players, v3.players);
  const counted = { ...v3, players: v3.players.map((p) => ({ ...p, count: { c5: 1 } })) };
  assert.ok(!upgrade(counted).chips[4].bank); // blues already counted as chips stay chips

  const save = (f) => run(s, { type: 'settings', settings: s.settings, chips: s.chips.map(f) });
  assert.equal(save(({ bank, ...c }) => c).chips[4].bank, true); // an older page doesn't send it
  assert.equal(countValue(save((c) => ({ ...c, bank: false })), { c5: 2 }), 10000);
  assert.throws(() => save((c) => ({ ...c, stack: 1 })), /bank only/);
});

test('each playing style adds hands to the one before', () => {
  assert.equal(HANDS.length, 169);
  assert.equal(HANDS.reduce((t, h) => t + h.ways, 0), 1326);
  const pct = STYLES.map((_, i) => Math.round(share(i) * 100));
  assert.ok(pct[0] >= 8 && pct[0] < pct[1] && pct[1] < pct[2] && pct[2] < pct[3] && pct[3] < 90, String(pct));
  // The first style to play a hand is recorded, so check that no looser style's list drops it.
  const least = (st, k, hi) => 'AKQJT98765432'.indexOf(st[k][hi] ?? ' ');
  STYLES.slice(1).forEach((st, i) => { for (const k of ['suited', 'off']) for (const hi in STYLES[i][k]) assert.ok(least(st, k, hi) >= least(STYLES[i], k, hi), `${st.name} ${k} ${hi}`); });
});
