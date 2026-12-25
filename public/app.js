import { newGame, apply, clock, results, standings, stackValue, countValue, profitOf, bankedBy, boughtBy, buyInUnit, buyIns, buyOuts, isBanker, isBankChip, upgrade } from './game.js';
import { drawTips } from './tips.js';
import qrcode from './qrcode.js';
import { MODE } from './config.js';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const signed = (n, pre = '') => (n > 0 ? '+' : n < 0 ? '−' : '') + pre + fmt(Math.abs(n));
const short = (n) => (n >= 1000 && n % 100 === 0 ? fmt(n / 1000) + 'k' : fmt(n));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const mem = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

let store = null; // the current game: { state, you, taken, code, online, now(), op(), send() }

/* ---------- one-screen game, kept on this device ---------- */

function deviceStore() {
  const saved = mem.get('poker-night');
  if (saved?.state) { saved.state = upgrade(saved.state); mem.set('poker-night', saved); }
  let touched = false, cloud = null, busy = false, dirty = false;
  const s = {
    state: saved?.state || newGame(), you: { host: true, playerId: null }, taken: [], locked: {}, code: null, online: true,
    now: () => Date.now(),
    op(op) {
      try { s.state = apply(s.state, op, s.you, Date.now()); } catch (e) { toast(e.message); return false; }
      touched = true;
      mem.set('poker-night', { at: Date.now(), state: s.state });
      push(); render();
      return true;
    },
  };
  // On claude.ai a second copy goes in the page's own database, in case this browser forgets.
  async function push() {
    dirty = true;
    if (!cloud || busy) return;
    busy = true;
    while (dirty) {
      dirty = false;
      try { await cloud.set({ at: Date.now(), json: JSON.stringify(s.state) }); } catch { break; }
    }
    busy = false;
  }
  (async () => {
    const db = await window.claude?.use?.('db');
    if (!db) return;
    const doc = db.doc('games/current');
    const snap = await doc.get();
    const d = snap.exists ? snap.data() : null;
    if (d && !touched && d.at > (saved?.at || 0)) { s.state = upgrade(JSON.parse(d.json)); mem.set('poker-night', { at: d.at, state: s.state }); render(); }
    cloud = doc;
    if (touched) push();
  })().catch(() => {});
  return s;
}

/* ---------- a room shared between phones ---------- */

