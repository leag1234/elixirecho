// Post-quantum signatures (ML-DSA-65), end to end over the public relays (Deno):
//   deno run --allow-net --config bots/deno.json web/app/dev/test-pq.js
// A 1:1 created now uses MLS_256_XWING_AES256GCM_SHA256_MLDSA65; messages both ways; a group of three
// with key renewals; the safety code (no linked device); an Ed25519 conversation and old-format links
// keep working next to it; links that older clients cannot read fail cleanly; the size limit of
// post-quantum groups; a linked device certified with ML-DSA (needs the public file servers).
import { Client, decodeInvite, b64u, CIPHERSUITE, PQ_CIPHERSUITE, validateInvite } from "../src/proto.js";
import { ciphersuites, getGroupMembers } from "ts-mls";
import { sha256 } from "@noble/hashes/sha2.js";
import { decodeLinkOffer } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 45000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); };
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const te = new TextEncoder();
const PQ_ID = ciphersuites[PQ_CIPHERSUITE], ED_ID = ciphersuites[CIPHERSUITE];

// Every event any client publishes must fit in the strfry relays (131,072-byte WebSocket messages).
let biggest = 0;
const notices = [];
async function client(name) {
  const c = new Client(mem(), { onNotice: (n) => notices.push(`${name}: ${n}`) });
  await c.init();
  await c.setName(name);
  const publish = c.pool.publish.bind(c.pool);
  c.pool.publish = (evt) => { biggest = Math.max(biggest, JSON.stringify(["EVENT", evt]).length); return publish(evt); };
  c.batchMs = 1500;
  return c;
}
const has = (conv, text) => conv.messages.some((m) => m.text === text);
const suiteOf = (c, conv) => c.loadState(conv).groupContext.cipherSuite;

const alice = await client("Alice"), bob = await client("Bob"), carol = await client("Carol");

// 1. An Ed25519 conversation, as created before post-quantum signatures (compact link, first byte 2).
const { fragment: oldLink } = await alice.createInvite({ label: "Bob (Ed25519)", text: "old suite", pq: false });
check(b64u.dec(oldLink)[0] === 2 && decodeInvite(oldLink).v === 1, "Ed25519 link keeps format byte 2");
await bob.acceptInvite(decodeInvite(oldLink));
await until(() => alice.convs.length === 1 && bob.convs.length === 1 && bob.convs[0].people?.length === 2, "Ed25519 1:1");
const [ea, eb] = [alice.convs[0], bob.convs[0]];
check(!ea.pq && !eb.pq && suiteOf(alice, ea) === ED_ID && suiteOf(bob, eb) === ED_ID, "Ed25519 conversation");
await alice.send(ea.id, "ed: from Alice");
await until(() => has(eb, "ed: from Alice"), "Ed25519 message to Bob");
log("Ed25519 1:1 (format byte 2 link) set up, message delivered");

// 2. A first-version link (base64 JSON, "ey…") is still read and works.
const { fragment: f2 } = await alice.createInvite({ label: "Carol (JSON link)", pq: false });
const json = decodeInvite(f2);
const jsonLink = b64u.enc(te.encode(JSON.stringify({ v: 1, n: json.n, s: json.s, f: json.f, r: json.r })));
check(jsonLink.startsWith("ey"), "JSON link");
await carol.acceptInvite(decodeInvite(jsonLink));
await until(() => carol.convs.length === 1 && carol.convs[0].people?.length === 2, "1:1 from a JSON link");
check(!carol.convs[0].pq, "JSON link gives an Ed25519 conversation");
log("first-version JSON link still accepted (Ed25519 conversation)");

// 3. A new 1:1: post-quantum by default; the link says so (format byte 4).
const { fragment: pqLink } = await alice.createInvite({ label: "Bob", text: "Hi Bob, post-quantum" });
const inv = decodeInvite(pqLink);
check(b64u.dec(pqLink)[0] === 4 && inv.v === 2 && inv.pq, "post-quantum link: byte 4, v 2");
log("post-quantum link:", pqLink.length, "characters (same length as before)");
const peek = await bob.peekInvite(inv);
await until(() => peek.hello, "first message read before accepting (ML-DSA signature checked)");
check(peek.hello.m.text === "Hi Bob, post-quantum", "first message");
await bob.acceptInvite(inv);
await until(() => alice.convs.length === 3 && bob.convs.length === 2 && bob.convs[1].people?.length === 2 && alice.convs[2].people?.length === 2, "post-quantum 1:1");
const [pa, pb] = [alice.convs[2], bob.convs[1]];
check(pa.pq && pb.pq && suiteOf(alice, pa) === PQ_ID && suiteOf(bob, pb) === PQ_ID, "conversation on MLS_256_XWING_AES256GCM_SHA256_MLDSA65");
const leaves = getGroupMembers(alice.loadState(pa));
check(leaves.every((l) => l.signaturePublicKey.length === 1952), "ML-DSA-65 public keys (1,952 bytes)");
log("new 1:1 is on", PQ_CIPHERSUITE, "| leaf signature keys:", leaves.map((l) => l.signaturePublicKey.length).join(", "), "bytes");
await alice.send(pa.id, "pq: from Alice");
await until(() => has(pb, "pq: from Alice"), "Alice → Bob");
await bob.send(pb.id, "pq: from Bob");
await until(() => has(pa, "pq: from Bob"), "Bob → Alice");
check(has(pb, "Hi Bob, post-quantum"), "first message kept in the conversation");
log("messages both ways in the post-quantum 1:1");

