// A user action must not wait behind key renewals (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7951 deno run --allow-net --allow-read --config bots/deno.json web/app/dev/test-queue-priority.js
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t0 = Date.now(); while (!(await p())) { if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); };
const notices = [];
async function client(name) {
  const c = new Client(mem(), { onNotice: (n) => notices.push(`${name}: ${n}`) });
  await c.init();
  await c.setName(name);
  return c;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const bob = await client("Bob");
clearTimeout(bob.maintenanceTimer);
for (let i = 1; i <= 4; i++) {
  const alice = await client(`Alice${i}`);
  const { fragment } = await alice.createInvite({ label: `Bob ${i}`, text: `Coucou ${i}` });
  const inv = decodeInvite(fragment);
  await bob.peekInvite(inv);
  await until(() => bob.peeks.values().next().value?.hello?.k, `Bob reads Alice${i}'s hello`);
  const join = await bob.acceptInvite(inv, { reply: `Salut ${i}` });
  check(join?.status === "joined", `Bob joins Alice${i}`);
}
check(bob.convs.length === 4, "Bob has four conversations");

bob.updateIntervalMs = 0;
let renewals = 0;
for (const name of ["_commit", "_requestRekey"]) {
  const orig = bob[name].bind(bob);
  bob[name] = async (...args) => { renewals++; await sleep(4000); return orig(...args); };
}

const erin = await client("Erin");
const { fragment } = await erin.createInvite({ label: "Bob", text: "Coucou Erin" });
const inv = decodeInvite(fragment);
await bob.peekInvite(inv);
await until(() => bob.peeks.values().next().value?.hello?.k, "Bob reads Erin's hello");

bob.maintainAll();
await sleep(500);
const t0 = performance.now();
const join = await bob.acceptInvite(inv, { reply: "Salut Erin" });
const ms = Math.round(performance.now() - t0);
check(join?.status === "joined", "Bob joins Erin while renewals run");
check(ms < 6000, `Bob's reply takes ${ms} ms, under 6000 ms`);
console.log(`Bob's reply took ${ms} ms`);

await bob.queue;
check(renewals === 4, `all four renewals ran (${renewals})`);
check(notices.length === 0, `no notice from the renewals (${notices.join(", ")})`);

const failed = await bob.enqueue(() => { throw new Error("expected failure"); });
check(failed === undefined, "a throwing task resolves with undefined");
const next = await bob.enqueue(() => 7);
check(next === 7, "the next task still runs");

console.log("QUEUE PRIORITY OK");
Deno.exit(0);