function roomStore(code) {
  const key = 'room-' + code;
  let ws, offset = 0, tries = 0, closed = false, waiting = null, closing = false;
  const s = {
    state: null, you: { host: false, playerId: null }, taken: [], locked: {}, code, online: false, asked: !!mem.get(key)?.hostOnly,
    now: () => Date.now() + offset,
    send(msg) {
      if (!s.online) { toast('Not connected right now. Try again in a moment.'); return false; }
      closing = msg.t === 'close';
      ws.send(JSON.stringify(msg));
      expect(closing ? '' : 'That didn’t go through. Try again.');
      return true;
    },
    op: (op) => s.send({ t: 'op', op }),
    wake() {
      if (closed) return;
      if (ws.readyState === WebSocket.CLOSED) connect();
      else if (s.online && !waiting) { ws.send('ping'); expect(''); }
    },
    leave() { closed = true; clearTimeout(waiting); ws.close(); },
  };
  // A phone that was locked or in another app can come back with a connection that looks open but is dead,
  // so everything sent has to be answered. If nothing comes back, connect again.
  function expect(msg) {
    clearTimeout(waiting);
    waiting = setTimeout(() => {
      waiting = null;
      if (closed) return;
      const dead = ws;
      s.online = false;
      connect();
      dead.close();
      if (msg) toast(msg);
    }, 3000);
  }
  function connect() {
    const sock = ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/rooms/${code}/ws`);
    sock.onopen = () => sock.send(JSON.stringify({ t: 'hello', ...mem.get(key) }));
    sock.onmessage = (e) => {
      if (sock !== ws) return;
      clearTimeout(waiting); waiting = null;
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data);
      if (m.t === 'error') {
        closing = false;
        const line = dlg.open && dlg.querySelector('.err'); // in the dialog itself, where a phone's keyboard can't hide it
        if (line) line.textContent = m.msg; else toast(m.msg);
        return;
      }
      if (m.t === 'seat') return mem.set(key, { ...mem.get(key), seat: m.seat, ...(m.host && { host: m.host }) });
      offset = m.now - Date.now();
      tries = 0;
      Object.assign(s, { state: m.state, you: m.you, taken: m.taken, locked: m.locked || {}, online: true });
      if (s.first) { s.send({ t: 'sit', ...s.first }); s.first = null; } // the name given when starting the room
      mem.set('last-room', code);
      render();
      if (closing) s.send({ t: 'close' }); // asked for on a connection that turned out to be dead
    };
    sock.onclose = (e) => {
      if (closed || sock !== ws) return;
      s.online = false;
      if (e.code === 4004 || e.code === 4005) {
        closed = true;
        mem.set('last-room', null);
        mem.set(key, null);
        return home(e.code === 4005 ? `The game in room ${code} has ended and the room is closed.` :`There is no room ${code}. Check the letters with the host.`);
      }
      $('offline').hidden = false;
      setTimeout(() => s.wake(), Math.min(8000, 500 * 2 ** tries++));
    };
  }
  connect();
  return s;
}

function enter(code) {
  store?.leave?.();
  history.replaceState(null, '', '?room=' + code);
  $('main').innerHTML = '<p class="wait">Finding your seat…</p>';
  store = roomStore(code);
}
setInterval(() => { if (document.visibilityState === 'visible') store?.wake?.(); }, 20000);

/* ---------- drawing ---------- */

// Only touches the page when the markup really changed, and keeps keyboard focus.
const drawn = new Map();
function put(id, html) {
  const el = $(id);
  if (!el || (drawn.get(id) === html && el.dataset.drawn)) return;
  const focus = el.contains(document.activeElement) ? document.activeElement.id : null;
  const typed = [...el.querySelectorAll('input[id]')].map((i) => [i.id, i.value]);
  const open = el.querySelector('details')?.open;
  el.innerHTML = html;
  el.dataset.drawn = 1;
  drawn.set(id, html);
  for (const [i, v] of typed) if ($(i)) $(i).value = v;
  if (open && el.querySelector('details')) el.querySelector('details').open = true;
  if (focus) $(focus)?.focus();
}

const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return r * .3 + g * .59 + b * .11 > 165; };
function chipSvg(c) {
  const mark = light(c.color) ? '#23408f' : '#fff4e2';
  const label = fmt(c.value);
  return `<svg class="chip" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="52" r="47" fill="#0004"/><circle cx="50" cy="49" r="47" fill="${c.color}" stroke="#0003" stroke-width="1.5"/>
<circle cx="50" cy="49" r="41" fill="none" stroke="${mark}" stroke-width="12" stroke-dasharray="16 26.93" stroke-dashoffset="8"/><circle cx="50" cy="49" r="29" fill="none" stroke="${mark}" stroke-width="2"/>
<text x="50" y="50" text-anchor="middle" dominant-baseline="central" font-family="'Alfa Slab One',Rockwell,serif" font-size="${label.length > 4 ? 17 : label.length > 2 ? 20 : 26}" fill="${mark}">${esc(label)}</text></svg>`;
}

// The timer is a poker chip dressed for Christmas. Its ring of fairy lights goes out as time runs down.
const LIGHTS = 24;
const around = (n, r, draw) => Array.from({ length: n }, (_, i) => `<g transform="rotate(${i * 360 / n} 200 200) translate(200 ${200 - r})">${draw(i)}</g>`).join('');
const leaf = 'M0 0C3-7 8-5 10-11 14-7 18-9 21-13 23-7 28-6 33-5 29-1 29 3 31 7 25 5 21 7 18 11 14 6 9 8 6 9 6 4 3 2 0 0Z';
const holly = `<g transform="translate(0 3)"><path d="${leaf}" transform="rotate(-14)" fill="#58b368"/><path d="${leaf}" transform="scale(-1 1) rotate(-14)" fill="#3f9a5f"/><path d="M4-1 26-7M-4-1-26-7" stroke="#0e5a43" stroke-width="1.5"/>
<circle cx="-5" cy="1" r="6" fill="#d3202f"/><circle cx="6" cy="1" r="6" fill="#d3202f"/><circle cy="-8" r="6" fill="#ee3a48"/><path d="M-7-1h1M4-1h1M-2-10h1" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></g>`;
const bulb = (i) => { const c = ['#ffc94d', '#ff5a5f', '#7fe0a0', '#8cc8ff'][i % 4]; return `<g class="bulb"><circle class="glow" r="13" fill="${c}"/><ellipse rx="5.5" ry="7.5" fill="${c}"/><path d="M-2.5-9.5h5" stroke="#c9b48a" stroke-width="4"/></g>`; };
const tree = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})"><path d="M-3 0h6v8h-6z" fill="#6b3f2a"/><path d="M0-44 12-26H7L17-12H10L21 2H-21L-10-12H-17L-7-26H-12Z" fill="#2f8f5b"/><path d="M0-44 12-26 5-28 0-25-5-28-12-26Z" fill="#fff"/></g>`;
const clockSvg = `<svg viewBox="0 -44 400 456" role="img" aria-label="Game timer">
<defs><pattern id="cane" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(38)"><path d="M0 0h22v22H0z" fill="#fff4e2"/><path d="M0 0h10v22H0z" fill="#d3202f"/></pattern><clipPath id="disc"><circle cx="200" cy="200" r="137"/></clipPath></defs>
<circle cx="200" cy="212" r="196" fill="#4b0612"/><circle cx="200" cy="200" r="196" fill="#0e5a43"/>
<circle cx="200" cy="200" r="174" fill="none" stroke="url(#cane)" stroke-width="44" stroke-dasharray="66 116.21" stroke-dashoffset="124.1"/>
<circle cx="200" cy="200" r="194" fill="none" stroke="#fff4e2" stroke-width="3"/>
<g transform="rotate(30 200 200)">${around(6, 174, () => holly)}</g>
<circle cx="200" cy="200" r="152" fill="#093f30"/>
<g clip-path="url(#disc)">${tree(138, 298, .62)}${tree(262, 300, .7)}<path d="M50 306Q120 282 200 298T350 292V345H50Z" fill="#fff"/><path d="M50 318Q150 298 230 312T350 306V345H50Z" fill="#d9ecec"/></g>
<circle cx="200" cy="200" r="137" fill="none" stroke="#1d6b50" stroke-width="3"/><g id="ring">${around(LIGHTS, 137, bulb)}</g>
<text id="t-top" class="small" x="200" y="126" font-size="19"></text><text id="t-main" x="200" y="200" font-size="68"></text>
<text id="t-blinds" x="200" y="243" font-size="30"></text><text id="t-next" class="small" x="200" y="271" font-size="17"></text>
<g transform="translate(92 48) rotate(-34)"><path d="M-62 4C-56-44-26-84 22-82 58-80 84-54 92-20 72-40 58-44 50-40 60-26 64-10 62 4Z" fill="#d3202f"/><path d="M50-40C60-26 64-10 62 4H34C38-14 32-46 22-60 34-58 44-50 50-40Z" fill="#a81523"/>
<rect x="-74" y="-6" width="148" height="30" rx="15" fill="#fff"/><path d="M-60 18H60" stroke="#d9ecec" stroke-width="6" stroke-linecap="round"/><circle cx="93" cy="-12" r="17" fill="#fff"/><path d="M82-3a15 15 0 0 0 20 2" fill="none" stroke="#d9ecec" stroke-width="5" stroke-linecap="round"/></g></svg>`;

let tipsFor; // tells the Tips section how many people are playing
function render() {
  const { state: s, you, code } = store;
  if (!s) return;
  $('offline').hidden = store.online;
  if (!$('clock')) {
    drawn.clear();
    $('main').innerHTML = `<section class="clock" id="clock" aria-label="Timer">${clockSvg}<p id="t-end"></p><div class="controls" id="controls"></div></section>
<div class="stack"><section class="paper mine" id="mine" hidden></section><section class="paper" id="break" hidden></section><section class="paper" id="players"></section></div>
<section class="guide" id="guide"></section><section class="guide" id="rules"></section><section class="paper" id="order"></section><section class="paper" id="tips"></section>`;
    tipsFor = drawTips($('tips'));
  }
  // The longer the player list, the more of the chip guide and rules move out from under it.
  $('main').className = `table ${you.host ? 'host' : 'guest'} ${s.players.length > 5 ? 'many' : s.players.length > 3 ? 'some' : 'few'}`;
  tipsFor(s.players.length);
  const stack = stackValue(s), r = results(s), c = clock(s, store.now()), over = c.over;
  const me = s.players.find((p) => p.id === you.playerId), o = s.settings;
  const banker = isBanker(s, you);
  const unit = buyInUnit(s), stacks = stack / unit;
  const totals = (p) => `${fmt(boughtBy(p))} bought${bankedBy(p) ? `, ${fmt(bankedBy(p))} out` : ''}`;
  const counter = (p, what, label, n) => `<span class="counter" role="group" aria-label="${label} for ${esc(p.name)}"><span>${label}</span><button data-do="adjust" data-id="${p.id}" data-what="${what}" data-by="-1" id="${what}-less-${p.id}" aria-label="One fewer"${n ? '' : ' disabled'}>−</button><b>${fmt(n)}</b><button data-do="adjust" data-id="${p.id}" data-what="${what}" data-by="1" id="${what}-more-${p.id}" aria-label="One more">+</button></span>`;

  put('nav', [
    code && `<button data-do="invite" id="b-invite">QR code, room ${code}</button>`,
    `<button data-do="sound" id="b-sound" aria-pressed="${soundOn()}">Sound ${soundOn() ? 'on' : 'off'}</button>`,
    you.host && '<button data-do="settings" id="b-settings">Chips and settings</button>',
    !code && MODE === 'room' && '<button data-do="home" id="b-home">Leave</button>',
  ].filter(Boolean).join(''));

  put('controls', !you.host ? '' : over
    ? '<button data-do="extend" id="b-extend" class="go">Play 15 more minutes</button><button data-do="resetTimer" data-confirm="Tap again to reset" id="b-reset">Reset timer</button>'
    : c.onBreak ? `<button data-do="break" id="b-break" class="go">End break</button><button data-do="${s.timer.running ? 'pause' : 'start'}" id="b-run">${s.timer.running ? 'Pause break' : 'Resume break'}</button>${[-1, 1].map((m) => `<button data-do="breakTime" data-min="${m}" id="b-break-${m < 0 ? 'less' : 'more'}">${signed(m)} min</button>`).join('')}`
    : `<button data-do="${s.timer.running ? 'pause' : 'start'}" id="b-run" class="go">${s.timer.running ? 'Pause' : s.timer.elapsed ? 'Resume' : 'Start timer'}</button>
${[-1, 1].map((d) => d * (o.levelMin ? 1 : 5)).map((m) => `<button data-do="nudge" data-min="${m}" id="b-${m < 0 ? 'less' : 'more'}">${signed(m)} min</button>`).join('')}
${s.timer.running || c.t ? '<button data-do="break" data-on="1" id="b-break">Start a break</button>' : ''}
${o.levelMin ? '<button data-do="level" data-by="-1" id="b-back">Back a level</button><button data-do="level" data-by="1" id="b-next">Next level</button>' : ''}`);

  const mine = $('mine');
  mine.hidden = !code || you.host; // the host's own row has every button already
  if (mine.hidden) { /* nothing to draw */ } else if (me) {
    const profit = me.count && profitOf(me, countValue(s, me.count));
    put('mine', `<h2>${esc(me.name)}</h2><p class="big">${plural(buyIns(s, me), 'extra buy-in')}${o.bankAt || me.banked.length ? `<br>${plural(buyOuts(s, me), 'buy-out')}` : ''}</p><p class="note">${fmt(boughtBy(me))} bought with your starting ${fmt(stack)}${money(s, boughtBy(me))}${bankedBy(me) ? `, ${fmt(bankedBy(me))} bought out` : ''}${me.count ? `. You counted ${fmt(countValue(s, me.count))}, so ${signed(profit)}.` : ''}</p>
<p class="note" style="margin-top:10px">${me.banker ? 'You’re a banker. Use the buttons by each name below.' : `To buy in or out, see ${['the host', ...s.players.filter((p) => p.banker).map((p) => esc(p.name))].join(' or ')}.`}</p>
<div class="acts"><button data-do="count" data-id="${me.id}" id="m-count" class="go">${c.onBreak ? 'Count up for the break' : me.count ? 'Change my count' : 'Count my chips'}</button></div><div class="links"><button class="plain" data-do="stand">Not ${esc(me.name)}? Switch</button><button class="plain" data-do="password" data-id="${me.id}">${store.locked[me.id] ? 'Change password' : 'Add a password'}</button></div>`);
  } else {
    put('mine', `<h2>You’re watching</h2><p class="note">Playing too? Say who you are, so you can count your chips here.</p><div class="acts"><button data-do="who" id="b-who" class="go">Choose your name</button></div>`);
  }

  // During a break this invites a count-up. Afterwards the result stays, folded away, until people do their final counts.
  const b = standings(s, store.now()), board = $('break');
  board.hidden = over || !(c.onBreak || (b.rows.length && !r.rows.length));
  if (!board.hidden) {
    const list = `<ol class="order">${b.rows.map((x) => `<li><span class="rank">${x.rank}</span><span><b>${esc(x.name)}</b><small>${fmt(x.chips)} in chips</small></span><span class="profit">${signed(x.profit)}</span></li>`).join('')}</ol>`;
    put('break', !c.onBreak ? `<details class="stood"><summary>Who was winning at the break</summary>${list}</details>` : `<h2>Break time</h2><p class="note">Want to see who’s winning? ${me ? 'Count your chips' : code && !you.host ? 'Sit down and count your chips' : `Tap “Count chips” by a name${code ? ', or let people count on their phones' : ''}`}. It’s optional, and it isn’t your final count.</p>
${b.rows.length && b.waiting.length ? `<p class="note">Not counted: ${b.waiting.map(esc).join(', ')}</p>` : ''}
${b.rows.length && !b.waiting.length && b.diff ? `<p class="warn">The counts add up to ${fmt(b.counted)}, but ${fmt(b.expected)} should be on the table. That is ${fmt(Math.abs(b.diff))} too ${b.diff > 0 ? 'much' : 'little'}, so check for a miscount or a missed buy-in.</p>` : ''}${b.rows.length ? list : ''}`);
  }

  const total = s.players.reduce((t, p) => t + boughtBy(p), 0), banked = s.players.reduce((t, p) => t + bankedBy(p), 0);
  put('players', `<div class="head"><h2>${s.players.length ? plural(s.players.length, 'player') : 'Who’s playing?'}</h2><p class="note">${total ? `${fmt(total - banked)} on the table in total${banked ? `, ${fmt(banked)} bought out` : ''}${money(s, total)}` : `Everyone starts with ${fmt(stack)}${money(s, stack)}`}</p></div>
<ul class="players">${s.players.map((p) => `<li><span class="who"><span class="name"><b>${esc(p.name)}${p.id === you.playerId ? ' (you)' : ''}</b>${you.host ? `<button data-do="edit" data-id="${p.id}" id="e-${p.id}" aria-label="Edit ${esc(p.name)}">Edit</button>` : ''}</span><span class="note">${banker ? '' : `${plural(buyIns(s, p), 'extra buy-in')}${o.bankAt || p.banked.length ? `, ${plural(buyOuts(s, p), 'buy-out')}` : ''}<br>`}${totals(p)}${p.count ? `, counted ${fmt(countValue(s, p.count))}` : ''}${p.banker ? ', banker' : ''}</span></span>${banker ? `<span class="acts">${you.host ? `<button data-do="count" data-id="${p.id}" id="c-${p.id}" aria-label="Count chips for ${esc(p.name)}">Count chips</button>` : ''}${counter(p, 'in', 'Extra buy-ins', buyIns(s, p))}${o.bankAt || p.banked.length ? counter(p, 'out', 'Buy-outs', buyOuts(s, p)) : ''}</span>` : ''}</li>`).join('')}</ul>
${you.host ? '<form data-form="add" class="add"><input id="add-name" maxlength="20" placeholder="Add a player" aria-label="Player name" autocomplete="off"><button class="go">Add</button></form>' : s.players.length ? '' : '<p class="note">Nobody has sat down yet.</p>'}`);

  const banks = s.chips.filter((c) => isBankChip(s, c)), bankNames = banks.map((c) => esc(c.name)).join(' and ');
  put('guide', `<div class="head"><h2>What the chips are worth</h2><p>Starting stack: ${s.chips.filter((c) => c.stack).map((c) => `${c.stack} ${esc(c.name.toLowerCase())}`).join(', ')}</p></div>
<ul>${s.chips.map((c) => `<li>${chipSvg(c)}<span><b>${fmt(c.value)}</b>${esc(c.name)}${isBankChip(s, c) ? '<small>Bank only</small>' : ''}</span></li>`).join('')}</ul>${banks.length ? `<p class="bank">${bankNames} chips are for the bank only, not for betting.</p>` : ''}`);

  put('rules', `<h2>House rules</h2><ol class="rules">${[
    `${o.rebuyUnder ? `Under ${fmt(o.rebuyUnder)}? You can buy` : 'You can buy'} in for ${fmt(unit)}. ${stacks > 1 && Number.isInteger(stacks) ? `If you’re out, buy in ${stacks === 2 ? 'twice' : `${stacks} times`} for ${fmt(stack)}. ` : ''}Do it as often as you like.`,
    o.bankAt && `On ${fmt(o.bankAt)} or more? Buy out ${fmt(o.bankAmount)} at a time until you’re under. ${banks.length ? `Swap it for ${bankNames.toLowerCase()} chips, which you keep but never bet.` : 'It counts towards your profit.'}`,
    o.levelMin ? `Blinds start at ${fmt(o.blind)} / ${fmt(o.blind * 2)} and go up every ${o.levelMin} minutes.` : `Blinds stay at ${fmt(o.blind)} / ${fmt(o.blind * 2)} all game.`,
    o.breakEvery && `Take a ${o.breakMin} minute break every ${o.breakEvery === 60 ? 'hour' : `${o.breakEvery} minutes`}. Counting up then is optional.`,
    'When time runs out, play three more hands, then count up. Your profit is chips left, plus buy-outs, minus everything you bought. Most profit picks a present first.',
  ].filter(Boolean).map((x) => `<li>${x}</li>`).join('')}</ol>`);

  put('order', `<div class="head"><h2>${r.complete ? 'Present order' : 'Who picks a present first?'}</h2></div>${!r.rows.length
    ? '<p class="note">When you stop playing, everyone counts their chips. The most profit after buy-ins picks first.</p>'
    : `${r.complete ? '' : `<p class="note">Still to count: ${r.waiting.map(esc).join(', ')}</p>`}
${r.complete && r.diff ? `<p class="warn">The counts add up to ${fmt(r.counted)}, but ${fmt(r.expected)} should be on the table. That is ${fmt(Math.abs(r.diff))} too ${r.diff > 0 ? 'much' : 'little'}, so check for a miscount or a missed buy-in${banked ? ' or buy-out' : ''}.</p>` : ''}
${r.complete && r.ties ? `<p class="warn">Some players tied. ${you.host ? '<button data-do="draw" id="b-draw">Draw at random</button>' : 'The host can draw at random.'}</p>` : ''}
<ol class="order">${r.rows.map((x) => `<li class="${r.complete && x.rank === 1 && !x.tied ? 'first' : ''}"><span class="rank">${r.complete ? x.rank : '–'}</span><span><b>${esc(x.name)}</b><small>${r.complete && x.rank === 1 ? (x.tied ? 'Tied for first pick. ' : 'Picks first. ') : ''}${fmt(x.chips)} left${x.banked ? ` and ${fmt(x.banked)} bought out` : ''} from ${fmt(x.bought)} bought</small></span><span class="profit">${signed(x.profit)}${s.settings.price ? `<small>${signed(x.money, esc(s.settings.symbol))}</small>` : ''}</span></li>`).join('')}</ol>`}
${s.log.length ? `<details><summary>What happened</summary><ul class="log">${s.log.map((l) => `<li><span class="note">${time(l.at)}</span> ${esc(l.msg)}</li>`).join('')}</ul></details>` : ''}`);
  if (you.host && r.complete && !allIn) $('order').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  allIn = r.complete;
  if (dlg.open && dlg.querySelector('[data-who]')) { if (you.playerId) dlg.close(); else if ($('who-list')) drawWho(); }
  else if (code && !you.playerId && !store.asked && !dlg.open) whoDialog();
  tick();
}
let allIn = true; // whether every count was in at the last draw

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const money = (s, n) => (s.settings.price ? ` (${esc(s.settings.symbol)}${fmt(n / stackValue(s) * s.settings.price)})` : '');
const mmss = (ms) => { const t = Math.ceil(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };

let heard = null; // last level this screen announced
function tick() {
  if (!store?.state || !$('ring')) return;
  const c = clock(store.state, store.now());
  const set = (id, v) => { if ($(id).textContent !== v) $(id).textContent = v; };
  set('t-top', c.onBreak ? 'Break' : c.over ? 'Time’s up' : c.levels > 1 ? `Level ${c.level + 1} of ${c.levels}` : 'Time left');
  set('t-main', c.onBreak ? mmss(c.breakLeft) : c.over ? 'Last 3' : mmss(c.levelLeft));
  $('t-main').setAttribute('font-size', !c.over && (c.onBreak ? c.breakLeft : c.levelLeft) >= 3600000 ? 54 : 68);
  set('t-blinds', c.onBreak ? 'Grab a drink' : c.over ? '' : `${fmt(c.blinds[0])} / ${fmt(c.blinds[1])}`);
  set('t-next', c.onBreak ? (c.running ? `Back at ${time(Date.now() + c.breakLeft)}` : 'Paused') : c.over ? 'hands, then count up' : c.next ? `Next blinds ${fmt(c.next[0])} / ${fmt(c.next[1])}` : c.levels > 1 ? 'Final level' : 'Blinds, all game');
  set('t-end', c.over ? 'Play three last hands, then everyone count your chips.' : c.running ? `${c.breakIn !== null && !c.onBreak ? `Break at ${time(Date.now() + c.breakIn)}. ` : ''}Game ends at ${time(Date.now() + c.endsIn)}` : `${c.t ? 'Paused' : 'Not started'}, ${mmss(c.gameLeft)} of play left`);
  const lit = Math.ceil((c.onBreak ? c.breakPart : c.levelPart) * LIGHTS);
  if ($('ring').dataset.lit !== String(lit)) {
    $('ring').dataset.lit = lit;
    [...$('ring').children].forEach((g, i) => g.firstChild.classList.toggle('off', i < LIGHTS - lit));
  }
  const at = c.over ? 'over' : c.onBreak ? 'break' : c.level;
  if (heard !== null && at !== heard) {
    if (c.over || c.running) chime(c.over);
    render_later();
  }
  heard = at;
}
const render_later = () => queueMicrotask(render);
setInterval(tick, 250);

/* ---------- sound and staying awake ---------- */

let audio;
const soundOn = () => mem.get('sound') ?? !!store?.you.host;
function chime(end) {
  if (!soundOn()) return;
  try { navigator.vibrate?.(end ? [400, 150, 400, 150, 800] : [250, 100, 250]); } catch { /* not supported */ }
  if (!audio) return;
  (end ? [784, 659, 523, 784, 659, 523] : [659, 784, 1047]).forEach((f, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .28;
    o.frequency.value = f; o.type = 'triangle';
    g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.5, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + 1);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 1.05);
  });
}
let lock;
async function awake() {
  if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed here */ }
}
addEventListener('pointerdown', () => {
  try { audio ??= new AudioContext(); audio.resume(); } catch { /* no sound */ }
  awake();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { store?.wake?.(); awake(); tick(); } });
