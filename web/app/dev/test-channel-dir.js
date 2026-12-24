// Public channel directory (Deno, local relay).
import { Client, PQ_CIPHERSUITE } from "../src/proto.js";
import { newNostrKey, signEvent } from "../src/nostr.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v), del: async (k) => m.delete(k), persist: async () => true, locked: false, mode: "memory", has: (k) => m.has(k) }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("CHANNEL DIR SKIPPED: needs OC_TEST_RELAY"); Deno.exit(0); }
globalThis.OC_TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
setTimeout(() => { console.log("CHANNEL DIR FAILED: still running after 5 minutes"); Deno.exit(1); }, 300000);

try {
  const client = async (name, store = mem()) => { const c = new Client(store); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 200; return c; };
  const alice = await client("Alice"), bob = await client("Bob"), carol = await client("Carol"), dave = await client("Dave"), erin = await client("Erin");
  const ch = (c) => c.convs.find((x) => x.kind === "channel");
  const result = (c, q = "") => c.channelDirectoryResults(q).find((x) => x.channelId === ch(alice)?.id);

  const channel = await alice.createChannel("Café notices");
  await alice.editChannel(channel.id, { about: "Résumé du quartier" });
  check(!channel.public, "a new channel is private by default");
  await alice.setChannelPublic(channel.id, true);
  carol.openChannelDirectory();
  bob.openChannelDirectory();
  await until(() => result(bob), "the listing reaches search");
  check(result(bob, "cafe")?.name === "Café notices", "search finds the name without its accent");
  check(result(bob, "resume")?.about === "Résumé du quartier", "search finds the description without its accent");
  await bob.joinChannel(result(bob).link);
  await until(() => ch(bob)?.name === "Café notices", "a stranger joins from the search result");

  await alice.editChannel(channel.id, { name: "Coffee alerts", about: "Neighborhood news" });
  await until(() => result(bob)?.name === "Coffee alerts", "renaming updates the listing");
  await alice.rotateChannel(channel.id);
  await until(() => result(bob)?.link === alice.channelLink(channel.id), "rotating updates the invite link");
  await carol.joinChannel(result(bob).link);
  await until(() => ch(carol)?.name === "Coffee alerts", "the rotated link joins the channel");

  await alice.setChannelPublic(channel.id, false);
  await until(() => !result(bob), "turning public off removes the listing");

  const badKey = newNostrKey(), raw = alice.channelLink(channel.id);
  const badBody = { v: 1, name: "Forged", about: "", pic: null, link: raw, ts: Date.now(), sig: "AAAA" };
  await alice.pool.publish(signEvent({ kind: 30445, sk: badKey.sk, tags: [["d", channel.id], ["t", "echo-channel"], ["expiration", String(Math.floor(Date.now() / 1000) + 3600)]], content: JSON.stringify(badBody) }));
  await until(() => result(bob)?.name === "Forged", "a forged listing reaches search");
  const peek = await bob.peekChannel(raw);
  check(!(await bob.verifyChannelListing(peek.info, result(bob), raw)), "a listing signed by the wrong owner is rejected");

  await alice.setChannelPublic(channel.id, true);
  await until(() => result(bob)?.name === "Coffee alerts", "the owner can list the channel again");
  dave.openChannelDirectory();
  await until(() => result(dave), "a fourth device sees the listing");
  const daveListing = result(dave);
  await dave.hideChannelFromDirectory(channel.id);
  check(!result(dave), "hiding removes the channel on that device");

  await bob.reportChannel(result(bob), "spam");
  await carol.reportChannel(result(carol), "spam");
  erin.openChannelDirectory();
  await until(() => result(erin), "a fresh device sees the listing");
  await until(() => result(erin)?.reports === 2, "two reports are counted");
  check(!result(erin)?.folded, "two reports do not fold the channel");
  await dave.reportChannel(daveListing, "spam");
  await until(() => result(erin)?.folded, "three reports fold the channel for another device");

  await alice.pool.publish(signEvent({ kind: 30445, sk: badKey.sk, tags: [["d", channel.id], ["t", "echo-channel"], ["expiration", String(Math.floor(Date.now() / 1000) + 3600)]], content: "x".repeat(7000) }));
  await new Promise((r) => setTimeout(r, 1200));
  check(result(erin)?.name === "Coffee alerts", "an oversized listing is ignored");
  console.log("CHANNEL DIR OK");
  Deno.exit(0);
} catch (e) { console.log("CHANNEL DIR FAILED:", e.stack?.split("\n").slice(0, 4).join(" | ")); Deno.exit(1); }
