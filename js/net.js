// Keeps the logs of one game in step across phones, through public MQTT relays.
//
// - Each device's log lives under its own topic as a retained message, so a
//   phone that was asleep gets everything when it reconnects.
// - Phones also say "hello" with fingerprints of what they hold. Anyone who has
//   something the sender lacks publishes it. That covers relays which don't
//   retain messages, or which lost them.
// - Topic names and the encryption key both come from the game code, so a relay
//   sees neither the code nor the contents.

import { connect } from '../vendor/mqtt.esm.js';
import { RELAYS, KEEP_DAYS } from './config.js?v=8';

const HELLO_EVERY = 25_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

async function deriveRoom(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('table-bank/v1'), iterations: 150_000 }, base, 384));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const room = [...bits.slice(32)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { key, topic: `table-bank/v1/${room}` };
}

export class Sync {
  /**
   * @param logs     the Logs to keep in step
   * @param device   this device's id
   * @param onChange called after remote events were merged in
   * @param onStatus called with true/false when we go online/offline
   */
  constructor({ code, logs, device, onChange, onStatus }) {
    Object.assign(this, { code, logs, device, onChange, onStatus });
    this.tab = crypto.randomUUID().slice(0, 8);
    this.links = [];
    this.closed = false;
    this.online = false;
    this.replies = new Map();
    this.told = new Map();
    this.lastHello = 0;
    this.hiddenAt = 0;
    this.onVisible = () => {
      if (document.hidden) { this.hiddenAt = Date.now(); return; }
      // Phones quietly kill sockets while locked, so don't trust an old one.
      if (Date.now() - this.hiddenAt > 15_000) this.reconnect();
      else this.hello();
    };
    this.onNetwork = () => this.reconnect();
  }

