import { DurableObject } from 'cloudflare:workers';
import { newGame, apply, addPlayer, upgrade } from '../public/game.js';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
const KEEP_MS = 3 * 24 * 60 * 60 * 1000; // rooms delete themselves after 3 quiet days
const json = (body, status = 200) => Response.json(body, { status });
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

// One room. Stores { code, state, host, seats } where host is the host's secret
// and seats maps each phone's secret to the player it sits as.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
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
    for (const ws of this.ctx.getWebSockets()) ws.close(4005, 'Room closed');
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
    try {
      ws.send(JSON.stringify({ t: 'state', state: this.room.state, now: Date.now(), you: this.who(ws), taken }));
    } catch { /* socket is closing */ }
  }

  async webSocketMessage(ws, raw) {
    if (!this.room) return ws.close(4004, 'No such room');
    let msg;
    try {
      if (typeof raw !== 'string' || raw.length > 8000) throw new Error('Message too large.');
      msg = JSON.parse(raw);
      const at = ws.deserializeAttachment() || {};
      const { state, seats } = this.room;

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
        let id = msg.id;
        if (id) {
          if (!next.players.some((p) => p.id === id)) throw new Error('That seat is gone.');
          // Anyone can tap a name, so claiming one never brings banker rights with it.
          next.players.find((p) => p.id === id).banker = false;
          // Taking over a name moves the seat here, for someone who closed the tab or changed phone.
          if (Object.values(seats).includes(id) && !msg.takeOver) throw new Error('Someone has just taken that seat. Tap it again if it’s yours.');
        } else id = addPlayer(next, msg.name, Date.now()).id;
        const seat = secret();
        const others = Object.fromEntries(Object.entries(seats).filter(([, taken]) => taken !== id));
        this.room = { ...this.room, state: next, seats: { ...others, [seat]: id } };
        ws.serializeAttachment({ ...at, seat });
        ws.send(JSON.stringify({ t: 'seat', seat }));
      } else if (msg.t === 'op') {
        const next = apply(state, msg.op, this.who(ws), Date.now());
        const ids = new Set(next.players.map((p) => p.id));
        this.room = { ...this.room, state: next, seats: Object.fromEntries(Object.entries(seats).filter(([, id]) => ids.has(id))) };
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
