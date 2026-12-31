// A channel's reactions and deletions that come before their post (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --config bots/deno.json web/app/dev/test-channel-early.js
// Relays send the newest first, and some only their last 100 events: a reader who joined could receive the
// reactions of a post well before the post. They were dropped for good, so two devices showed different
// counts (issue 16). They wait for the post now, across a restart too; an older reaction coming late changes
// nothing; and a profile from an older version reads the lost ones again, once.
const relay = Deno.env.get("OC_TEST_RELAY");
if (!relay) { console.log("CHANNEL EARLY SKIPPED: needs OC_TEST_RELAY"); Deno.exit(0); }
// Events held back on their way in, for the clients made while `held.on` (as a slow relay would).
const held = { on: false, ids: new Set() };
const W = globalThis.WebSocket;
globalThis.WebSocket = class extends W {
  constructor(...a) { super(...a); this.slow = held.on; }
  set onmessage(f) {
    super.onmessage = !f ? f : (e) => {
      if (this.slow && held.on) { try { const m = JSON.parse(e.data); if (m[0] === "EVENT" && held.ids.has(m[2]?.id)) { const go = () => (held.on ? setTimeout(go, 100) : f(e)); return go(); } } catch {} }
      f(e);
    };
  }
  get onmessage() { return super.onmessage; }
};
const { Client } = await import("../src/proto.js");
const mem = (m = new Map()) => ({ m, get: async (k) => m.get(k), set: async (k, v) => m.set(k, structuredClone(v)), del: async (k) => m.delete(k), persist: async () => true, locked: false, mode: "memory", has: (k) => m.has(k) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (p, what, ms = 20000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(100); } console.log(`ok   ${what}`); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("CHANNEL EARLY FAILED: still running after 2 minutes"); Deno.exit(1); }, 120000);
try {
  const client = async (name, store = mem()) => { const c = new Client(store); c.recountMs = 500; await c.init(); if (name) await c.setName(name); c.blobsOff = true; return c; };
  const ch = (c) => c.convs.find((x) => x.kind === "channel");
  const post = (c, text) => ch(c)?.posts.find((p) => p.text === text);
  const counts = (c, text) => Object.fromEntries(Object.entries(post(c, text)?.reactions || {}).map(([e, k]) => [e, k.length]).sort());
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const want = { funny: 1, insightful: 2 };

  const owner = await client("Owner"), readers = [await client("R1"), await client("R2"), await client("R3")];
  await owner.createChannel("News");
  // The ids of the posts' events, to hold them back later.
  const publish = owner._publishChannel;
  owner._publishChannel = async function (c, type, body) { const before = new Set(this.seen); const r = await publish.call(this, c, type, body); if (type === "post") for (const id of this.seen) if (!before.has(id)) held.ids.add(id); return r; };
  await owner.publishChannelPost(ch(owner).id, { text: "First" });
  await owner.publishChannelPost(ch(owner).id, { text: "Second" });
  await until(() => held.ids.size === 2 && ch(owner).posts.every((p) => !p.status), "two posts are out");
  const link = owner.channelLink(ch(owner).id);
  for (const r of readers) { await r.joinChannel(link); await until(() => post(r, "First") && post(r, "Second"), "a reader has both posts"); }
  const react = (r, e) => r.reactChannelPost(ch(r).id, post(r, "First").id, e);
  await react(readers[0], "insightful"); await react(readers[1], "insightful"); await react(readers[2], "useful");
  await sleep(20);
  await react(readers[2], "funny"); // changes their mind
  await until(() => same(counts(owner, "First"), want), "the owner counts the three reactions");
  await owner.deleteChannelPost(ch(owner).id, post(owner, "Second").id);
  await sleep(500);

  // 1. The posts come 5 s after everything else.
  held.on = true;
  const store = mem();
  let late = await client("Late", store);
  await late.joinChannel(link);
  await sleep(4000);
  check(!ch(late).posts.length, "the reactions are there, the posts are not yet");
  // 2. The app is closed and opened again meanwhile.
  await late.save(); await late.pool.close();
  late = await client(null, store);
  await sleep(2500);
  check(!ch(late).posts.length, "still no post after a restart");
  held.on = false;
  await until(() => post(late, "First"), "the first post arrives");
  await until(() => same(counts(late, "First"), want), "with every reaction, each reader's latest one");
  await until(() => ch(late).posts.length === 2, "the second post arrives");
  check(ch(late).posts.some((p) => p.deleted && !p.text), "already deleted: its text is not shown");
  check(ch(late).unread === 1, "and not announced as new");
  check(!Object.keys(ch(late).early || {}).length, "nothing is kept waiting");

  // 3. An older reaction coming after a newer one changes nothing.
  const c = ch(readers[2]), p = post(readers[2], "First");
  const now = Date.now;
  Date.now = () => now() - 60000;
  const old = await readers[2]._channelSign("react", c, { to: p.id, e: "dubious", key: btoa(String.fromCharCode(...c.reactionKey.publicKey)) }, c.reactionKey);
  Date.now = now;
  await readers[2]._publishChannel(c, "react", old);
  await react(readers[0], "touching");
  await until(() => same(counts(late, "First"), { funny: 1, insightful: 1, touching: 1 }), "a new reaction comes in live; an older one, late, changes nothing");

  // 4. A profile from an older version, which lost reactions: they come back at the next start, once.
  await late.save(); await late.pool.close();
  const rows = () => [...store.m.entries()].filter(([, v]) => JSON.stringify(v)?.includes('"kind":"channel"'));
  const each = (v, f) => { if (v && typeof v === "object") { if (v.kind === "channel") f(v); for (const x of Object.values(v)) each(x, f); } };
  let aged = 0;
  for (const [k, v] of rows()) { each(v, (x) => { aged++; delete x.reactV; delete x.early; for (const q of x.posts) { if (q.reactions) q.reactions = {}; delete q.reactAt; } }); store.m.set(k, v); }
  check(aged > 0, "a profile as the older version left it");
  // Meanwhile messages go out: on a phone each save takes long, and there may be hundreds of old events.
  for (let i = 0; i < 150; i++) { const q = ch(readers[1]); await readers[1]._publishChannel(q, "seen", await readers[1]._channelSign("seen", q, { ids: [post(readers[1], "First").id], key: btoa(String.fromCharCode(...q.reactionKey.publicKey)) }, q.reactionKey)); }
  const all = await client("All"); // a profile that took them all, to mark them as seen
  await all.joinChannel(link); await sleep(2500);
  const seenKey = [...store.m.keys()].find((k) => k === "seen");
  store.m.set(seenKey, [...new Set([...store.m.get(seenKey), ...all.seen])]);
  late = new Client(store); late.recountMs = 500; late.blobsOff = true;
  await late.init();
  const save = late.save; let saves = 0;
  late.save = async function () { saves++; await sleep(100); return save.call(this); };
  await until(() => late.recounting || saves > 3, "the old events come back from the relay");
  const t0 = Date.now();
  await late.createInvite({ label: "Someone", text: "Hello" });
  check(Date.now() - t0 < 3000, `an action of the user does not wait for them (${Date.now() - t0} ms)`);
  await until(() => same(counts(late, "First"), { funny: 1, insightful: 1, touching: 1 }), "the lost reactions are read again");
  check(!ch(late).unread && ch(late).posts.length === 2, "nothing is announced twice");
  await until(() => !ch(late).recount, "done once every relay has sent all it keeps");
  check(saves < 20, `few saves for all that (${saves})`);
  await late.save(); await late.pool.close();
  late = await client(null, store);
  check(!ch(late).recount, "not done again at the next start");
  console.log("CHANNEL EARLY OK");
  Deno.exit(0);
} catch (e) { console.log("CHANNEL EARLY FAILED:", e.stack || e); Deno.exit(1); }
