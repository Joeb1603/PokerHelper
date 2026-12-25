import { DurableObject } from 'cloudflare:workers';
import { newGame, apply, addPlayer, upgrade } from '../public/game.js';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
const KEEP_MS = 3 * 24 * 60 * 60 * 1000; // rooms delete themselves after 3 quiet days
const json = (body, status = 200) => Response.json(body, { status });
const hash = async (v) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const secret = () => crypto.randomUUID().replaceAll('-', '');

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/api/rooms' && request.method === 'POST') {
      for (let i = 0; i < 8; i++) {
        const code = [...crypto.getRandomValues(new Uint32Array(4))].map((n) => LETTERS[n % LETTERS.length]).join('');
        const host = await env.ROOMS.getByName(code).create(code);
        if (host) return json({ code, host });
      }
      return json({ error: 'Could not find a free room code. Try again.' }, 503);
    }

    const m = pathname.match(/^\/api\/rooms\/([A-Z]{4})\/ws$/);
    if (m) {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426);
      return env.ROOMS.getByName(m[1]).fetch(request);
    }
    return json({ error: 'Not found' }, 404);
  },
};

// One room. Stores { code, state, host, seats, locks } where host is the host's secret
// and seats maps each phone's secret to the player it sits as.
// locks maps a player to { salt, hash, host } if they set a password. The page never sends the password,
// only a key it derives from it and the salt, and only a hash of that key is kept. `host` marks a lock the
// host put on their own seat: opening it brings the host controls back too.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.wrong = {}; // wrong passwords in a row, by player
    // Lets a page check that its connection is alive without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => { 
      this.room = await ctx.storage.get('room');
      if (!this.room) return;
      const state = upgrade(this.room.state);
      if (state === this.room.state) return;
      this.room.state = state;
      await ctx.storage.put('room', this.room); // so an upgrade happens once, whenever the room next wakes
    });
  }

  async save() {
    await this.ctx.storage.put('room', this.room);
    await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
  }

  async create(code) {
    if (this.room) return null;
    this.room = { code, state: newGame(), host: secret(), seats: {} };
    await this.save();
    return this.room.host;
  }

  // 4005 tells every phone the room has ended, as opposed to 4004 for one that never existed.
  async end() {
    this.room = undefined;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(4005, 'Room closed'); } catch { /* already gone, and the others still need telling */ }
    }
  }

  alarm() { return this.end(); }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    if (!this.room) server.close(4004, 'No such room');
    return new Response(null, { status: 101, webSocket: client });
  }

  who(ws) {
    const { host = false, seat = null } = ws.deserializeAttachment() || {};
    const playerId = this.room.seats[seat] || null;
    return { host, playerId: this.room.state.players.some((p) => p.id === playerId) ? playerId : null };
  }

  push(ws) {
    const taken = Object.values(this.room.seats);
    const locked = Object.fromEntries(Object.entries(this.room.locks || {}).map(([id, { salt }]) => [id, salt]));
    try {
      ws.send(JSON.stringify({ t: 'state', state: this.room.state, now: Date.now(), you: this.who(ws), taken, locked }));
    } catch { /* socket is closing */ }
  }

  async webSocketMessage(ws, raw) {
    if (!this.room) return ws.close(4004, 'No such room');
    let msg;
    try {
      if (typeof raw !== 'string' || raw.length > 8000) throw new Error('Message too large.');
      msg = JSON.parse(raw);
      // Hashed before anything is read below, so no other message can slip in halfway through a change.
      const lockOf = async (l) => (typeof l?.key === 'string' && typeof l.salt === 'string' && l.salt.length <= 64 ? { salt: l.salt, hash: await hash(l.key) } : null);
      const newLock = await lockOf(msg.lock), key = typeof msg.key === 'string' ? await hash(msg.key) : null;
      if (!this.room) return ws.close(4004, 'No such room');
      const at = ws.deserializeAttachment() || {};
      const { state, seats, locks = {} } = this.room;

      if (msg.t === 'hello') {
        ws.serializeAttachment({ ready: true, host: !!msg.host && msg.host === this.room.host, seat: typeof msg.seat === 'string' ? msg.seat.slice(0, 64) : null });
        return this.push(ws);
      }
      if (!at.ready) throw new Error('Say hello first.');

      if (msg.t === 'close') {
        if (!at.host) throw new Error('Only the host can do that.');
        return await this.end();
      }

      if (msg.t === 'sit') { // take a new seat by name, or claim one the host already added
        if (this.who(ws).playerId) throw new Error('You already have a seat.');
        const next = structuredClone(state);
        let id = msg.id, nextLocks = locks, host = at.host;
        if (id) {
          if (!next.players.some((p) => p.id === id)) throw new Error('That seat is gone.');
          const lock = locks[id];
          if (lock) {
            const w = this.wrong[id];
            if (w?.n >= 5 && Date.now() - w.at < 30000) throw new Error('Too many wrong tries. Wait 30 seconds.');
            if (key !== lock.hash) {
              this.wrong[id] = { n: (w?.n || 0) + 1, at: Date.now() };
              throw new Error('That password isn’t right.');
            }
            delete this.wrong[id];
            host ||= !!lock.host;
          } else next.players.find((p) => p.id === id).banker = false; // anyone can tap an open name, so it brings no banker rights
          // Taking over a name moves the seat here, for someone who closed the tab or changed phone.
          if (!lock && Object.values(seats).includes(id) && !msg.takeOver) throw new Error('Someone has just taken that seat. Tap it again if it’s yours.');
        } else {
          id = addPlayer(next, msg.name, Date.now()).id;
          if (newLock) nextLocks = { ...locks, [id]: { ...newLock, host: at.host } };
        }
        const seat = secret();
        const others = Object.fromEntries(Object.entries(seats).filter(([, taken]) => taken !== id));
        this.room = { ...this.room, state: next, seats: { ...others, [seat]: id }, locks: nextLocks };
        ws.serializeAttachment({ ...at, seat, host });
        ws.send(JSON.stringify({ t: 'seat', seat, ...(host && { host: this.room.host }) }));
      } else if (msg.t === 'lock') { // set, change or remove a password. The host can do it for anyone
        const me = this.who(ws).playerId, id = msg.id || me;
        if (!id || (id !== me && !at.host)) throw new Error('You can only set your own password.');
        if (!state.players.some((p) => p.id === id)) throw new Error('That player is no longer in the game.');
        const { [id]: old, ...others } = locks;
        // Only the host's own seat opens the host controls, never one they set a password on for someone else.
        const host = !!at.host && (id === me || !!old?.host);
        this.room = { ...this.room, locks: newLock ? { ...others, [id]: { ...newLock, host } } : others };
        delete this.wrong[id];
      } else if (msg.t === 'stand') { // give up this phone's seat. The player stays in the game
        const { [at.seat]: _, ...others } = seats;
        this.room = { ...this.room, seats: others };
        ws.serializeAttachment({ ...at, seat: null });
        ws.send(JSON.stringify({ t: 'seat', seat: null }));
      } else if (msg.t === 'op') {
        const next = apply(state, msg.op, this.who(ws), Date.now());
        const ids = new Set(next.players.map((p) => p.id));
        this.room = { ...this.room, state: next, seats: Object.fromEntries(Object.entries(seats).filter(([, id]) => ids.has(id))), locks: Object.fromEntries(Object.entries(locks).filter(([id]) => ids.has(id))) };
      } else throw new Error('Unknown message.');

      await this.save();
      for (const other of this.ctx.getWebSockets()) if (other.deserializeAttachment()?.ready) this.push(other);
    } catch (e) {
      ws.send(JSON.stringify({ t: 'error', msg: e.message }));
    }
  }

  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
  }
}
