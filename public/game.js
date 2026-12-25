// Rules of the night: the game state, every change that can be made to it, and the maths.
// Used by the page and by the Cloudflare Worker, so both always agree.

// Small blind at each level, as a multiple of the first one. The big blind is always double.
const STEPS = [1, 2, 4, 8, 12, 20, 40, 80, 120, 200];
const blindsAt = (s, level) => { const sb = round2(s.settings.blind * STEPS[Math.min(level, STEPS.length - 1)]); return [sb, round2(sb * 2)]; };
export const MAX_PLAYERS = 24;

// elapsed is play time, so it stands still during a break. `break` is set when the timer was last touched
// during one, with how much of it had gone. breakAt is the play time of the next break, and lastBreak
// that of the latest one. Breaks that come round on their own are worked out by position().
const newTimer = () => ({ running: false, elapsed: 0, startedAt: 0, break: null, breakAt: null, lastBreak: null });

export function newGame() {
  return {
    v: 5,
    // levelMin 0 keeps the blinds fixed. At bankAt a player buys out bankAmount at a time. bankAt 0 turns that off.
    // Below rebuyUnder a player can buy in for topUp more, as many times as they like.
    // Every breakEvery minutes of play there is a break of breakMin. breakEvery 0 turns that off.
    settings: { gameMin: 120, levelMin: 0, breakEvery: 60, breakMin: 5, blind: 50, rebuyUnder: 5000, topUp: 5000, bankAt: 20000, bankAmount: 5000, price: 0, symbol: '£' },
    // A chip marked `bank` only marks a buy-out. It is never bet, and never counted at the end.
    chips: [
      { id: 'c1', name: 'Green', color: '#2f9a48', value: 50, stack: 10 },
      { id: 'c2', name: 'Black', color: '#1d1b1f', value: 100, stack: 5 },
      { id: 'c3', name: 'Red', color: '#c21f2b', value: 500, stack: 8 },
      { id: 'c4', name: 'White', color: '#f7f5ee', value: 1000, stack: 5 },
      { id: 'c5', name: 'Blue', color: '#2140a8', value: 5000, stack: 0, bank: true },
    ],
    players: [],
    timer: newTimer(),
    log: [],
    nextId: 1,
  };
}

// Brings a game saved by an earlier version up to date. Anything the host had changed is kept.
export function upgrade(s, now = Date.now()) {
  if (s.v < 3) s = fromCounts(s);
  if (s.v < 4) s = withBankChip(s);
  if (s.v >= 5) return s;
  // Breaks start from the next full hour of play, so a running game's clock doesn't jump.
  const { running, elapsed, startedAt } = s.timer, every = 60 * 60000;
  const t = Math.min(s.settings.gameMin * 60000, Math.max(0, elapsed + (running ? now - startedAt : 0)));
  return {
    ...s, v: 5, settings: { ...s.settings, breakEvery: 60, breakMin: 5 },
    timer: { ...newTimer(), running, elapsed: t, startedAt: now, breakAt: (Math.floor(t / every) + 1) * every },
  };
}

function withBankChip(s) {
  // Blue became the bank marker, unless a game had already counted blues as chips.
  const marks = (c) => c.id === 'c5' && !c.stack && s.settings.bankAt && c.value === s.settings.bankAmount && !s.players.some((p) => p.count?.c5);
  return { ...s, v: 4, chips: s.chips.map((c) => (marks(c) ? { ...c, bank: true } : c)) };
}

function fromCounts(s) {
  const fresh = newGame(), o = s.settings;
  const old = [o.gameMin, o.levelMin, o.blind, o.rebuyUnder, o.bankAt, o.bankAmount, ...s.chips.map((c) => `${c.value}x${c.stack}`)].join();
  const untouched = !s.players.some((p) => p.count)
    && ['120,20,25,,,,25x8,100x8,500x4,1000x2,5000x1', '120,0,50,2500,30000,10000,50x10,100x5,500x8,1000x5,5000x0'].includes(old);
  const next = {
    ...s, v: 3,
    settings: untouched ? { ...fresh.settings, price: o.price, symbol: o.symbol } : { ...fresh.settings, ...o },
    chips: untouched ? fresh.chips : s.chips,
  };
  const stack = stackValue(next);
  next.players = s.players.map(({ buyins, ...p }) => ({ ...p, banked: p.banked || [], bought: Array.from({ length: buyins }, () => ({ paid: stack, bank: 0 })) }));
  return next;
}

