// Waking from a linked device (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-push-linked.js
// Bob gave Rik his push address in their conversation. Rik links his computer: the conversation arrives there
// with Bob's address (a message written on the computer woke nobody: Bob's phone stayed asleep until opened).
// And when a device comes into a conversation, Bob gives his address again, so the newcomer has it in any case.
import { Client, decodeInvite, decodeLinkOffer } from "../src/proto.js";
import { newVapid } from "../src/push.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("PUSH LINKED SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("PUSH LINKED FAILED: still running after 5 minutes"); Deno.exit(1); }, 300000);

try {
  const client = async (name) => { const c = new Client(mem()); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const rik = await client("Rik"), bob = await client("Bob");
  const { fragment } = await rik.createInvite({ label: "Bob", text: "hi" });
  await bob.acceptInvite(decodeInvite(fragment));
  await until(() => rik.convs[0]?.people?.length === 2 && bob.convs[0]?.people?.length === 2, "1:1");
  const vapid = await newVapid();
  const bobKey = bob.myKey(bob.convs[0]);
  bob.reannounceMs = 1e9; // first, the address only travels with the conversation
  await bob.setPushTarget({ e: "https://updates.push.services.mozilla.com/wpush/v2/test-bob", vp: vapid.pub, vk: vapid.priv, via: null });
  await until(() => rik.convs[0].pushTargets?.[bobKey], "Rik has Bob's push address");
  check(true, "Rik has Bob's push address");

  // Rik links his computer: the conversation comes with Bob's address.
  const link = async (label) => {
    const dev = await client(null);
    const { fragment: lf } = await dev.startLink(label);
    await rik.acceptLink(decodeLinkOffer(lf), "Phone");
    await until(() => dev.links[0]?.status === "active", "link open");
    await dev.confirmLink(dev.links[0].id);
    await until(() => dev.convs[0]?.people?.length === 2, `the conversation on ${label}`, 120000);
    return dev;
  };
  const mac = await link("Mac");
  check(!!mac.convs[0].pushTargets?.[bobKey], "the computer got Bob's push address with the conversation");
  const woken = [];
  const push = await import("../src/push.js");
  mac.onWake = (ok, key) => woken.push(key);
  // wakeOthers is what a sent message calls: it must find Bob's device to wake.
  const before = Object.keys(mac.convs[0].pushTargets).filter((k) => k !== mac.myKey(mac.convs[0]));
  check(before.includes(bobKey), "a message written on the computer would wake Bob's phone");

  // A device coming in later: Bob gives his address again on his own.
  const sent = [];
  const orig = bob._sendControl.bind(bob);
  bob._sendControl = (conv, m, ...rest) => { if (m?.t === "push") sent.push(Date.now()); return orig(conv, m, ...rest); };
  bob.reannounceMs = 100;
  const tab = await link("Tablet");
  await until(() => sent.length >= 1, "Bob gives his address again after a device came in", 30000);
  await until(() => tab.convs[0].pushTargets?.[bobKey], "the tablet has Bob's address");
  check(true, "Bob gives his address again when a device comes in, and the tablet has it");
  void push;
  console.log("PUSH LINKED OK");
  Deno.exit(0);
} catch (e) {
  console.log("PUSH LINKED FAILED:", e.message);
  Deno.exit(1);
}
