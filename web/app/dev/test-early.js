// What changes a message, received before the message itself (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-early.js
// Relays send what they stored newest first. Bob's app is closed while Alice writes three messages, deletes
// the first, edits the second and reacts to the third. Opened again, Bob must not see the deleted text, must see the edited
// one and the reaction.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("EARLY SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("EARLY FAILED: still running after 3 minutes"); Deno.exit(1); }, 180000);

try {
  const client = async (name, store = mem()) => { const c = new Client(store); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const alice = await client("Alice"), store = mem(), bob = await client("Bob", store);
  const g = await alice.createGroupConv("Group");
  const { fragment } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
  await bob.acceptInvite(decodeInvite(fragment));
  await until(() => bob.convs[0]?.people?.length === 2 && g.people?.length === 2, "Bob joins");
  await sleep(1500);
  await bob.queue; await bob.save(); bob.pool.close();

  for (const text of ["a secret", "typo", "nice"]) { await alice.send(g.id, text); await sleep(1100); } // relays sort by second
  const id = (text) => g.messages.find((m) => m.text === text).id;
  await alice.deleteMessage(g.id, id("a secret"), { everyone: true }); await sleep(1100);
  await alice.editMessage(g.id, id("typo"), { text: "corrected" }); await sleep(1100);
  await alice.react(g.id, id("nice"), "👍"); await sleep(1500);

  const bob2 = await client(null, store);
  await until(() => bob2.convs[0].messages.filter((m) => m.from === "peer").length === 3, "Bob gets the three messages");
  await sleep(1500);
  const ms = bob2.convs[0].messages.filter((m) => m.from === "peer");
  check(ms[0].deleted && ms[0].text === undefined, `the deleted message is deleted for Bob too (${JSON.stringify(ms[0].text)})`);
  check(ms[1].text === "corrected" && ms[1].edited, `the edited one shows the new text (${JSON.stringify(ms[1].text)})`);
  check(ms[2].reactions?.["👍"]?.length === 1, "the reaction is there");
  console.log("EARLY OK");
  Deno.exit(0);
} catch (e) { console.log("EARLY FAILED:", e.message); Deno.exit(1); }
