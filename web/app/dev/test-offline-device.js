// A linked device that was closed while the group changed (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-offline-device.js
// Gaël's phone makes a group, Bob joins, Gaël's computer is linked. The computer is closed. Meanwhile the
// phone renames the group and adds Patrick, who writes, then the group changes several more times. The computer opens again: it must show the new
// name and Patrick's message (relays send the newest first: the messages of the latest epochs come before
// the commits that lead there, and must wait, not be dropped), and read what comes next. The phone has
// more than 20 subscriptions' worth of filters: they go by 20, as some relays refuse more.
import { Client, decodeInvite, decodeLinkOffer } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("OFFLINE DEVICE SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("OFFLINE DEVICE FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);

try {
  const client = async (name, store = mem()) => { const c = new Client(store); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const phone = await client("Gaël");
  const bob = await client("Bob");
  // Many pending invitations on the phone: its subscription has more than 20 filters, which some relays
  // refuse in one request (the test relay too, like relay.snort.social).
  for (let i = 0; i < 22; i++) await phone.createInvite({ label: `Pending ${i}` });
  const g = await phone.createGroupConv("Groupe test");
  const gOf = (c) => c.convs.find((x) => x.kind === "group");
  const has = (c, text) => gOf(c)?.messages.some((m) => m.text === text);
  const invite = async (who, n) => {
    const { fragment } = await phone.createInvite({ label: who.me?.name || "x", groupConvId: g.id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => gOf(who)?.people?.length === n && g.people?.length === n, "joins");
  };
  await invite(bob, 2);
  check(true, "Bob joins the phone's group");

  // The computer, linked to the phone.
  const macStore = mem();
  const mac = await client(null, macStore);
  const { fragment: lf } = await mac.startLink("Mac");
  await phone.acceptLink(decodeLinkOffer(lf), "Phone");
  await until(() => mac.links[0]?.status === "active", "link open");
  await mac.confirmLink(mac.links[0].id);
  await until(() => gOf(mac) && gOf(mac).people?.length === 2, "the group on the computer", 120000);
  await mac.send(gOf(mac).id, "from the Mac");
  await until(() => has(phone, "from the Mac") && has(bob, "from the Mac"), "Mac → phone and Bob");
  await bob.send(gOf(bob).id, "Bob, before");
  await until(() => has(mac, "Bob, before"), "Bob → Mac");
  check(true, "the computer is linked and reads the group");

  // The computer is closed.
  await mac.queue; await mac.save();
  mac.pool.close();
  console.log("     (computer closed)");

  // Meanwhile on the phone: rename, add Patrick, Patrick writes.
  // (More than a second between the steps, as in life: relays order by second, so within one the order is luck.)
  check(await phone.renameConv(g.id, "E2EE Charles"), "the phone renames the group");
  await sleep(1200);
  await until(() => gOf(bob).name === "E2EE Charles", "Bob gets the name");
  const patrick = await client("Patrick");
  await invite(patrick, 3);
  check(true, "Patrick joins");
  await patrick.send(gOf(patrick).id, "Sur un iPad aussi");
  await until(() => has(phone, "Sur un iPad aussi") && has(bob, "Sur un iPad aussi"), "Patrick → phone and Bob");
  // More changes of the group while the computer is closed (each one a new epoch).
  const more = Number(Deno.env.get("OFFLINE_MORE") ?? 6);
  // One person in, then out, again and again: two epochs each time, the group stays small.
  await sleep(1200);
  for (let i = 0; i < more; i++) {
    if (i % 2 === 0) await invite(await client(`Q${i}`), 4);
    else {
      const q = g.people.find((p) => p.name === `Q${i - 1}`);
      await phone.removeMember(g.id, q.person);
      await until(() => g.people.length === 3 && gOf(bob).people?.length === 3, "removed");
    }
  }
  check(true, `the group changes ${more} more times (${more} more epochs)`);
  await bob.send(gOf(bob).id, "Bob, at the end");
  await until(() => has(phone, "Bob, at the end"), "Bob → phone");
  await sleep(2000);

  // The computer opens again.
  const mac2 = await client(null, macStore);
  console.log("     (computer opened again)");
  const mg = () => gOf(mac2);
  try {
    await until(() => mg()?.name === "E2EE Charles", "the new name on the computer", 60000);
    check(true, "the computer shows the new name");
  } catch (e) { check(false, `the computer shows the new name (it shows ${JSON.stringify(mg()?.name)})`); }
  try {
    await until(() => has(mac2, "Sur un iPad aussi"), "Patrick's message on the computer", 60000);
    check(true, "the computer shows Patrick's message");
  } catch (e) {
    const sys = mg()?.messages.filter((m) => m.key).map((m) => m.key);
    check(false, `the computer shows Patrick's message (system lines: ${JSON.stringify(sys)}, buffer ${mg()?.buffer?.length || 0}, people ${mg()?.people?.length})`);
  }
  try {
    await until(() => has(mac2, "Bob, at the end"), "Bob's last message on the computer", 30000);
    check(true, "the computer shows Bob's last message");
  } catch { check(false, "the computer shows Bob's last message"); }
  await phone.send(g.id, "after, from the phone");
  await until(() => has(mac2, "after, from the phone"), "phone → computer afterwards");
  check(true, "the computer reads what comes next");
  console.log("OFFLINE DEVICE OK");
  Deno.exit(0);
} catch (e) {
  console.log("OFFLINE DEVICE FAILED:", e.message);
  Deno.exit(1);
}
