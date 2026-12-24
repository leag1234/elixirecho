// Channel attack payloads (Deno, local relay).
import { Client, PQ_CIPHERSUITE } from "../src/proto.js";
import { signEvent } from "../src/nostr.js";
import { decodeChannelLink, encodeChannelLink } from "../src/channels.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v), del: async (k) => m.delete(k), persist: async () => true, locked: false, mode: "memory", has: (k) => m.has(k) }; };
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("CHANNEL ATTACKS SKIPPED: needs OC_TEST_RELAY"); Deno.exit(0); }
globalThis.OC_TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
setTimeout(() => { console.log("CHANNEL ATTACKS FAILED: still running after 2 minutes"); Deno.exit(1); }, 120000);

try {
  const client = async (name) => { const c = new Client(mem()); await c.init(); if (name) await c.setName(name); c.blobsOff = true; return c; };
  const alice = await client("Alice"), mallory = await client("Mallory");
  const c = await alice.createChannel("Attack target");
  await mallory.joinChannel(alice.channelLink(c.id));
  await until(() => mallory.convs.some((x) => x.name === "Attack target"), "Mallory joins");
  const m = () => mallory.convs.find((x) => x.kind === "channel");
  const raw = (content) => mallory.pool.publishAny(signEvent({ tags: [["h", m().tag]], content }));
  await raw("not-json"); await raw(JSON.stringify({ d: { t: "post", id: "bad" } })); await raw("x".repeat(60000));
  await sleep(1200);
  check(m().posts.length === 0, "malformed and oversized payloads are dropped");

  let captured;
  const publish = alice.pool.publishAny.bind(alice.pool);
  alice.pool.publishAny = (evt) => { captured = evt; return publish(evt); };
  await alice.publishChannelPost(c.id, { text: "Real post" });
  await until(() => m().posts.some((p) => p.text === "Real post"), "the real post arrives");
  const before = m().posts.length;
  await mallory.pool.publishAny(signEvent({ tags: captured.tags, content: captured.content }));
  await sleep(1000);
  check(m().posts.length === before, "a replayed event does not duplicate");

  const wrong = await mallory.cs(PQ_CIPHERSUITE).impl.signature.keygen();
  const fake = { ...m(), signKey: wrong };
  for (const [type, data] of [["roster", { mods: [{ k: "x", n: "Mallory" }], owner: "x" }], ["rotate", { key: btoa("k".repeat(32)), owner: "x" }], ["transfer", { to: "x", cert: "x", owner: "x" }]]) {
    const body = await mallory._channelSign(type, fake, data);
    await mallory._publishChannel(fake, type, body);
  }
  await sleep(1500);
  check(m().epoch === 0 && m().mods.length === 0 && m().owner === alice.convs[0].owner, "forged roster, rotation and transfer are dropped");

  const inv = decodeChannelLink(alice.channelLink(c.id));
  const badHash = btoa("h".repeat(16)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const badLink = encodeChannelLink({ key: inv.key, ownerHash: badHash, epoch: inv.epoch });
  const victim = await client("Victim");
  let rejected = false;
  try { await victim.joinChannel(badLink); } catch { rejected = true; }
  check(rejected && !victim.convs.some((x) => x.name === "Attack target"), "a URL with the wrong owner hash is rejected");
  console.log("CHANNEL ATTACKS OK");
  Deno.exit(0);
} catch (e) { console.log("CHANNEL ATTACKS FAILED:", e.stack?.split("\n").slice(0, 4).join(" | ")); Deno.exit(1); }
