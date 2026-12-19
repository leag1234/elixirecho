// A reusable group invitation link (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-group-link.js
// Alice makes one link for "Club". Bob and Carol both use it, then Carol's message reaches Bob. With
// approval on, Dave waits until Alice accepts him and Erin is told she was declined. Resetting the link
// stops the old one, and a relay replay of Bob's join adds nobody twice.
import { Client, decodeInvite } from "../src/proto.js";

const mem = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => {
      m.set(k, v);
    },
    del: async (k) => {
      m.delete(k);
    },
    persist: async () => true,
    locked: false,
    mode: "memory",
  };
};
const until = async (p, what, ms = 60000) => {
  const t = Date.now();
  while (!(await p())) {
    if (Date.now() - t > ms) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) throw new Error(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!Deno.env.get("OC_TEST_RELAY")) {
  console.log("GROUP LINK SKIPPED: needs the local test relay (OC_TEST_RELAY)");
  Deno.exit(0);
}
setTimeout(() => {
  console.log("GROUP LINK FAILED: still running after 5 minutes");
  Deno.exit(1);
}, 300000);

try {
  const client = async (name) => {
    const c = new Client(mem());
    await c.init();
    await c.setName(name);
    c.blobsOff = true;
    c.batchMs = 300;
    return c;
  };
  const alice = await client("Alice"),
    bob = await client("Bob"),
    carol = await client("Carol"),
    dave = await client("Dave"),
    erin = await client("Erin"),
    frank = await client("Frank");
  const g = await alice.createGroupConv("Club");
  const gOf = (c) => c.convs.find((x) => x.tag === g.tag);
  const link = await alice.groupLink(g.id);
  const inv = decodeInvite(link);
  check(inv.gl === 1, "the link is marked as shared");

  const real = bob.pool.publish.bind(bob.pool);
  let joinEvent = null;
  bob.pool.publish = async (evt, ...rest) => {
    if (!joinEvent) joinEvent = evt;
    return real(evt, ...rest);
  };
  await bob.peekInvite(inv);
  await bob.acceptInvite(inv);
  bob.pool.publish = real;
  await carol.peekInvite(inv);
  await carol.acceptInvite(inv);
  await until(
    () =>
      gOf(alice)?.people?.length === 3 && gOf(bob)?.people?.length === 3 &&
      gOf(carol)?.people?.length === 3,
    "Bob and Carol join with the same link",
  );
  check(true, "Bob and Carol joined with the same link");

  await carol.send(gOf(carol).id, "hello from Carol");
  await until(
    () => gOf(bob).messages.some((m) => m.text === "hello from Carol"),
    "Carol's message reaches Bob",
  );
  check(true, "Carol's message reached Bob");

  await alice.setGroupLinkApproval(g.id, true);
  await dave.peekInvite(inv);
  await until(() => [...dave.peeks.values()][0]?.hello?.g?.ap === 1, "Dave reads that the admin approves each newcomer");
  await dave.acceptInvite(inv);
  check(dave.joins[0]?.hello?.g?.ap === 1, "Dave's waiting join knows it waits for approval");
  await until(
    () =>
      alice.invites.find((i) => i.groupConvId === g.id && i.shared)?.requests
        ?.some((r) => r.n === "Dave"),
    "Dave's request arrives",
  );
  check(gOf(alice).people.length === 3, "Dave is not a member while he waits");
  const daveReq = alice.invites.find((i) => i.groupConvId === g.id && i.shared)
    .requests.find((r) => r.n === "Dave");
  await alice.approveGroupRequest(g.id, daveReq.kpHash);
  await until(
    () => gOf(alice)?.people?.length === 4 && gOf(dave)?.people?.length === 4,
    "Dave joins after approval",
  );
  check(true, "Dave was approved");

  await erin.peekInvite(inv);
  await erin.acceptInvite(inv);
  await until(
    () =>
      alice.invites.find((i) => i.groupConvId === g.id && i.shared)?.requests
        ?.some((r) => r.n === "Erin"),
    "Erin's request arrives",
  );
  const erinReq = alice.invites.find((i) => i.groupConvId === g.id && i.shared)
    .requests.find((r) => r.n === "Erin");
  await alice.declineGroupRequest(g.id, erinReq.kpHash);
  await until(
    () => erin.joins[0]?.status === "declined",
    "Erin is told she was declined",
  );
  check(gOf(alice).people.length === 4, "Erin did not become a member");
  await erin.forgetJoin(erin.joins[0].id);
  check(erin.joins.length === 0, "Erin can remove the declined request from her list");

  const oldInv = inv;
  const newLink = await alice.groupLink(g.id, { reset: true });
  const newInv = decodeInvite(newLink);
  check(newLink !== link, "the link was reset");
  await frank.peekInvite(oldInv);
  await frank.acceptInvite(oldInv);
  await sleep(8000);
  check(
    gOf(alice).people.length === 4 &&
      !alice.invites.some((i) => i.secret === oldInv.secret),
    "the old link no longer works",
  );
  await frank.peekInvite(newInv);
  await frank.acceptInvite(newInv);
  await until(
    () =>
      alice.invites.find((i) => i.groupConvId === g.id && i.shared)?.requests
        ?.some((r) => r.n === "Frank"),
    "Frank's request arrives",
  );
  const frankReq = alice.invites.find((i) => i.groupConvId === g.id && i.shared)
    .requests.find((r) => r.n === "Frank");
  await alice.approveGroupRequest(g.id, frankReq.kpHash);
  await until(
    () => gOf(alice)?.people?.length === 5 && gOf(frank)?.people?.length === 5,
    "Frank joins with the new link",
  );
  check(true, "Frank was approved with the new link");

  const shared = alice.invites.find((i) => i.groupConvId === g.id && i.shared);
  check(!!joinEvent, "Bob's join event was captured");
  await alice.onJoin(shared, joinEvent);
  check(gOf(alice).people.length === 5, "a relay replay adds nobody twice");

  console.log("GROUP LINK OK");
  Deno.exit(0);
} catch (e) {
  console.error(e);
  Deno.exit(1);
}
