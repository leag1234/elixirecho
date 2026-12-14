// Zero wait (1:1 invitations), end to end over the public relays (Deno):
//   deno run --allow-net --config bots/deno.json web/app/dev/test-zero-wait.js
// 1. Alice invites Bob and goes offline. Bob replies: he is in the conversation at once (no waiting
//    for Alice) and writes a second message.
// 2. Alice comes back: she joins from Bob's Welcome, gets both messages, answers; Bob gets it.
// 3. Carol uses the same link afterwards: she gets a signed refusal ("link already used").
// 4. A client that does not read the hello first (older version) still joins the classic way.
// 5. The same with a classical (Ed25519) invitation.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); };
const notices = [];
async function client(name) {
  const c = new Client(mem(), { onNotice: (n) => notices.push(`${name}: ${n}`) });
  await c.init();
  await c.setName(name);
  c.batchMs = 1500;
  return c;
}
const has = (conv, text) => conv?.messages.some((m) => m.text === text);
// "Offline": events are held, then delivered in order when back.
function offline(c) {
  const held = [];
  const real = c.onEvent.bind(c);
  c.onEvent = async (e) => { held.push(e); };
  return async () => { c.onEvent = real; for (const e of held) c.enqueue(() => real(e)); await c.resubscribe(); };
}

async function zeroWait(pq) {
  const alice = await client("Alice"), bob = await client("Bob"), carol = await client("Carol");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob", pq });
  const back = offline(alice);
  const inv = decodeInvite(fragment);
  await bob.peekInvite(inv);
  await until(() => bob.peeks.values().next().value?.hello?.k, "Bob reads the hello with Alice's KeyPackage");
  const t0 = performance.now();
  const join = await bob.acceptInvite(inv, { reply: "Salut Alice" });
  const ms = Math.round(performance.now() - t0);
  check(join?.zw && join.status === "joined", "Bob is in the conversation at once");
  const bconv = bob.convs.find((c) => c.id === join.convId);
  check(bconv && has(bconv, "Coucou Bob") && has(bconv, "Salut Alice"), "Bob's conversation has Alice's message and his reply");
  log(`${pq === false ? "Ed25519" : "post-quantum"}: Bob in the conversation ${ms} ms after replying, Alice offline`);
  await bob.send(bconv.id, "Tu es là ?");

  await back();
  await until(() => alice.convs.some((c) => has(c, "Salut Alice") && has(c, "Tu es là ?")), "Alice joins and gets Bob's messages", 90000);
  const aconv = alice.convs[0];
  check(aconv.peerName === "Bob" && alice.invites[0].status === "used", "Alice's side: conversation with Bob, invitation used");
  log("Alice back: joined from Bob's Welcome, both messages there");
  await alice.send(aconv.id, "Oui, bien reçu");
  await until(() => has(bconv, "Oui, bien reçu"), "Bob gets Alice's answer", 60000);
  log("Alice's answer reached Bob");

  // Same link, second person.
  await carol.peekInvite(inv);
  await until(() => carol.peeks.values().next().value?.hello?.k, "Carol reads the hello");
  const cj = await carol.acceptInvite(inv, { reply: "C'est Carol" });
  check(cj?.zw, "Carol also starts at once (she cannot know yet)");
  await until(() => cj.status === "refused", "Carol gets the refusal", 60000);
  const cconv = carol.convs.find((c) => c.id === cj.convId);
  check(cconv.messages.some((m) => m.key === "notice.inviteUsedElsewhere"), "Carol's conversation says the link was already used");
  check(notices.some((n) => n.startsWith("Alice:")), "Alice is told the link was used again");
  check(!has(aconv, "C'est Carol") && alice.convs.length === 1, "Carol's message never reaches Alice");
  log("second use of the link refused, both sides told");
}

async function classic() {
  const alice = await client("Alice"), dave = await client("Dave");
  const { fragment } = await alice.createInvite({ label: "Dave", text: "Hello Dave" });
  const j = await dave.acceptInvite(decodeInvite(fragment), { reply: "Hi" }); // no peek: like an older client
  check(j && !j.zw && j.status === "waiting", "without the hello, the classic join");
  await until(() => j.status === "joined", "classic join completes", 90000);
  await until(() => alice.convs.some((c) => has(c, "Hi")), "Alice gets Dave's reply", 60000);
  log("classic join (older invitee) still works");
}

await zeroWait();
await zeroWait(false);
await classic();
console.log("ZERO WAIT OK");
Deno.exit(0);
