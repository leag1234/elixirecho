// Strict privacy mode, end to end over the public relays (Deno):
//   deno run --allow-net --config bots/deno.json web/app/dev/test-strict.js
// Agreement by both people, ephemeral messages erased on both sides, keys renewed after, online-only
// delivery (ephemeral relay events), resending, keys of a missed message dropped after a while, and
// turning it off (again by both).
import { Client, decodeInvite } from "../src/proto.js";
import { decode, mlsMessageDecoder, processMessage, clientStateDecoder } from "ts-mls";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
for (const c of [alice, bob]) { c.ephUnitMs = 20; c.strictDeliveryMs = 4000; } // 60 s timer -> 1.2 s
const { fragment } = await alice.createInvite({ label: "Bob", text: "Hi Bob" });
await bob.acceptInvite(decodeInvite(fragment));
await until(() => alice.convs.length === 1 && bob.convs.length === 1, "1:1 set up");
const a = alice.convs[0], b = bob.convs[0];
await until(() => a.people?.length === 2 && b.people?.length === 2, "both members known");
log("1:1 ready");

// 1. Alice asks; nothing changes until Bob agrees.
await alice.setStrict(a.id, true, 60);
await until(() => b.strict?.peer, "Bob sees the request");
if (a.strict.active || b.strict.active) throw new Error("strict mode on after one side only");
log("request seen by Bob:", b.messages.at(-1).key, "| active on either side:", false);
await bob.setStrict(b.id, true);
await until(() => a.strict?.active && b.strict?.active, "both active");
log("both agreed: strict mode on both sides, timer", a.strict.ttl, "s");

// 2. An ephemeral message: relayed as an ephemeral event, erased after display on both sides.
const epochBefore = b.epoch;
await alice.send(a.id, "this will vanish");
const sent = a.messages.find((m) => m.text === "this will vanish");
await until(() => b.messages.some((m) => m.text === "this will vanish"), "Bob receives it");
const got = b.messages.find((m) => m.text === "this will vanish");
if (!got.eph || got.eph.ttl !== 60 || !sent.eph) throw new Error("not marked ephemeral");
await bob.markRead(b.id);
await until(() => !b.messages.includes(got), "erased on Bob's side after the timer", 10000);
await until(() => !a.messages.includes(sent), "erased on Alice's side too (gone)", 15000);
await until(() => b.epoch > epochBefore, "keys renewed after the erase", 30000);
log("ephemeral message: erased on both sides, then keys renewed (epoch", epochBefore, "->", b.epoch, ")");

// 3. Online only: Bob "offline" (drops what relays deliver), Alice's message is not delivered.
const deliver = bob.pool.deliver.bind(bob.pool);
bob.pool.deliver = () => {};
await alice.send(a.id, "are you there?");
const lost = a.messages.find((m) => m.text === "are you there?");
await until(() => lost.status === "undelivered", "marked not delivered", 15000);
await sleep(3000); // a slow relay may still be forwarding it live: let that pass while Bob is "offline"
bob.pool.deliver = deliver;
await bob.resubscribe(); // back online: asks the relays again for everything since the start
await sleep(4000);
if (b.messages.some((m) => m.text === "are you there?")) throw new Error("a strict message was stored and delivered later");
log("offline peer: message marked not delivered, never delivered later (nothing stored)");
await alice.resend(a.id, lost.id);
await until(() => b.messages.some((m) => m.text === "are you there?"), "resent message arrives", 20000);
await until(() => lost.delivery, "delivery receipt", 20000);
log("resend once online: delivered");

// 3b. A relay keeps a copy of a message Bob never received (he was offline). Bob's device keeps the MLS key of
// that skipped message for late arrivals; in strict mode, only for a while: then the copy cannot be decrypted
// from Bob's device any more (ProVerif ephemeral-3). Timed here: kept 3 s instead of 10 minutes.
bob.strictKeepKeysMs = 3000; bob.keyPurgeEveryMs = 300;
const canDecrypt = async (content) => {
  const state = decode(clientStateDecoder, b.stateBytes);
  try { await processMessage({ context: bob.csOf(state).ctx, state, message: decode(mlsMessageDecoder, Uint8Array.from(atob(content), (ch) => ch.charCodeAt(0))), callback: () => "reject" }); return true; } catch { return false; }
};
const kept = [];
bob.pool.deliver = (evt) => { if (evt.tags?.some((t) => t[0] === "h" && t[1] === b.tag)) kept.push(evt); };
await alice.send(a.id, "kept by a relay");
const missed = a.messages.find((m) => m.text === "kept by a relay");
await until(() => missed.status === "undelivered" && kept.length, "missed by Bob, copy kept", 15000);
bob.pool.deliver = deliver;
await alice.send(a.id, "the next one");
await until(() => b.messages.some((m) => m.text === "the next one"), "the next message arrives");
const copy = kept.at(-1).content;
if (!(await canDecrypt(copy))) throw new Error("test setup: the skipped key should still be kept at first");
log("Bob read the next message: the key of the one he missed is kept for now (late arrivals)");
// Dropped 3 s after a sweep (every 2 s) first saw it: up to about 7 s from here. Waited for, with a limit.
const t0 = Date.now();
while (await canDecrypt(copy)) {
  if (Date.now() - t0 > 12000) throw new Error("the key of a missed strict message is still kept");
  await sleep(300);
}
await alice.send(a.id, "still fine");
await until(() => b.messages.some((m) => m.text === "still fine"), "messages still flow after the purge");
log("after the delay, the copy a relay kept can no longer be decrypted from Bob's device; messages still flow");

// 4. Off only when both agree.
await alice.setStrict(a.id, false);
await until(() => b.strict && !b.strict.peer, "Bob sees the request to turn off");
await sleep(1000);
if (!a.strict.active || !b.strict.active) throw new Error("turned off by one side alone");
await bob.setStrict(b.id, false);
await until(() => !a.strict.active && !b.strict.active, "off on both sides");
await alice.send(a.id, "normal again");
await until(() => b.messages.some((m) => m.text === "normal again" && !m.eph), "normal message");
log("turned off only when both agreed; messages are normal again");
console.log("\nSTRICT OK");
Deno.exit(0);