const fail = (msg) => { throw new Error(msg); };
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, min, max, what) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < min || n > max) fail(`${what} must be between ${min} and ${max}.`);
  return n;
};
const whole = (v, min, max, what) => {
  const n = num(v, min, max, what);
  if (!Number.isInteger(n)) fail(`${what} must be a whole number.`);
  return n;
};

export const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((t, n) => t + n, 0));
// p.bought starts with the starting stack, then lists every buy-in. An entry's `bank` part was paid
// for with banked chips. p.banked lists every buy-out. Counters show the totals in units of
// settings.topUp and settings.bankAmount.
const cost = (b) => round2(b.paid + b.bank);
export const boughtBy = (p) => sum(p.bought.map(cost));
export const bankedBy = (p) => sum(p.banked);
export const buyInUnit = (s) => s.settings.topUp || stackValue(s);
export const buyIns = (s, p) => round2(sum(p.bought.slice(1).map(cost)) / buyInUnit(s));
export const buyOuts = (s, p) => round2(bankedBy(p) / s.settings.bankAmount);
const bankLeft = (p) => round2(bankedBy(p) - sum(p.bought.map((b) => b.bank)));

// With buy-outs off and none taken there is no bank, so its chips are ordinary ones.
export const isBankChip = (s, c) => !!c.bank && (s.settings.bankAt > 0 || s.players.some((p) => p.banked.length > 0));
export const stackValue = (s) => round2(s.chips.reduce((t, c) => t + c.value * c.stack, 0));
export const countValue = (s, count) => round2(s.chips.reduce((t, c) => t + (isBankChip(s, c) ? 0 : c.value * (count?.[c.id] || 0)), 0));

// Everything bought and not banked: the chips that should be on the table.
export const inPlay = (s) => round2(s.players.reduce((t, p) => t + boughtBy(p) - bankedBy(p), 0));

// What a player is up or down if they hold `chips` now.
export const profitOf = (p, chips) => round2(chips + bankedBy(p) - boughtBy(p));

const LAST_PLAY = 10 * 60000; // no break this close to the end

// Where the game has got to: play time so far, and the break it is in, if any.
function position(s, now) {
  const { running, elapsed, startedAt, lastBreak } = s.timer;
  const total = s.settings.gameMin * 60000, every = s.settings.breakEvery * 60000, len = s.settings.breakMin * 60000;
  let run = running ? Math.max(0, now - startedAt) : 0, t = elapsed, last = lastBreak ?? null;
  let next = every ? s.timer.breakAt ?? t + every : null;
  if (s.timer.break) {
    const left = Math.max(0, len - s.timer.break.done);
    if (run < left || !running) return { t, next, last, len, breakLeft: left - run };
    run -= left;
  }
  for (;;) {
    while (every && next <= t) next += every;
    if (!every || next > total - LAST_PLAY || t + run < next) return { t: Math.min(total, t + run), next, last, len, breakLeft: null };
    run -= next - t;
    t = last = next;
    next += every;
    if (run < len) return { t, next, last, len, breakLeft: len - run };
    run -= len;
  }
}

