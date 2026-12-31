// A 1:1 stays between its two people (Deno, local relay only):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-two-people.js
// The one whose app manages the conversation uses a modified app to add Mallory. Refused by the other:
// 1. in a commit; 2. in the Welcome that answers a rejoin; 3. in the Welcome that answers a key renewal;
// 4. on a device linked afterwards. Said once. Mallory reads nothing written after that.
// 5. Mallory out: the conversation works again. A linked device of either person is still accepted.
// 6. An unmodified app does not even send it. In a group, adding people works as before.
import { Client, decodeInvite, decodeLinkOffer } from "../src/proto.js";
import { decode, mlsMessageDecoder, generateKeyPackageWithKey, processKeyPackage, joinGroup, processMessage, getOwnLeafNode, defaultProposalTypes } from "ts-mls";
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("TWO PEOPLE SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 40000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(100); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("TWO PEOPLE FAILED: still running after 3 minutes"); Deno.exit(1); }, 180000);
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const mk = async (name) => { const c = new Client(mem(), {}); await c.init(); if (name) await c.setName(name); c.batchMs = 200; c.updateIntervalMs = 1e12; return c; };
const pair = async (na, nb) => {
  const a = await mk(na), b = await mk(nb);
  const { fragment } = await a.createInvite({ label: nb, text: "Salut" });
  await b.acceptInvite(decodeInvite(fragment), { reply: "Coucou" });
  await until(() => a.convs[0]?.messages.some((m) => m.text === "Coucou") && b.convs[0]?.messages.length, "the conversation");
  await sleep(1500);
  const [boss, other] = a.isAdmin(a.convs[0]) ? [a, b] : [b, a];
  return { boss, other, bc: boss.convs[0], oc: other.convs[0] };
};
// Mallory's package, as a proposal for the conversation; join(): what she makes of the Welcome.
const stranger = async (who, conv) => {
  const st = who.loadState(conv), { impl, ctx } = who.csOf(st);
  const signatureKeyPair = await impl.signature.keygen();
  const kp = await generateKeyPackageWithKey({ credential: { ...getOwnLeafNode(st).credential, identity: new TextEncoder().encode(JSON.stringify({ n: "Mallory" })) }, signatureKeyPair, cipherSuite: impl });
  const add = await processKeyPackage({ context: ctx, state: st, keyPackage: kp.publicPackage });
  let s = null;
  return {
    add,
    join: async (res) => { s = await joinGroup({ context: ctx, welcome: res.welcome.welcome ?? res.welcome, keyPackage: kp.publicPackage, privateKeys: kp.privatePackage, ratchetTree: res.newState.ratchetTree }); },
    reads: async (evt) => { try { const r = await processMessage({ context: ctx, state: s, message: decode(mlsMessageDecoder, unb64(evt.content)), callback: () => "accept" }); return r.kind === "applicationMessage"; } catch { return false; } },
  };
};
const refusals = (c) => c.messages.filter((m) => m.key === "system.thirdRefused").length;
const persons = (c) => new Set(c.people.map((p) => p.person)).size;
const has = (c, text) => c.messages.some((m) => m.text === text);
try {
  // Independent scenarios, at the same time.
  await Promise.all([
    (async () => {
      const { boss, other, bc, oc } = await pair("Alice", "Bob");
      const code = oc.code;
      oc.verified = true;
      let m = await stranger(boss, bc);
      const epoch = oc.epoch;
      await boss.enqueue(() => boss._commit(bc, [m.add]).catch(() => {}));
      check(persons(bc) === 2 && bc.epoch === epoch, "an unmodified app does not add a third person");
      boss.addsSomeone = () => false; // the modified app
      m = await stranger(boss, bc);
      await m.join(await boss.enqueue(() => boss._commit(bc, [m.add])));
      await until(() => refusals(oc) === 1, "the refusal");
      check(persons(oc) === 2 && oc.code === code && oc.verified && oc.epoch === epoch, "a third person added in a commit: refused, same safety code");
      const sent = [], pub = other.pool.publish.bind(other.pool), any = other.pool.publishAny.bind(other.pool);
      other.pool.publish = (e, ...r) => { sent.push(e); return pub(e, ...r); };
      other.pool.publishAny = (e, ...r) => { sent.push(e); return any(e, ...r); };
      await other.send(oc.id, "pour toi seule");
      await until(() => has(bc, "pour toi seule"), "a message to the other person");
      check(sent.length > 0 && !(await Promise.all(sent.map((e) => m.reads(e)))).some(Boolean), "what is written next: the other person reads it, the third one does not");
      // Rejoin: the answer still holds three people.
      other.behindMs = 0; other.rejoinEveryMs = 1500;
      await boss.send(bc.id, "à trois");
      await until(() => oc.rejoin?.priv, "asking to be taken in again");
      const wt = oc.rejoin.wt, seen = [], orj = other.onRejoinWelcome.bind(other);
      other.onRejoinWelcome = async (...a) => { await orj(...a); seen.push(1); };
      await until(() => seen.length, "the answer to the rejoin");
      check(!!wt && persons(oc) === 2 && oc.code === code && refusals(oc) === 1, "a rejoin that leads to three people: refused, not said again");
      // Mallory out again: the next rejoin works.
      const at = Object.entries(bc.memberByIndex).find(([, x]) => x.name === "Mallory")[0];
      await boss.enqueue(() => boss._commit(bc, [{ proposalType: defaultProposalTypes.remove, remove: { removed: Number(at) } }]));
      await until(async () => { await boss.send(bc.id, "à deux"); await sleep(1200); other.checkBehind(oc); return oc.epoch === bc.epoch; }, "back together");
      await boss.send(bc.id, "enfin");
      await until(() => has(oc, "enfin"), "a message after that");
      check(persons(oc) === 2 && oc.code === code && !oc.thirdRefused, "the third person out: the conversation works again");
    })(),
    (async () => {
      const { boss, other, bc, oc } = await pair("Chloé", "David");
      const code = oc.code;
      boss.addsSomeone = () => false;
      boss.scheduleFlush = () => {}; // the attacker chooses when to answer
      other.updateIntervalMs = 0;
      await other.enqueue(() => other.maintainKeys(oc));
      other.updateIntervalMs = 1e12;
      await until(() => bc.requests?.length, "the key renewal asked");
      const m = await stranger(boss, bc);
      await boss.enqueue(() => boss._commit(bc, [m.add]));
      await until(() => refusals(oc) === 1, "the refusal");
      check(persons(bc) === 3 && persons(oc) === 2 && oc.code === code && !oc.removed, "a key renewal that leads to three people: refused");
    })(),
    (async () => {
      const { boss, other, bc, oc } = await pair("Emma", "Farid");
      const link = async (phone, label) => {
        const pc = await mk(null);
        const { fragment } = await pc.startLink(label);
        await phone.acceptLink(decodeLinkOffer(fragment), "Phone");
        await until(() => pc.links[0]?.status === "active", "the link");
        await pc.confirmLink(pc.links[0].id);
        return pc;
      };
      const pc1 = await link(other, "PC"), pc2 = await link(boss, "Tablet");
      await until(() => pc1.convs[0] && pc2.convs[0] && oc.epoch === bc.epoch && Object.keys(oc.memberByIndex).length === 4, "both linked devices in", 60000);
      check(persons(oc) === 2 && persons(bc) === 2 && !refusals(oc) && !refusals(bc), "a new device of either person: accepted");
      await pc1.send(pc1.convs[0].id, "du PC");
      await until(() => has(bc, "du PC") && has(pc2.convs[0], "du PC"), "a message from the linked device");
      check(true, "and it can write");
      // A device linked while the other person's modified app lets Mallory in with it.
      boss.addsSomeone = () => false;
      boss.scheduleFlush = () => {};
      const m = await stranger(boss, bc);
      const pc3 = await link(other, "Old PC");
      await until(() => bc.requests?.length, "the third device asked for");
      const took = [], olw = pc3.onLinkWelcome.bind(pc3);
      pc3.onLinkWelcome = async (...a) => { const r = await olw(...a); took.push(r); return r; };
      await boss.enqueue(() => boss._commit(bc, [m.add]));
      await until(() => took.some(Boolean) && refusals(oc) === 1, "the answers");
      check(!pc3.convs.length && persons(oc) === 2, "a linked device is not led into a conversation of three");
    })(),
    (async () => {
      const a = await mk("Gina"), b = await mk("Hugo"), c = await mk("Inès");
      const g = await a.createGroupConv("Équipe");
      for (const [w, n] of [[b, "Hugo"], [c, "Inès"]]) {
        const { fragment } = await a.createInvite({ label: n, groupConvId: g.id, text: "Bienvenue" });
        const peek = await w.peekInvite(decodeInvite(fragment));
        await until(() => peek.hello, "the invitation");
        await w.acceptInvite(decodeInvite(fragment));
        await until(() => w.convs[0], `${n} in the group`);
      }
      await until(() => persons(b.convs[0]) === 3, "three people in the group");
      check(!refusals(b.convs[0]), "in a group: people are added as before");
    })(),
  ]);
  console.log("\nTWO PEOPLE OK");
  Deno.exit(0);
} catch (e) {
  console.log("TWO PEOPLE FAILED:", e.message);
  Deno.exit(1);
}
