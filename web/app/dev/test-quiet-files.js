// What Echo sends on its own through the file servers, when they cannot be reached (Deno, local servers only):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --config bots/deno.json web/app/dev/test-quiet-files.js
// Seen on a real phone (January 2027): "Not sent: no connection to the file servers" to someone who had sent
// nothing. In a group of 7 devices or more, the answer to a member's key renewal goes through a file server;
// with the network not back yet it was lost, as was a newcomer's Welcome, or a conversation for a linked device.
// Here the limit is lowered (inlineMax), so that two people are enough.
import { Client, decodeInvite, decodeLinkOffer } from "../src/proto.js";
import { BLOSSOM_SERVERS, UPLOAD_RETRY } from "../src/media.js";

if (!Deno.env.get("OC_TEST_RELAY")) { console.log("QUIET FILES SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const mem = () => { const m = new Map(); return { keys: () => [...m.keys()], get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(100); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("QUIET FILES FAILED: still running after 2 minutes"); Deno.exit(1); }, 120000);

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const files = new Map();
const port = 9431, base = `http://127.0.0.1:${port}`;
const fileServer = () => Deno.serve({ port, hostname: "127.0.0.1", onListen() {} }, async (req) => {
  if (req.method === "GET") { const f = files.get(new URL(req.url).pathname.slice(1)); return f ? new Response(f) : new Response("", { status: 404 }); }
  const body = new Uint8Array(await req.arrayBuffer());
  const sha256 = hex(await crypto.subtle.digest("SHA-256", body));
  files.set(sha256, body);
  return Response.json({ sha256, url: `${base}/${sha256}`, size: body.length });
});
BLOSSOM_SERVERS.splice(0, BLOSSOM_SERVERS.length, base); // tests only: the release list is fixed
UPLOAD_RETRY.ms = 500;

try {
  const notices = [];
  const store = mem();
  const alice = new Client(store, { onNotice: (n) => notices.push(n) }); await alice.init(); await alice.setName("Alice");
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  const cleo = new Client(mem()); await cleo.init(); await cleo.setName("Cleo");
  alice.batchMs = 200; alice.inlineMax = 35000; // commits go inline, Welcomes do not
  const g = await alice.createGroupConv("Famille");
  const groupOf = (c) => c.convs.find((x) => x.kind === "group");
  const invite = async (c, label) => { const { fragment } = await alice.createInvite({ label, groupConvId: g.id }); await c.acceptInvite(decodeInvite(fragment)); };

  // 1. A newcomer answers an invitation while Alice cannot reach the file servers.
  await invite(bob, "Bob");
  await until(() => g.people?.length === 2, "Alice adds Bob");
  await alice.queue; await sleep(1500);
  check(!groupOf(bob) && g.kept?.length === 1, "file servers out of reach: Bob's Welcome is kept");
  check(!notices.length, `nothing shown to Alice, who did nothing (${notices.join(" | ") || "no message"})`);
  let server = fileServer();
  await alice.resendKept(); // every minute, or when Echo comes back to the front
  await until(() => groupOf(bob), "Bob gets in");
  await until(() => !g.kept?.length, "nothing kept any more");
  check(true, "file servers back: Bob is in the group, nothing kept any more");

  // 2. A member's key renewal.
  await server.shutdown();
  const bg = groupOf(bob), before = bg.epoch;
  bg.keysRefreshed = 1;
  await bob.enqueue(() => bob.maintainKeys(bg));
  await until(() => g.epoch > before, "Alice answers Bob's renewal");
  await alice.queue;
  const t0 = Date.now();
  await alice.send(g.id, "after the renewal");
  check(Date.now() - t0 < 5000, "Alice's messages do not wait for the file servers");
  await sleep(1500);
  check(g.kept?.some((o) => o.evt.raw) && !notices.length, `the answer is kept, nothing shown (${notices.join(" | ") || "no message"})`);
  check(bg.epoch === before, "meanwhile Bob waits in the old epoch");
  const disk = await Promise.all(store.keys().map(async (k) => JSON.stringify(await store.get(k)) || ""));
  check(disk.some((v) => v.includes('"raw":{"tags"')), "it is on the disk too: closing Echo does not lose it");
  server = fileServer();
  await alice.resendKept();
  await until(() => bg.messages.some((m) => m.text === "after the renewal"), "Bob reads Alice");
  check(bg.epoch === g.epoch, "file servers back: Bob has the new keys and reads what was written meanwhile");

  // 3. A conversation made while a linked device's archive cannot be uploaded.
  const pc = new Client(mem()); await pc.init();
  const { fragment: lf } = await pc.startLink("PC");
  const link = await alice.acceptLink(decodeLinkOffer(lf), "Phone");
  await until(() => pc.links[0]?.status === "active", "the computer's side");
  await pc.confirmLink(pc.links[0].id);
  await until(() => pc.convs.length === 1, "the group on the computer");
  await until(() => !link.unsent?.length, "sent");
  await server.shutdown();
  const { fragment } = await alice.createInvite({ label: "Cleo", text: "Hi" });
  await cleo.acceptInvite(decodeInvite(fragment), { reply: "Hello" });
  await until(() => link.unsent?.length, "the new conversation waits for the computer");
  await sleep(2000);
  check(pc.convs.length === 1 && !notices.length, `not on the computer yet, nothing shown (${notices.join(" | ") || "no message"})`);
  server = fileServer();
  await alice.resendKept();
  await until(() => pc.convs.length === 2, "the new conversation on the computer");
  await until(() => !link.unsent?.length, "nothing waiting");
  check(!store.keys().some((k) => k.startsWith("share-")), "file servers back: the conversation reaches the computer, nothing left behind");

  // 4. Killed right after a Welcome went out: both sides must already have the conversation on the disk, or
  // each would end up writing in a conversation the other does not have.
  const diskOf = async (st) => JSON.stringify(await Promise.all(st.keys().map(async (k) => [k, await st.get(k)])), (k, v) => (v instanceof Uint8Array ? "" : v));
  for (const zeroWait of [false, true]) {
    const sa = mem(), sd = mem();
    const ann = new Client(sa); await ann.init(); await ann.setName("Ann");
    const dan = new Client(sd); await dan.init(); await dan.setName("Dan");
    const inv = (await ann.createInvite({ label: "Dan", text: "Hi Dan" })).fragment;
    if (zeroWait) { await dan.peekInvite(decodeInvite(inv)); await until(() => [...dan.peeks.values()].some((p) => p.hello?.k), "the inviter's hello"); }
    const [who, st] = zeroWait ? [dan, sd] : [ann, sa]; // who sends the Welcome
    let atPublish = null;
    for (const f of ["publish", "publishAny"]) { const real = who.pool[f].bind(who.pool); who.pool[f] = async (e) => { if (atPublish === null && (zeroWait || who.convs.length)) atPublish = await diskOf(st); return real(e); }; }
    await dan.acceptInvite(decodeInvite(inv), { reply: "Hello Ann" });
    await until(() => ann.convs.length === 1 && dan.convs.length === 1, "both in the conversation");
    check(atPublish.includes(who.convs[0].id) && atPublish.includes(zeroWait ? '"welcomeBack":{' : '"status":"used"'), `${zeroWait ? "the person invited" : "the inviter"}: the conversation is on the disk before the Welcome goes out`);
    await until(() => ann.convs[0].messages.some((m) => m.text === "Hello Ann"), "Ann reads Dan");
    await ann.send(ann.convs[0].id, "Welcome Dan");
    await until(() => dan.convs[0].messages.some((m) => m.text === "Welcome Dan"), "Dan reads Ann");
  }

  // 5. What the person sends still says so.
  await server.shutdown();
  await alice.sendFile(g.id, { bytes: new Uint8Array(1000), name: "a.txt", mime: "text/plain" });
  check(notices.length === 1, `a file of one's own that could not go: said (${notices[0]})`);
  console.log("\nQUIET FILES OK");
  Deno.exit(0);
} catch (e) {
  console.log("QUIET FILES FAILED:", e.message);
  Deno.exit(1);
}