// 4. Safety code (no linked device): same on both sides, computed from the ML-DSA keys.
check(pa.code === pb.code && pa.codeEmoji.join("") === pb.codeEmoji.join(""), "same safety code on both sides");
const st = alice.loadState(pa);
const keys = getGroupMembers(st).map((l) => hex(l.signaturePublicKey)).sort();
const digest = sha256(te.encode(`oc/v1/safety|${hex(st.groupContext.groupId)}|${keys.join("|")}`));
const digits = [];
for (let i = 0; i < 10; i += 2) digits.push(String(((digest[i] << 8) | digest[i + 1]) % 10000).padStart(4, "0"));
check(digits.join(" ") === pa.code, "safety code = SHA-256 over the group id and the ML-DSA keys");
check(pa.code !== ea.code, "different conversations, different codes");
log("safety code identical on both sides and recomputed from the ML-DSA keys:", pa.code);

// 5. What older clients do with the new links: refuse them (no misbehaviour).
const oldDecoderAccepts = (raw) => { const b = b64u.dec(raw); return (b[0] === 2 || b[0] === 3) && b.length >= 34; }; // decodeInvite before this change
check(!oldDecoderAccepts(pqLink) && oldDecoderAccepts(oldLink), "an older client says it cannot read a post-quantum link");
const oldValidateAccepts = (i) => i.v === 1; // validateInvite before this change (group invitations sent inside a 1:1)
check(!oldValidateAccepts(inv), "an older client drops a post-quantum group invitation");
let refused = false;
try { validateInvite({ ...inv, v: 3 }); } catch { refused = true; }
check(refused, "unknown invitation version refused");
log("older clients: post-quantum link unreadable (clean error), post-quantum group invitation ignored");

// 6. A post-quantum group of three, with key renewals.
const g = await alice.createGroupConv("PQ team", { pq: true });
check(g.pq && suiteOf(alice, g) === PQ_ID, "new group is post-quantum");
for (const who of [bob, carol]) {
  const { fragment } = await alice.createInvite({ label: who.me.name, groupConvId: g.id });
  check(b64u.dec(fragment)[0] === 4, "group link says post-quantum");
  await who.acceptInvite(decodeInvite(fragment));
  await until(() => who.convs.some((c) => c.tag === g.tag), `${who.me.name} in the group`);
}
const gb = bob.convs.find((c) => c.tag === g.tag), gc = carol.convs.find((c) => c.tag === g.tag);
await until(() => g.people.length === 3 && gb.people?.length === 3 && gc.people?.length === 3, "three members everywhere");
check(gb.pq && gc.pq, "members on the post-quantum suite");
await carol.send(gc.id, "group: from Carol");
await until(() => has(g, "group: from Carol") && has(gb, "group: from Carol"), "Carol → group");
const e0 = g.epoch, code0 = g.code;
[alice, bob, carol].forEach((c) => { c.updateIntervalMs = 0; });
await bob.send(gb.id, "group: Bob renews");
await until(() => has(g, "group: Bob renews") && has(gc, "group: Bob renews"), "message with Bob's renewal");
await carol.send(gc.id, "group: Carol renews");
await until(() => has(g, "group: Carol renews") && has(gb, "group: Carol renews"), "message with Carol's renewal");
await alice.send(g.id, "group: Alice commits");
await until(() => has(gb, "group: Alice commits") && has(gc, "group: Alice commits"), "Alice's message");
await until(() => !gb.rekeys?.length && !gc.rekeys?.length && gb.epoch === g.epoch && gc.epoch === g.epoch && g.epoch >= e0 + 2, "renewals applied", 60000);
[alice, bob, carol].forEach((c) => { c.updateIntervalMs = 1e12; });
check(g.code === code0 && gb.code === code0 && gc.code === code0, "safety code unchanged by key renewal");
// Batched: both ask at once, one commit.
const eb0 = g.epoch;
bob.updateIntervalMs = carol.updateIntervalMs = 0;
await Promise.all([bob.enqueue(() => bob.maintainKeys(gb)), carol.enqueue(() => carol.maintainKeys(gc))]);
bob.updateIntervalMs = carol.updateIntervalMs = 1e12;
await until(() => !gb.rekeys?.length && !gc.rekeys?.length && gb.epoch === g.epoch && gc.epoch === g.epoch && g.epoch > eb0, "batched renewals", 60000);
await bob.send(gb.id, "group: after renewals");
await until(() => has(g, "group: after renewals") && has(gc, "group: after renewals"), "message after renewals");
log("group of three: epoch", e0, "->", g.epoch, "| two renewals at once in", g.epoch - eb0, "commit | safety code unchanged:", code0);

