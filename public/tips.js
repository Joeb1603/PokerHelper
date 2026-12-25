// The Tips section: hand rankings and which opening hands to play. It is drawn once, and after that only the
// grid follows the live game, so whatever someone has open stays open.

const RANKS = 'AKQJT98765432';
const NAMES = { A: 'ace', K: 'king', Q: 'queen', J: 'jack', T: '10' };
const nameOf = (r) => NAMES[r] || r;
const at = (r) => RANKS.indexOf(r);

export const STYLES = [
  { name: 'Tight', text: 'Wait for strong hands. You fold a lot, but you’re often ahead when you do play.' },
  { name: 'Normal', text: 'Good cards, plus some that work well together. Start here if you’re not sure.' },
  { name: 'Loose', text: 'See more flops and have more fun. Be ready to fold when the flop misses you.' },
  { name: 'Wild', text: 'Play almost anything. Great fun, and it will probably cost you a few buy-ins.' },
];

// Ranges from tightest to loosest. Each plays everything the one before it does. A range is its lowest pair,
// then the lowest partner it plays with each high card from ace down to 3, first for cards of the same suit
// and then for different suits. A dash means none.
export const RANGES = [
  '8 JQ---------- K-----------', // about 5% of hands
  '7 TJJ--------- Q-----------',
  '7 TTTT-------- JQ----------',
  '5 8TTT9------- JJ----------',
  '3 499998------ TJJ---------',
  '2 29999876---- TTTT--------', // about 22%
  '2 268887765--- 8TTT9-------',
  '2 2467776554-- 59999-------',
  '2 2257766544-- 289998------',
  '2 22256654433- 2588887-----', // about 51%
  '2 22234544333- 23788776----',
  '2 222222222222 225777765---',
  '2 222222222222 2225666544--',
  '2 222222222222 22223454333-', // about 89%
];

// The range each style plays, by how many people are at the table. The fewer there are, the less
// likely it is that someone has a strong hand, so weaker cards are worth playing.
const PLAYS = {
  2: [8, 11, 13, 14], 3: [6, 9, 12, 14], 4: [5, 8, 11, 13], 5: [4, 7, 10, 13], 6: [3, 6, 9, 12],
  7: [3, 5, 8, 11], 8: [2, 5, 7, 10], 9: [1, 4, 7, 10], 10: [1, 4, 6, 9],
};
const USUAL = 6; // until at least two people have sat down
export const seats = (players) => (players < 2 ? USUAL : Math.min(10, players));

const inRange = (range, { hi, lo, pair, suited }) => {
  const [lowPair, same, mixed] = range.split(' ');
  if (pair) return at(hi) <= at(lowPair);
  const least = (suited ? same : mixed)[at(hi)];
  return least !== '-' && at(lo) <= at(least);
};

// All 169 starting hands, row by row. Same suit is above the diagonal of pairs, different suits below.
// `range` counts from 1, the tightest that plays the hand, and is Infinity if none does. `ways` is how many
// of the 1,326 possible two-card deals make it.
export const HANDS = [...RANKS].flatMap((a, row) => [...RANKS].map((b, col) => {
  const suited = col > row, pair = row === col, [hi, lo] = suited ? [a, b] : [b, a];
  const hand = { hi, lo, suited, pair, ways: pair ? 6 : suited ? 4 : 12 };
  return { ...hand, range: RANGES.findIndex((r) => inRange(r, hand)) + 1 || Infinity };
}));
// The first style that plays a hand at this size of table, or STYLES.length if none does.
export const levelOf = (hand, players) => { const n = PLAYS[seats(players)].findIndex((r) => hand.range <= r); return n < 0 ? STYLES.length : n; };
export const share = (style, players) => HANDS.reduce((t, h) => t + (levelOf(h, players) <= style ? h.ways : 0), 0) / 1326;

// Cards after the | don't make the hand. They only break ties.
const RANKINGS = [
  ['Royal flush', 'As Ks Qs Js Ts', '10 to ace, all one suit. Unbeatable.'],
  ['Straight flush', '9h 8h 7h 6h 5h', 'Five in a row, all one suit.'],
  ['Four of a kind', 'Qs Qh Qc Qd | 7s', 'All four of one card.'],
  ['Full house', 'Ks Kh Kd 4c 4s', 'Three of one card and two of another.'],
  ['Flush', 'Ad Jd 8d 6d 2d', 'Any five of one suit.'],
  ['Straight', '9c 8d 7s 6h 5c', 'Five in a row, any suits. An ace can be high or low.'],
  ['Three of a kind', '8s 8h 8d | Kc 3s', 'Three of one card.'],
  ['Two pair', 'Jh Jc 5s 5d | Ah', 'Two of one card and two of another.'],
  ['Pair', 'As Ad | 9c 6h 3s', 'Two of one card.'],
  ['High card', 'Ks | Jd 8c 5h 2s', 'None of the above, so your highest card counts.'],
];
const SUITS = { s: ['♠', 'spades'], h: ['♥', 'hearts'], d: ['♦', 'diamonds'], c: ['♣', 'clubs'] };
const cards = (list) => {
  const [made, rest = ''] = list.split(' | ');
  const draw = (cls) => ([r, s]) => `<span class="card ${s} ${cls}">${r === 'T' ? 10 : r}<i>${SUITS[s][0]}\uFE0E</i></span>`;
  const spoken = list.replace(' |', '').split(' ').map(([r, s]) => `${nameOf(r)} of ${SUITS[s][1]}`).join(', ');
  return `<span class="cards" role="img" aria-label="${spoken}">${made.split(' ').map(draw('')).join('')}${rest ? rest.split(' ').map(draw('spare')).join('') : ''}</span>`;
};

