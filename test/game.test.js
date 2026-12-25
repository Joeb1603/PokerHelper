import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, results, stackValue, clock, upgrade, bankedBy, boughtBy, buyIns, buyOuts, inPlay, countValue, standings } from '../public/game.js';
import { STYLES, RANGES, HANDS, share, levelOf } from '../public/tips.js';

const H = { host: true, playerId: null };
const run = (s, ...ops) => ops.reduce((g, op) => apply(g, op, H, 0), s);
const chips = [['c1', 1, 10], ['c2', 5, 8], ['c3', 10, 5], ['c4', 25, 4], ['c5', 100, 0]]
  .map(([id, value, stack]) => ({ id, value, stack, name: id, color: '#123456' }));
const table = () => run({ ...newGame(), chips, settings: { ...newGame().settings, breakEvery: 0, levelMin: 20, blind: 25 } }, ...['Ann', 'Bo', 'Cy'].map((name) => ({ type: 'add', name })));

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

test('opening hands loosen with each style and with fewer players', () => {
  assert.equal(HANDS.length, 169);
  assert.equal(HANDS.reduce((t, h) => t + h.ways, 0), 1326);
  // A hand records only the tightest range it is in, so check that no looser range drops anything.
  const least = (c) => ' AKQJT98765432'.indexOf(c === '-' ? ' ' : c);
  for (const r of RANGES) assert.match(r, /^[2-9] [2-9TJQ-]{12} [2-9TJQK-]{12}$/);
  RANGES.slice(1).forEach((r, i) => [...r].forEach((c, k) => assert.ok(least(c) >= least(RANGES[i][k]), `range ${i + 2}`)));
  const pct = (n) => STYLES.map((_, i) => Math.round(share(i, n) * 100));
  assert.deepEqual(pct(6), [10, 22, 42, 67]);
  for (let n = 2; n <= 10; n++) {
    const p = pct(n);
    assert.ok(p[0] < p[1] && p[1] < p[2] && p[2] < p[3], `${n}: ${p}`);
    if (n > 2) pct(n - 1).forEach((v, i) => assert.ok(v >= p[i], `${n}: ${p}`));
  }
  assert.deepEqual([pct(0), pct(1), pct(24)], [pct(6), pct(6), pct(10)]);
  const ace = HANDS.find((h) => h.hi === 'A' && h.lo === '9' && !h.suited);
  assert.deepEqual([levelOf(ace, 3), levelOf(ace, 10)], [1, 3]);
});

const M = 60000;
const playing = () => apply(run(newGame(), { type: 'add', name: 'Ann' }, { type: 'add', name: 'Bo' }), { type: 'start' }, H, 0);

test('a break comes round every hour of play and holds the clock', () => {
  const s = run(playing(), { type: 'nudge', min: 60 }); // three hours
  const at = (m) => clock(s, m * M);
  assert.deepEqual([at(59).onBreak, at(59).breakIn, at(59).endsIn], [false, M, 131 * M]);
  assert.deepEqual([at(62).onBreak, at(62).t, at(62).breakLeft, at(62).endsIn], [true, 60 * M, 3 * M, 128 * M]);
  assert.deepEqual([at(66).onBreak, at(66).t, at(66).breakIn], [false, 61 * M, 59 * M]);
  assert.equal(at(127).onBreak, true);
  assert.deepEqual([at(189).over, at(190).over], [false, true]);
  // Touching the timer at any point gives the same answer afterwards.
  for (const m of [30, 61, 64, 70, 126]) {
    const p = apply(apply(s, { type: 'pause' }, H, m * M), { type: 'start' }, H, m * M);
    for (const later of [m, 63, 100, 128, 150]) if (later >= m) assert.deepEqual(clock(p, later * M), at(later), `${m} then ${later}`);
  }
  assert.equal(clock(playing(), 119 * M).onBreak, false);
});

