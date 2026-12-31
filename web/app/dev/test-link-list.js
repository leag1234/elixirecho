// Pins and archives on all of a person's devices (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-link-list.js
// 1. Pinned and archived on the phone before linking: the same on the computer once linked (chats and channels).
// 2. Then pinned, archived, unpinned on one device: the other follows, both ways.
// 3. A change missed by an offline device comes with the next one. The latest change wins.
// 4. Nothing of it reaches the other people of the conversations.
import { Client, decodeInvite, decodeLinkOffer } from "../src/proto.js";
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("LINK LIST SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return; await sleep(200); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("LINK LIST FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);
const client = async (name, store = mem()) => { const c = new Client(store, {}); c.listDelayMs = 1500; c.listEveryMs = 1e8; await c.init(); if (name) await c.setName(name); c.batchMs = 300; return c; };
try {
  const phoneStore = mem();
  let phone = await client("Gaël", phoneStore);
  const friends = {};
  for (const name of ["Ana", "Bob", "Cléo"]) {
    const f = friends[name] = await client(name);
    const { fragment } = await phone.createInvite({ label: name, text: `Salut ${name}` });
    await f.acceptInvite(decodeInvite(fragment), { reply: "Coucou" });
  }
  await until(() => phone.convs.filter((c) => c.kind === "direct").length === 3, "the phone's three conversations", 90000);
  const ch = await phone.createChannel("Nouvelles");
  const conv = (c, peer) => c.convs.find((x) => x.peerName === peer);
  const chan = (c) => c.convs.find((x) => x.kind === "channel");
  await phone.setPinned(conv(phone, "Ana").id, true);
  await phone.setArchived(conv(phone, "Bob").id, true);
  await phone.setPinned(ch.id ?? chan(phone).id, true);

  // 1. Linking.
  const pc = await client(null);
  const { fragment: lf } = await pc.startLink("PC");
  const link = await phone.acceptLink(decodeLinkOffer(lf), "Téléphone");
  await until(() => pc.links[0]?.status === "active", "the computer's side");
  await pc.confirmLink(pc.links[0].id);
  await until(() => pc.convs.filter((c) => c.kind === "direct").length === 3 && chan(pc), "the conversations on the computer", 120000);
  check(!!conv(pc, "Ana").pinned && !conv(pc, "Ana").archived, "pinned on the phone before linking: pinned on the computer");
  check(!!conv(pc, "Bob").archived && !conv(pc, "Bob").pinned, "archived on the phone before linking: archived on the computer");
  check(!conv(pc, "Cléo").pinned && !conv(pc, "Cléo").archived, "the others as they were");
  check(!!chan(pc).pinned, "a pinned channel: pinned on the computer");

  // 2. Both ways.
  await phone.setPinned(conv(phone, "Cléo").id, true);
  await until(() => conv(pc, "Cléo").pinned, "pinned on the phone, then on the computer", 30000);
  check(true, "pinned on the phone: pinned on the computer");
  await pc.setArchived(conv(pc, "Ana").id, true);
  await until(() => conv(phone, "Ana").archived && !conv(phone, "Ana").pinned, "archived on the computer, then on the phone", 30000);
  check(true, "archived on the computer: archived (and no longer pinned) on the phone");
  await pc.setArchived(conv(pc, "Bob").id, false);
  await until(() => !conv(phone, "Bob").archived, "unarchived on the computer, then on the phone", 30000);
  check(true, "back from the archive on the computer: back on the phone");
  await phone.setArchived(chan(phone).id, true);
  await until(() => chan(pc).archived, "a channel archived on the phone, then on the computer", 30000);
  check(!chan(pc).pinned, "a channel archived on the phone: archived on the computer");

  // 3. Missed while offline, caught up with the next change; the latest wins.
  const realPublish = phone.publishLink.bind(phone);
  phone.publishLink = async () => [];
  await phone.setPinned(conv(phone, "Bob").id, true);
  await sleep(500); // the attempt fails
  phone.publishLink = realPublish;
  await sleep(1500);
  check(!conv(pc, "Bob").pinned, "(the computer missed it)");
  await pc.setPinned(conv(pc, "Cléo").id, false); // later, on the computer
  await phone.setArchived(chan(phone).id, false); // the next change on the phone carries the missed one
  await until(() => conv(pc, "Bob").pinned && !chan(pc).archived, "the missed change, with the next one", 30000);
  check(true, "a missed change arrives with the next one");
  await until(() => !conv(phone, "Cléo").pinned, "the computer's later change on the phone", 30000);
  await sleep(2000);
  check(!conv(pc, "Cléo").pinned && !conv(phone, "Cléo").pinned, "the latest change wins on both (an older one sent again does not undo it)");

  // 3b. Pinned or archived by a version that did not sync, on devices linked long ago: sent at the next
  // start, with nothing touched. An old archive does not undo a dated change.
  for (const [name, f] of [["Ana", "archived"], ["Bob", "pinned"], ["Cléo", "pinned"]]) for (const c of [phone, pc]) { const x = conv(c, name); delete x.listAt; delete x.pinned; delete x.archived; }
  await pc.setPinned(conv(pc, "Ana").id, true); // dated, on the computer
  await until(() => conv(phone, "Ana").pinned, "the computer's pin", 30000);
  conv(phone, "Ana").archived = true; delete conv(phone, "Ana").pinned; delete conv(phone, "Ana").listAt;
  conv(phone, "Bob").pinned = Date.now() - 86400000;
  conv(phone, "Cléo").archived = true;
  for (const l of phone.links) delete l.listSent;
  await phone.save(); await phone.pool.close();
  for (const t of ["listTimer", "keptTimer"]) clearInterval(phone[t]);
  phone = await client(null, phoneStore);
  await until(() => conv(pc, "Bob").pinned && conv(pc, "Cléo").archived, "pins and archives from before, at the next start", 30000);
  check(true, "pins and archives from an older version arrive at the next start");
  check(!!conv(pc, "Ana").pinned && !conv(pc, "Ana").archived, "an undated archive does not undo a later pin");
  let sent = 0; const pl = phone.publishLink; phone.publishLink = async function (...a) { sent++; return pl.apply(this, a); };
  await sleep(1000); await phone.sendListState();
  check(!sent, "the same list is not sent twice");

  // 4. The friends saw nothing of it.
  for (const [name, f] of Object.entries(friends)) {
    const c = f.convs.find((x) => x.peerName === "Gaël");
    check(!!c && !c.pinned && !c.archived && !c.messages.some((m) => /pin|archiv/i.test(m.text || m.key || "")), `${name} saw nothing`);
  }
  await phone.unlink(link.id);
  console.log("\nLINK LIST OK");
  Deno.exit(0);
} catch (e) {
  console.log("LINK LIST FAILED:", e.message);
  Deno.exit(1);
}
