// Information channels: one owner, named moderators, and any number of silent subscribers.
// This is deliberately not MLS. A channel is a shared 256-bit broadcast key; events are sealed with
// keys derived from it and signed inside the sealed payload with ML-DSA channel keys.
import { signEvent } from "./nostr.js";
import { b64u, cleanFile, nameStr, newId, str, PQ_CIPHERSUITE } from "./proto.js";
import { downloadAndDecrypt } from "./media.js";
import { POST_KEEP_MS, POST_MAX, POST_TAKES } from "./posts.js";

export const CHANNEL_REACTIONS = POST_TAKES;
const te = new TextEncoder(), td = new TextDecoder();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha256 = async (u8) => new Uint8Array(await crypto.subtle.digest("SHA-256", u8));
const keyB64 = (u8) => b64(u8);
const keyHex = (u8) => hex(u8);
const MAX_MODS = 50, MAX_POSTS = 500;
// Views: a reader's app says once which posts it showed, under its random reaction key (never who it is).
const MAX_SEEN_IDS = 50, MAX_VIEWERS = 5000, SEEN_EVERY_MS = 10000;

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
    return { ...base, t: "info", name, owner: m.owner, ownerName: nameStr(m.ownerName, 60) || "", anchor: m.anchor, mods: cleanMods(m.mods), chain: cleanChain(m.chain), sig: m.sig, ...(m.closed === true ? { closed: true } : {}) };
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
  info: ["name", "ownerName", "owner", "anchor", "mods", "chain", "closed"], post: ["text", "file", "sh", "os", "author", "key"],
  delete: ["to", "author", "key"], react: ["to", "e", "key"], rotate: ["key", "owner"], roster: ["mods", "owner"],
  transfer: ["to", "cert", "owner"], close: ["owner"], seen: ["ids", "key"],
};
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const signedData = (type, ch, ep, id, ts, data) => te.encode(`oc/v1/channel/${type}|${ch}|${ep}|${id}|${ts}|${JSON.stringify(pick(data, FIELDS[type]))}`);
const transferData = (ch, ep, key) => te.encode(`oc/v1/channel/transfer-cert|${ch}|${ep}|${key}`);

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
    const data = { name: c.name, ownerName: c.ownerName || "", owner: c.owner, anchor: c.anchor || c.owner, mods: c.mods, chain: c.chain || [], ...(c.closed ? { closed: true } : {}) };
    const body = await this._channelSign("info", c, data);
    return this._publishChannel(c, "info", body);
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
      this.convs.push(c);
      await this._publishChannelInfo(c);
      await this.save();
      await this.resubscribe();
      this._shareChannel(c);
      return c;
    });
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
      relays: this.relaysNow(), net: this.net, linkEpoch: inv.epoch, linkTime: Date.now(), oldKeys: [], oldTags: [],
    };
    c.tag = tag;
    c.id = info.id || tag;
    this.convs.push(c);
    await this.save();
    await this.resubscribe();
    this._shareChannel(c);
    return c;
  },

  async publishChannelPost(convId, { text = "", prepared = null, file: given = null, share = null, shareable = false } = {}) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      text = text.trim().slice(0, POST_MAX);
      if (!this.isChannelModerator(c) || c.closed || (!text && !prepared && !given)) return null;
      let file = given || undefined;
      if (prepared && !String(prepared.mime || "").startsWith("image/")) return null; // a channel carries text and photos
      if (prepared) {
        const { bytes, preview, ...info } = prepared;
        file = await this.uploadFile(bytes, info);
        await this.store.set(`file-${file.x}`, bytes);
      }
      const data = { text, file, sh: share || undefined, os: shareable || undefined, author: keyB64(c.signKey.publicKey), key: keyB64(c.signKey.publicKey) };
      const body = await this._channelSign("post", c, data);
      const post = { id: body.id, ts: body.ts, mine: true, key: data.key, owner: c.role === "owner" || undefined, author: c.role === "owner" ? "" : this.me?.name || "?", text, file, share: share || undefined, shareable: shareable || undefined, reactions: {} };
      c.posts = [...(c.posts || []), post].slice(-MAX_POSTS);
      await this._publishChannel(c, "post", body);
      await this.save();
      return post;
    });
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
  _deleteChannelPost(c, p) { for (const k of ["text", "file", "share", "shareable", "reactions"]) delete p[k]; p.deleted = true; },

  async rotateChannel(convId) {
    return this.enqueue(async () => {
      const c = this.convs.find((x) => x.id === convId);
      if (!this.isChannelOwner(c) || c.closed) return null;
      const key = rand(32), data = { key: keyB64(key), owner: c.owner };
      const body = await this._channelSign("rotate", c, data);
      await this._publishChannel(c, "rotate", body);
      await this._applyRotation(c, cleanChannelBody(body, Date.now()), key);
      await this._publishChannelInfo(c);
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
      this.convs.push(c);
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
    const cert = b64(await this.cs(PQ_CIPHERSUITE).impl.signature.sign(c.signKey.signKey, transferData(c.id, c.epoch + 1, newOwner)));
    const body = await this._channelSign("transfer", c, { to: newOwner, cert, owner: c.owner });
    c.chain = [...c.chain, { k: newOwner, s: cert, e: c.epoch + 1 }].slice(-20);
    c.owner = newOwner; c.role = "subscriber"; c.epoch += 1;
    c.rosters = { ...c.rosters, [c.epoch]: { owner: newOwner, mods: c.mods } };
    await this._publishChannel(c, "transfer", body);
    c.pending = {};
    await this.save();
    await this.resubscribe();
  },

  async onChannelEvent(c, evt) {
    let m;
    const tag = evt.tags?.find((x) => x[0] === "h")?.[1];
    const old = (c.oldKeys || []).find((x) => x.tag === tag);
    const key = old ? old.key : c.key;
    try { const raw = await channelOpen(key, evt.content); m = cleanChannelBody(raw, Date.now()); if (m) m.raw = raw; } catch { return; }
    if (!m || m.ch !== c.id) return;
    if (m.t === "info") return this._onChannelInfo(c, m);
    if (m.t === "rotate" && c.linkTime && m.ts <= c.linkTime) return;
    if (m.t === "post") return this._onChannelPost(c, m);
    if (m.t === "delete") return this._onChannelDelete(c, m);
    if (m.t === "react") return this._onChannelReaction(c, m);
    if (m.t === "seen") return this._onChannelSeen(c, m);
    if (m.t === "rotate") return this._onChannelRotate(c, m);
    if (m.t === "roster") return this._onChannelRoster(c, m);
    if (m.t === "transfer") return this._onChannelTransfer(c, m);
    if (m.t === "close") return this._onChannelClose(c, m);
  },
  async onChannelPeek(peek, evt) {
    peek.seen ||= new Set(); peek.seen.add(evt.id);
    let m;
    try { const raw = await channelOpen(peek.key, evt.content); m = cleanChannelBody(raw, Date.now()); if (m) m.raw = raw; } catch { return; }
    if (m?.t !== "info") return;
    const c = { ...peek, id: m.ch, owner: m.owner, mods: m.mods, chain: m.chain, rosters: { [m.ep]: { owner: m.owner, mods: m.mods } } };
    if (await this._onChannelInfo(c, m)) peek.info = { id: m.ch, name: c.name, ownerName: c.ownerName, owner: c.owner, anchor: c.anchor, mods: c.mods, chain: c.chain, epoch: m.ep, closed: c.closed };
  },
  serializeChannel(c) {
    return {
      id: c.id, kind: "channel", name: c.name, ownerName: c.ownerName || "", created: c.created, role: c.role, key: keyB64(c.key), epoch: c.epoch,
      ownerHash: c.ownerHash, owner: c.owner, anchor: c.anchor, mods: c.mods, chain: c.chain, posts: c.posts, relays: c.relays,
      net: c.net, tag: c.tag, rosters: c.rosters, oldKeys: (c.oldKeys || []).map((x) => ({ ...x, key: keyB64(x.key) })),
      oldTags: c.oldTags, signKey: c.signKey ? { signKey: keyB64(c.signKey.signKey), publicKey: keyB64(c.signKey.publicKey) } : undefined,
      reactionKey: c.reactionKey ? { signKey: keyB64(c.reactionKey.signKey), publicKey: keyB64(c.reactionKey.publicKey) } : undefined,
      ...(c.linkTime ? { linkTime: c.linkTime } : {}), ...(c.infoAt ? { infoAt: c.infoAt } : {}), ...(c.pending && Object.keys(c.pending).length ? { pending: c.pending } : {}), ...(c.closed ? { closed: true } : {}), ...(c.left ? { left: true } : {}), ...(c.muted ? { muted: c.muted } : {}),
      ...(c.seenSent?.length ? { seenSent: c.seenSent } : {}),
    };
  },
  loadStoredChannel(c) {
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
      this.convs.push({
        id: e.id, kind: "channel", name: nameStr(e.name, 60) || "", created: Number(e.created) || Date.now(), role: e.role, key: unb64(e.key), epoch: Number(e.epoch) || 0,
        ownerHash: typeof e.ownerHash === "string" ? e.ownerHash : "", owner: typeof e.owner === "string" ? e.owner : "", ownerName: nameStr(e.ownerName, 60) || "", anchor: typeof e.anchor === "string" ? e.anchor : "", mods: cleanMods(e.mods), chain: cleanChain(e.chain),
        posts: Array.isArray(e.posts) ? e.posts.filter((p) => p && typeof p.id === "string" && Number.isFinite(p.ts)).slice(-MAX_POSTS) : [], relays: this.relaysNow(), net: e.net === "tor" ? "tor" : "clear",
        tag: await channelTag(unb64(e.key)), rosters: e.rosters && typeof e.rosters === "object" ? e.rosters : {}, oldKeys: (Array.isArray(e.oldKeys) ? e.oldKeys : []).map((x) => ({ epoch: Number(x?.epoch) || 0, key: unb64(x?.key), tag: typeof x?.tag === "string" ? x.tag : "" })).filter((x) => x.key.length === 32 && /^[0-9a-f]{32}$/.test(x.tag)), oldTags: Array.isArray(e.oldTags) ? e.oldTags.filter((x) => typeof x === "string") : [], signKey: sign,
        reactionKey: e.reactionKey?.signKey && e.reactionKey?.publicKey ? { signKey: unb64(e.reactionKey.signKey), publicKey: unb64(e.reactionKey.publicKey) } : undefined,
        ...(e.linkTime ? { linkTime: Number(e.linkTime) || Date.now() } : {}), ...(e.closed ? { closed: true } : {}), ...(e.muted ? { muted: e.muted } : {}), viaLink: link.id,
      });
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
    if (!allowed || !(await this._channelVerify(m, m.key))) return;
    if (Date.now() - m.ts > POST_KEEP_MS || c.posts?.some((p) => p.id === m.id)) return;
    const owner = m.key === roster.owner, author = owner ? "" : roster.mods.find((x) => x.k === m.key)?.n || "?";
    const myKey = c.signKey ? keyB64(c.signKey.publicKey) : null, mine = myKey === m.key;
    c.posts = [...(c.posts || []), { id: m.id, ts: m.ts, author, owner: owner || undefined, key: m.key, mine, text: m.text, file: m.file, share: m.sh, shareable: m.os, reactions: {} }]
      .sort((a, b) => a.ts - b.ts).slice(-MAX_POSTS);
    if (mine) return; // written on another of our linked devices
    c.unread = (c.unread || 0) + 1;
    try { this.onMessage?.(c, { text: m.text, sender: author, file: m.file }); } catch (e) { console.warn(e); }
  },
  async _onChannelDelete(c, m) {
    const p = c.posts?.find((x) => x.id === m.to), roster = this.channelRoster(c, m.ep);
    if (!p || !roster) return;
    // The owner deletes any post; a moderator still named deletes his own.
    const owner = m.key === roster.owner || m.key === c.owner;
    const own = !!p.key && m.key === p.key && roster.mods.some((x) => x.k === m.key);
    if (!(owner || own) || !(await this._channelVerify(m, m.key))) return;
    this._deleteChannelPost(c, p);
  },
  async _onChannelReaction(c, m) {
    const p = c.posts?.find((x) => x.id === m.to);
    const hash = hex((await sha256(unb64(m.key))).slice(0, 16));
    if (!p || p.deleted || !(await this._channelVerify(m, m.key))) return;
    await this._applyReaction(c, p, m, hash);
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