test('the host can start and end a break whenever', () => {
  let s = apply(playing(), { type: 'break', on: true }, H, 50 * M);
  assert.deepEqual([clock(s, 52 * M).onBreak, clock(s, 52 * M).t], [true, 50 * M]);
  assert.equal(clock(s, 56 * M).t, 51 * M); // it ends by itself if nobody ends it
  assert.equal(clock(s, 65 * M).onBreak, false); // and the hourly one moves back
  assert.throws(() => apply(s, { type: 'break', on: true }, H, 51 * M), /already/);
  assert.throws(() => apply(s, { type: 'break', on: false }, { host: false, playerId: 'p1' }, 51 * M), /Only the host/);
  s = apply(s, { type: 'break', on: false }, H, 51 * M);
  assert.deepEqual([clock(s, 52 * M).onBreak, clock(s, 52 * M).t], [false, 51 * M]);
  s = apply(playing(), { type: 'break', on: false }, H, 61 * M); // the hourly one can be cut short too
  assert.deepEqual([clock(s, 62 * M).onBreak, clock(s, 62 * M).t], [false, 61 * M]);
  const off = { ...s, settings: { ...s.settings, breakEvery: 0 } };
  assert.equal(clock(apply(off, { type: 'break', on: true }, H, 70 * M), 71 * M).onBreak, true);
  assert.throws(() => run(newGame(), { type: 'break', on: true }), /Start the timer/);
});

test('counting up at a break leaves the final count alone', () => {
  let s = playing();
  const check = (id, c4, m = 61) => { s = apply(s, { type: 'check', id, count: { c4 } }, H, m * M); };
  assert.throws(() => check('p1', 1, 30), /been a break/);
  check('p1', 15);
  assert.deepEqual(standings(s, 61 * M).waiting, ['Bo']);
  check('p2', 10);
  assert.equal(results(s).rows.length, 0);
  assert.deepEqual(standings(s, 61 * M).rows.map((r) => [r.name, r.rank, r.profit]), [['Ann', 1, 5000], ['Bo', 2, 0]]);
  assert.equal(standings(s, 61 * M).diff, 5000);
  s = apply(s, { type: 'adjust', id: 'p2', what: 'in', by: 1 }, H, 62 * M); // the missed buy-in
  assert.equal(standings(s, 62 * M).diff, 0);
  s = apply(s, { type: 'adjust', id: 'p2', what: 'in', by: 1 }, H, 80 * M); // later ones don't change it
  assert.equal(standings(s, 80 * M).rows[1].profit, -5000);
  s = apply(s, { type: 'break', on: true }, H, 90 * M);
  assert.equal(standings(s, 90 * M).rows.length, 0);
  assert.equal(run(s, { type: 'newGame' }).players[0].check, null);
});

test('a game running before breaks existed keeps its clock', () => {
  const { breakEvery, breakMin, ...settings } = playing().settings;
  const v4 = { ...playing(), v: 4, settings, timer: { running: true, elapsed: 0, startedAt: 0 } };
  for (const m of [40, 70, 130]) assert.equal(clock(upgrade(v4, m * M), m * M).t, Math.min(120, m) * M);
  assert.equal(clock(upgrade(v4, 40 * M), 61 * M).onBreak, true);
  assert.equal(clock(upgrade(v4, 70 * M), 80 * M).onBreak, false);
  const s = upgrade(v4, 0);
  assert.equal(run(s, { type: 'settings', settings, chips: s.chips }).settings.breakEvery, 60); // sent by an older page
});

test('the host can lengthen or shorten the break that is on', () => {
  const by = (s, min, m) => apply(s, { type: 'breakTime', min }, H, m * M);
  let s = by(by(playing(), 1, 61), 1, 61); // the hourly break, 4 minutes left
  assert.deepEqual([clock(s, 61 * M).breakLeft, clock(s, 66 * M).onBreak, clock(s, 68 * M).t], [6 * M, true, 61 * M]);
  assert.equal(s.settings.breakMin, 5);
  s = by(s, -1, 62);
  assert.equal(clock(s, 62 * M).breakLeft, 4 * M);
  s = by(s, -1, 65.5); // under a minute left, so play starts
  assert.deepEqual([clock(s, 65.5 * M).onBreak, clock(s, 66.5 * M).t], [false, 61 * M]);
  assert.throws(() => by(s, 1, 66), /already over/);
  assert.throws(() => by(playing(), 60, 61), /An hour/);
  assert.throws(() => apply(playing(), { type: 'breakTime', min: 1 }, { host: false, playerId: 'p1' }, 61 * M), /Only the host/);
});
