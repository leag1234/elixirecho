// An invitation's first message must not wait for the whole history (Deno, local relay).
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("PEEK FAST SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("PEEK FAST FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);

try {
  const client = async (name, store = mem()) => { const c = new Client(store); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const bobStore = mem();
  const bob = await client("Bob", bobStore);
  const direct = (c) => c.convs.find((x) => x.kind === "direct");
  const convOf = (c, id) => c.convs.find((x) => x.id === id);
  const has = (c, id, text) => convOf(c, id)?.messages.some((m) => m.text === text);

  for (let n = 1; n <= 3; n++) {
    const carol = await client(`Carol${n}`);
    const { fragment } = await carol.createInvite({ label: "Bob", text: `Hello ${n}` });
    const join = await bob.acceptInvite(decodeInvite(fragment), { reply: `Hi ${n}` });
    await until(() => join.status === "joined", `Carol${n} joins`);
    const cid = direct(carol).id, bid = join.convId;
    for (let i = 0; i < 15; i++) {
      await carol.send(cid, `Carol${n} ${i}`);
      await bob.send(bid, `Bob ${n} ${i}`);
      await until(() => has(carol, cid, `Bob ${n} ${i}`) && has(bob, bid, `Carol${n} ${i}`), `message ${n}.${i}`);
    }
    check(has(carol, cid, `Bob ${n} 14`) && has(bob, bid, `Carol${n} 14`), `history with Carol${n}`);
  }
  check(bob.convs.filter((c) => c.kind === "direct").length === 3, "Bob has three conversations with history");

  const alice = await client("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Four words for you" });
  const inv = decodeInvite(fragment);

  await bob.queue; await bob.save();
  bob.pool.close();
  const bob2 = await client(null, bobStore);
  const realSubscribe = bob2.pool.subscribe.bind(bob2.pool);
  let ocSubscribed = false;
  bob2.pool.subscribe = (id, ...rest) => { if (/^oc\d*$/.test(id)) ocSubscribed = true; return realSubscribe(id, ...rest); };
  const t0 = performance.now();
  const peek = await bob2.peekInvite(inv);
  check(!ocSubscribed, "peekInvite does not resubscribe the conversations");
  await until(() => peek.hello?.m?.text === "Four words for you", "the invitation's first message");
  const ms = Math.round(performance.now() - t0);
  check(ms < 1000, `the first message shows in ${ms} ms (< 1000)`);
  console.log(`peek: ${ms} ms`);

  const join = await bob2.acceptInvite(inv, { reply: "Thanks" });
  await until(() => join.status === "joined", "Bob accepts the invitation");
  check(join.status === "joined", "acceptInvite still joins");
  console.log("PEEK FAST OK");
  Deno.exit(0);
} catch (e) {
  console.error(e);
  Deno.exit(1);
}