addEventListener('pageshow', () => store?.wake?.());

/* ---------- dialogs ---------- */

let toastTimer;
function toast(msg, undo) {
  const el = $('toast');
  el.textContent = msg;
  if (undo) { const b = document.createElement('button'); b.textContent = 'Undo'; b.onclick = () => { undo(); el.hidden = true; }; el.append(b); }
  (dlg.open ? dlg : document.body).append(el); // a modal dialog covers everything outside it
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 4500);
}

const dlg = $('dlg');
function show(html) { document.body.append($('toast')); dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; }
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
dlg.addEventListener('close', () => document.body.append($('toast')));

function countDialog(id) {
  const s = store.state, p = s.players.find((x) => x.id === id), banks = s.chips.filter((c) => isBankChip(s, c));
  // During a break this is the optional count-up. At any other time it is the final count.
  const { onBreak, lastBreak } = clock(s, store.now()), type = onBreak ? 'check' : 'count';
  const had = onBreak ? (p.check?.at === lastBreak ? p.check.count : null) : p.count;
  show(`<form data-form="count" data-id="${id}" data-type="${type}"><h2 id="dlg-title">${id === store.you.playerId ? 'Count your chips' : `Count ${esc(p.name)}’s chips`}</h2><p class="note">How many of each colour?${banks.length ? ` Leave out ${banks.map((c) => esc(c.name.toLowerCase())).join(' and ')} chips, because buy-outs are already added.` : ''}${onBreak ? ' This is just for the break leaderboard. You’ll count again at the end.' : ''}</p>
<ul class="counts">${s.chips.filter((c) => !banks.includes(c)).map((c) => `<li>${chipSvg(c)}<span class="nm"><b>${esc(c.name)}</b><span class="note" data-sub="${c.id}"></span></span><span class="step"><button type="button" data-do="step" data-by="-1" data-for="n-${c.id}" aria-label="One fewer ${esc(c.name)}">−</button><input id="n-${c.id}" data-chip="${c.id}" type="number" inputmode="numeric" min="0" max="9999" step="1" value="${had?.[c.id] || ''}" placeholder="0" aria-label="${esc(c.name)} chips"><button type="button" data-do="step" data-by="1" data-for="n-${c.id}" aria-label="One more ${esc(c.name)}">+</button></span></li>`).join('')}</ul>
<div class="foot"><p class="sum" id="sum" style="flex:1 1 200px"></p>${had ? `<button type="button" data-do="uncount" data-type="${type}" data-id="${id}">Clear count</button>` : ''}<button type="button" data-do="close">Cancel</button><button class="go">Save count</button></div></form>`);
  sumCount(id);
}
const readCount = () => Object.fromEntries([...dlg.querySelectorAll('[data-chip]')].map((i) => [i.dataset.chip, Number(i.value) || 0]));
function sumCount(id) {
  const s = store.state, p = s.players.find((x) => x.id === id);
  if (!p) return dlg.close();
  const count = readCount(), got = countValue(s, count);
  for (const c of s.chips) { const el = dlg.querySelector(`[data-sub="${c.id}"]`); if (el) el.textContent = count[c.id] ? fmt(c.value * count[c.id]) : `${fmt(c.value)} each`; }
  $('sum').textContent = `Total ${fmt(got)}, ${bankedBy(p) ? `plus ${fmt(bankedBy(p))} bought out, ` : ''}profit ${signed(profitOf(p, got))}`;
}

