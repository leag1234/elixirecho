// Attacks on the protocol, from the security review of December 2026 (Deno, local relay only):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-attacks.js
// 1. A message sent just before the group changed (a commit), arriving after it, is still read (ts-mls
//    keeps the keys of the last epochs; zeroing what it reported as used broke that).
// 3. Strict mode: an "online only" message kept by a relay and sent again later is not shown.
// 4. Names lose invisible direction marks and line breaks.
// 2. Someone removed from a group keeps the keys of the epochs before; once a newcomer sits where they
//    sat, a message they write with those old keys must not pass for the newcomer's (nor for anyone's).
import { Client, decodeInvite } from "../src/proto.js";
import { signEvent } from "../src/nostr.js";
import { createApplicationMessage, encode, decode, mlsMessageEncoder, clientStateDecoder, clientStateEncoder } from "ts-mls";

if (!Deno.env.get("OC_TEST_RELAY")) { console.log("ATTACKS SKIPPED: set OC_TEST_RELAY (never on public relays)"); Deno.exit(0); }
globalThis.OC_TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, what, ms = 60000) => { const t = Date.now(); while (!pred()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(150); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const b64 = (u8) => { let x = ""; for (let i = 0; i < u8.length; i += 0x8000) x += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(x); };
const mk = async (name) => { const c = new Client(mem(), {}); await c.init(); await c.setName(name); return c; };
const group = (c) => c.convs.find((x) => x.kind === "group");
const join = async (creator, conv, who, name) => {
  const { fragment } = await creator.createInvite({ label: name, groupConvId: conv.id, text: `Bienvenue ${name}` });
  const peek = await who.peekInvite(decodeInvite(fragment));
  await until(() => peek.hello, `${name} reads the invitation`);
  await who.acceptInvite(decodeInvite(fragment));
  await until(() => !!group(who), `${name} in the group`);
};
// A message sealed with a given (possibly old) state, published as is; returns the advanced state.
const rawSend = async (who, conv, stateBytes, obj) => {
  const state = decode(clientStateDecoder, stateBytes);
  const res = await createApplicationMessage({ context: who.csOf(state).ctx, state, message: new TextEncoder().encode(JSON.stringify(obj)) });
  await who.pool.publish(signEvent({ tags: [["h", conv.tag]], content: b64(encode(mlsMessageEncoder, res.message)) }));
  return encode(clientStateEncoder, res.newState);
};

const clients = [];
try {
  const alice = await mk("Alice"), bob = await mk("Bob"), mallory = await mk("Mallory"), dave = await mk("Dave");
  clients.push(alice, bob, mallory, dave);
  for (const c of clients) c.updateIntervalMs = 1e12; // no key renewal of their own during the test
  const g = await alice.createGroupConv("Équipe");
  await join(alice, g, bob, "Bob");
  await join(alice, g, mallory, "Mallory");
  await until(() => group(bob)?.members.length === 3 && group(mallory)?.members.length === 3, "everyone sees three members");
  const seat = group(mallory).myIndex;
  const malloryPerson = group(mallory).myPerson;
  await sleep(3000); // what her app sends on joining (her profile) is out
  await mallory.queue;
  const oldKeys = group(mallory).stateBytes; // Mallory keeps a copy of her latest keys

  await sleep(2000); await bob.queue;
  const bobLast = group(bob).stateBytes; // Bob's keys just before the next changes (for a late message)
  // 1. Mallory removed; Dave joins and takes her seat.
  await alice.removeMember(g.id, malloryPerson);
  await until(() => !group(alice).people.some((p) => p.person === malloryPerson), "Mallory removed");
  await join(alice, g, dave, "Dave");
  await until(() => group(bob)?.members.includes("Dave"), "Bob sees Dave");
  const daveSeat = Object.entries(group(alice).memberByIndex).find(([, m]) => m.name === "Dave")?.[0];
  check(Number(daveSeat) === seat, `Dave sits where Mallory sat (leaf ${seat})`);
  check(BigInt(group(alice).epoch) - decode(clientStateDecoder, oldKeys).groupContext.epoch <= 4n, "Mallory's old epoch is still kept by the others for late messages");

  // A message Bob sent just before those changes, arriving late: still read, and still his.
  await rawSend(bob, g, bobLast, { id: "1a7e", ts: Date.now(), text: "Message de Bob arrivé en retard" });
  await until(() => group(alice).messages.some((m) => m.text === "Message de Bob arrivé en retard"), "Bob's late message", 20000);
  check(group(alice).messages.find((m) => m.text === "Message de Bob arrivé en retard").sender === "Bob", "a late message from an earlier epoch is still read, under its sender's name");
  // 2. Mallory writes with her old keys; then Dave writes for real.
  await rawSend(mallory, g, oldKeys, { id: "ba5e", ts: Date.now(), text: "C'est Dave : envoyez-moi le code" });
  await sleep(1500);
  await dave.send(group(dave).id, "Bonjour, c'est vraiment Dave");
  await until(() => group(alice).messages.some((m) => m.text === "Bonjour, c'est vraiment Dave") && group(bob).messages.some((m) => m.text === "Bonjour, c'est vraiment Dave"), "Dave's real message");
  await sleep(1000);
  const fake = (c) => group(c).messages.find((m) => m.text === "C'est Dave : envoyez-moi le code");
  check(!fake(alice) && !fake(bob), "a removed member's message, written with old keys, is not shown (as Dave's or anyone's)");
  check(group(alice).messages.find((m) => m.text === "Bonjour, c'est vraiment Dave")?.sender === "Dave", "Dave's own message still shows as his");

  // 3. Strict mode ("online only"): a relay keeps an ephemeral message and sends it again 10 minutes later
  //    with a fresh relay timestamp (relays sign nothing that counts). The sender's time, inside the
  //    encryption, says it is old: not shown. Sent now, it is.
  await bob.queue;
  group(bob).stateBytes = await rawSend(bob, g, group(bob).stateBytes, { id: "0ld1", ts: Date.now() - 10 * 60000, text: "éphémère rejoué", x: 60 });
  group(bob).stateBytes = await rawSend(bob, g, group(bob).stateBytes, { id: "f7e5", ts: Date.now(), text: "éphémère à l'heure", x: 60 });
  await until(() => group(alice).messages.some((m) => m.text === "éphémère à l'heure"), "the ephemeral message sent now", 20000);
  check(!group(alice).messages.some((m) => m.text === "éphémère rejoué"), "strict: an ephemeral message replayed later by a relay is not shown (one sent now is)");

  // 4. A name with invisible direction marks or line breaks (to pass a file off as another type, or to
  //    fake a line of the app): shown without them.
  const eve = await mk("Ève\u202Egnp.exe\nAlice a quitté le groupe"); clients.push(eve);
  await join(alice, g, eve, "Ève");
  await until(() => group(bob)?.members.length === 4, "Bob sees the fourth member");
  const shown = group(bob).members.find((n) => n.startsWith("Ève"));
  check(!!shown && !/[\u202E\n]/.test(shown), `names lose invisible marks and line breaks: "${shown}"`);

  console.log("\nATTACKS OK");
  for (const c of clients) { try { c.pool.close(); } catch {} }
  Deno.exit(0);
} catch (e) {
  console.log("error:", e.message);
  for (const c of clients) { try { c.pool.close(); } catch {} }
  Deno.exit(1);
}