const label = (h) => h.hi + h.lo + (h.pair ? '' : `<small>${h.suited ? 's' : 'o'}</small>`);
const describe = (h, players) => {
  const level = levelOf(h, players);
  const cap = (t) => t[0].toUpperCase() + t.slice(1);
  const what = h.pair ? `Pair of ${nameOf(h.hi)}${h.hi === '6' ? 'es' : 's'}` : `${cap(nameOf(h.hi))} and ${nameOf(h.lo)}, ${h.suited ? 'same suit' : 'different suits'}`;
  const who = level === 0 ? 'Every style plays it.' : level < STYLES.length - 1 ? `Played from ${STYLES[level].name} upwards.` : level === STYLES.length - 1 ? 'Only Wild plays it.' : 'Even Wild folds it.';
  return `<b>${what}.</b> ${who}`;
};

const html = `<details class="tips"><summary><h2>Tips</h2></summary>
<details><summary>What beats what</summary>
<p class="note">1 is the best. Make your best five cards from your two and the five on the table. Faded cards only break ties.</p>
<ol class="ranks">${RANKINGS.map(([name, list, text], i) => `<li>${cards(list)}<span><b>${i + 1}. ${name}</b><span class="note">${text}</span></span></li>`).join('')}</ol></details>
<details><summary>Which opening hands to play</summary>
<div class="opening"><div><div class="styles" role="group" aria-label="Playing style">${STYLES.map((st, i) => `<button type="button" data-style="${i}">${st.name}</button>`).join('')}</div>
<label class="tick"><input type="checkbox" class="adjust">Adjust for room size</label>
<p class="table-size"></p>
<p class="style-text" aria-live="polite"></p>
<ul class="key"><li class="new"></li><li class="in"></li><li class="out">Fold</li></ul></div>
<div class="half"><p>Same suit (s) ↗</p><div class="grid" role="img" aria-label="Grid of all 169 starting hands">${HANDS.map((h, i) => `<span data-hand="${i}">${label(h)}</span>`).join('')}</div><p>↙ Different suits (o)</p></div>
<div class="help"><p class="picked" aria-live="polite">Tap any hand to see what it is.</p>
<p class="note">These are the two cards you’re dealt in Texas Hold’em. Pairs run down the middle. T is a 10.</p>
<p class="note"><b>s</b> means both cards are the same suit, and <b>o</b> means different suits (offsuit). J6s and J6o are two separate hands. Same suit is a bit stronger, because you can make a flush.</p>
<p class="note">With fewer players, weaker hands are worth playing, so the grid can change as people join or leave. It’s only a rough guide. Play tighter when you act early in the hand or someone has raised, and looser when you’re one of the last to act.</p></div></div></details></details>`;

export function drawTips(root) {
  root.innerHTML = html;
  const $ = (sel) => root.querySelector(sel), cells = [...root.querySelectorAll('[data-hand]')];
  let style = 1, players = 0, picked = null;
  const draw = () => {
    const n = style;
    root.querySelectorAll('[data-style]').forEach((b, i) => b.setAttribute('aria-pressed', i === n));
    $('.style-text').innerHTML = `<b>Plays about ${Math.round(share(n, players) * 100)}% of hands.</b> ${STYLES[n].text}`;
    // Tight has no tighter style to add to, so all its hands are plain green.
    $('.key .new').textContent = `Added by ${STYLES[n].name}`;
    $('.key .new').hidden = !n;
    $('.key .in').textContent = n ? 'Tighter styles play it too' : 'Play';
    cells.forEach((c, i) => { const level = levelOf(HANDS[i], players); c.className = level > n ? 'out' : n && level === n ? 'new' : 'in'; });
    if (picked) $('.picked').innerHTML = describe(picked, players);
  };
  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-style]'), cell = e.target.closest('[data-hand]');
    if (button) { style = Number(button.dataset.style); draw(); }
    if (cell) {
      cells.forEach((c) => c.toggleAttribute('data-on', c === cell));
      picked = HANDS[cell.dataset.hand];
      draw();
    }
  });
  // Whether to follow the room is each person's own choice, remembered on their device.
  const adjust = $('.adjust');
  let count = 0;
  try { adjust.checked = localStorage.getItem('tips-adjust') !== 'off'; } catch { adjust.checked = true; }
  const resize = () => {
    const size = seats(adjust.checked ? count : 0);
    $('.table-size').textContent = !adjust.checked ? `For ${USUAL} players, whatever the size of your game.`
      : count < 2 ? `Showing a table of ${USUAL}. This will match your game once people join.` : `For ${count} players, to match your game.`;
    if (size !== players) { players = size; draw(); }
  };
  adjust.addEventListener('change', () => {
    try { localStorage.setItem('tips-adjust', adjust.checked ? 'on' : 'off'); } catch { /* private mode */ }
    resize();
  });
  // Called with how many people are in the game, each time that may have changed.
  return (n) => { count = n; resize(); };
}