// The password itself never leaves this device. The server gets a key made from it, which it hashes again.
const passInput = (label, fill) => `<div><label for="pass">${label}</label><div class="pw"><input id="pass" type="password" maxlength="64" autocomplete="${fill}" autocapitalize="off" autocorrect="off" spellcheck="false"><button type="button" data-do="peek" aria-label="Show password">Show</button></div></div>`;
// Without a password anyone can pick a name, from any phone. Only the host's brings anything back with it.
const passField = (host, label = 'Password, if you want one') => `${passInput(label, 'new-password')}<p class="note">It stops anyone else picking your name${host ? ', and brings your host controls back on another device' : ''}. Don’t use one from anywhere else.</p>`;
async function keyFrom(password, salt) {
  const enc = new TextEncoder(), raw = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 200000 }, raw, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function newLock() {
  const password = $('pass').value, salt = crypto.randomUUID();
  return password ? { salt, key: await keyFrom(password, salt) } : undefined;
}

function startDialog() {
  show(`<form data-form="start"><h2 id="dlg-title">Start a room</h2><label>Your name<input id="host-name" maxlength="20" autocomplete="off"></label><p class="note">Leave it empty if you’re only hosting.</p>${passField(true)}
<div class="foot"><button type="button" data-do="close">Cancel</button><button class="go">Start</button></div></form>`);
}
function unlockDialog(id) {
  const { name } = store.state.players.find((p) => p.id === id);
  show(`<form data-form="unlock" data-id="${id}" data-who><h2 id="dlg-title">Are you ${esc(name)}?</h2>${passInput('Password', 'off')}<p class="err" role="alert"></p><p class="note">Forgotten it? The host can remove it or set a new one, using Edit by your name.</p>
<div class="foot"><button type="button" data-do="who">Back</button><button class="go">That’s me</button></div></form>`);
  $('pass').focus();
}
function passwordDialog(id) {
  const { name } = store.state.players.find((p) => p.id === id), on = store.locked[id], own = id === store.you.playerId;
  show(`<form data-form="lock" data-id="${id}"><h2 id="dlg-title">${own ? (on ? 'Change your password' : 'Add a password') : `${on ? 'New password' : 'Password'} for ${esc(name)}`}</h2>${own ? passField(store.you.host, 'New password') : `${passInput('New password', 'off')}<p class="note">Tell ${esc(name)} what it is, because it can’t be looked up later.${on ? ' Their old one will stop working.' : ''}</p>`}
<div class="foot">${on && own ? `<button type="button" data-do="unlock" data-id="${id}">Remove password</button>` : ''}<button type="button" data-do="close">Cancel</button><button class="go">Save</button></div></form>`);
}

