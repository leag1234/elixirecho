// A member left behind by a lost commit, and a commit the relays did not take (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --config bots/deno.json web/app/dev/test-rejoin.js
// Seen on real phones (December 2026): the creator committed while its relays were reconnecting, the
// commit never reached them, and a member stayed in the old epoch for good: it could not read the group,
// and its key renewal requests (sealed for its old epoch) could not be read by the creator.
// 1. A commit the relays refused is kept and sent again: the member follows.
// 2. A commit lost after the relays took it: the member, unable to read for a while, asks from its old
//    epoch to be taken in again; the creator replaces its leaf; both read each other again.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("REJOIN SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("REJOIN FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);

try {
  const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  for (const c of [alice, bob]) { c.blobsOff = true; c.batchMs = 300; }
  const g = await alice.createGroupConv("Famille");
  const { fragment } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
  await bob.acceptInvite(decodeInvite(fragment));
  await until(() => bob.convs.some((c) => c.kind === "group"), "Bob joins");
  const bg = () => bob.convs.find((c) => c.kind === "group");
  await until(() => g.people?.length === 2, "two members");
  await alice.send(g.id, "hello Bob");
  await until(() => bg().messages.some((m) => m.text === "hello Bob"), "Bob reads Alice");
  check(true, "a group of two, both read each other");

  // 1. The relays refuse the next commit: it is kept, then sent again.
  const real = alice.pool.publish.bind(alice.pool);
  let refuse = 1;
  alice.pool.publish = async (evt) => (refuse-- > 0 ? alice.pool.relays.map((r) => ({ relay: r.url, ok: false, message: "refused" })) : real(evt));
  const e0 = g.epoch;
  await alice.enqueue(() => alice._commit(g));
  check(g.epoch === e0 + 1 && g.kept?.length === 1, `a commit no relay took (epoch ${e0} → ${g.epoch}) is kept with the conversation`);
  await alice.send(g.id, "after the refused commit");
  await new Promise((r) => setTimeout(r, 2500));
  check(!bg().messages.some((m) => m.text === "after the refused commit"), "meanwhile Bob cannot read Alice (he lacks the commit)");
  await alice.resendKept(); // every minute, or when the relays come back
  await until(() => bg().messages.some((m) => m.text === "after the refused commit"), "Bob follows once the commit is sent again");
  check(!g.kept?.length, "sent again: Bob gets the commit and reads the waiting message; nothing kept any more");

  // 2. A commit lost after a relay said OK (never delivered): Bob is left behind.
  alice.pool.publish = async (evt) => {
    if (refuse === -100) return real(evt);
    refuse = -100; // this one only: acknowledged, then lost
    return alice.pool.relays.map((r) => ({ relay: r.url, ok: true, message: "" }));
  };
  bob.behindMs = 1500; bob.rejoinEveryMs = 600000;
  await alice.enqueue(() => alice._commit(g));
  alice.pool.publish = real;
  const lostEpoch = g.epoch;
  check(!g.kept?.length, `a commit lost on the way (epoch ${lostEpoch - 1} → ${lostEpoch}), the relay having said OK: not kept`);
  await alice.send(g.id, "lost 1");
  await until(() => bg().buffer?.length > 0, "Bob holds a message he cannot read");
  await new Promise((r) => setTimeout(r, 1800));
  await alice.send(g.id, "lost 2"); // Bob still cannot read: now he asks
  await until(() => bg().rejoin?.wt, "Bob asks to be taken in again", 30000);
  check(true, "Bob, unable to read for a while, asks from his old epoch to be taken in again");
  await until(() => !bg().rejoin && bg().epoch > lostEpoch, "Bob is back", 60000);
  check(true, `the creator replaced his leaf: Bob is back in the group (epoch ${bg().epoch})`);
  await alice.send(g.id, "welcome back");
  await until(() => bg().messages.some((m) => m.text === "welcome back"), "Bob reads Alice again");
  await bob.send(bg().id, "thanks, I read you");
  await until(() => g.messages.some((m) => m.text === "thanks, I read you"), "Alice reads Bob");
  check(true, "both read each other again");
  check(g.people?.length === 2 && bg().people?.length === 2, "still two members, same people");
  console.log("\nREJOIN OK");
  Deno.exit(0);
} catch (e) {
  console.log("REJOIN FAILED:", e.message);
  Deno.exit(1);
}
