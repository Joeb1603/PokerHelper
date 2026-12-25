// The Tips section: hand rankings and which opening hands to play. It is drawn once and never
// redrawn by the live game, so whatever someone has open stays open.

const RANKS = 'AKQJT98765432';
const NAMES = { A: 'ace', K: 'king', Q: 'queen', J: 'jack', T: '10' };
const nameOf = (r) => NAMES[r] || r;
const at = (r) => RANKS.indexOf(r);

// Each style lists its lowest pair, then the lowest partner it plays with each high card, for cards
// of the same suit and of different suits. Every style plays everything the one before it plays.
export const STYLES = [
  { id: 'tight', name: 'Tight', pair: '7', suited: { A: 'T', K: 'T', Q: 'T', J: 'T' }, off: { A: 'J', K: 'Q' },
    text: 'Wait for strong hands. You fold a lot, but you’re often ahead when you do play.' },
  { id: 'normal', name: 'Normal', pair: '2', suited: { A: '2', K: '9', Q: '9', J: '9', T: '9', 9: '8', 8: '7', 7: '6' }, off: { A: 'T', K: 'T', Q: 'T', J: 'T' },
    text: 'Good cards, plus some that work well together. Start here if you’re not sure.' },
  { id: 'loose', name: 'Loose', pair: '2', suited: { A: '2', K: '2', Q: '5', J: '7', T: '7', 9: '6', 8: '6', 7: '5', 6: '4', 5: '4' }, off: { A: '2', K: '8', Q: '9', J: '9', T: '9', 9: '8' },
    text: 'See more flops and have more fun. Be ready to fold when the flop misses you.' },
  { id: 'wild', name: 'Wild', pair: '2', suited: Object.fromEntries([...RANKS.slice(0, -1)].map((r) => [r, '2'])), off: { A: '2', K: '2', Q: '5', J: '7', T: '7', 9: '7', 8: '7', 7: '6', 6: '5' },
    text: 'Play almost anything. Great fun, and it will probably cost you a few buy-ins.' },
];

const plays = (st, hi, lo, suited) => {
  if (hi === lo) return at(hi) <= at(st.pair);
  const least = (suited ? st.suited : st.off)[hi];
  return !!least && at(lo) <= at(least);
};

// All 169 starting hands, row by row. Same suit is above the diagonal of pairs, different suits below.
// `level` is the first style that plays the hand, or STYLES.length if none does. `ways` is how many
// of the 1,326 possible two-card deals make it.
export const HANDS = [...RANKS].flatMap((a, row) => [...RANKS].map((b, col) => {
  const suited = col > row, [hi, lo] = suited ? [a, b] : [b, a], pair = row === col;
  const level = STYLES.findIndex((st) => plays(st, hi, lo, suited));
  return { hi, lo, suited, pair, level: level < 0 ? STYLES.length : level, ways: pair ? 6 : suited ? 4 : 12 };
}));
export const share = (n) => HANDS.reduce((t, h) => t + (h.level <= n ? h.ways : 0), 0) / 1326;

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
const describe = (h) => {
  const cap = (t) => t[0].toUpperCase() + t.slice(1);
  const what = h.pair ? `Pair of ${nameOf(h.hi)}${h.hi === '6' ? 'es' : 's'}` : `${cap(nameOf(h.hi))} and ${nameOf(h.lo)}, ${h.suited ? 'same suit' : 'different suits'}`;
  const who = h.level === 0 ? 'Every style plays it.' : h.level < STYLES.length - 1 ? `Played from ${STYLES[h.level].name} upwards.` : h.level === STYLES.length - 1 ? 'Only Wild plays it.' : 'Even Wild folds it.';
  return `<b>${what}.</b> ${who}`;
};

const html = `<details class="tips"><summary><h2>Tips</h2></summary>
<details><summary>What beats what</summary>
<p class="note">1 is the best. Make your best five cards from your two and the five on the table. Faded cards only break ties.</p>
<ol class="ranks">${RANKINGS.map(([name, list, text], i) => `<li>${cards(list)}<span><b>${i + 1}. ${name}</b><span class="note">${text}</span></span></li>`).join('')}</ol></details>
<details><summary>Which opening hands to play</summary>
<div class="opening"><div><div class="styles" role="group" aria-label="Playing style">${STYLES.map((st, i) => `<button type="button" data-style="${i}">${st.name}</button>`).join('')}</div>
<p class="style-text" aria-live="polite"></p>
<ul class="key"><li class="new"></li><li class="in"></li><li class="out">Fold</li></ul></div>
<div class="half"><p>Same suit (s) ↗</p><div class="grid" role="img" aria-label="Grid of all 169 starting hands">${HANDS.map((h, i) => `<span data-hand="${i}">${label(h)}</span>`).join('')}</div><p>↙ Different suits (o)</p></div>
<div class="help"><p class="picked" aria-live="polite">Tap any hand to see what it is.</p>
<p class="note">These are the two cards you’re dealt in Texas Hold’em. Pairs run down the middle. T is a 10.</p>
<p class="note"><b>s</b> means both cards are the same suit, and <b>o</b> means different suits (offsuit). J6s and J6o are two separate hands. Same suit is a bit stronger, because you can make a flush.</p>
<p class="note">It’s only a rough guide. Play tighter when you act early in the hand or someone has raised, and looser when you’re one of the last to act.</p></div></div></details></details>`;

export function drawTips(root) {
  root.innerHTML = html;
  const $ = (sel) => root.querySelector(sel), cells = [...root.querySelectorAll('[data-hand]')];
  const setStyle = (n) => {
    root.querySelectorAll('[data-style]').forEach((b, i) => b.setAttribute('aria-pressed', i === n));
    $('.style-text').innerHTML = `<b>Plays about ${Math.round(share(n) * 100)}% of hands.</b> ${STYLES[n].text}`;
    // Tight has no tighter style to add to, so all its hands are plain green.
    $('.key .new').textContent = `Added by ${STYLES[n].name}`;
    $('.key .new').hidden = !n;
    $('.key .in').textContent = n ? 'Tighter styles play it too' : 'Play';
    cells.forEach((c, i) => { const { level } = HANDS[i]; c.className = level > n ? 'out' : n && level === n ? 'new' : 'in'; });
  };
  root.addEventListener('click', (e) => {
    const style = e.target.closest('[data-style]'), cell = e.target.closest('[data-hand]');
    if (style) setStyle(Number(style.dataset.style));
    if (cell) {
      cells.forEach((c) => c.toggleAttribute('data-on', c === cell));
      $('.picked').innerHTML = describe(HANDS[cell.dataset.hand]);
    }
  });
  setStyle(1);
}
