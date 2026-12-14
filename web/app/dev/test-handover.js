// Handing a group over (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-handover.js
// Alice creates "Famille"; Bob and Carol join. Alice hands the group over to Bob: one commit, applied by
// everyone, after which only Bob changes the group (adds, removes, renews keys); Alice can no longer, and
// her invitation still waiting stops working. Carol misses the hand-over commit: she asks to be taken in
// again from her old epoch, and follows the hand-over certificate from Alice to Bob. Bob invites Dave,
// renews Alice's keys, takes Carol out when she leaves, then hands the group to Dave and leaves it. A
// commit Alice makes anyway, as if she still managed the group, is ignored.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("HANDOVER SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("HANDOVER FAILED: still running after 5 minutes"); Deno.exit(1); }, 300000);

try {
  const client = async (name) => { const c = new Client(mem()); await c.init(); await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const alice = await client("Alice"), bob = await client("Bob"), carol = await client("Carol"), dave = await client("Dave");
  const g = await alice.createGroupConv("Famille");
  const gOf = (c) => c.convs.find((x) => x.tag === g.tag);
  const adminName = (c) => gOf(c).people.find((p) => p.creator)?.name;
  const join = async (admin, who, name, n) => {
    const { fragment } = await admin.createInvite({ label: name, groupConvId: gOf(admin).id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => gOf(who)?.people?.length === n && gOf(admin).people?.length === n, `${name} joins`);
  };
  const says = async (from, text, ...to) => {
    await from.send(gOf(from).id, text);
    for (const c of to) await until(() => gOf(c).messages.some((m) => m.text === text), `"${text}" reaches everyone`);
  };
  await join(alice, bob, "Bob", 2);
  await join(alice, carol, "Carol", 3);
  await alice.createInvite({ label: "Zoé", groupConvId: g.id }); // never used
  const person = (name) => g.people.find((p) => p.name === name).person;
  check(alice.isAdmin(g) && !bob.isAdmin(gOf(bob)) && adminName(carol) === "Alice", "Alice, who created the group, manages it");

  // 1. Who may hand it over.
  check(alice.canHandOver(g) && !bob.canHandOver(gOf(bob)), "only the admin may hand the group over");
  check((await bob.handOver(gOf(bob).id, person("Carol"))) === false, "Bob's app refuses: he does not manage the group");
  check((await alice.handOver(g.id, alice.convs.find((c) => c.id === g.id).myPerson)) === false, "Alice cannot hand it over to herself");

  // 2. The hand-over. Carol misses its commit (lost on her way), as a phone off for days would.
  const real = alice.pool.publish.bind(alice.pool);
  let dropped = null;
  alice.pool.publish = async (evt, ...rest) => {
    if (!dropped && evt.tags?.some((t) => t[0] === "h" && t[1] === g.tag)) { dropped = evt.id; carol.seen.add(evt.id); }
    return real(evt, ...rest);
  };
  carol.behindMs = 1500; carol.rejoinEveryMs = 600000;
  const e0 = g.epoch;
  check(await alice.handOver(g.id, person("Bob")), "Alice hands the group over to Bob");
  alice.pool.publish = real;
  check(!alice.isAdmin(g) && g.role === "member" && g.epoch === e0 + 1, "Alice no longer manages it (one commit)");
  check(g.messages.some((m) => m.key === "system.youHandedOver" && m.params.name === "Bob"), "Alice sees \"You handed the group over to Bob\"");
  check(!alice.invites.some((i) => i.groupConvId === g.id && i.status === "pending"), "her invitation still waiting (Zoé) is dropped: it named her key");
  await until(() => bob.isAdmin(gOf(bob)), "Bob gets the hand-over");
  check(gOf(bob).role === "creator" && gOf(bob).messages.some((m) => m.key === "system.youAreAdmin"), "Bob manages the group now, and is told so");
  check(adminName(bob) === "Bob" && adminName(alice) === "Bob" && gOf(bob).people[0].name === "Bob", "everyone shows Bob as the one managing the group (listed first)");
  await until(() => g.epoch >= e0 + 2, "Bob's first commit reaches Alice");
  check(gOf(bob).epoch === g.epoch, "Bob's first commit of his own (new keys): Alice follows");
  await says(bob, "Bob here, managing", alice);

  // 3. Alice can no longer change the group.
  const before = g.people.length;
  await alice.removeMember(g.id, person("Carol"));
  check(g.people.length === before, "Alice's app no longer removes anyone");
  const eve = await alice.createInvite({ label: "Eve", groupConvId: g.id }).catch(() => null);
  check(!eve, "nor invites anyone into the group");

  // 4. Carol, who missed the hand-over: back through Bob, following Alice's certificate.
  await until(() => gOf(carol).rejoin?.wt, "Carol asks to be taken in again", 30000);
  check(true, "Carol, unable to read the group, asks from her old epoch");
  await until(() => !gOf(carol).rejoin && carol.adminLeaf(gOf(carol)) === gOf(bob).myIndex, "Carol is back, Bob as admin", 60000);
  check(adminName(carol) === "Bob" && gOf(carol).adminCerts?.length === 1, "the Welcome came from Bob: Carol followed the hand-over certificate signed by Alice");
  await says(carol, "Carol is back", alice, bob);

  // 5. Bob invites Dave (the link names Bob's key; the welcome says which seat Bob has).
  await join(bob, dave, "Dave", 4);
  check(dave.adminLeaf(gOf(dave)) === gOf(bob).myIndex && gOf(bob).myIndex !== 0 && adminName(dave) === "Bob", `Dave knows Bob manages the group (seat ${gOf(bob).myIndex}, not 0)`);
  await says(dave, "hello from Dave", alice, bob, carol);

  // 6. Alice's key renewal, now asked of Bob.
  const r0 = g.keysRefreshed;
  alice.updateIntervalMs = 1;
  await alice.send(g.id, "Alice renews her keys");
  alice.updateIntervalMs = 7 * 86400000;
  await until(() => g.keysRefreshed !== r0 && !g.rekeys?.length, "Bob answers Alice's key renewal", 60000);
  check(alice.adminLeaf(g) === gOf(bob).myIndex && adminName(alice) === "Bob", "Alice's leaf was renewed by Bob; Bob still manages the group");
  await says(alice, "after my new keys", bob, carol, dave);

  // 7. Carol leaves: Bob takes all her devices out.
  await carol.leaveGroup(gOf(carol).id);
  await until(() => gOf(bob).people.length === 3 && g.people.length === 3, "Bob removes Carol");
  check(!g.people.some((p) => p.name === "Carol"), "Carol left: Bob took her out");

  // 8. Bob hands the group to Dave and leaves it.
  check(await bob.handOver(gOf(bob).id, gOf(bob).people.find((p) => p.name === "Dave").person, { leave: true }), "Bob hands the group over to Dave, and leaves");
  await until(() => dave.isAdmin(gOf(dave)), "Dave gets the hand-over");
  await until(() => gOf(dave).people.length === 2 && g.people.length === 2, "Dave removes Bob");
  check(adminName(alice) === "Dave" && !g.people.some((p) => p.name === "Bob"), "Dave manages the group; Bob is gone");
  check(g.messages.some((m) => m.key === "system.adminChanged" && m.params.name === "Dave"), "Alice is told \"Dave now manages the group\"");
  check(g.adminCerts?.length === 2, "Alice keeps both hand-over certificates (Alice → Bob → Dave)");
  await says(dave, "Dave in charge", alice);

  // 9. The chain of certificates: a Welcome signed by Dave is accepted from Alice's own key only through both.
  const hx = (u) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
  const gs = dave.loadState(gOf(dave)), gid = hx(gs.groupContext.groupId);
  const { impl } = dave.csOf(gs);
  const wHash = "ab".repeat(32);
  const sig = await dave.signLabeled(impl, gs.signaturePrivateKey, "request-welcome", `${gid}|${wHash}`);
  const aliceKey = hx(alice.loadState(g).ratchetTree[g.myIndex * 2].leaf.signaturePublicKey);
  const daveKey = dave.adminKeyHex(gOf(dave), gs);
  const full = await alice.adminSigner(impl, gid, aliceKey, { sig, c: g.adminCerts }, wHash);
  check(full?.key === daveKey && full.certs.length === 2, "from Alice's key, both certificates lead to Dave: accepted");
  check(!(await alice.adminSigner(impl, gid, aliceKey, { sig, c: g.adminCerts.slice(0, 1) }, wHash)), "with the first certificate only: refused");
  check(!(await alice.adminSigner(impl, gid, aliceKey, { sig, c: g.adminCerts.slice(1) }, wHash)), "with the second only (not signed by Alice): refused");
  check(!(await alice.adminSigner(impl, gid, aliceKey, { sig }, wHash)), "without certificates: refused");

  // 10. A commit by Alice, as if she still managed the group: ignored by Dave.
  const de = gOf(dave).epoch;
  alice.setAdmin(g, g.myIndex);
  await alice.enqueue(() => alice._commit(g));
  await sleep(2500);
  check(gOf(dave).epoch === de && dave.isAdmin(gOf(dave)), "Dave ignores a commit from Alice, who no longer manages the group");

  console.log("\nHANDOVER OK");
  Deno.exit(0);
} catch (e) {
  console.log("HANDOVER FAILED:", e.message);
  Deno.exit(1);
}
