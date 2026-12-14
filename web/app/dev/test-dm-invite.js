// A private conversation with a group member (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --config bots/deno.json web/app/dev/test-dm-invite.js
// Alice made the group "Famille" with Bob and Carol. From Bob's page she invites him to talk privately:
// the invitation goes in the group, sealed for Bob's device only. Bob sees it, Carol does not (her
// device cannot open it, and shows nothing). Bob accepts: a 1:1 conversation starts, without waiting for
// Alice (zero wait). Then Carol invites Alice, but seals for a key Alice no longer has (Alice, the
// creator, renewed her keys meanwhile): Alice's device asks again, Carol seals for the new key, and
// Alice gets the invitation once.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("DM INVITE SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("DM INVITE FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);

try {
  const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  const carol = new Client(mem()); await carol.init(); await carol.setName("Carol");
  for (const c of [alice, bob, carol]) { c.blobsOff = true; c.batchMs = 300; }
  const g = await alice.createGroupConv("Famille");
  for (const [who, name] of [[bob, "Bob"], [carol, "Carol"]]) {
    const { fragment } = await alice.createInvite({ label: name, groupConvId: g.id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => who.convs.some((c) => c.kind === "group"), `${name} joins`);
  }
  const gOf = (c) => c.convs.find((x) => x.kind === "group");
  await until(() => g.people?.length === 3 && gOf(bob).people?.length === 3 && gOf(carol).people?.length === 3, "three members everywhere");
  check(true, "a group of three: Alice (creator), Bob, Carol");
  const personIn = (c, name) => gOf(c).people.find((p) => p.name === name).person;
  const dmCard = (c) => gOf(c).messages.filter((m) => m.kind === "dm-invite");

  // 1. Alice invites Bob privately.
  const aliceSent = [];
  const aliceSend = alice._sendControl.bind(alice);
  alice._sendControl = (conv, p, o) => { aliceSent.push(p); return aliceSend(conv, p, o); };
  await alice.dmInvite(g.id, personIn(alice, "Bob"));
  check(g.messages.some((m) => m.kind === "system" && m.key === "system.dmInviteSent"), "Alice's group says the private invitation went to Bob (for her only)");
  check(alice.invites.some((i) => i.dm?.person === personIn(alice, "Bob") && i.status === "pending"), "Alice has a 1:1 invitation waiting for Bob");
  await until(() => dmCard(bob).length === 1, "Bob gets the invitation");
  const card = dmCard(bob)[0];
  check(card.sender === "Alice" && card.inv?.n === "Alice", "Bob: a card from Alice, with her invitation");
  await sleep(1500);
  check(dmCard(carol).length === 0 && !gOf(carol).dmAsked?.length, "Carol: nothing shown, nothing asked (no box for her device)");
  check(dmCard(alice).length === 0, "Alice's own group shows no card");

  // Bob accepts: zero wait (the hello carries Alice's KeyPackage).
  await until(() => [...bob.peeks.values()].some((p) => p.hello?.k), "Bob has the hello");
  await bob.acceptInvite(card.inv);
  const bobDm = () => bob.convs.find((c) => c.kind === "direct");
  check(!!bobDm(), "Bob is in a 1:1 conversation with Alice at once (zero wait)");
  await until(() => alice.convs.some((c) => c.kind === "direct"), "Alice joins the 1:1");
  const aliceDm = alice.convs.find((c) => c.kind === "direct");
  check((aliceDm.label || aliceDm.peerName) === "Bob", `Alice's 1:1 is named after Bob (${aliceDm.label || aliceDm.peerName})`);
  await bob.send(bobDm().id, "Salut Alice, en privé");
  await until(() => aliceDm.messages.some((m) => m.text === "Salut Alice, en privé"), "Alice reads Bob in private");
  await alice.send(aliceDm.id, "Coucou Bob");
  await until(() => bobDm().messages.some((m) => m.text === "Coucou Bob"), "Bob reads Alice in private");
  check(!gOf(carol).messages.some((m) => /en privé|Coucou Bob/.test(m.text || "")), "the private messages are not in the group");
  check(true, "private messages both ways");

  // 2. Carol invites Alice, sealed for the key Alice had before renewing hers.
  const before = gOf(carol).stateBytes;
  const e0 = g.epoch;
  await alice.enqueue(() => alice._commit(g)); // the creator renews her keys
  await until(() => gOf(carol).epoch === e0 + 1 && gOf(bob).epoch === e0 + 1, "everyone follows the new epoch");
  const sent = [];
  const realSend = carol._sendControl.bind(carol);
  carol._sendControl = (conv, p, o) => { sent.push(p.t); return realSend(conv, p, o); };
  carol.dmSealStateForTest = before;
  await carol.dmInvite(gOf(carol).id, personIn(carol, "Alice"));
  delete carol.dmSealStateForTest;
  await until(() => dmCard(alice).length === 1, "Alice gets the invitation after asking again", 30000);
  check(sent.filter((t) => t === "dm-invite").length === 2, `sealed for an old key, then again for the new one (${sent.join(", ")})`);
  check(g.dmAsked?.length === 1, "Alice's device asked again once");
  await sleep(1500);
  check(dmCard(alice).length === 1 && dmCard(alice)[0].sender === "Carol", "Alice sees Carol's invitation once");
  check(dmCard(bob).length === 1, "Bob sees nothing more");

  // 3. Carol replays, as her own, the box Alice sealed for Bob: it is bound to its sender, Bob's device
  // cannot open it and shows nothing (it asks Carol again, who has no such invitation).
  const box = aliceSent.find((p) => p.t === "dm-invite");
  await carol.enqueue(() => realSend(gOf(carol), { t: "dm-invite", to: personIn(carol, "Bob"), i: "0123456789ab", b: box.b }));
  await until(() => gOf(bob).dmAsked?.length === 1, "Bob's device cannot open it");
  await sleep(1000);
  check(dmCard(bob).length === 1, "a box replayed by another member is not shown");

  console.log("\nDM INVITE OK");
  Deno.exit(0);
} catch (e) {
  console.log("DM INVITE FAILED:", e.message);
  Deno.exit(1);
}