// Asked once when a phone or screen comes into a room without a seat.
function whoDialog() {
  store.asked = true;
  show(`<div class="col" data-who><h2 id="dlg-title">Who are you?</h2><div id="who-list"></div>
<form data-form="sit"><label for="sit-name" id="who-new"></label><input id="sit-name" maxlength="20" placeholder="Your name" autocomplete="off">${passField(store.you.host)}<p class="err" role="alert"></p><button class="go">Join</button></form>
<div class="foot"><button type="button" data-do="notme">${store.you.host ? 'Just hosting' : 'Just watching'}</button></div></div>`);
  drawWho();
}
function drawWho() {
  const { state: { players }, taken, locked } = store;
  put('who-list', players.length ? `<p class="note">Tap your name if you’re already in the game.</p><div class="names">${players.map((p) => `<button type="button" data-do="claim" data-id="${p.id}" id="claim-${p.id}"${taken.includes(p.id) && !locked[p.id] ? ` data-confirm="Tap again if you’re ${esc(p.name)}"` : ''}>${esc(p.name)}${locked[p.id] ? '<small>Needs password</small>' : ''}</button>`).join('')}</div>` : '');
  $('who-new').textContent = players.length ? 'Or add yourself as a new player' : 'Add yourself to the game';
}

function editDialog(id) {
  const p = store.state.players.find((x) => x.id === id);
  show(`<form data-form="rename" data-id="${id}"><h2 id="dlg-title">${esc(p.name)}</h2><label>Name<input id="edit-name" maxlength="20" value="${esc(p.name)}" autocomplete="off"></label>
<div class="acts" style="flex-wrap:wrap">${p.banker || store.taken.includes(id) ? `<button type="button" data-do="banker" data-id="${id}" data-on="${p.banker ? '' : 1}">${p.banker ? 'Stop being a banker' : 'Make a banker'}</button>` : ''}<button type="button" data-do="remove" data-id="${id}" data-confirm="Tap again to remove">Remove from game</button>${id === store.you.playerId ? '<button type="button" data-do="stand">This isn’t me</button>' : ''}</div>
${store.code ? `<div class="lock"><p><b>Password</b> <span class="note">${store.locked[id] ? 'Set. It can’t be viewed, only replaced or removed.' : 'None, so anyone can pick this name.'}</span></p><div class="acts"><button type="button" data-do="password" data-id="${id}">${store.locked[id] ? 'Set a new password' : 'Set a password'}</button>${store.locked[id] ? `<button type="button" data-do="unlock" data-id="${id}" data-confirm="Tap again to remove it">Remove password</button>` : ''}</div></div>` : ''}
<div class="foot"><button type="button" data-do="close">Cancel</button><button class="go">Save name</button></div></form>`);
}

