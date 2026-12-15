// A small Nostr relay for the test suite, on this computer only: the tests never load public relays
// with bursts of traffic (public relays rate-limit, then block, an address that sends too much).
//   deno run --allow-net tools/test-relay.js [port]          (default 7777)
// Each path is a separate relay with its own events: ws://127.0.0.1:7777/nos.lol stands for wss://nos.lol.
// Behaves like the strfry relays Echo uses by default: signatures checked, events kept in memory,
// ephemeral kinds (20000–29999) delivered live and never kept, NIP-40 expiration honoured, messages over
// 131,072 bytes refused, subscriptions with ids, kinds, authors, #tags, since, until, limit; like
// relay.snort.social, a subscription with more than 20 filters is refused ("too many filters").
import { verifyEvent } from "../web/app/src/nostr.js";

const PORT = Number(Deno.args[0] || 7777);
const MAX_MESSAGE = 131072;
const MAX_FILTERS = 20;
const relays = new Map(); // path -> { events: Map(id -> evt), clients: Set(client) }
const relayOf = (path) => {
  if (!relays.has(path)) relays.set(path, { events: new Map(), clients: new Set() });
  return relays.get(path);
};
const ephemeral = (k) => k >= 20000 && k < 30000;
const expired = (e) => {
  const x = e.tags?.find((t) => t[0] === "expiration")?.[1];
  return x && Number(x) < Date.now() / 1000;
};
function matches(f, e) {
  if (f.ids && !f.ids.includes(e.id)) return false;
  if (f.kinds && !f.kinds.includes(e.kind)) return false;
  if (f.authors && !f.authors.includes(e.pubkey)) return false;
  if (f.since && e.created_at < f.since) return false;
  if (f.until && e.created_at > f.until) return false;
  for (const [k, v] of Object.entries(f)) {
    if (k[0] !== "#" || !Array.isArray(v)) continue;
    if (!e.tags.some((t) => t[0] === k.slice(1) && v.includes(t[1]))) return false;
  }
  return true;
}

Deno.serve({ port: PORT, hostname: "127.0.0.1", onListen: () => console.log(`test relay on ws://127.0.0.1:${PORT}/<name>`) }, (req) => {
  const path = new URL(req.url).pathname.slice(1) || "default";
  if (req.headers.get("upgrade") !== "websocket") {
    return new Response(JSON.stringify({ name: `test relay ${path}`, software: "echo test-relay", limitation: { max_message_length: MAX_MESSAGE } }), { headers: { "content-type": "application/nostr+json" } });
  }
  const { socket, response } = Deno.upgradeWebSocket(req);
  const relay = relayOf(path);
  const client = { socket, subs: new Map() };
  const send = (m) => { if (socket.readyState === 1) socket.send(JSON.stringify(m)); };
  socket.onopen = () => relay.clients.add(client);
  socket.onclose = () => relay.clients.delete(client);
  socket.onmessage = (m) => {
    if (typeof m.data !== "string") return;
    if (m.data.length > MAX_MESSAGE) { send(["NOTICE", "error: message too large"]); return; }
    let msg;
    try { msg = JSON.parse(m.data); } catch { return send(["NOTICE", "error: bad JSON"]); }
    const [type] = msg;
    if (type === "EVENT") {
      const e = msg[1];
      if (!e?.id || !verifyEvent(e)) return send(["OK", e?.id || "", false, "invalid: bad signature"]);
      if (relay.events.has(e.id)) return send(["OK", e.id, true, "duplicate: already have it"]);
      if (!ephemeral(e.kind) && !expired(e)) relay.events.set(e.id, e);
      send(["OK", e.id, true, ""]);
      for (const c of relay.clients) for (const [id, filters] of c.subs) {
        if (filters.some((f) => matches(f, e))) c.socket.readyState === 1 && c.socket.send(JSON.stringify(["EVENT", id, e]));
      }
    } else if (type === "REQ") {
      const [, id, ...filters] = msg;
      if (filters.length > MAX_FILTERS) { client.subs.delete(id); return send(["NOTICE", `too many filters (max ${MAX_FILTERS})`]); }
      client.subs.set(id, filters);
      const out = [];
      for (const e of relay.events.values()) if (!expired(e) && filters.some((f) => matches(f, e))) out.push(e);
      out.sort((a, b) => b.created_at - a.created_at);
      const limit = Math.min(...filters.map((f) => f.limit ?? Infinity));
      for (const e of out.slice(0, Number.isFinite(limit) ? limit : undefined)) send(["EVENT", id, e]);
      send(["EOSE", id]);
    } else if (type === "CLOSE") {
      client.subs.delete(msg[1]);
    }
  };
  return response;
});
