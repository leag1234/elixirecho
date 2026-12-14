// Tor mode in the Android app, and each conversation kept on its own network (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-tor-mixed.js
// The onion relays are routed to the local relay too (OC_RELAY_ROUTE): what is checked is which relays
// each device uses and which invitations it can answer, not Tor itself (test-tor.js does that).
//   Paul: the Android app in Tor mode (every request through Tor): onion relays and ordinary ones.
//   Tess: Tor Browser in Tor mode: onion relays only.
//   Cleo: an ordinary browser: ordinary relays only.
// Paul's invitations name both kinds, so Cleo and Tess can answer them; Tess's (onion only) are refused
// by Cleo, Cleo's (ordinary only) by Tess; Paul answers both. Then Cleo turns Tor mode on: her ordinary
// conversations wait (not watched, nothing sent), and come back when she turns it off. Paul turns Tor
// mode off: the conversations he started in Tor mode wait the same way.
import { Client, decodeInvite, ONION_RELAYS, DEFAULT_RELAYS } from "../src/proto.js";

const base = Deno.env.get("OC_TEST_RELAY");
if (!base) { console.log("TOR MIXED SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
globalThis.OC_RELAY_ROUTE = Object.fromEntries(ONION_RELAYS.map((u, i) => [u, `${base}/onion${i}`]));
setTimeout(() => { console.log("TOR MIXED FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);

const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };

// A device: its store survives a restart (turning Tor mode on or off reloads Echo).
const start = async (store, { tor = false, proxied = false } = {}) => {
  await store.set("prefs", { ...((await store.get("prefs")) || {}), tor });
  globalThis.OC_TOR_PROXIED = proxied;
  const c = new Client(store); await c.init();
  globalThis.OC_TOR_PROXIED = false;
  c.blobsOff = true; c.batchMs = 300;
  return c;
};
const stop = async (c) => {
  await c.enqueue(async () => {}); await c.save();
  clearTimeout(c.maintenanceTimer); clearInterval(c.scheduleTimer); clearInterval(c.ephemeralTimer); clearInterval(c.keptTimer);
  c.pool.close();
};
const urls = (c) => c.pool.relays.map((r) => r.url);
const has = (c, conv, text) => !!c.convs.find((x) => x.id === conv.id)?.messages.some((m) => m.text === text);
const talk = async (a, b, what) => {
  const before = b.convs.length;
  const { fragment } = await a.createInvite({ label: what });
  const inv = decodeInvite(fragment);
  check(!b.networkMismatch(inv), `${what}: the invitation can be answered`);
  await b.acceptInvite(inv);
  await until(() => b.convs.length > before && b.convs.at(-1).people?.length === 2, `${what}: joined`);
  const cb = b.convs.at(-1);
  const ca = a.convs.find((x) => x.tag === cb.tag);
  await until(() => ca?.people?.length === 2, `${what}: the inviter sees the join`);
  await a.send(ca.id, `${what}: hello`);
  await until(() => has(b, cb, `${what}: hello`), `${what}: inviter → invitee`);
  await b.send(cb.id, `${what}: hi`);
  await until(() => has(a, ca, `${what}: hi`), `${what}: invitee → inviter`);
  check(true, `${what}: messages both ways`);
  return [ca, cb, inv];
};

try {
  const sp = mem(), st = mem(), sc = mem();
  let paul = await start(sp, { tor: true, proxied: true });
  const tess = await start(st, { tor: true });
  let cleo = await start(sc);
  for (const [c, n] of [[paul, "Paul"], [tess, "Tess"], [cleo, "Cleo"]]) await c.setName(n);

  // 1. Which relays each one uses.
  check(paul.torProxied && ONION_RELAYS.every((u) => urls(paul).includes(u)) && DEFAULT_RELAYS.every((u) => urls(paul).includes(u)), "Paul (the app, Tor mode): onion and ordinary relays");
  check(urls(tess).length === ONION_RELAYS.length && urls(tess).every((u) => u.endsWith(".onion")), "Tess (Tor Browser): onion relays only");
  check(urls(cleo).every((u) => !u.endsWith(".onion")), "Cleo (no Tor): ordinary relays only");

  // 2. Who can answer whom.
  const [pc, cp, invP] = await talk(paul, cleo, "Paul invites Cleo");
  check(invP.r.some((h) => h.endsWith(".onion")) && invP.r.some((h) => !h.endsWith(".onion")), "Paul's link names both kinds of relays");
  check(pc.net === "tor" && cp.net === "clear", "the conversation is Tor for Paul, ordinary for Cleo");
  await talk(paul, tess, "Paul invites Tess");
  await talk(tess, paul, "Tess invites Paul");
  const [cp2, pc2] = await talk(cleo, paul, "Cleo invites Paul");
  check(pc2.net === "tor", "Paul answered from Tor mode: Tor for him");
  const tInv = decodeInvite((await tess.createInvite({ label: "x" })).fragment);
  check(cleo.networkMismatch(tInv) === "needsTor", "Cleo cannot answer Tess (onion relays only)");
  const cInv = decodeInvite((await cleo.createInvite({ label: "y" })).fragment);
  check(tess.networkMismatch(cInv) === "needsClearnet", "Tess cannot answer Cleo (it would leave Tor)");

  // 2b. Groups: post-quantum when made in the app's Tor mode (file servers reachable through Tor), classical
  // in Tor Browser (none there). A Tor Browser member joins the app's group; told when it grows too big.
  const gp = await paul.createGroupConv("Tor app group");
  check(gp.pq === true, "a group made in the app's Tor mode is post-quantum");
  const gt = await tess.createGroupConv("Tor Browser group");
  check(gt.pq === false, "a group made in Tor Browser stays classical (Ed25519)");
  const before = tess.convs.length;
  await tess.acceptInvite(decodeInvite((await paul.createInvite({ label: "Tess", groupConvId: gp.id })).fragment));
  await until(() => tess.convs.length > before && tess.convs.at(-1).kind === "group" && tess.convs.at(-1).people?.length === 2, "Tess joins Paul's group");
  const tg = tess.convs.at(-1);
  check(tg.pq === true && tg.tag === gp.tag, "Tess, in Tor Browser, is in Paul's post-quantum group");
  await paul.send(gp.id, "group hello");
  await until(() => has(tess, tg, "group hello"), "Tess reads the group");
  check(true, "she reads it");
  await tess.onEvent({ id: "b".repeat(64), kind: 445, created_at: Math.floor(Date.now() / 1000), tags: [["h", tg.tag]], content: "~blob {}" });
  check(tg.messages.some((m) => m.key === "tor.groupTooBig"), "an event through a file server: Tor Browser says the group has grown too big for it");

  // 3. Cleo turns Tor mode on (Tor Browser): her conversations started outside Tor mode wait.
  await stop(cleo);
  cleo = await start(sc, { tor: true });
  const cpOff = cleo.convs.find((x) => x.id === cp.id);
  check(!cleo.onNet(cpOff), "Cleo in Tor mode: her conversation with Paul is of the other network");
  check(!cleo.subscribedTags.has(cpOff.tag) && !cleo.subscribedTags.has(cleo.ctlTag(cpOff)), "it is not watched (no relay sees it next to Tor conversations)");
  await cleo.send(cpOff.id, "sent from Tor mode");
  await until(() => cpOff.messages.find((m) => m.text === "sent from Tor mode")?.status !== "sending", "Cleo's message is settled");
  check(cpOff.messages.find((m) => m.text === "sent from Tor mode").status !== "sent", "nothing goes out for it: not sent");
  await paul.send(pc.id, "while Cleo is in Tor mode");
  await sleep(4000);
  check(!has(cleo, cpOff, "while Cleo is in Tor mode"), "what Paul writes meanwhile does not reach her");
  check(!has(paul, pc, "sent from Tor mode"), "and Paul never got what she typed");

  // 4. Cleo turns it off: the conversation comes back, with what Paul wrote meanwhile.
  await stop(cleo);
  cleo = await start(sc);
  const cpBack = cleo.convs.find((x) => x.id === cp.id);
  check(cleo.onNet(cpBack) && cleo.subscribedTags.has(cpBack.tag), "Cleo without Tor: the conversation is watched again");
  await until(() => has(cleo, cpBack, "while Cleo is in Tor mode"), "Paul's message arrives once she is back");
  check(true, "Paul's message, written while she was in Tor mode, arrives");

  // 5. Paul turns Tor mode off: what he started in Tor mode waits.
  await stop(paul);
  paul = await start(sp);
  check(paul.convs.every((c) => !paul.onNet(c)), "Paul without Tor: every conversation he has was made in Tor mode, all wait");
  check(paul.convs.every((c) => !paul.subscribedTags.has(c.tag)), "none is watched");
  const pcOff = paul.convs.find((x) => x.id === pc.id);
  await cleo.send(cpBack.id, "while Paul is out of Tor mode");
  await sleep(4000);
  check(!has(paul, pcOff, "while Paul is out of Tor mode"), "what Cleo writes does not reach him");
  await stop(paul);
  paul = await start(sp, { tor: true, proxied: true });
  await until(() => has(paul, paul.convs.find((x) => x.id === pc.id), "while Paul is out of Tor mode"), "back in Tor mode, Paul gets it");
  check(true, "back in Tor mode, Paul gets what Cleo wrote");

  console.log("\nTOR MIXED OK");
  Deno.exit(0);
} catch (e) {
  console.log("TOR MIXED FAILED:", e.message);
  Deno.exit(1);
}