// 7. The Ed25519 conversation still works next to the post-quantum ones, both ways.
await bob.send(eb.id, "ed: from Bob, later");
await until(() => has(ea, "ed: from Bob, later"), "Ed25519 Bob → Alice");
await alice.send(ea.id, "ed: from Alice, later");
await until(() => has(eb, "ed: from Alice, later"), "Ed25519 Alice → Bob");
check(!ea.pq && suiteOf(alice, ea) === ED_ID, "still Ed25519");
log("Ed25519 conversation still works next to the post-quantum ones");

// 8. A linked device: Bob's PC, certified with ML-DSA in the post-quantum conversations, Ed25519 in the other.
const pc = new Client(mem()); await pc.init();
const { fragment: lf } = await pc.startLink("PC");
const lk = await bob.acceptLink(decodeLinkOffer(lf), "Phone");
await until(() => pc.links[0]?.status === "active", "channel open");
check(pc.links[0].code === lk.code, "linking codes match");
await pc.confirmLink(pc.links[0].id);
await until(() => pc.convs.length === bob.convs.length, "PC added to Bob's conversations", 120000);
const pcPq = pc.convs.find((c) => c.tag === pb.tag), pcEd = pc.convs.find((c) => c.tag === eb.tag), pcG = pc.convs.find((c) => c.tag === g.tag);
check(pcPq.pq && pcG.pq && !pcEd.pq, "each conversation keeps its suite on the new device");
await until(() => pa.people.find((p) => p.name === "Bob")?.devices.length === 1 && ea.people.find((p) => p.name === "Bob")?.devices.length === 1
  && gc.people.find((p) => p.name === "Bob")?.devices.length === 1, "Bob's PC shown as Bob's device (certificate checked)", 60000);
check(pa.code === pb.code && pcPq.code === pa.code && gc.code === code0 && pcG.code === code0, "safety codes unchanged by the device");
await pc.send(pcPq.id, "pq: from Bob's PC");
await until(() => has(pa, "pq: from Bob's PC"), "PC → Alice");
const fromPc = pa.messages.find((m) => m.text === "pq: from Bob's PC");
check(fromPc.sender === "Bob" && fromPc.device === "PC", "shown as Bob (PC)");
log("linked device: ML-DSA certificate accepted, shown as Bob (PC), safety codes unchanged");

// 9. The size limit of post-quantum groups in Tor mode (no file servers there to carry big events):
// the creator refuses an invitation the relays could not carry. (Outside Tor mode: test-pq-big.js.)
alice.blobsOff = true; // as in Tor mode: no file server for big events
const small = await alice.createGroupConv("Small PQ group", { pq: true });
let members = 1;
for (let i = 0; i < 12; i++) {
  const before = notices.length;
  const res = await alice.createInvite({ label: `P${i}`, groupConvId: small.id });
  if (!res) { check(notices.slice(before).some((n) => n.includes("error.pqGroupFull")), "refused as full"); break; }
  const p = await client(`P${i}`);
  await p.acceptInvite(decodeInvite(res.fragment));
  await until(() => p.convs.length === 1, `P${i} joined`, 60000);
  members++;
}
check(members >= 7 && members <= 9, `post-quantum group limit (${members} people)`);
const big = await alice.createGroupConv("Large group", { pq: false });
check(!big.pq, "a large group can still be created with Ed25519");
log("post-quantum group full at", members, "people (invitation refused before anything is published); { pq: false } groups unchanged");
alice.blobsOff = false;

check(biggest <= 131072, `largest event ${biggest} bytes`);
log("largest event published:", biggest, "bytes (relay limit 131,072)");
console.log("\nPQ OK");
Deno.exit(0);
