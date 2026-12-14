// A post-quantum group larger than the relays' message limit (Deno, public relays and file servers):
//   deno run --allow-net --config bots/deno.json web/app/dev/test-pq-big.js
// Welcomes and commits of such a group exceed 128 KB: they go to a file server and the relays carry a
// pointer. Checks: the group is post-quantum, 14 people join, a message reaches everyone, keys renew.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 90000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);
const N = 14;

const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
alice.batchMs = 1500;
let packed = 0, biggest = 0;
const big = alice.bigEvent.bind(alice);
alice.bigEvent = async (p) => { const e = await big(p); biggest = Math.max(biggest, p.content.length); if (e.content.startsWith("~blob ")) packed++; return e; };
const g = await alice.createGroupConv("Big PQ group");
if (!g.pq) throw new Error("new group is not post-quantum");
const people = [];
for (let i = 1; i < N; i++) {
  const c = new Client(mem()); await c.init(); await c.setName(`P${i}`);
  const { fragment } = await alice.createInvite({ label: `P${i}`, groupConvId: g.id });
  await c.acceptInvite(decodeInvite(fragment));
  await until(() => c.convs.some((x) => x.kind === "group"), `P${i} joins`);
  people.push(c);
  if (i % 4 === 0) log(`${i + 1} members`);
}
await until(() => g.people?.length === N, `${N} members on Alice's side`);
log(`${N} people in a post-quantum group; largest event ${Math.round(biggest / 1024)} KB, ${packed} sent through a file server`);
if (!packed) throw new Error("no event needed a file server: the group is too small for this test");

const last = people.at(-1), lg = last.convs.find((x) => x.kind === "group");
await alice.send(g.id, "hello everyone");
await until(() => lg.messages.some((m) => m.text === "hello everyone"), "message reaches the last member");
await last.send(lg.id, "hi from the last one");
await until(() => g.messages.some((m) => m.text === "hi from the last one"), "reply reaches Alice");
log("messages both ways between the creator and the last member");

const epoch = g.epoch;
g.keysRefreshed = 1;
await alice.enqueue(() => alice.maintainKeys(g));
await until(() => lg.epoch > epoch, "key renewal reaches the last member");
log("key renewal: epoch", epoch, "->", lg.epoch, "on the last member's side");
console.log("\nPQ BIG OK");
Deno.exit(0);
