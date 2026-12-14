// A group's picture (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-group-pic.js
// Alice makes the group "Famille" and gives it a photo before anyone joins. Bob joins and gets it (the
// creator sends it again when someone joins). Alice changes it to an emoji: Bob follows. Bob, who did not
// create the group, cannot change it: his app refuses, and a "gpic" message he forges anyway is ignored.
// Carol joins later and gets the latest picture. Alice removes it: everyone is back to the initial.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("GROUP PIC SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("GROUP PIC FAILED: still running after 3 minutes"); Deno.exit(1); }, 180000);

// A 1×1 PNG (what avatarPhoto makes is a 64 px one, same format).
const PHOTO = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

try {
  const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  const carol = new Client(mem()); await carol.init(); await carol.setName("Carol");
  for (const c of [alice, bob, carol]) { c.blobsOff = true; c.batchMs = 300; }
  const g = await alice.createGroupConv("Famille");
  check(await alice.setGroupPic(g.id, { photo: PHOTO }), "Alice, who created the group, gives it a photo");
  check(g.pic?.d === PHOTO && g.pic.a === null, "Alice's group has the photo");
  const gOf = (c) => c.convs.find((x) => x.kind === "group");
  const join = async (who, name, n) => {
    const { fragment } = await alice.createInvite({ label: name, groupConvId: g.id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => gOf(who)?.people?.length === n && g.people?.length === n, `${name} joins`);
  };

  // 1. Bob joins after the photo was set: the creator sends it again.
  await join(bob, "Bob", 2);
  await until(() => gOf(bob).pic?.d === PHOTO, "Bob gets the group's photo");
  check(true, "Bob, who joined after, sees the photo");

  // 2. An emoji instead.
  await alice.setGroupPic(g.id, { avatar: "🌻" });
  await until(() => gOf(bob).pic?.a === "🌻", "Bob gets the emoji");
  check(gOf(bob).pic.d === null, "the photo is replaced by the emoji");

  // 3. Bob did not create the group: his app refuses, and a forged message is ignored.
  check((await bob.setGroupPic(gOf(bob).id, { avatar: "🐍" })) === false && gOf(bob).pic.a === "🌻", "Bob's app does not let him change it");
  await bob.enqueue(() => bob._sendControl(gOf(bob), { t: "gpic", a: "🐍", d: null, v: Date.now() + 1e9 }));
  await bob.send(gOf(bob).id, "after the forged picture");
  await until(() => g.messages.some((m) => m.text === "after the forged picture"), "Alice gets Bob's next message");
  check(g.pic.a === "🌻", "a picture sent by someone who did not create the group is ignored");

  // 4. Carol joins later: the latest picture.
  await join(carol, "Carol", 3);
  await until(() => gOf(carol).pic?.a === "🌻", "Carol gets the emoji");
  check(true, "Carol, who joined last, sees the latest picture");

  // 5. Back to the initial.
  await alice.setGroupPic(g.id, { avatar: null });
  await until(() => gOf(bob).pic?.a === null && gOf(carol).pic?.a === null, "the picture is removed everywhere");
  check(!gOf(bob).pic.d && !gOf(carol).pic.d, "no picture any more: the group's initial");

  console.log("\nGROUP PIC OK");
  Deno.exit(0);
} catch (e) {
  console.log("GROUP PIC FAILED:", e.message);
  Deno.exit(1);
}
