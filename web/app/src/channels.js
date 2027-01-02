// Information channels: one owner, named moderators, and any number of silent subscribers.
// This is deliberately not MLS. A channel is a shared 256-bit broadcast key; events are sealed with
// keys derived from it and signed inside the sealed payload with ML-DSA channel keys.
import { newNostrKey, signEvent } from "./nostr.js";
import { b64u, cleanAvatar, cleanFile, cleanPic, nameStr, newId, str, PQ_CIPHERSUITE } from "./proto.js";
import { downloadAndDecrypt } from "./media.js";
import { POST_KEEP_MS, POST_MAX, POST_TAKES, REPORT_REASONS } from "./posts.js";

export const CHANNEL_REACTIONS = POST_TAKES;
const te = new TextEncoder(), td = new TextDecoder();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha256 = async (u8) => new Uint8Array(await crypto.subtle.digest("SHA-256", u8));
const keyB64 = (u8) => b64(u8);
const keyHex = (u8) => hex(u8);
const MAX_MODS = 50, MAX_POSTS = 500, ABOUT_MAX = 500;
export const CHANNEL_LISTING_KIND = 30445, CHANNEL_REPORT_KIND = 1984, CHANNEL_DIRECTORY_TAG = "echo-channel";
const LISTING_MAX = 6000, LISTING_KEEP_MS = 30 * 86400 * 1000, LISTING_RENEW_MS = 7 * 86400 * 1000;
const REPORT_WORDS = { minors: "illegal", prostitution: "illegal", weapons: "illegal", fraud: "illegal", harassment: "other", spam: "spam", other: "other" };
// The channel's picture, as for groups: an emoji, or a small photo (PNG, base64), set by the owner.
const cleanChannelPic = (p) => { if (!p || typeof p !== "object") return null; const d = cleanPic(p.d), a = d ? null : cleanAvatar(p.a); return d || a ? { a, d } : null; };
const cleanAbout = (v) => (str(v, ABOUT_MAX) || "").trim();
// Views: a reader's app says once which posts it showed, under its random reaction key (never who it is).
const MAX_SEEN_IDS = 50, MAX_VIEWERS = 5000, SEEN_EVERY_MS = 10000;
// Subscribers: each reader's app says "here" under its random per-channel key when it joins, then again
// every week while the channel stays on the device, and "bye" when it leaves. The owner and moderators
// count the distinct keys heard from in the last 30 days: how many, never who.
// A reaction or a deletion that comes before its post (relays send the newest first, some only their last
// 100 events) waits for it: at most this many posts waited for, and answers for each.
const MAX_EARLY_POSTS = 200, MAX_EARLY_REACTIONS = 5000;
// Posts and deletes signed by someone not known (yet) as the owner or a moderator: how many wait, and how long.
const MAX_HELD = 50, MAX_HELD_PER_KEY = 10, HELD_MS = 86400000;
const INFO_RENEW_MS = 7 * 86400000;
const HERE_EVERY_MS = 7 * 86400000, HERE_WINDOW_MS = 30 * 86400000, MAX_AUDIENCE = 50000;

async function hkdf(secret, label, len = 32) {
  const k = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: te.encode(`oc/v1/channel/${label}`) }, k, len * 8));
}

export async function channelTag(key) { return hex(await hkdf(key, "tag/events", 16)); }
export async function channelOwnerHash(key) { return b64u.enc((await sha256(key)).slice(0, 16)); }

// Coarse padding: a small post and a control event have the same visible size class.
async function channelSeal(key, obj) {
  let z = "", raw = te.encode(JSON.stringify({ d: obj, z }));
  const size = [2048, 4096, 8192, 16384, 32768, 65536].find((n) => raw.length <= n) || 131072;
  do { raw = te.encode(JSON.stringify({ d: obj, z })); if (raw.length < size) z += String.fromCharCode(97 + (z.length % 26)); } while (raw.length < size);
  while (raw.length > size) { z = z.slice(0, -1); raw = te.encode(JSON.stringify({ d: obj, z })); }
  const aes = await crypto.subtle.importKey("raw", await hkdf(key, "key/event"), "AES-GCM", false, ["encrypt"]);
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, raw));
  return b64(new Uint8Array([...iv, ...ct]));
}

async function channelOpen(key, content) {
  if (typeof content !== "string" || content.length > 200000) return null;
  const raw = unb64(content);
  const aes = await crypto.subtle.importKey("raw", await hkdf(key, "key/event"), "AES-GCM", false, ["decrypt"]);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, aes, raw.slice(12)));
  const body = JSON.parse(td.decode(pt)).d;
  return body && typeof body === "object" ? body : null;
}

const CHANNEL_DIR_WAIT_MS = 8000; // a search that found nothing says so after this, even if a relay never answers
// Link: version, 32-byte key, 16-byte owner hash, 32-bit epoch. 71 base64url characters.
export function encodeChannelLink({ key, ownerHash, epoch }) {
  if (!(key instanceof Uint8Array) || key.length !== 32 || typeof ownerHash !== "string" || !Number.isInteger(epoch) || epoch < 0 || epoch > 0xffffffff) throw new Error("bad channel link");
  const e = new Uint8Array(4);
  new DataView(e.buffer).setUint32(0, epoch);
  return b64u.enc(new Uint8Array([1, ...key, ...b64u.dec(ownerHash), ...e]));
}
export function decodeChannelLink(raw) {
  let b;
  try { b = b64u.dec(String(raw || "")); } catch { return null; }
  if (b.length !== 53 || b[0] !== 1) return null;
  return { key: b.slice(1, 33), ownerHash: b64u.enc(b.slice(33, 49)), epoch: new DataView(b.buffer, b.byteOffset + 49).getUint32(0) };
}

const cleanMods = (v) => (Array.isArray(v) ? v.slice(0, MAX_MODS)
  .map((m) => ({ k: typeof m?.k === "string" && m.k.length < 3000 ? m.k : null, n: nameStr(m?.n, 40) }))
  .filter((m) => m.k && m.n) : []);
const cleanChain = (v) => (Array.isArray(v) ? v.slice(0, 20)
  .map((x) => ({ k: typeof x?.k === "string" && x.k.length < 3000 ? x.k : null, s: typeof x?.s === "string" && x.s.length < 8000 ? x.s : null, e: Number.isInteger(x?.e) && x.e > 0 && x.e <= 1e9 ? x.e : null }))
  .filter((x) => x.k && x.s && x.e) : []);
const cleanPhoto = (f) => { const x = cleanFile(f); return x?.mime?.startsWith("image/") ? x : null; };

