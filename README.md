# Poker night

A poker timer, buy-in tracker and present-order calculator. The host starts a room on one screen and everyone else joins on their phone with a 4-letter code or QR code.

## Put it online

In the Cloudflare dashboard, open Workers & Pages, choose Create application, then GitHub, pick this repository and press Save and Deploy. The Worker's name has to be `pokerhelper`, to match `wrangler.jsonc`. After that, every push to `main` goes live.

Or from a computer:

```
npm install
npx wrangler login
npm run deploy
```

Either way the site is at `https://poker.joe-bainbridge.com` and `https://pokerhelper.<your-subdomain>.workers.dev`. Change `routes` in `wrangler.jsonc` for a different domain.

`npm run dev` runs it on this computer only, and `npm test` checks the maths and rules.

## Where things are

- `public/game.js`: the rules and maths, shared by the page and the server. Default chips are at the top.
- `public/app.js`: the screens.
- `public/tips.js`: the Tips section, with hand rankings and opening hands.
- `src/worker.js`: the rooms. Each one is a Durable Object that deletes itself after 3 days with no changes.
