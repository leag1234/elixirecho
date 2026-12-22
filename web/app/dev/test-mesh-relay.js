import { signEvent } from "../src/nostr.js";
import { matchFilter, MeshRelay } from "../src/mesh.js";
import { Client } from "../src/proto.js";

const store = new Map();
globalThis.EchoMesh = {
  enabled() { return false; },
  all() { return JSON.stringify([...store.values()]); },
  put(json) {
    const evt = JSON.parse(json);
    if (store.has(evt.id)) return "0";
    store.set(evt.id, evt);
    return "1";
  },
};

function assert(ok, what) { if (!ok) throw new Error(what); }
function fakePool() {
  const delivered = [];
  return {
    relays: [], subs: new Map(), seen: new Set(), delivered,
    status() {}, onEose() {},
    deliver(evt, relay, sub) { delivered.push([evt, relay, sub]); },
  };
}

const now = Math.floor(Date.now() / 1000);
const text = signEvent({ content: "text", tags: [["h", "abc"]], created_at: now });
const post = signEvent({ kind: 1, content: "post", tags: [["h", "post"]], created_at: now - 100 });
const old = signEvent({ content: "old", tags: [["h", "abc"]], created_at: now - 200 });
store.set(text.id, text);
store.set(post.id, post);
store.set(old.id, old);

assert(matchFilter({ kinds: [445], "#h": ["abc"], since: now - 1 }, text), "match kinds, #h and since");
assert(!matchFilter({ kinds: [445], "#h": ["abc"], since: now - 1 }, old), "reject before since");
assert(!matchFilter({ "#h": ["other"] }, text), "reject other #h");

const pool = fakePool();
const mesh = new MeshRelay(pool);
pool.relays.push(mesh);
mesh.connect();
assert(mesh.state === "open", "mesh opens without a socket");
mesh.send(["REQ", "one", { kinds: [445], "#h": ["abc"], since: now - 1 }]);
assert(pool.delivered.length === 1 && pool.delivered[0][0].id === text.id, "REQ returns matching stored event");
assert(pool.delivered[0][2] === "one", "REQ event carries subscription id");
mesh.send(["CLOSE", "one"]);
assert(!mesh.subs.has("one"), "CLOSE forgets subscription");

const outgoing = signEvent({ content: "outgoing" });
const ack = await mesh.publish(outgoing, 50);
assert(ack.ok && store.has(outgoing.id), "publish stores event and resolves ok");
assert(globalThis.EchoMesh.put(JSON.stringify(outgoing)) === "0", "known put returns 0");

const open = { state: "open", published: [], publish(evt) { this.published.push(evt); return Promise.resolve({ ok: true }); } };
const closed = { state: "idle", published: [], publish(evt) { this.published.push(evt); return Promise.resolve({ ok: true }); } };
pool.relays.push(open, closed);
mesh.subs.set("wanted", [{ kinds: [445], "#h": ["abc"] }]);
mesh.subs.set("other", [{ kinds: [999] }]);
pool.delivered.length = 0;
mesh.incoming(text);
assert(pool.delivered.length === 1 && pool.delivered[0][2] === "wanted", "incoming reaches only matching subscriptions");
assert(open.published.length === 1 && closed.published.length === 0, "gateway publishes only to open relays");
assert(mesh.forwarded === 1, "forward count");

const bad = { ...signEvent({ content: "bad" }) };
bad.sig = "0".repeat(128);
pool.delivered.length = 0;
open.published.length = 0;
mesh.incoming(bad);
assert(pool.delivered.length === 0 && open.published.length === 0, "bad signature is not delivered or forwarded");

const client = new Client({});
client.pool = fakePool();
client.tor = false;
client.resubscribe = () => Promise.resolve();
client.setMesh(globalThis.EchoMesh.enabled());
assert(client.pool.relays.length === 0, "setMesh(false) never adds the relay");
client.setMesh(true);
assert(client.pool.relays.length === 1 && client.pool.relays[0] instanceof MeshRelay, "setMesh(true) adds the relay");
client.pool.relays[0].send(["REQ", "mesh", { kinds: [445], "#h": ["abc"], since: now - 1 }]);
assert(client.pool.delivered.length === 1 && client.pool.delivered[0][0].id === text.id, "REQ is answered while mesh is on");
client.setMesh(false);
assert(client.pool.relays.length === 0, "setMesh(false) removes the relay");
assert(client.meshRelay === null, "setMesh(false) forgets the relay");
client.tor = true;
client.setMesh(true);
assert(client.pool.relays.length === 0, "Tor mode never adds the mesh relay");

console.log("MESH RELAY OK");