export function clock(s, now) {
  const { t, next: breakAt, last: lastBreak, len, breakLeft } = position(s, now);
  const { running } = s.timer, every = s.settings.breakEvery * 60000;
  const total = s.settings.gameMin * 60000;
  const hasBreak = breakAt !== null && breakAt <= total - LAST_PLAY;
  const toCome = hasBreak ? Math.floor((total - LAST_PLAY - breakAt) / every) + 1 : 0;
  const per = s.settings.levelMin * 60000 || total;
  const over = t >= total;
  const levels = Math.ceil(total / per);
  const level = Math.min(levels - 1, Math.floor(t / per));
  const levelEnd = Math.min(total, (level + 1) * per);
  return {
    onBreak: breakLeft !== null, breakLeft, breakPart: breakLeft === null ? 0 : Math.min(1, breakLeft / len), lastBreak,
    breakIn: hasBreak ? breakAt - t : null, endsIn: total - t + (breakLeft || 0) + toCome * len,
    t, total, over, level, levels, running: running && !over,
    gameLeft: total - t, levelLeft: levelEnd - t,
    levelPart: over ? 0 : (levelEnd - t) / (levelEnd - level * per),
    blinds: blindsAt(s, level),
    next: level + 1 < levels ? blindsAt(s, level + 1) : null,
  };
}

// Final table. Rank 1 picks first. Equal profit shares a rank until a draw separates it.
export function results(s) {
  const stack = stackValue(s);
  const perChip = s.settings.price && stack ? s.settings.price / stack : 0;
  const done = s.players.filter((p) => p.count);
  const rows = done.map((p) => {
    const chips = countValue(s, p.count);
    const profit = profitOf(p, chips);
    return { id: p.id, name: p.name, bought: boughtBy(p), banked: bankedBy(p), chips, profit, money: round2(profit * perChip), draw: p.draw || 0 };
  }).sort((a, b) => b.profit - a.profit || b.draw - a.draw);
  rows.forEach((r, i) => {
    const up = rows[i - 1];
    r.rank = up && up.profit === r.profit && up.draw === r.draw ? up.rank : i + 1;
  });
  for (const r of rows) r.tied = rows.some((o) => o !== r && o.rank === r.rank);
  const expected = inPlay(s);
  const counted = round2(rows.reduce((t, r) => t + r.chips, 0));
  return {
    rows, expected, counted, diff: round2(counted - expected),
    waiting: s.players.filter((p) => !p.count).map((p) => p.name),
    complete: s.players.length > 0 && done.length === s.players.length,
    ties: rows.some((r) => r.tied),
  };
}

// How things stood at the latest break, for everyone who counted up. It never touches the final count.
export function standings(s, now) {
  const { lastBreak } = clock(s, now);
  const inIt = (p) => lastBreak !== null && p.check?.at === lastBreak;
  const rows = s.players.filter(inIt).map((p) => {
    const chips = countValue(s, p.check.count);
    return { id: p.id, name: p.name, chips, profit: round2(chips + p.check.banked - p.check.bought) };
  }).sort((a, b) => b.profit - a.profit);
  rows.forEach((r, i) => { r.rank = i && rows[i - 1].profit === r.profit ? rows[i - 1].rank : i + 1; });
  const counted = sum(rows.map((r) => r.chips)), expected = sum(s.players.filter(inIt).map((p) => p.check.bought - p.check.banked));
  return { rows, counted, expected, diff: round2(counted - expected), waiting: s.players.filter((p) => !inIt(p)).map((p) => p.name) };
}

function log(s, now, msg) {
  s.log.unshift({ at: now, msg });
  s.log.length = Math.min(s.log.length, 60);
}

function player(s, id) {
  return s.players.find((p) => p.id === id) || fail('That player is no longer in the game.');
}

function checkBuyOut(s, p) {
  if (!s.settings.bankAt) fail('Buy-outs are turned off.');
  const need = Math.max(s.settings.bankAt, s.settings.bankAmount);
  if (inPlay(s) < need) fail(`Only ${inPlay(s).toLocaleString('en-GB')} is on the table, so nobody can have ${need.toLocaleString('en-GB')} to buy out from yet.`);
  if (p.banked.length >= 99) fail('That is a lot of buy-outs. 99 is the limit.');
}

const readCount = (s, count) => Object.fromEntries(s.chips.map((c) => [c.id, isBankChip(s, c) ? 0 : whole(count?.[c.id] ?? 0, 0, 9999, `${c.name} chips`)]));