const chipRow = (c) => `<li data-id="${esc(c.id)}"><input type="color" value="${c.color}" aria-label="Chip colour"><label>Colour name<input data-k="name" maxlength="14" value="${esc(c.name)}" autocomplete="off"></label><button type="button" data-do="dropchip" aria-label="Remove this chip">✕</button><label>Worth<input data-k="value" type="number" inputmode="decimal" min="0.01" step="any" value="${c.value}"></label><label>Starting<input data-k="stack" type="number" inputmode="numeric" min="0" step="1" value="${c.stack}"></label><label class="tick"><input data-bank type="checkbox" ${c.bank ? 'checked' : ''}>Bank only, not for betting</label></li>`;
function settingsDialog() {
  const { settings: o, chips } = store.state;
  const field = (id, label, v, more = '') => `<label>${label}<input id="set-${id}" type="number" min="0" step="any" inputmode="decimal" value="${v}" ${more}></label>`;
  show(`<form data-form="settings" novalidate><h2 id="dlg-title">Chips and settings</h2>
<div class="opt"><label class="tick"><input id="set-rising" type="checkbox" ${o.levelMin ? 'checked' : ''}>Blinds go up during the game</label><div class="fields">${field('levelMin', 'Every, minutes', o.levelMin || 20)}</div></div>
<div class="opt"><label class="tick"><input id="set-banking" type="checkbox" ${o.bankAt ? 'checked' : ''}>Big stacks buy out</label><div class="fields">${field('bankAt', 'At this many or more', o.bankAt || 20000)}${field('bankAmount', 'One buy-out is worth', o.bankAmount)}</div></div>
<div class="opt"><label class="tick"><input id="set-breaks" type="checkbox" ${o.breakEvery ? 'checked' : ''}>Take breaks</label><div class="fields">${field('breakEvery', 'Every, minutes', o.breakEvery || 60)}${field('breakMin', 'Break length, minutes', o.breakMin)}</div></div>
<ul class="chipset" id="chipset">${chips.map(chipRow).join('')}</ul><div class="acts"><button type="button" data-do="addchip">Add a chip colour</button></div><p class="sum" id="setsum"></p>
<div class="fields">${field('gameMin', 'Game length, minutes', o.gameMin)}${field('blind', 'Small blind', o.blind)}${field('rebuyUnder', 'Can buy in when under', o.rebuyUnder)}${field('topUp', 'One buy-in is worth', buyInUnit(store.state))}${field('price', 'Price to play, 0 for fun', o.price)}<label>Currency<input id="set-symbol" maxlength="3" value="${esc(o.symbol)}"></label></div>
<div class="acts" style="flex-wrap:wrap"><button type="button" data-do="resetTimer" data-confirm="Tap again to reset">Reset timer</button><button type="button" data-do="newGame" data-confirm="Tap again to wipe buy-ins and counts">New game, same players</button>${store.code ? '<button type="button" data-do="closeRoom" data-confirm="Tap again to close it for everyone">Close room</button>' : ''}</div>
<div class="foot"><button type="button" data-do="close">Cancel</button><button class="go">Save</button></div></form>`);
  sumSettings();
}
const readChips = () => [...$('chipset').children].map((li) => ({ id: li.dataset.id, color: li.querySelector('[type=color]').value, bank: li.querySelector('[data-bank]').checked, ...Object.fromEntries([...li.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.value])) }));
const sumSettings = () => { $('setsum').textContent = `Everyone starts with ${fmt(readChips().reduce((t, c) => t + c.value * c.stack, 0))}`; };