  async start() {
    this.room = await deriveRoom(this.code);
    if (this.closed) return;
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onNetwork);
    this.timer = setInterval(() => { if (!document.hidden) this.hello(); }, HELLO_EVERY);
    this.reconnect();
  }

  stop() {
    this.closed = true;
    clearInterval(this.timer);
    for (const t of this.replies.values()) clearTimeout(t);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onNetwork);
    this.dropLinks();
  }

  dropLinks() {
    for (const link of this.links) { link.dead = true; clearTimeout(link.settle); link.client.end(true); }
    this.links = [];
  }

  reconnect() {
    if (this.closed) return;
    this.dropLinks();
    this.links = RELAYS.map((url) => this.openLink(url));
    this.updateStatus();
  }

  openLink(url) {
    const client = connect(url, {
      protocolVersion: 5, clean: true, keepalive: 30, connectTimeout: 10_000,
      reconnectPeriod: 2500, queueQoSZero: false,
      clientId: `tb-${crypto.randomUUID().slice(0, 18)}`,
    });
    // `seen` remembers the fingerprint of each log as this relay last had it.
    const link = { client, ready: false, dead: false, seen: new Map(), settle: 0 };

    client.on('connect', () => {
      if (link.dead) return;
      link.seen.clear();
      client.subscribe([`${this.room.topic}/log/+`, `${this.room.topic}/hello`], { qos: 1 }, (err) => {
        if (err || link.dead) return;
        link.ready = true;
        this.updateStatus();
        this.lastHello = 0;
        this.hello();
        this.publishLog(this.device);
        // Once stored messages have arrived, restore whatever the relay lost.
        clearTimeout(link.settle);
        link.settle = setTimeout(() => {
          for (const d of this.logs.byDevice.keys()) {
            if (link.seen.get(d) !== this.logs.digest(d)) this.publishLog(d, [link]);
          }
        }, 3000 + Math.random() * 1500);
      });
    });
    client.on('close', () => { link.ready = false; if (!link.dead) this.updateStatus(); });
    client.on('error', () => {});
    client.on('message', (topic, payload) => { if (!link.dead) this.receive(link, topic, payload); });
    return link;
  }

  updateStatus() {
    const online = this.links.some((l) => l.ready);
    if (online !== this.online) { this.online = online; this.onStatus(online); }
  }

  async seal(value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.room.key, enc.encode(JSON.stringify(value)));
    const out = new Uint8Array(12 + body.byteLength);
    out.set(iv);
    out.set(new Uint8Array(body), 12);
    return out;
  }

  async unseal(bytes) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12) }, this.room.key, bytes.slice(12));
    return JSON.parse(dec.decode(plain));
  }

  async receive(link, topic, payload) {
    let msg;
    try { msg = await this.unseal(new Uint8Array(payload)); } catch { return; }
    if (this.closed || link.dead || !msg || typeof msg !== 'object') return;
    if (topic.endsWith('/hello')) { this.answerHello(msg); return; }
    if (typeof msg.d !== 'string' || msg.d.length > 40) return;
    const changed = this.logs.merge(msg.d, msg.e);
    link.seen.set(msg.d, msg.g);
    // Someone else already sent what we were about to send.
    if (msg.g === this.logs.digest(msg.d) && msg.d !== this.device) {
      clearTimeout(this.replies.get(msg.d));
      this.replies.delete(msg.d);
    }
    if (changed) this.onChange();
  }

  answerHello(msg) {
    if (msg.tab === this.tab || !msg.have || typeof msg.have !== 'object') return;
    // A phone on another version of the app may never agree with us about a log.
    // Answer each difference once in a while, or the two would chat nonstop.
    const isNews = (d) => {
      const mine = this.logs.digest(d);
      if (msg.have[d] === mine) return false;
      const key = `${msg.tab}|${d}`;
      const gap = `${msg.have[d]}|${mine}`;
      const last = this.told.get(key);
      if (last?.gap === gap && Date.now() - last.at < 20_000) return false;
      this.told.set(key, { gap, at: Date.now() });
      return true;
    };
    const news = new Set([...this.logs.byDevice.keys(), ...Object.keys(msg.have)].filter(isNews));
    for (const d of this.logs.byDevice.keys()) {
      if (!news.has(d) || this.replies.has(d)) continue;
      // The owner answers at once. Others wait a moment in case it is asleep.
      const wait = d === this.device ? 0 : 400 + Math.random() * 1200;
      this.replies.set(d, setTimeout(() => { this.replies.delete(d); this.publishLog(d); }, wait));
    }
    if (Object.keys(msg.have).some((d) => news.has(d))) this.hello();
  }

  async hello() {
    if (this.closed || Date.now() - this.lastHello < 1500) return;
    this.lastHello = Date.now();
    const body = await this.seal({ tab: this.tab, have: this.logs.digests() });
    this.send(this.links, `${this.room.topic}/hello`, body, {});
  }

  /** Publish one device's whole log. Resolves true once any relay has it. */
  async publishLog(device, links = this.links) {
    if (!this.room || !this.logs.byDevice.has(device)) return false;
    // Queue per log so that an older copy can never land after a newer one.
    const run = async () => {
      if (this.closed) return false;
      const body = await this.seal({ d: device, g: this.logs.digest(device), e: this.logs.log(device) });
      return this.send(links, `${this.room.topic}/log/${device}`, body, {
        retain: true, properties: { messageExpiryInterval: KEEP_DAYS * 86_400 },
      });
    };
    this.queue = (this.queue ?? Promise.resolve()).then(run, run);
    return this.queue;
  }

  send(links, topic, body, options) {
    const acks = links.filter((l) => l.ready && !l.dead).map((l) => new Promise((resolve, reject) => {
      l.client.publish(topic, body, { qos: 1, ...options }, (err) => (err ? reject(err) : resolve(true)));
      setTimeout(() => reject(new Error('timeout')), 6000);
    }));
    return acks.length ? Promise.any(acks).catch(() => false) : Promise.resolve(false);
  }
}