export function addPlayer(s, name, now) {
  name = text(name, 20);
  if (!name) fail('Type a name first.');
  if (s.players.length >= MAX_PLAYERS) fail(`The table is full at ${MAX_PLAYERS} players.`);
  if (s.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) fail(`There is already a ${name} at the table.`);
  const p = { id: 'p' + s.nextId++, name, bought: [{ paid: stackValue(s), bank: 0 }], banked: [], count: null, draw: 0 };
  s.players.push(p);
  log(s, now, `${name} sat down with ${stackValue(s)}`);
  return p;
}

// The host can always buy players in and bank their chips, and can make other players bankers too.
export const isBanker = (s, who) => who.host || !!s.players.find((p) => p.id === who.playerId)?.banker;

// `who` is { host: boolean, playerId: string | null }. Returns a changed copy, or throws with a message to show.
export function apply(state, op, who, now) {
  const s = structuredClone(state);
  const host = () => who.host || fail('Only the host can do that.');
  const banker = () => isBanker(s, who) || fail('Only a banker can do that.');
  const mine = (id) => who.host || (id && who.playerId === id) || fail('You can only change your own chips.');
  const t = s.timer;
  const freeze = () => {
    const at = position(s, now);
    Object.assign(t, { elapsed: at.t, startedAt: now, breakAt: at.next, lastBreak: at.last, break: at.breakLeft === null ? null : { done: at.len - at.breakLeft } });
  };
  // A buy-in or buy-out put right during a break counts towards that break's leaderboard too.
  const recheck = (p) => { const c = clock(s, now); if (c.onBreak && p.check?.at === c.lastBreak) Object.assign(p.check, { bought: boughtBy(p), banked: bankedBy(p) }); };

  switch (op?.type) {
    case 'start':
      host();
      if (clock(s, now).over) fail('The game has ended. Add time or reset the timer.');
      if (!t.running) { t.running = true; t.startedAt = now; }
      break;
    case 'pause':
      host(); freeze(); t.running = false;
      break;
    case 'break': // the host can start or end one at any time
      host();
      if (op.on) {
        const c = clock(s, now);
        if (c.over) fail('The game has ended.');
        if (!c.t && !t.running) fail('Start the timer first.');
        if (c.onBreak) fail('It’s already a break.');
        freeze();
        t.break = { done: 0 };
        t.lastBreak = t.elapsed;
        t.breakAt = s.settings.breakEvery ? t.elapsed + s.settings.breakEvery * 60000 : null;
      } else {
        if (!clock(s, now).onBreak) fail('The break is already over.');
        freeze();
        t.break = null;
      }
      t.running = true;
      log(s, now, op.on ? 'The host started a break' : 'The host ended the break');
      break;
    case 'breakTime': { // a longer or shorter break this time only. `done` goes below 0 for a longer one
      host();
      const c = clock(s, now), left = c.breakLeft + whole(op.min, -60, 60, 'Minutes') * 60000;
      if (!c.onBreak) fail('The break is already over.');
      if (left > 60 * 60000) fail('An hour is the longest break.');
      freeze();
      t.break = left > 0 ? { done: s.settings.breakMin * 60000 - left } : null;
      break;
    }
    case 'nudge':
      host(); freeze();
      if (s.settings.levelMin) t.elapsed = Math.max(0, t.elapsed - whole(op.min, -60, 60, 'Minutes') * 60000);
      else s.settings.gameMin = Math.min(720, Math.max(1, s.settings.gameMin + whole(op.min, -60, 60, 'Minutes')));
      break;
    case 'level': {
      host(); freeze();
      if (!s.settings.levelMin) fail('The blinds are fixed.');
      const per = s.settings.levelMin * 60000;
      const c = clock(s, now);
      t.break = null;
      const to = c.over && op.by < 0 ? c.levels - 1 : c.level + (op.by < 0 ? -1 : 1);
      t.elapsed = Math.min(c.total, Math.max(0, to * per));
      break;
    }
    case 'extend':
      host(); freeze();
      s.settings.gameMin = Math.min(720, s.settings.gameMin + whole(op.min, 1, 120, 'Extra time'));
      break;
    case 'resetTimer':
      host(); s.timer = newTimer();
      s.players.forEach((p) => { p.check = null; });
      break;
    case 'add':
      host(); addPlayer(s, op.name, now);
      break;
    case 'rename': {
      host();
      const p = player(s, op.id), name = text(op.name, 20);
      if (!name) fail('Type a name first.');
      if (s.players.some((o) => o !== p && o.name.toLowerCase() === name.toLowerCase())) fail(`There is already a ${name} at the table.`);
      p.name = name;
      break;
    }
    case 'banker': {
      host();
      const p = player(s, op.id);
      p.banker = !!op.on;
      log(s, now, p.banker ? `${p.name} is now a banker` : `${p.name} is no longer a banker`);
      break;
    }
    case 'remove': {
      host();
      const p = player(s, op.id);
      s.players = s.players.filter((o) => o !== p);
      log(s, now, `${p.name} was removed`);
      break;
    }
    case 'adjust': { // the - and + either side of a player's buy-ins or buy-outs
      banker();
      const p = player(s, op.id), out = op.what === 'out', word = out ? 'buy-out' : 'buy-in';
      if (op.by < 0) {
        let left = out ? s.settings.bankAmount : buyInUnit(s);
        const list = out ? p.banked : p.bought, keep = out ? 0 : 1;
        if (list.length <= keep) fail(`${p.name} has no ${word}s to take off.`);
        while (left > 0 && list.length > keep) {
          const last = list.pop(), size = out ? last : cost(last);
          if (size > left) list.push(out ? round2(size - left) : { paid: round2(size - left), bank: 0 });
          left = round2(left - size);
        }
        if (inPlay(s) < 0) fail('That would leave less than nothing on the table. Take off a buy-out first.');
      } else if (out) {
        checkBuyOut(s, p);
        p.banked.push(s.settings.bankAmount);
      } else {
        if (p.bought.length >= 99) fail('That is a lot of buy-ins. 99 is the limit.');
        p.bought.push({ paid: buyInUnit(s), bank: 0 });
      }
      log(s, now, `${p.name} ${op.by < 0 ? 'had a' : 'took a'} ${word}${op.by < 0 ? ' taken off' : ''}, now ${out ? buyOuts(s, p) : buyIns(s, p)}`);
      recheck(p);
      s.players.forEach((o) => { o.draw = 0; });
      break;
    }
    // 'buyin' and 'bank' are from before the counters. Pages opened back then still send them.
    case 'buyin': {
      banker();
      const p = player(s, op.id);
      if (op.by < 0) {
        if (p.bought.length < 2) fail(`${p.name} has not bought back in.`);
        const { paid, bank } = p.bought.pop();
        log(s, now, `${p.name}'s last buy-in of ${round2(paid + bank)} was undone`);
      } else {
        const amount = round2(num(op.amount, 0.01, 1e9, 'Amount'));
        if (p.bought.length >= 99) fail('That is a lot of buy-ins. 99 is the limit.');
        const bank = Math.min(Math.max(0, bankLeft(p)), amount);
        p.bought.push({ paid: round2(amount - bank), bank });
        p.count = null;
        log(s, now, `${p.name} bought ${amount} more${bank ? `, ${bank} of it from the bank` : ''}`);
      }
      recheck(p);
      s.players.forEach((o) => { o.draw = 0; });
      break;
    }
    case 'bank': {
      banker();
      const p = player(s, op.id);
      if (op.by < 0) {
        if (!p.banked.length) fail(`${p.name} has nothing banked.`);
        if (bankLeft(p) < p.banked.at(-1)) fail(`${p.name} has already used that to buy back in.`);
        log(s, now, `${p.name} took ${p.banked.pop()} back out of the bank`);
      } else {
        checkBuyOut(s, p);
        p.banked.push(s.settings.bankAmount);
        log(s, now, `${p.name} banked ${s.settings.bankAmount}`);
      }
      p.count = null;
      recheck(p);
      s.players.forEach((o) => { o.draw = 0; });
      break;
    }
    case 'count': {
      mine(op.id);
      const p = player(s, op.id);
      if (op.count === null) p.count = null;
      else {
        p.count = readCount(s, op.count);
        log(s, now, `${p.name} counted ${countValue(s, p.count)} in chips`);
      }
      s.players.forEach((o) => { o.draw = 0; });
      break;
    }
    case 'check': { // the optional count-up at a break
      mine(op.id);
      const p = player(s, op.id), { lastBreak } = clock(s, now);
      if (lastBreak === null) fail('There hasn’t been a break yet.');
      p.check = op.count === null ? null : { at: lastBreak, count: readCount(s, op.count), bought: boughtBy(p), banked: bankedBy(p) };
      break;
    }
    case 'draw': {
      host();
      const order = Array.isArray(op.order) ? op.order : [];
      for (const r of results(s).rows) if (r.tied) player(s, r.id).draw = order.indexOf(r.id) + 1;
      log(s, now, 'Ties were settled by a random draw');
      break;
    }
    case 'settings': {
      host(); freeze();
      const o = op.settings || {}, before = stackValue(s), was = s.settings;
      s.settings = {
        gameMin: whole(o.gameMin, 1, 720, 'Game length'),
        levelMin: whole(o.levelMin || 0, 0, 240, 'Minutes per blind level'),
        // Pages opened before breaks existed don't send these two.
        breakEvery: whole((o.breakEvery ?? was.breakEvery) || 0, 0, 720, 'Minutes between breaks'),
        breakMin: whole(o.breakMin ?? was.breakMin, 1, 60, 'Break length'),
        blind: round2(num(o.blind, 0.01, 1000000, 'First small blind')),
        rebuyUnder: round2(num(o.rebuyUnder || 0, 0, 1e9, 'Buy back in under')),
        topUp: round2(num(o.topUp, 0.01, 1e9, 'One buy-in')),
        bankAt: round2(num(o.bankAt || 0, 0, 1e9, 'Buy out at')),
        bankAmount: round2(num(o.bankAmount, 0.01, 1e9, 'One buy-out')),
        price: round2(num(o.price || 0, 0, 100000, 'Buy-in price')),
        symbol: text(o.symbol, 3) || '£',
      };
      if (s.settings.breakEvery !== was.breakEvery) t.breakAt = s.settings.breakEvery ? t.elapsed + s.settings.breakEvery * 60000 : null;
      if (!Array.isArray(op.chips) || !op.chips.length || op.chips.length > 10) fail('Use between 1 and 10 chip colours.');
      const ids = new Set(), old = s.chips;
      s.chips = op.chips.map((c) => {
        const name = text(c.name, 14) || fail('Every chip needs a colour name.');
        if (!/^#[0-9a-f]{6}$/i.test(c.color)) fail(`Pick a colour for the ${name} chip.`);
        let id = /^c\d{1,6}$/.test(c.id) && !ids.has(c.id) ? c.id : null;
        while (!id || ids.has(id)) id = 'c' + (100 + s.nextId++);
        ids.add(id);
        // Pages opened before bank chips existed don't send `bank`, so leave it as it was.
        const bank = !!(c.bank ?? old.find((x) => x.id === id)?.bank), stack = whole(c.stack || 0, 0, 500, `${name} per buy-in`);
        if (bank && stack) fail(`${name} is bank only, so it can't be in the starting stack.`);
        return { id, name, color: c.color, value: round2(num(c.value, 0.01, 1000000, `${name} value`)), stack, bank };
      });
      if (!stackValue(s)) fail('A buy-in needs at least one chip in it.');
      // Starting stacks follow a changed buy-in. Later top-ups stay as they were.
      s.players.forEach((p) => { p.draw = 0; if (p.bought[0].paid === before) p.bought[0].paid = stackValue(s); });
      break;
    }
    case 'newGame': {
      host();
      const fresh = newGame();
      fresh.settings = s.settings; fresh.chips = s.chips; fresh.nextId = s.nextId;
      fresh.players = s.players.map((p) => ({ ...p, bought: [{ paid: stackValue(s), bank: 0 }], banked: [], count: null, check: null, draw: 0 }));
      return fresh;
    }
    default:
      fail('Unknown action.');
  }
  return s;
}