function inviteDialog() {
  const url = `${location.origin}/?room=${store.code}`;
  const qr = qrcode(0, 'M');
  qr.addData(url); qr.make();
  show(`<div class="join"><h2 id="dlg-title">Join the table</h2><p>Scan this, or go to <b>${esc(location.host)}</b> and type the code.</p>${qr.createSvgTag({ scalable: true, margin: 8 })}<p class="big">${store.code}</p>
<div class="acts" style="flex-wrap:wrap;justify-content:center"><button data-do="copy" data-text="${esc(url)}">Copy join link</button>${mem.get('room-' + store.code)?.host ? `<button data-do="copy" data-text="${esc(`${url}#host=${mem.get('room-' + store.code)?.host}`)}">Copy host link for another device</button>` : ''}<button data-do="leave">Leave room</button>${store.you.host || mem.get('room-' + store.code)?.host ? '<button data-do="closeRoom" data-confirm="Tap again to close it for everyone">Close room</button>' : ''}<button data-do="close" class="go">Done</button></div></div>`);
}

function home(msg = '') {
  store?.leave?.();
  store = null; heard = null; drawn.clear();
  if (dlg.open) dlg.close();
  $('offline').hidden = true;
  history.replaceState(null, '', location.pathname);
  $('nav').innerHTML = '';
  delete $('nav').dataset.drawn;
  const last = mem.get('last-room');
  $('main').className = '';
  $('main').innerHTML = `<div class="home"><section class="paper"><h2>Join a game</h2><form data-form="join"><input id="code" maxlength="4" placeholder="CODE" aria-label="Room code" autocomplete="off" autocapitalize="characters" spellcheck="false"><p class="err" role="alert">${esc(msg)}</p><button class="go">Join</button></form>${last ? `<button data-do="rejoin" data-code="${esc(last)}">Go back to room ${esc(last)}</button>` : ''}</section>
<section class="paper"><h2>Host a game</h2><p>Runs the timer and buy-ins from this screen. Everyone else joins on their phone.</p><button class="go" data-do="host">Start a room</button></section>
<button class="plain" data-do="solo">No phones? Run it all on this screen</button></div>`;
}

/* ---------- taps ---------- */

