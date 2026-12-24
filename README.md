# Poker night

A poker timer, buy-in tracker and present-order calculator. The host starts a room on one screen and everyone else joins on their phone with a 4-letter code or QR code.

## Put it online

```
npm install
npx wrangler login
npm run deploy
```

The last command prints the address, such as `https://poker-night.<your-subdomain>.workers.dev`.

`npm run dev` runs it on this computer only, and `npm test` checks the maths and rules.

## Where things are

- `public/game.js`: the rules and maths, shared by the page and the server. Default chips are at the top.
- `public/app.js`: the screens.
- `src/worker.js`: the rooms. Each one is a Durable Object that deletes itself after 3 days with no changes.