function cleanChannelBody(m, now) {
  if (!m || typeof m !== "object" || typeof m.ch !== "string" || !/^[0-9a-f]{32}$/.test(m.ch) || !Number.isInteger(m.ep) || m.ep < 0 || m.ep > 1e9) return null;
  const ts = Number.isFinite(m.ts) && m.ts <= now + 300000 && m.ts > 1.7e12 ? m.ts : now;
  const base = { id: typeof m.id === "string" && /^[0-9a-f]{1,32}$/.test(m.id) ? m.id : null, ch: m.ch, ep: m.ep, ts };
  if (!base.id) return null;
  if (m.t === "info") {
    const name = nameStr(m.name, 60);
    if (!name || typeof m.owner !== "string" || m.owner.length > 3000 || typeof m.anchor !== "string" || m.anchor.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    return { ...base, t: "info", name, owner: m.owner, ownerName: nameStr(m.ownerName, 60) || "", anchor: m.anchor, mods: cleanMods(m.mods), chain: cleanChain(m.chain), sig: m.sig, ...(m.closed === true ? { closed: true } : {}), about: cleanAbout(m.about), pic: cleanChannelPic(m.pic) };
  }
  if (m.t === "post") {
    const text = (str(m.text, POST_MAX) || "").trim(), file = m.file ? cleanPhoto(m.file) : null;
    if ((!text && !file) || typeof m.author !== "string" || m.author.length > 3000 || typeof m.key !== "string" || m.key.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    return { ...base, t: "post", text, file: file || undefined, sh: m.sh && nameStr(m.sh.n, 40) && Number.isInteger(m.sh.h) && m.sh.h >= 1 && m.sh.h <= 3 ? { n: nameStr(m.sh.n, 40), h: m.sh.h } : undefined, os: m.os === true || undefined, author: m.author, key: m.key, sig: m.sig };
  }
  if (m.t === "delete" || m.t === "react") {
    if (typeof m.to !== "string" || !/^[0-9a-f]{1,32}$/.test(m.to)) return null;
    if (m.t === "delete") {
      if (typeof m.author !== "string" || m.author.length > 3000 || typeof m.key !== "string" || m.key.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
      return { ...base, t: "delete", to: m.to, author: m.author, key: m.key, sig: m.sig };
    }
    if (!CHANNEL_REACTIONS.includes(m.e) && m.e !== null) return null;
    if (typeof m.key !== "string" || m.key.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    return { ...base, t: "react", to: m.to, e: m.e ?? null, key: m.key, sig: m.sig };
  }
  if (m.t === "seen") {
    const ids = Array.isArray(m.ids) ? m.ids.filter((x) => typeof x === "string" && /^[0-9a-f]{1,32}$/.test(x)).slice(0, MAX_SEEN_IDS) : [];
    if (!ids.length || typeof m.key !== "string" || m.key.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    return { ...base, t: "seen", ids, key: m.key, sig: m.sig };
  }
  if (m.t === "here" || m.t === "bye") {
    if (typeof m.key !== "string" || m.key.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    return { ...base, t: m.t, key: m.key, sig: m.sig };
  }
  if (m.t === "roster" || m.t === "rotate" || m.t === "transfer" || m.t === "close") {
    if (typeof m.owner !== "string" || m.owner.length > 3000 || typeof m.sig !== "string" || m.sig.length > 8000) return null;
    if (m.t === "roster") return { ...base, t: "roster", mods: cleanMods(m.mods), owner: m.owner, sig: m.sig };
    if (m.t === "rotate") return typeof m.key === "string" && m.key.length === 44 ? { ...base, t: "rotate", key: m.key, owner: m.owner, sig: m.sig } : null;
    if (m.t === "transfer") return typeof m.to === "string" && m.to.length < 3000 && typeof m.cert === "string" && m.cert.length < 8000 ? { ...base, t: "transfer", to: m.to, cert: m.cert, owner: m.owner, sig: m.sig } : null;
    return { ...base, t: "close", owner: m.owner, sig: m.sig };
  }
  return null;
}

// What is signed: the event's type, channel, epoch, id, time and its fields, in this order, exactly as sent
// (a reader checks the fields it received, before cleaning them, so a photo's metadata or a name cleaned
// differently on another version cannot break the signature).
const FIELDS = {
  info: ["name", "ownerName", "owner", "anchor", "mods", "chain", "closed", "about", "pic"], post: ["text", "file", "sh", "os", "author", "key"],
  delete: ["to", "author", "key"], react: ["to", "e", "key"], rotate: ["key", "owner"], roster: ["mods", "owner"],
  transfer: ["to", "cert", "owner"], close: ["owner"], seen: ["ids", "key"], here: ["key"], bye: ["key"],
};
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const signedData = (type, ch, ep, id, ts, data) => te.encode(`oc/v1/channel/${type}|${ch}|${ep}|${id}|${ts}|${JSON.stringify(pick(data, FIELDS[type]))}`);
const transferData = (ch, ep, key) => te.encode(`oc/v1/channel/transfer-cert|${ch}|${ep}|${key}`);
const listingData = (ch, body) => te.encode(`oc/v1/channel-listing|${ch}|${body.link}|${body.ts}|${body.name}|${body.about || ""}|${body.pic ? JSON.stringify(body.pic) : ""}`);
const normSearch = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const tagValue = (evt, name) => evt.tags?.find((t) => Array.isArray(t) && t[0] === name)?.[1];

function cleanListingEvent(evt, now = Date.now()) {
  if (evt?.kind !== CHANNEL_LISTING_KIND || typeof evt.content !== "string" || evt.content.length > LISTING_MAX) return null;
  const channelId = tagValue(evt, "d");
  if (typeof channelId !== "string" || !/^[0-9a-f]{32}$/.test(channelId)) return null;
  const expiration = Number(tagValue(evt, "expiration"));
  if (!Number.isFinite(expiration) || expiration * 1000 <= now) return null;
  let m;
  try { m = JSON.parse(evt.content); } catch { return null; }
  if (!m || typeof m !== "object" || m.v !== 1) return null;
  if (m.gone === true) return { gone: true, channelId, key: `${evt.pubkey}:${channelId}` };
  const name = nameStr(m.name, 60), link = typeof m.link === "string" && decodeChannelLink(m.link) ? m.link : null;
  const ts = Number.isFinite(m.ts) && m.ts <= now + 300000 && m.ts > 1.7e12 ? m.ts : null;
  if (!name || !link || !ts || typeof m.sig !== "string" || m.sig.length > 8000) return null;
  return { id: evt.id, pubkey: evt.pubkey, channelId, name, about: cleanAbout(m.about), pic: cleanChannelPic(m.pic), link, ts, sig: m.sig, key: `${evt.pubkey}:${channelId}` };
}

// Code written for conversations loops over conv.messages: a channel has none (its posts are elsewhere),
// so it carries an empty, never saved list instead of crashing such a loop.
const withNoMessages = (c) => { if (!Array.isArray(c.messages)) Object.defineProperty(c, "messages", { value: [], enumerable: false, writable: true, configurable: true }); return c; };

export const channelMethods = {
  isChannelOwner(c) { return c?.kind === "channel" && c.role === "owner"; },
  isChannelModerator(c) { return c?.kind === "channel" && (c.role === "owner" || c.role === "moderator"); },
  channelRoster(c, ep = c?.epoch) { return c?.rosters?.[String(ep)] || (c ? { owner: c.owner, mods: c.mods || [] } : null); },

  async _channelSign(type, c, data, keyPair = c.signKey) {
    const id = newId(), ts = Date.now(), fields = pick(data, FIELDS[type]);
    const sig = b64(await this.cs(PQ_CIPHERSUITE).impl.signature.sign(keyPair.signKey, signedData(type, c.id, c.epoch, id, ts, fields)));
    return { ...fields, t: type, id, ts, ch: c.id, ep: c.epoch, sig };
  },
  // m: a cleaned event; m.raw: the same event as received. pub: the key that must have signed it.
  async _channelVerify(m, pub) {
    const r = m?.raw;
    if (!r || typeof pub !== "string") return false;
    try {
      return await this.cs(PQ_CIPHERSUITE).impl.signature.verify(unb64(pub), signedData(m.t, r.ch, r.ep, r.id, r.ts, r), unb64(m.sig));
    } catch { return false; }
  },
  // A channel created, joined or taken on here also goes to our linked devices (not back to the one it came from).
  _shareChannel(c) {
    setTimeout(() => this.enqueue(async () => {
      const links = (this.links || []).filter((l) => l.key && l.confirmed && l.id !== c.viaLink);
      for (const l of links) await this.shareConvs(l, [c]);
      if (links.length) await this.save();
    }), 0);
  },
  async _publishChannel(c, type, body) {
    const evt = signEvent({ tags: [["h", c.tag]], content: await channelSeal(c.key, body) });
    this.seen.add(evt.id);
    return this.pool.publishAny(evt);
  },
  async _publishChannelInfo(c) {
    const data = { name: c.name, ownerName: c.ownerName || "", owner: c.owner, anchor: c.anchor || c.owner, mods: c.mods, chain: c.chain || [], ...(c.closed ? { closed: true } : {}), ...(c.about ? { about: c.about } : {}), ...(c.pic ? { pic: c.pic } : {}) };
    const body = await this._channelSign("info", c, data);
    c.infoAt = body.ts; // an older info coming back from a relay does not undo this one
    return this._publishChannel(c, "info", body);
  },

  async _publishChannelListing(c) {
    if (!this.isChannelOwner(c) || c.closed) return null;
    c.listingKey ||= newNostrKey();
    const body = { v: 1, name: c.name, about: c.about || "", pic: c.pic || null, link: this.channelLink(c.id), ts: Date.now() };
    body.sig = b64(await this.cs(PQ_CIPHERSUITE).impl.signature.sign(c.signKey.signKey, listingData(c.id, body)));
    const evt = signEvent({
      kind: CHANNEL_LISTING_KIND, sk: c.listingKey.sk,
      tags: [["d", c.id], ["t", CHANNEL_DIRECTORY_TAG], ["expiration", String(Math.floor(Date.now() / 1000) + LISTING_KEEP_MS / 1000)]],
      content: JSON.stringify(body),
    });
    c.listingEventId = evt.id; c.listingAt = body.ts;
    await this.pool.publish(evt);
    return evt;
  },
  async _unpublishChannelListing(c) {
    if (!c.listingKey) return;
    if (c.listingEventId) {
      await this.pool.publish(signEvent({ kind: 5, sk: c.listingKey.sk, tags: [["e", c.listingEventId]], content: "Channel unlisted" }));
    }
    await this.pool.publish(signEvent({
      kind: CHANNEL_LISTING_KIND, sk: c.listingKey.sk,
      tags: [["d", c.id], ["t", CHANNEL_DIRECTORY_TAG], ["expiration", String(Math.floor(Date.now() / 1000) + LISTING_KEEP_MS / 1000)]],
      content: JSON.stringify({ v: 1, gone: true }),
    }));
  },
  async setChannelPublic(convId, on) {
    // The switch answers at once; the listing (or its removal) reaches the relays in the background.
    const c = this.convs.find((x) => x.id === convId);
    if (!this.isChannelOwner(c) || c.closed) return false;
    if (on) {
      c.public = true;
      await this.save();
      this.enqueue(async () => { if (c.public && this.convs.includes(c)) { await this._publishChannelListing(c); await this.save(); } }, { background: true })
        .catch((e) => console.warn("channel listing", e));
    } else {
      const was = { listingKey: c.listingKey, listingEventId: c.listingEventId, id: c.id };
      c.public = false;
      delete c.listingKey; delete c.listingEventId; delete c.listingAt;
      await this.save();
      this.enqueue(() => this._unpublishChannelListing(was), { background: true }).catch((e) => console.warn("channel listing", e));
    }
    return true;
  },
  // This device is in the channel (as a reader or a moderator): it says so, under its anonymous key.
  async _sayHere(c, type = "here") {
    if (!c || c.kind !== "channel" || c.role === "owner" || (type === "here" && c.closed)) return;
    c.reactionKey ||= await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
    const body = await this._channelSign(type, c, { key: keyB64(c.reactionKey.publicKey) }, c.reactionKey);
    if (type === "here") c.hereAt = Date.now();
    await this._publishChannel(c, type, body);
  },
  // At start: a "here" again for each channel last announced more than a week ago (or never: joined with
  // a version that did not count), so that the owner's count stays right as relays forget old events.
  async renewChannelPresence() {
    for (const c of this.convs) {
      if (c.kind !== "channel" || c.role === "owner" || c.closed || Date.now() - (c.hereAt || 0) < HERE_EVERY_MS) continue;
      try { await this.enqueue(async () => { await this._sayHere(c); await this.save(); }, { background: true }); } catch (e) { console.warn("channel presence", e); }
    }
  },
  // Owner and moderators: how many apps are in the channel (heard from in the last 30 days).
  channelSubscribers(c) {
    const since = Date.now() - HERE_WINDOW_MS;
    return Object.values(c?.audience || {}).filter((at) => at >= since).length;
  },
  async _onChannelPresence(c, m) {
    if (!this.isChannelModerator(c) || !(await this._channelVerify(m, m.key))) return;
    const who = hex((await sha256(unb64(m.key))).slice(0, 6));
    if (c.reactionKey && who === hex((await sha256(c.reactionKey.publicKey)).slice(0, 6))) return; // ourselves (a moderator)
    c.audience ||= {};
    if (m.t === "bye") { if ((c.audience[who] || 0) <= m.ts) delete c.audience[who]; return; }
    if ((c.audience[who] || 0) >= m.ts) return;
    c.audience[who] = m.ts;
    const keys = Object.keys(c.audience);
    if (keys.length > MAX_AUDIENCE) { // the oldest go first
      const since = Date.now() - HERE_WINDOW_MS;
      for (const k of keys) if (c.audience[k] < since) delete c.audience[k];
    }
  },
  // At start, owner: the channel's info again once a week. Those who open the link look back 30 days
  // (and relays forget old events): without it, a channel left unchanged for a month could not be joined.
  async renewChannelInfo() {
    for (const c of this.convs) {
      if (!this.isChannelOwner(c) || c.closed || Date.now() - (c.infoAt || 0) < INFO_RENEW_MS) continue;
      try { await this.enqueue(async () => { await this._publishChannelInfo(c); await this.save(); }, { background: true }); } catch (e) { console.warn("channel info", e); }
    }
  },
  async renewChannelListings() {
    for (const c of this.convs) {
      if (!this.isChannelOwner(c) || c.closed || !c.public || !c.listingKey) continue;
      if (Date.now() - (c.listingAt || 0) < LISTING_RENEW_MS) continue;
      try { await this._publishChannelListing(c); await this.save(); } catch (e) { console.warn("channel listing", e); }
    }
  },
  async verifyChannelListing(c, listing, rawLink = null) {
    if (!c || !listing || listing.channelId !== c.id || (rawLink && listing.link !== rawLink)) return false;
    try { return await this.cs(PQ_CIPHERSUITE).impl.signature.verify(unb64(c.owner), listingData(c.id, listing), unb64(listing.sig)); } catch { return false; }
  },

  openChannelDirectory(query = "") {
    if (this.channelDir) this.closeChannelDirectory();
    const filters = [{ kinds: [CHANNEL_LISTING_KIND, CHANNEL_REPORT_KIND], "#t": [CHANNEL_DIRECTORY_TAG], limit: 500 }];
    const q = String(query || "").trim();
    if (q) filters.push({ kinds: [CHANNEL_LISTING_KIND], "#t": [CHANNEL_DIRECTORY_TAG], search: q, limit: 500 });
    // The listings of an earlier look come again: the pool, which drops what it already received, forgets them.
    for (const id of this.channelDirSeen || []) this.pool.seen.delete(id);
    this.channelDirSeen = new Set();
    const dir = this.channelDir = { listings: new Map(), reports: new Map(), query: q, loading: true, eose: new Set() };
    setTimeout(() => { if (this.channelDir === dir && dir.loading) { dir.loading = false; this.onChange(); } }, CHANNEL_DIR_WAIT_MS);
    this.pool.subscribe("channel-dir", filters);
    return this.channelDir;
  },
  closeChannelDirectory() {
    if (!this.channelDir) return;
    this.pool.unsubscribe("channel-dir");
    this.channelDir = null;
  },
  onChannelDirectoryEose(url) {
    const dir = this.channelDir;
    if (!dir || dir.eose.has(url)) return;
    dir.eose.add(url);
    // "None found" only once every connected relay has answered (or after CHANNEL_DIR_WAIT_MS).
    dir.loading = this.pool.relays.some((r) => r.state === "open" && !dir.eose.has(r.url));
    this.onChange();
  },
  async onChannelDirectoryEvent(evt) {
    this.channelDirSeen?.add(evt.id);
    const dir = this.channelDir;
    if (!dir) return;
    if (evt.kind === CHANNEL_LISTING_KIND) {
      const listing = cleanListingEvent(evt);
      if (!listing) return;
      if (listing.gone) dir.listings.delete(listing.key);
      else {
        const old = dir.listings.get(listing.key);
        if (!old || evt.created_at >= old.created_at) dir.listings.set(listing.key, { ...listing, created_at: evt.created_at });
      }
    } else if (evt.kind === CHANNEL_REPORT_KIND) {
      const channelId = tagValue(evt, "l");
      if (typeof channelId === "string" && /^[0-9a-f]{32}$/.test(channelId)) {
        const reports = dir.reports.get(channelId) || new Set();
        reports.add(evt.pubkey);
        dir.reports.set(channelId, reports);
      }
    }
    this.onChange();
  },
  channelDirectoryResults(query = "") {
    const dir = this.channelDir;
    if (!dir) return [];
    const words = normSearch(query).split(/\s+/).filter(Boolean);
    const hidden = new Set(this.prefs.channelDirHidden || []);
    return [...dir.listings.values()]
      .filter((x) => !hidden.has(x.channelId))
      .filter((x) => {
        const text = normSearch(`${x.name} ${x.about || ""}`);
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => b.ts - a.ts)
      .map((x) => ({ ...x, reports: (dir.reports.get(x.channelId) || new Set()).size, folded: (dir.reports.get(x.channelId) || new Set()).size >= 3 }));
  },
  async hideChannelFromDirectory(channelId) {
    if (typeof channelId !== "string" || !/^[0-9a-f]{32}$/.test(channelId)) return false;
    const hidden = [...new Set([...(this.prefs.channelDirHidden || []), channelId])].slice(-2000);
    await this.setPrefs({ channelDirHidden: hidden }); // kept on this device, across restarts
    return true;
  },
  async reportChannel(listing, reason) {
    if (!listing || !REPORT_REASONS.includes(reason)) return false;
    let reporter = await this.store.get("channelReporterKey");
    if (!reporter?.sk || !reporter?.pubkey) {
      reporter = newNostrKey();
      await this.store.set("channelReporterKey", reporter);
    }
    const evt = signEvent({
      kind: CHANNEL_REPORT_KIND, sk: reporter.sk,
      tags: [["e", listing.id], ["p", listing.pubkey, REPORT_WORDS[reason] || "other"], ["t", CHANNEL_DIRECTORY_TAG], ["l", listing.channelId]],
      content: JSON.stringify({ v: 1, reason }),
    });
    await this.pool.publish(evt);
    const reports = this.channelDir?.reports.get(listing.channelId) || new Set();
    reports.add(reporter.pubkey);
    if (this.channelDir) this.channelDir.reports.set(listing.channelId, reports);
    await this.hideChannelFromDirectory(listing.channelId);
    return true;
  },

  async createChannel(name) {
    return this.enqueue(async () => {
      const clean = nameStr(name, 60);
      if (!clean) throw new Error("a channel needs a name");
      const key = rand(32), sign = await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
      const c = {
        id: "", kind: "channel", name: clean, ownerName: this.me?.name || "", created: Date.now(), role: "owner",
        key, epoch: 0, ownerHash: await channelOwnerHash(sign.publicKey), owner: keyB64(sign.publicKey),
        mods: [], chain: [], anchor: keyB64(sign.publicKey), posts: [], relays: this.relaysNow(), net: this.net, signKey: sign,
      };
      c.tag = await channelTag(key);
      c.id = c.tag;
      c.rosters = { 0: { owner: c.owner, mods: [] } };
      this.convs.push(withNoMessages(c));
      await this._publishChannelInfo(c);
      await this.save();
      await this.resubscribe();
      this._shareChannel(c);
      return c;
    });
  },
  // The owner changes the channel's name, description or picture; every reader gets the new info.
  async editChannel(convId, { name, about, pic } = {}) {
    // Saved here at once; sending to the relays (up to several seconds) goes on behind, never before the answer.
    const c = this.convs.find((x) => x.id === convId);
    if (!this.isChannelOwner(c) || c.closed) return false;
    if (name !== undefined) { const n = nameStr(name, 60); if (!n) return false; c.name = n; }
    if (about !== undefined) c.about = cleanAbout(about) || undefined;
    if (pic !== undefined) c.pic = cleanChannelPic(pic ? { a: pic.avatar, d: pic.photo } : null) || undefined;
    await this.save();
    this._sendChannelInfo(c);
    return true;
  },
  // The channel's info (and its directory listing when public) to the relays, in the background.
  _sendChannelInfo(c) {
    this.enqueue(async () => {
      if (!this.convs.includes(c)) return;
      await this._publishChannelInfo(c);
      if (c.public) await this._publishChannelListing(c);
      await this.save();
    }, { background: true }).catch((e) => console.warn("channel info", e));
  },
  // The channel a link leads to, when this person already has it (the key in the link changes, its owner does not).
  channelOfLink(raw) {
    const inv = decodeChannelLink(raw);
    return inv ? this.convs.find((c) => c.kind === "channel" && !c.left && c.ownerHash === inv.ownerHash) : undefined;
  },
  channelLink(convId) {
    const c = this.convs.find((x) => x.id === convId);
    if (!this.isChannelOwner(c)) throw new Error("only the owner can share a channel link");
    return encodeChannelLink({ key: c.key, ownerHash: c.ownerHash, epoch: c.epoch });
  },
  async peekChannel(raw) {
    const inv = decodeChannelLink(raw);
    if (!inv) throw new Error("bad channel link");
    const tag = await channelTag(inv.key);
    if (!this.channelPeeks) this.channelPeeks = new Map();
    if (!this.channelPeeks.has(tag)) {
      this.channelPeeks.set(tag, { ...inv, info: null, seen: new Set() });
      await this.resubscribe();
    }
    return this.channelPeeks.get(tag);
  },
  async joinChannel(raw) {
    const inv = decodeChannelLink(raw);
    if (!inv) throw new Error("bad channel link");
    const tag = await channelTag(inv.key);
    if (this.convs.some((c) => c.kind === "channel" && c.tag === tag)) return this.convs.find((c) => c.tag === tag);
    const peek = await this.peekChannel(raw);
    for (let i = 0; i < 150 && !peek.info; i++) await new Promise((r) => setTimeout(r, 100));
    if (!peek.info) throw new Error("channel not found");
    const info = peek.info;
    for (const id of peek.seen || []) { this.seen.delete(id); this.pool.seen.delete(id); }
    const c = {
      id: "", kind: "channel", name: info.name, ownerName: info.ownerName || "", created: Date.now(), role: "subscriber",
      key: inv.key, epoch: Math.max(inv.epoch, info.epoch || 0), ownerHash: inv.ownerHash, owner: info.owner, anchor: info.anchor, mods: info.mods || [], chain: info.chain || [], posts: [],
      ...(info.about ? { about: info.about } : {}), ...(info.pic ? { pic: info.pic } : {}),
      relays: this.relaysNow(), net: this.net, linkEpoch: inv.epoch, linkTime: Date.now(), oldKeys: [], oldTags: [],
    };
    c.tag = tag;
    c.id = info.id || tag;
    this.convs.push(withNoMessages(c));
    await this.save();
    await this.resubscribe();
    this._shareChannel(c);
    this.enqueue(async () => { await this._sayHere(c); await this.save(); }, { background: true }).catch((e) => console.warn("channel presence", e));
    return c;
  },

  // The post shows at once (a photo with its upload spinner); the upload, signature and sending follow.
  // A photo post returns before it is sent; a text post once it is signed and handed to the relays.
  async publishChannelPost(convId, { text = "", prepared = null, file: given = null, share = null, shareable = false } = {}) {
    const c = this.convs.find((x) => x.id === convId);
    text = String(text || "").trim().slice(0, POST_MAX);
    if (!this.isChannelModerator(c) || c.closed || (!text && !prepared && !given)) return null;
    if (prepared && !String(prepared.mime || "").startsWith("image/")) return null; // a channel carries text and photos
    const myKey = keyB64(c.signKey.publicKey);
    const local = {
      id: `tmp${newId()}`, ts: Date.now(), mine: true, key: myKey, owner: c.role === "owner" || undefined, author: c.role === "owner" ? "" : this.me?.name || "?",
      text, share: share || undefined, shareable: shareable || undefined, reactions: {}, status: prepared ? "uploading" : "sending",
      file: prepared ? { mime: prepared.mime, name: prepared.name, size: prepared.bytes?.length, w: prepared.w, h: prepared.h, preview: prepared.preview } : given || undefined,
    };
    c.posts = [...(c.posts || []), local].slice(-MAX_POSTS);
    this.onChange();
    const run = (async () => {
      try {
        let file = given || undefined;
        if (prepared) {
          const { bytes, preview, ...info } = prepared;
          file = await this.uploadFile(bytes, info); // outside the queue: other work goes on meanwhile
          await this.store.set(`file-${file.x}`, bytes);
        }
        await this.enqueue(async () => {
          const data = { text, file, sh: share || undefined, os: shareable || undefined, author: myKey, key: myKey };
          const body = await this._channelSign("post", c, data);
          Object.assign(local, { id: body.id, ts: body.ts, file });
          delete local.status;
          await this._publishChannel(c, "post", body);
          await this.save();
        });
      } catch (e) {
        console.warn("channel post", e);
        local.status = "failed";
        await this.save();
      }
    })();
    if (!prepared) await run;
    return local;
  },
  // A post that could not be sent: the author removes it from this device.
  async dropUnsentChannelPost(convId, postId) {
    const c = this.convs.find((x) => x.id === convId);
    if (!c?.posts?.some((p) => p.id === postId && p.status === "failed")) return false;
    c.posts = c.posts.filter((p) => p.id !== postId);
    await this.save();
    return true;
  },
  async relayPostToChannel(convId, postId, channelConvId) {
    const from = this.convs.find((x) => x.id === convId), p = this.findPost(from, postId), c = this.convs.find((x) => x.id === channelConvId);
    if (!p?.shareable || !this.isChannelModerator(c)) return null;
    const share = { n: p.share?.n || (p.mine ? this.me?.name : p.name) || "?", h: (p.share?.h || 0) + 1 };
    const file = p.file?.mime?.startsWith("image/") ? p.file : null;
    if (!p.text && !file) return null;
    return this.publishChannelPost(c.id, { text: p.text || "", file, share, shareable: p.shareable });
  },
  async reactChannelPost(convId, postId, reaction) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId), p = c?.posts?.find((x) => x.id === postId);
      if (!p || c.closed || !CHANNEL_REACTIONS.includes(reaction)) return false;
      c.reactionKey ||= await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
      const next = p.myReaction === reaction ? null : reaction;
      const data = { to: p.id, e: next, key: keyB64(c.reactionKey.publicKey) };
      const body = await this._channelSign("react", c, data, c.reactionKey);
      await this._applyReaction(c, p, { ...body, e: next, key: c.reactionKey.publicKey }, hex((await sha256(c.reactionKey.publicKey)).slice(0, 16)));
      await this._publishChannel(c, "react", body);
      await this.save();
      return true;
    });
  },
  async _applyReaction(c, p, m, keyHash) {
    p.reactions ||= {};
    p.reactAt ||= {}; // when each reader last reacted: an older reaction coming late does not undo it
    p.reactAt[keyHash] = m.ts;
    for (const [e, keys] of Object.entries(p.reactions)) {
      const next = keys.filter((k) => k !== keyHash);
      if (next.length) p.reactions[e] = next; else delete p.reactions[e];
    }
    if (m.e) p.reactions[m.e] = [...(p.reactions[m.e] || []), keyHash];
    if (c.reactionKey && keyHash === hex((await sha256(c.reactionKey.publicKey)).slice(0, 16))) p.myReaction = m.e || undefined;
  },
  async deleteChannelPost(convId, postId) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId), p = c?.posts?.find((x) => x.id === postId);
      if (!p || c.closed || !(c.role === "owner" || (c.role === "moderator" && p.mine))) return false;
      const data = { to: p.id, author: keyB64(c.signKey.publicKey), key: keyB64(c.signKey.publicKey) };
      const body = await this._channelSign("delete", c, data);
      this._deleteChannelPost(c, p);
      await this._publishChannel(c, "delete", body);
      await this.save();
      return true;
    });
  },
  // The channel is on screen: the posts shown for the first time are counted as viewed, in one event.
  async channelViewed(convId) {
    const c = this.convs.find((x) => x.id === convId);
    if (!c || c.kind !== "channel" || c.closed || Date.now() - (c.seenAt || 0) < SEEN_EVERY_MS) return;
    const sent = new Set(c.seenSent || []);
    const ids = (c.posts || []).filter((p) => !p.mine && !p.deleted && !sent.has(p.id) && Date.now() - p.ts < POST_KEEP_MS).map((p) => p.id).slice(-MAX_SEEN_IDS);
    if (!ids.length) return;
    c.seenAt = Date.now();
    return this.enqueue(async () => {
      c.reactionKey ||= await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
      const body = await this._channelSign("seen", c, { ids, key: keyB64(c.reactionKey.publicKey) }, c.reactionKey);
      c.seenSent = [...(c.seenSent || []), ...ids].slice(-MAX_POSTS);
      await this._publishChannel(c, "seen", body);
      await this.save();
    }, { background: true });
  },
  channelViews(p) { return (p?.viewers?.length || 0) + (p?.viewsMore || 0); },
  async _onChannelSeen(c, m) {
    // Only the owner and moderators show the counts; the others do not keep them.
    if (!this.isChannelModerator(c) || !(await this._channelVerify(m, m.key))) return;
    const who = hex((await sha256(unb64(m.key))).slice(0, 4));
    for (const id of m.ids) {
      const p = c.posts?.find((x) => x.id === id);
      if (!p || p.deleted) continue;
      p.viewers ||= [];
      if (p.viewers.includes(who)) continue;
      if (p.viewers.length < MAX_VIEWERS) p.viewers.push(who); else p.viewsMore = (p.viewsMore || 0) + 1;
    }
  },
  _deleteChannelPost(c, p) { for (const k of ["text", "file", "share", "shareable", "reactions", "reactAt", "myReaction"]) delete p[k]; p.deleted = true; },

  async rotateChannel(convId) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      if (!this.isChannelOwner(c) || c.closed) return null;
      const key = rand(32), data = { key: keyB64(key), owner: c.owner };
      const body = await this._channelSign("rotate", c, data);
      await this._publishChannel(c, "rotate", body);
      await this._applyRotation(c, cleanChannelBody(body, Date.now()), key);
      await this._publishChannelInfo(c);
      if (c.public) await this._publishChannelListing(c);
      await this.save();
      await this.resubscribe();
      return this.channelLink(c.id);
    });
  },
  async _applyRotation(c, m, suppliedKey = null) {
    const key = suppliedKey || unb64(m.key);
    c.oldKeys = [...(c.oldKeys || []), { epoch: c.epoch, key: c.key, tag: c.tag }].slice(-20);
    c.oldTags = [...(c.oldTags || []), c.tag].slice(-20);
    c.key = key; c.epoch += 1; c.tag = await channelTag(key);
    c.rosters = { ...c.rosters, [c.epoch]: { owner: c.owner, mods: c.mods } };
  },
  async removeChannelModerator(convId, key) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      if (!this.isChannelOwner(c) || c.closed) return false;
      const mods = c.mods.filter((m) => m.k !== key);
      if (mods.length === c.mods.length) return false;
      const body = await this._channelSign("roster", c, { mods, owner: c.owner });
      c.mods = mods; c.rosters = { ...c.rosters, [c.epoch]: { owner: c.owner, mods } };
      await this._publishChannel(c, "roster", body);
      await this._publishChannelInfo(c);
      await this.save();
      return true;
    });
  },
  async closeChannel(convId) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      if (!this.isChannelOwner(c) || c.closed) return false;
      const body = await this._channelSign("close", c, { owner: c.owner });
      c.closed = true;
      if (c.public) await this._unpublishChannelListing(c);
      await this._publishChannel(c, "close", body);
      await this._publishChannelInfo(c);
      await this.save();
      await this.resubscribe();
      return true;
    });
  },
  async leaveChannel(convId) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      if (!c || c.kind !== "channel" || c.role === "owner") return false;
      try { await this._sayHere(c, "bye"); } catch (e) { console.warn("channel bye", e); }
      this.convs = this.convs.filter((x) => x !== c);
      await this.save();
      await this.resubscribe();
      return true;
    });
  },

  async offerChannelRole(directConvId, channelConvId, role) {
    return this.enqueue(async () => {
      const direct = this.convs.find((x) => x.id === directConvId), c = this.convs.find((x) => x.id === channelConvId);
      if (!direct || direct.kind !== "direct" || !this.isChannelOwner(c) || c.closed || !["moderator", "owner"].includes(role)) return false;
      // Only the person asked, in this conversation, can answer (anyone in the channel knows its id).
      c.pending = { ...(c.pending || {}), [direct.id]: role };
      await this._sendPayload(direct, { t: "channel-offer", ch: c.id, role, key: keyB64(c.key), name: c.name, ep: c.epoch, ownerHash: c.ownerHash, owner: c.owner }, { kind: "channel-offer", channel: c.name, role });
      return true;
    });
  },
  channelOfferMsg(directConvId, msgId) {
    const direct = this.convs.find((x) => x.id === directConvId);
    return direct?.messages?.find((x) => x.id === msgId && x.kind === "channel-offer" && x.from === "peer") || null;
  },
  async declineChannelOffer(directConvId, msgId) {
    const msg = this.channelOfferMsg(directConvId, msgId);
    if (!msg || msg.done) return false;
    msg.done = "declined";
    await this.save();
    return true;
  },
  async acceptChannelOffer(directConvId, msgId) {
    return this.enqueue(() => this._acceptChannelOffer(directConvId, msgId));
  },
  async _acceptChannelOffer(directConvId, msgId) {
    const msg = this.channelOfferMsg(directConvId, msgId);
    if (!msg || msg.done) return false;
    const channelId = msg.offer.ch, offer = { ...msg.offer, directConvId };
    const sign = await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
    let c = this.convs.find((x) => x.kind === "channel" && x.ownerHash === offer.ownerHash);
    if (!c) {
      const key = unb64(offer.key);
      c = { id: channelId, kind: "channel", name: offer.name || "", created: Date.now(), role: offer.role === "owner" ? "subscriber" : "moderator", key, epoch: offer.epoch, ownerHash: offer.ownerHash, owner: offer.owner, anchor: offer.owner, mods: [], chain: [], posts: [], relays: this.relaysNow(), net: this.net, signKey: sign };
      c.tag = await channelTag(key);
      this.convs.push(withNoMessages(c));
      this._shareChannel(c);
    } else {
      c.signKey ||= sign;
      if (offer.role === "moderator" && c.role === "subscriber") c.role = "moderator";
      delete c.linkTime; // it follows the owner's changes of link from now on
    }
    if (keyB64(c.key) !== offer.key && offer.epoch >= c.epoch) {
      c.oldKeys = [...(c.oldKeys || []), { epoch: c.epoch, key: c.key, tag: c.tag }].slice(-20);
      c.oldTags = [...(c.oldTags || []), c.tag].slice(-20);
      c.key = unb64(offer.key); c.epoch = offer.epoch; c.tag = await channelTag(c.key);
    }
    c.reactionKey ||= await this.cs(PQ_CIPHERSUITE).impl.signature.keygen();
    await this._sendPayload(this.convs.find((x) => x.id === offer.directConvId), { t: "channel-answer", ch: channelId, key: keyB64((c.signKey || sign).publicKey) }, { kind: "channel-answer", channel: c.name, role: offer.role });
    msg.done = "accepted";
    try { await this._sayHere(c); } catch (e) { console.warn("channel presence", e); }
    await this.save();
    await this.resubscribe();
    return true;
  },
  async _onChannelOffer(direct, sender, m) {
    if (direct.kind !== "direct" || !m.ch || !["moderator", "owner"].includes(m.role) || typeof m.key !== "string" || m.key.length !== 44 || !m.ownerHash || !m.owner) return;
    if (direct.messages.some((x) => x.id === m.id && x.from === "peer")) return;
    const offer = { ch: m.ch, role: m.role, key: m.key, name: m.name, epoch: m.epoch, ownerHash: m.ownerHash, owner: m.owner };
    direct.messages.push({ id: m.id, from: "peer", sender: sender?.name || "?", ts: m.ts, receivedAt: Date.now(), kind: "channel-offer", offer });
    if (!direct.muted) direct.unread = (direct.unread || 0) + 1;
    try { this.onAlert(direct, "notify.channelOffer", { name: sender?.name || "?", channel: m.name || "" }); } catch (e) { console.warn(e); }
  },
  async _onChannelAnswer(direct, sender, m) {
    const c = this.convs.find((x) => x.kind === "channel" && x.id === m.ch);
    if (!this.isChannelOwner(c) || typeof m.key !== "string" || m.key.length > 3000) return;
    const role = c.pending?.[direct.id];
    if (!role) return; // nobody asked this person, or not in this conversation
    const { [direct.id]: _, ...rest } = c.pending;
    c.pending = rest;
    direct.messages.push(this.sysMsg(role === "owner" ? "system.channelHandedOver" : "system.channelModAdded", { name: sender?.name || "?", channel: c.name }));
    if (role === "owner") return this._transferChannel(c, m.key);
    const mods = [...c.mods.filter((x) => x.k !== m.key), { k: m.key, n: sender?.name || "?" }].slice(-MAX_MODS);
    const body = await this._channelSign("roster", c, { mods, owner: c.owner });
    c.mods = mods; c.rosters = { ...c.rosters, [c.epoch]: { owner: c.owner, mods } };
    await this._publishChannel(c, "roster", body);
    await this._publishChannelInfo(c);
    await this.save();
  },
  async _transferChannel(c, newOwner) {
    if (c.public) await this._unpublishChannelListing(c);
    const cert = b64(await this.cs(PQ_CIPHERSUITE).impl.signature.sign(c.signKey.signKey, transferData(c.id, c.epoch + 1, newOwner)));
    const body = await this._channelSign("transfer", c, { to: newOwner, cert, owner: c.owner });
    c.chain = [...c.chain, { k: newOwner, s: cert, e: c.epoch + 1 }].slice(-20);
    c.owner = newOwner; c.role = "subscriber"; c.epoch += 1;
    c.public = false; delete c.listingKey; delete c.listingEventId; delete c.listingAt;
    c.rosters = { ...c.rosters, [c.epoch]: { owner: newOwner, mods: c.mods } };
    await this._publishChannel(c, "transfer", body);
    c.pending = {};
    await this.save();
    await this.resubscribe();
  },

  // again: an event already taken by a version that lost early reactions (see recount): only those are read.
  async onChannelEvent(c, evt, { again = false } = {}) {
    let m;
    const tag = evt.tags?.find((x) => x[0] === "h")?.[1];
    const old = (c.oldKeys || []).find((x) => x.tag === tag);
    const key = old ? old.key : c.key;
    try { const raw = await channelOpen(key, evt.content); m = cleanChannelBody(raw, Date.now()); if (m) m.raw = raw; } catch { return; }
    if (!m || m.ch !== c.id) return;
    if (again && m.t !== "react" && m.t !== "delete") return;
    if (m.t === "info") { await this._onChannelInfo(c, m); return this._releaseHeld(c); }
    if (m.t === "rotate" && c.linkTime && m.ts <= c.linkTime) return;
    if (m.t === "post") return this._onChannelPost(c, m);
    if (m.t === "delete") return this._onChannelDelete(c, m);
    if (m.t === "react") { await this._onChannelReaction(c, m); if (!again) this.onChange(); return "later"; } // shown at once
    if (m.t === "seen") { await this._onChannelSeen(c, m); return "later"; }
    if (m.t === "here" || m.t === "bye") { await this._onChannelPresence(c, m); return "later"; }
    if (m.t === "rotate") return this._onChannelRotate(c, m);
    if (m.t === "roster") { await this._onChannelRoster(c, m); return this._releaseHeld(c); }
    if (m.t === "transfer") { await this._onChannelTransfer(c, m); return this._releaseHeld(c); }
    if (m.t === "close") return this._onChannelClose(c, m);
  },
  async onChannelPeek(peek, evt) {
    peek.seen ||= new Set();
    if (peek.seen.has(evt.id)) return;
    peek.seen.add(evt.id);
    let m;
    try { const raw = await channelOpen(peek.key, evt.content); m = cleanChannelBody(raw, Date.now()); if (m) m.raw = raw; } catch { return; }
    if (m?.t !== "info") return;
    const c = { ...peek, id: m.ch, owner: m.owner, mods: m.mods, chain: m.chain, rosters: { [m.ep]: { owner: m.owner, mods: m.mods } } };
    if (await this._onChannelInfo(c, m)) peek.info = { id: m.ch, name: c.name, ownerName: c.ownerName, owner: c.owner, anchor: c.anchor, mods: c.mods, chain: c.chain, epoch: m.ep, closed: c.closed, about: c.about, pic: c.pic };
  },
  serializeChannel(c) {
    return {
      id: c.id, kind: "channel", name: c.name, ownerName: c.ownerName || "", created: c.created, role: c.role, key: keyB64(c.key), epoch: c.epoch,
      ownerHash: c.ownerHash, owner: c.owner, anchor: c.anchor, mods: c.mods, chain: c.chain, posts: c.posts, relays: c.relays,
      net: c.net, tag: c.tag, rosters: c.rosters, oldKeys: (c.oldKeys || []).map((x) => ({ ...x, key: keyB64(x.key) })),
      oldTags: c.oldTags, signKey: c.signKey ? { signKey: keyB64(c.signKey.signKey), publicKey: keyB64(c.signKey.publicKey) } : undefined,
      reactionKey: c.reactionKey ? { signKey: keyB64(c.reactionKey.signKey), publicKey: keyB64(c.reactionKey.publicKey) } : undefined,
      ...(c.public ? { public: true } : {}), ...(c.listingKey ? { listingKey: c.listingKey } : {}),
      ...(c.listingEventId ? { listingEventId: c.listingEventId } : {}), ...(c.listingAt ? { listingAt: c.listingAt } : {}),
      ...(c.linkTime ? { linkTime: c.linkTime } : {}), ...(c.infoAt ? { infoAt: c.infoAt } : {}), ...(c.pending && Object.keys(c.pending).length ? { pending: c.pending } : {}), ...(c.closed ? { closed: true } : {}), ...(c.left ? { left: true } : {}), ...(c.muted ? { muted: c.muted } : {}), ...(c.pinned ? { pinned: c.pinned } : {}), ...(c.archived ? { archived: true } : {}), ...(c.listAt ? { listAt: c.listAt } : {}),
      ...(c.recount ? {} : { reactV: 2 }), ...(c.early && Object.keys(c.early).length ? { early: c.early } : {}), ...(c.held?.length ? { held: c.held } : {}),
      ...(c.seenSent?.length ? { seenSent: c.seenSent } : {}), ...(c.hereAt ? { hereAt: c.hereAt } : {}), ...(c.audience && Object.keys(c.audience).length ? { audience: c.audience } : {}), ...(c.about ? { about: c.about } : {}), ...(c.pic ? { pic: c.pic } : {}),
    };
  },
  loadStoredChannel(c) {
    withNoMessages(c);
    // The app stopped while a post was going out: it was not sent (its photo preview is gone too).
    for (const p of c.posts || []) if (p.status === "uploading" || p.status === "sending") { p.status = "failed"; if (p.file) delete p.file.preview; }
    // Before December 31, 2026, a reaction received before its post was lost for good: read them again, once.
    if (!(c.reactV >= 2)) c.recount = true;
    c.key = unb64(c.key);
    if (c.signKey) c.signKey = { signKey: unb64(c.signKey.signKey), publicKey: unb64(c.signKey.publicKey) };
    if (c.reactionKey) c.reactionKey = { signKey: unb64(c.reactionKey.signKey), publicKey: unb64(c.reactionKey.publicKey) };
    c.oldKeys = (c.oldKeys || []).map((x) => ({ ...x, key: unb64(x.key) }));
    return c;
  },
  async onLinkChannels(link, body) {
    const meta = cleanFile({ ...body.a, name: "channels", mime: "application/octet-stream" });
    if (!meta) return;
    let archive;
    try { archive = JSON.parse(td.decode(await downloadAndDecrypt(meta))); } catch { return; }
    for (const e of Array.isArray(archive?.channels) ? archive.channels.slice(0, 200) : []) {
      if (typeof e?.id !== "string" || !/^[0-9a-f]{32}$/.test(e.id) || !["owner", "moderator", "subscriber"].includes(e.role) || typeof e.key !== "string" || e.key.length !== 44) continue;
      if (e.left || this.convs.some((c) => c.id === e.id || c.tag === e.tag)) continue;
      const sign = e.signKey && typeof e.signKey.signKey === "string" && typeof e.signKey.publicKey === "string" ? { signKey: unb64(e.signKey.signKey), publicKey: unb64(e.signKey.publicKey) } : null;
      if (!sign && e.role !== "subscriber") continue;
      this.convs.push(withNoMessages({
        id: e.id, kind: "channel", name: nameStr(e.name, 60) || "", created: Number(e.created) || Date.now(), role: e.role, key: unb64(e.key), epoch: Number(e.epoch) || 0,
        ownerHash: typeof e.ownerHash === "string" ? e.ownerHash : "", owner: typeof e.owner === "string" ? e.owner : "", ownerName: nameStr(e.ownerName, 60) || "", anchor: typeof e.anchor === "string" ? e.anchor : "", mods: cleanMods(e.mods), chain: cleanChain(e.chain),
        posts: Array.isArray(e.posts) ? e.posts.filter((p) => p && typeof p.id === "string" && Number.isFinite(p.ts)).slice(-MAX_POSTS) : [], relays: this.relaysNow(), net: e.net === "tor" ? "tor" : "clear",
        tag: await channelTag(unb64(e.key)), rosters: e.rosters && typeof e.rosters === "object" ? e.rosters : {}, oldKeys: (Array.isArray(e.oldKeys) ? e.oldKeys : []).map((x) => ({ epoch: Number(x?.epoch) || 0, key: unb64(x?.key), tag: typeof x?.tag === "string" ? x.tag : "" })).filter((x) => x.key.length === 32 && /^[0-9a-f]{32}$/.test(x.tag)), oldTags: Array.isArray(e.oldTags) ? e.oldTags.filter((x) => typeof x === "string") : [], signKey: sign,
        reactionKey: e.reactionKey?.signKey && e.reactionKey?.publicKey ? { signKey: unb64(e.reactionKey.signKey), publicKey: unb64(e.reactionKey.publicKey) } : undefined,
        ...(e.public ? { public: true } : {}), ...(e.listingKey?.sk && e.listingKey?.pubkey ? { listingKey: e.listingKey } : {}),
        ...(typeof e.listingEventId === "string" ? { listingEventId: e.listingEventId } : {}), ...(Number.isFinite(e.listingAt) ? { listingAt: Number(e.listingAt) } : {}),
        ...(e.linkTime ? { linkTime: Number(e.linkTime) || Date.now() } : {}), ...(e.closed ? { closed: true } : {}), ...(e.muted ? { muted: e.muted } : {}), viaLink: link.id,
        // Pinned or archived on the other device: the same here (see listState in proto.js).
        ...(Number(e.pinned) > 0 && !e.archived ? { pinned: Number(e.pinned) } : {}), ...(e.archived ? { archived: true } : {}), ...(Number(e.listAt) > 0 ? { listAt: Number(e.listAt) } : {}),
        ...(cleanAbout(e.about) ? { about: cleanAbout(e.about) } : {}), ...(cleanChannelPic(e.pic) ? { pic: cleanChannelPic(e.pic) } : {}),
      }));
    }
    await this.save();
    await this.resubscribe();
  },
  async _verifyOwner(c, m) {
    const roster = this.channelRoster(c, m.ep);
    return !!roster && m.owner === roster.owner && await this._channelVerify(m, roster.owner);
  },
  async _onChannelInfo(c, m) {
    // The link names the first owner (anchor); each hand-over since is a certificate signed by the owner before.
    if (b64u.enc((await sha256(unb64(m.anchor))).slice(0, 16)) !== c.ownerHash || !(await this._verifyChain(c, m))) return;
    if (!(await this._channelVerify(m, m.owner))) return;
    if (m.ep < c.epoch || (m.name && m.ts < (c.infoAt || 0))) return;
    c.name = m.name; c.owner = m.owner; c.ownerName = m.ownerName; c.anchor = m.anchor; c.mods = m.mods; c.chain = m.chain; c.epoch = Math.max(c.epoch, m.ep);
    c.about = m.about || undefined; c.pic = m.pic || undefined;
    c.rosters = { ...c.rosters, [c.epoch]: { owner: m.owner, mods: m.mods } };
    c.infoAt = m.ts; if (m.closed) c.closed = true;
    if (this.channelPeeks?.get(c.tag)) this.channelPeeks.get(c.tag).info = { name: m.name, ownerName: m.ownerName, owner: m.owner, mods: m.mods, closed: m.closed };
    return true;
  },
  async _verifyChain(c, m) {
    let key = m.anchor;
    const certs = m.chain || [];
    let last = 0;
    for (const cert of certs) {
      if (cert.e <= last || cert.e > m.ep) return false;
      let ok = false;
      try { ok = await this.cs(PQ_CIPHERSUITE).impl.signature.verify(unb64(key), transferData(c.id, cert.e, cert.k), unb64(cert.s)); } catch { ok = false; }
      if (!ok) return false;
      key = cert.k; last = cert.e;
    }
    return key === m.owner;
  },
  async _onChannelPost(c, m) {
    const roster = this.channelRoster(c, m.ep);
    const allowed = roster && (m.key === roster.owner || roster.mods.some((x) => x.k === m.key));
    if (!allowed) return this._holdUnknown(c, m);
    if (!(await this._channelVerify(m, m.key))) return;
    if (Date.now() - m.ts > POST_KEEP_MS || c.posts?.some((p) => p.id === m.id)) return;
    const owner = m.key === roster.owner, author = owner ? "" : roster.mods.find((x) => x.k === m.key)?.n || "?";
    const myKey = c.signKey ? keyB64(c.signKey.publicKey) : null, mine = myKey === m.key;
    const p = { id: m.id, ts: m.ts, author, owner: owner || undefined, key: m.key, mine, text: m.text, file: m.file, share: m.sh, shareable: m.os, reactions: {} };
    c.posts = [...(c.posts || []), p].sort((a, b) => a.ts - b.ts).slice(-MAX_POSTS);
    await this._applyEarly(c, p);
    if (mine || p.deleted) return; // written on another of our linked devices
    c.unread = (c.unread || 0) + 1;
    try { this.onMessage?.(c, { text: m.text, sender: author, file: m.file }); } catch (e) { console.warn(e); }
  },
  async _onChannelDelete(c, m) {
    const p = c.posts?.find((x) => x.id === m.to), roster = this.channelRoster(c, m.ep);
    if (p?.deleted || !roster) return;
    // The owner deletes any post; a moderator still named deletes his own.
    const owner = m.key === roster.owner || m.key === c.owner;
    const mod = roster.mods.some((x) => x.k === m.key);
    if (!owner && !mod) return this._holdUnknown(c, m);
    if (!(owner || (mod && (!p || (!!p.key && m.key === p.key)))) || !(await this._channelVerify(m, m.key))) return;
    if (p) return this._deleteChannelPost(c, p);
    const e = this._earlyFor(c, m.to); // whose post it is: known when it comes
    if (owner) e.del = true; else e.delBy = [...new Set([...(e.delBy || []), m.key])].slice(-MAX_MODS);
  },
  async _onChannelReaction(c, m) {
    const p = c.posts?.find((x) => x.id === m.to);
    if (p?.deleted) return;
    const hash = hex((await sha256(unb64(m.key))).slice(0, 16));
    if ((p?.reactAt?.[hash] || 0) >= m.ts || !(await this._channelVerify(m, m.key))) return;
    if (p) return this._applyReaction(c, p, m, hash);
    const e = this._earlyFor(c, m.to), r = (e.r ||= {});
    if ((r[hash]?.[1] || 0) >= m.ts || (!r[hash] && Object.keys(r).length >= MAX_EARLY_REACTIONS)) return;
    r[hash] = [m.e, m.ts];
  },
  // A relay may send a moderator's post before the event that names them: kept, not shown, until that event
  // comes. It was thrown away, and lost for good (an event is taken once). Never shown if they are not named.
  async _holdUnknown(c, m) {
    const held = (c.held || []).filter((x) => Date.now() - x.at < HELD_MS);
    if (held.some((x) => x.m.id === m.id) || held.filter((x) => x.m.key === m.key).length >= MAX_HELD_PER_KEY) return;
    if (!(await this._channelVerify(m, m.key))) return;
    const { t, id, ts, ch, ep, sig } = m.raw;
    c.held = [...held, { at: Date.now(), m: { t, id, ts, ch, ep, sig, ...pick(m.raw, FIELDS[t]) } }].slice(-MAX_HELD);
  },
  // The owner or the moderators changed: what waited for that is read again, in order.
  async _releaseHeld(c) {
    if (!c.held?.length) return;
    const now = Date.now(), ready = [], wait = [];
    for (const x of c.held) {
      if (now - x.at >= HELD_MS) continue;
      const roster = this.channelRoster(c, x.m.ep);
      (x.m.key === roster.owner || roster.mods.some((y) => y.k === x.m.key) ? ready : wait).push(x);
    }
    c.held = wait;
    for (const x of ready.sort((a, b) => a.m.ts - b.m.ts)) {
      const m = cleanChannelBody(x.m, now);
      if (!m) continue;
      m.raw = x.m;
      if (m.t === "post") await this._onChannelPost(c, m); else if (m.t === "delete") await this._onChannelDelete(c, m);
    }
  },
  // What came before its post, kept until it does.
  _earlyFor(c, postId) {
    c.early ||= {};
    if (!Object.hasOwn(c.early, postId)) {
      const old = Object.entries(c.early).filter(([, e]) => Date.now() - e.at < POST_KEEP_MS).sort((a, b) => a[1].at - b[1].at).slice(-(MAX_EARLY_POSTS - 1));
      c.early = Object.fromEntries([...old, [postId, { at: Date.now() }]]);
    }
    return c.early[postId];
  },
  async _applyEarly(c, p) {
    const e = c.early && Object.hasOwn(c.early, p.id) ? c.early[p.id] : null;
    if (!e) return;
    delete c.early[p.id];
    if (e.del || e.delBy?.includes(p.key)) return this._deleteChannelPost(c, p);
    for (const [hash, [emoji, ts]] of Object.entries(e.r || {})) await this._applyReaction(c, p, { e: emoji, ts }, hash);
  },
  // Channels kept by an older version: their reactions are read again from the relays, once. Done when every
  // connected relay has sent all it keeps (tried at the next start otherwise).
  // Hundreds of events, on a phone: a little at a time, after any message to send or receive, and saved once
  // at the end (a save goes over every conversation; one per event kept messages waiting for minutes).
  recountLater(evt) {
    const h = Array.isArray(evt.tags) ? evt.tags.find((t) => Array.isArray(t) && t[0] === "h")?.[1] : null;
    const c = h && this.convs.find((x) => x.recount && x.kind === "channel" && (x.tag === h || (x.oldTags || []).includes(h)));
    if (!c) return false;
    (this.recountList ||= []).push([c, evt]);
    if (!this.recounting) { this.recounting = true; this.enqueue(() => this._recountSome(), { background: true }); }
    return true;
  },
  async _recountSome() {
    const t0 = Date.now();
    while (this.recountList.length && Date.now() - t0 < 40) {
      const [c, evt] = this.recountList.shift();
      try { await this.onChannelEvent(c, evt, { again: true }); } catch (e) { console.warn("recount", e); }
    }
    if (this.recountList.length) { setTimeout(() => this.enqueue(() => this._recountSome(), { background: true }), 10); return; } // the screen gets its turn
    this.recounting = false;
    await this.save();
  },
  watchRecount() {
    if (!this.convs.some((c) => c.kind === "channel" && c.recount)) return;
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (!this.convs.some((c) => c.recount)) return clearInterval(timer);
      const open = this.pool.relays.filter((r) => r.state === "open" && !r.url.startsWith("mesh:"));
      if (Date.now() - t0 < (this.recountMs ?? 30000) || !open.length || this.backlogTimer || this.recounting || !open.every((r) => this.subIds?.every((id) => this.eose?.get(r.url)?.has(id)))) return;
      clearInterval(timer);
      this.enqueue(async () => { for (const c of this.convs) if (this.onNet(c)) delete c.recount; await this.save(); }, { background: true }).catch((e) => console.warn("recount", e));
    }, Math.min(5000, this.recountMs ?? 5000));
  },
  async _onChannelRotate(c, m) {
    if (m.ep !== c.epoch || !(await this._verifyOwner(c, m))) return;
    await this._applyRotation(c, m);
    await this.save();
    await this.resubscribe();
  },
  async _onChannelRoster(c, m) {
    if (m.ep !== c.epoch || !(await this._verifyOwner(c, m))) return;
    c.mods = m.mods; c.rosters = { ...c.rosters, [c.epoch]: { owner: c.owner, mods: m.mods } };
    if (c.role === "moderator" && c.signKey && !m.mods.some((x) => x.k === keyB64(c.signKey.publicKey))) c.role = "subscriber";
  },
  async _onChannelTransfer(c, m) {
    if (m.ep !== c.epoch || !(await this._verifyOwner(c, m))) return;
    let ok = false;
    try { ok = await this.cs(PQ_CIPHERSUITE).impl.signature.verify(unb64(c.owner), transferData(c.id, m.ep + 1, m.to), unb64(m.cert)); } catch { ok = false; }
    if (!ok) return;
    c.chain = [...c.chain, { k: m.to, s: m.cert, e: m.ep + 1 }].slice(-20);
    const oldOwner = c.owner;
    c.owner = m.to; c.epoch += 1;
    const myKey = c.signKey ? keyB64(c.signKey.publicKey) : null;
    c.role = myKey === m.to ? "owner" : myKey === oldOwner ? "subscriber" : c.role;
    c.rosters = { ...c.rosters, [c.epoch]: { owner: m.to, mods: c.mods } };
    if (c.role === "owner") await this._publishChannelInfo(c);
    await this.save();
    await this.resubscribe();
  },
  async _onChannelClose(c, m) {
    if (m.ep !== c.epoch || !(await this._verifyOwner(c, m))) return;
    c.closed = true;
    await this.save();
    await this.resubscribe();
  },
};