const actions = {
  start: () => store.op({ type: 'start' }),
  pause: () => store.op({ type: 'pause' }),
  break: (d) => store.op({ type: 'break', on: !!d.on }),
  breakTime: (d) => store.op({ type: 'breakTime', min: Number(d.min) }),
  nudge: (d) => store.op({ type: 'nudge', min: Number(d.min) }),
  level: (d) => store.op({ type: 'level', by: Number(d.by) }),
  extend: () => store.op({ type: 'extend', min: 15 }),
  resetTimer: () => { if (store.op({ type: 'resetTimer' }) && dlg.open) dlg.close(); },
  newGame: () => { if (store.op({ type: 'newGame' })) dlg.close(); },
  adjust: (d) => store.op({ type: 'adjust', id: d.id, what: d.what, by: Number(d.by) }),
  banker: (d) => { if (store.op({ type: 'banker', id: d.id, on: !!d.on })) dlg.close(); },
  remove: (d) => { if (store.op({ type: 'remove', id: d.id })) dlg.close(); },
  password: (d) => passwordDialog(d.id),
  peek: (d, el) => {
    const show = $('pass').type === 'password';
    $('pass').type = show ? 'text' : 'password';
    el.textContent = show ? 'Hide' : 'Show';
    el.setAttribute('aria-label', `${el.textContent} password`);
    $('pass').focus();
  },
  unlock: (d) => { if (store.send({ t: 'lock', id: d.id })) dlg.close(); },
  claim: (d) => store.locked[d.id] ? unlockDialog(d.id) : store.send({ t: 'sit', id: d.id, takeOver: 'confirm' in d }),
  who: whoDialog,
  notme: () => { if (store.you.host) mem.set('room-' + store.code, { ...mem.get('room-' + store.code), hostOnly: true }); dlg.close(); },
  stand: () => { store.asked = false; if (store.send({ t: 'stand' }) && dlg.open) dlg.close(); },
  count: (d) => countDialog(d.id),
  uncount: (d) => { if (store.op({ type: d.type, id: d.id, count: null })) dlg.close(); },
  edit: (d) => editDialog(d.id),
  draw: () => {
    const ids = store.state.players.map((p) => p.id);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    store.op({ type: 'draw', order: ids });
  },
  step: (d) => { const i = $(d.for); i.value = Math.min(9999, Math.max(0, (Number(i.value) || 0) + Number(d.by))); i.dispatchEvent(new Event('input', { bubbles: true })); },
  settings: settingsDialog,
  addchip: () => { if ($('chipset').children.length < 10) $('chipset').insertAdjacentHTML('beforeend', chipRow({ id: 'new', name: '', color: '#7b3fa0', value: 10000, stack: 0 })); },
  dropchip: (d, el) => { el.closest('li').remove(); sumSettings(); },
  invite: inviteDialog,
  sound: () => { mem.set('sound', !soundOn()); render(); chime(false); },
  copy: async (d) => { try { await navigator.clipboard.writeText(d.text); toast('Copied.'); } catch { toast(d.text); } },
  close: () => dlg.close(),
  closeRoom: () => store.send({ t: 'close' }),
  leave: () => home(),
  home: () => home(),
  solo: () => { store = deviceStore(); $('main').innerHTML = ''; render(); },
  rejoin: (d) => enter(d.code),
  host: startDialog,
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  if (b.dataset.confirm && !b.classList.contains('armed')) {
    const label = b.textContent;
    b.classList.add('armed'); b.textContent = b.dataset.confirm;
    setTimeout(() => { b.classList.remove('armed'); b.textContent = label; }, 3000);
    return;
  }
  actions[b.dataset.do](b.dataset, b);
});

document.addEventListener('input', (e) => {
  const f = e.target.closest('form')?.dataset;
  if (f?.form === 'count') sumCount(f.id);
  if (f?.form === 'settings') sumSettings();
});

const forms = {
  add: () => { const i = $('add-name'), name = i.value; if (store.op({ type: 'add', name })) { $('add-name').value = ''; $('add-name').focus(); } },
  sit: async () => { const name = $('sit-name').value.trim(); if (name) store.send({ t: 'sit', name, lock: await newLock() }); else toast('Type your name first.'); },
  start: async (d, form) => {
    const name = $('host-name').value.trim(), go = form.querySelector('.go');
    if (!name && $('pass').value) return toast('Add your name to use a password.');
    go.disabled = true;
    try {
      const lock = await newLock();
      const res = await fetch('/api/rooms', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      mem.set('room-' + body.code, { host: body.host });
      enter(body.code);
      store.asked = true;
      if (name) store.first = { name, lock };
      inviteDialog(); // the QR code is the first thing a new room needs
    } catch { go.disabled = false; toast('Could not start a room. Check the connection and try again.'); }
  },
  unlock: async (d) => store.send({ t: 'sit', id: d.id, key: await keyFrom($('pass').value, store.locked[d.id] || '') }),
  lock: async (d) => { const lock = await newLock(); if (!lock) return toast('Type a password first.'); if (store.send({ t: 'lock', id: d.id, lock })) { dlg.close(); toast('Password saved.'); } },
  count: (d) => { if (store.op({ type: d.type, id: d.id, count: readCount() })) dlg.close(); },
  rename: (d) => { if (store.op({ type: 'rename', id: d.id, name: $('edit-name').value })) dlg.close(); },
  settings: () => {
    const settings = Object.fromEntries(['gameMin', 'levelMin', 'breakEvery', 'breakMin', 'blind', 'rebuyUnder', 'topUp', 'bankAt', 'bankAmount', 'price', 'symbol'].map((k) => [k, $('set-' + k).value]));
    if (!$('set-rising').checked) settings.levelMin = 0;
    if (!$('set-banking').checked) settings.bankAt = 0;
    if (!$('set-breaks').checked) settings.breakEvery = 0;
    const op = { type: 'settings', settings, chips: readChips() };
    try { apply(store.state, op, store.you, store.now()); } catch (err) { return toast(err.message); } // check before closing
    if (store.op(op)) dlg.close();
  },
  join: () => { const code = $('code').value.trim().toUpperCase(); if (/^[A-Z]{4}$/.test(code)) enter(code); else toast('The code is 4 letters.'); },
};
document.addEventListener('submit', (e) => { e.preventDefault(); forms[e.target.dataset.form](e.target.dataset, e.target); });

/* ---------- start ---------- */

const room = new URLSearchParams(location.search).get('room')?.toUpperCase();
if (MODE === 'device') { store = deviceStore(); render(); }
else if (/^[A-Z]{4}$/.test(room || '')) {
  const host = location.hash.match(/^#host=(\w+)$/)?.[1];
  if (host) mem.set('room-' + room, { ...mem.get('room-' + room), host });
  enter(room);
} else home();
