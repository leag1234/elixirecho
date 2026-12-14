// Renaming a conversation (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-rename.js
// Alice makes the group "Famille"; Bob joins. Alice renames it: Bob sees the new name and a line saying
// who renamed it. Bob, who did not create the group, cannot rename it: his app refuses, and a "gname"
// message he forges anyway is ignored, as is an older name sent again. Carol joins later and gets the
// latest name. In a 1:1, a name is one's own: Alice calls Bob "Bobby" on her device, Bob sees nothing
// change, and an empty name brings back the one Bob chose.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("RENAME SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("RENAME FAILED: still running after 3 minutes"); Deno.exit(1); }, 180000);

try {
  const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  const carol = new Client(mem()); await carol.init(); await carol.setName("Carol");
  for (const c of [alice, bob, carol]) { c.blobsOff = true; c.batchMs = 300; }
  const g = await alice.createGroupConv("Famille");
  const gOf = (c) => c.convs.find((x) => x.kind === "group");
  const join = async (who, name, n) => {
    const { fragment } = await alice.createInvite({ label: name, groupConvId: g.id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => gOf(who)?.people?.length === n && g.people?.length === n, `${name} joins`);
  };
  await join(bob, "Bob", 2);
  check(gOf(bob).name === "Famille", "Bob joins the group \"Famille\"");

  // 1. Alice renames it: Bob follows, with a line in the conversation.
  check(alice.canRename(g) && !bob.canRename(gOf(bob)), "only the creator may rename the group");
  check(await alice.renameConv(g.id, "  Famille Duval  "), "Alice renames the group");
  check(g.name === "Famille Duval", "the name is trimmed");
  check(g.messages.some((m) => m.key === "system.youRenamedGroup" && m.params.group === "Famille Duval"), "Alice sees \"You renamed the group\"");
  await until(() => gOf(bob).name === "Famille Duval", "Bob gets the new name");
  check(gOf(bob).messages.some((m) => m.key === "system.groupRenamed" && m.params.name === "Alice" && m.params.group === "Famille Duval"), "Bob sees who renamed it");
  check((await alice.renameConv(g.id, "   ")) === false && g.name === "Famille Duval", "an empty group name is refused");

  // 2. Bob did not create the group: his app refuses, a forged message is ignored, so is an old name.
  check((await bob.renameConv(gOf(bob).id, "Les serpents")) === false && gOf(bob).name === "Famille Duval", "Bob's app does not let him rename it");
  await bob.enqueue(() => bob._sendControl(gOf(bob), { t: "gname", n: "Les serpents", v: Date.now() + 1e9 }));
  await alice.enqueue(() => alice._sendControl(g, { t: "gname", n: "Famille", v: 1 }));
  await bob.send(gOf(bob).id, "after the forged name");
  await alice.send(g.id, "after the old name");
  await until(() => g.messages.some((m) => m.text === "after the forged name"), "Alice gets Bob's next message");
  await until(() => gOf(bob).messages.some((m) => m.text === "after the old name"), "Bob gets Alice's next message");
  check(g.name === "Famille Duval", "a name sent by someone who did not create the group is ignored");
  check(gOf(bob).name === "Famille Duval", "an older name sent again is ignored");

  // 3. Carol joins later: the latest name, in her welcome.
  await join(carol, "Carol", 3);
  check(gOf(carol).name === "Famille Duval", "Carol, who joined last, gets the latest name");
  await alice.renameConv(g.id, "Les Duval");
  await until(() => gOf(bob).name === "Les Duval" && gOf(carol).name === "Les Duval", "everyone gets the next name");
  check(true, "a second rename reaches everyone, Carol included");

  // 4. A 1:1: a name on this device only.
  const { fragment } = await alice.createInvite({ label: "Bob" });
  await bob.acceptInvite(decodeInvite(fragment));
  const dOf = (c) => c.convs.find((x) => x.kind === "direct");
  await until(() => dOf(alice)?.people?.length === 2 && dOf(bob)?.people?.length === 2, "Alice and Bob talk in a 1:1");
  const d = dOf(alice);
  check(alice.canRename(d), "a 1:1 can be renamed");
  check(await alice.renameConv(d.id, "Bobby"), "Alice calls Bob \"Bobby\"");
  check(d.label === "Bobby", "Alice's 1:1 is called Bobby");
  await alice.send(d.id, "hello Bobby");
  await until(() => dOf(bob).messages.some((m) => m.text === "hello Bobby"), "Bob gets Alice's message");
  check(!dOf(bob).label && dOf(bob).peerName === "Alice", "nothing changes on Bob's side");
  await alice.renameConv(d.id, "");
  check(!d.label && d.peerName === "Bob", "an empty name brings back the one Bob chose");

  console.log("\nRENAME OK");
  Deno.exit(0);
} catch (e) {
  console.log("RENAME FAILED:", e.message);
  Deno.exit(1);
}
