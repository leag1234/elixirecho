// Information channels (Deno, local relay).
import { Client, PQ_CIPHERSUITE, decodeInvite } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v), del: async (k) => m.delete(k), persist: async () => true, locked: false, mode: "memory", has: (k) => m.has(k) }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("CHANNELS SKIPPED: needs OC_TEST_RELAY"); Deno.exit(0); }
globalThis.OC_TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
setTimeout(() => { console.log("CHANNELS FAILED: still running after 5 minutes"); Deno.exit(1); }, 300000);

try {
  const client = async (name, store = mem()) => { const c = new Client(store); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 200; return c; };
  const aliceStore = mem(), bobStore = mem();
  let alice = await client("Alice", aliceStore), bob = await client("Bob", bobStore), carol = await client("Carol"), dave = await client("Dave"), erin = await client("Erin");
  const ch = (c) => c.convs.find((x) => x.kind === "channel");
  const offerIn = (c, from) => direct(c, from)?.messages.find((m) => m.kind === "channel-offer" && m.from === "peer" && !m.done);
  const accept = async (c, from) => { const d = direct(c, from); await c.acceptChannelOffer(d.id, offerIn(c, from).id); };
  const direct = (c, name) => c.convs.find((x) => x.kind === "direct" && x.people?.some((p) => p.name === name));
  const makeDirect = async (a, b) => {
    const { fragment } = await a.createInvite({ label: a.me.name, text: "Channel role setup" });
    await b.acceptInvite(decodeInvite(fragment));
    await until(() => direct(a, b.me.name) && direct(b, a.me.name), `direct ${a.me.name}-${b.me.name}`);
  };

  // What reaches Carol, in order: given again below in another one.
  const wire = [], take = carol.onChannelEvent.bind(carol);
  for (const k of ["_onChannelInfo", "_onChannelRoster", "_onChannelPost", "_onChannelDelete"]) {
    const real = carol[k].bind(carol);
    carol[k] = (c, m) => { const w = wire.at(-1); if (w && !w.t) Object.assign(w, { t: m.t, text: m.text, to: m.to, key: m.key }); return real(c, m); };
  }
  carol.onChannelEvent = (c, evt, o) => { if (c.kind === "channel" && !c.replay) wire.push({ evt }); return take(c, evt, o); };

  const channel = await alice.createChannel("Storm notices");
  const oldLink = alice.channelLink(channel.id);
  check(oldLink.length >= 53 && oldLink.length <= 120, `a short invite link (${oldLink.length} chars)`);
  await alice.pool.close();
  await bob.joinChannel(oldLink); await carol.joinChannel(oldLink);
  await until(() => ch(bob)?.name === "Storm notices" && ch(carol)?.name === "Storm notices", "two subscribers join while the owner is offline");
  alice = await client(null, aliceStore);
  const cAlice = ch(alice);
  await alice.publishChannelPost(cAlice.id, { text: "Take shelter at six" });
  await until(() => ch(bob).posts.some((p) => p.text === "Take shelter at six") && ch(carol).posts.some((p) => p.text === "Take shelter at six"), "both subscribers read the owner's post");

  // The owner renames the channel, describes it and gives it a picture: readers get all three.
  check(await alice.editChannel(cAlice.id, { name: "Storm alerts", about: "Weather warnings for the valley", pic: { avatar: "⛈️" } }), "the owner edits the channel");
  await until(() => ch(bob).name === "Storm alerts" && ch(bob).about === "Weather warnings for the valley" && ch(bob).pic?.a === "⛈️", "readers see the new name, description and picture");
  check(!(await bob.editChannel(ch(bob).id, { name: "Hijacked" })), "a reader cannot edit the channel");
  const fakeInfo = { ...ch(carol), signKey: await carol.cs(PQ_CIPHERSUITE).impl.signature.keygen() };
  await carol._publishChannel(fakeInfo, "info", await carol._channelSign("info", fakeInfo, { name: "Hijacked", ownerName: "", owner: ch(carol).owner, anchor: ch(carol).anchor, mods: [], chain: [] }));
  await sleep(1500);
  check(ch(bob).name === "Storm alerts", "a forged channel info is dropped");

  // Subscribers: each reader's app says it is here (anonymously); the owner counts them, readers do not.
  await until(() => alice.channelSubscribers(ch(alice)) === 2, "the owner counts two subscribers");
  check(!JSON.stringify(ch(alice).audience).includes("Bob") && bob.channelSubscribers(ch(bob)) === 0, "the count names nobody, and readers do not keep it");
  const extra = await client("Extra");
  await extra.joinChannel(alice.channelLink(cAlice.id));
  await until(() => alice.channelSubscribers(ch(alice)) === 3, "a new subscriber is counted");
  await extra.leaveChannel(ch(extra).id);
  await until(() => alice.channelSubscribers(ch(alice)) === 2, "a subscriber who leaves is no longer counted");

  // Someone opens the link, does not join, restarts the app and opens the link again: the channel is found.
  const lookerStore = mem();
  let looker = await client("Looker", lookerStore);
  const lookLink = alice.channelLink(cAlice.id);
  const firstLook = await looker.peekChannel(lookLink);
  await until(() => firstLook.info?.name === "Storm alerts", "the link shows the channel");
  check(![...firstLook.seen].some((id) => looker.seen.has(id)), "a channel only looked at is not remembered as seen");
  // A profile from before 0.1.1798277893 did remember them: its link must still find the channel.
  for (const id of firstLook.seen) looker.seen.add(id);
  await looker.save(); await looker.pool.close();
  looker = await client(null, lookerStore);
  const secondLook = await looker.peekChannel(lookLink);
  await until(() => secondLook.info?.name === "Storm alerts", "after a restart without joining, the link shows the channel again", 15000);
  await looker.joinChannel(lookLink);
  await until(() => ch(looker)?.posts.some((p) => p.text === "Take shelter at six"), "and joining it then brings its posts");
  await looker.leaveChannel(ch(looker).id); await looker.pool.close();
  await until(() => alice.channelSubscribers(ch(alice)) === 2, "the looker who left is no longer counted");

  // The owner's app sends the channel's info again once a week, so that a link opened a month later still works.
  const infoBefore = ch(alice).infoAt;
  await alice.renewChannelInfo();
  check(ch(alice).infoAt === infoBefore, "info just sent is not sent again");
  ch(alice).infoAt = Date.now() - 8 * 86400000;
  await alice.renewChannelInfo();
  await until(() => ch(alice).infoAt > Date.now() - 60000, "info a week old is sent again");

  // A photo post shows at once while its photo uploads (slow file server), then goes out; a failed upload says so.
  const meta = { x: "ab".repeat(32), k: "k".repeat(44), iv: "i".repeat(16), urls: [], size: 1234, name: "storm.jpg", mime: "image/jpeg", w: 10, h: 10 }; // as in test-posts.js
  alice.uploadFile = async () => { await sleep(1500); return { ...meta }; };
  const photo = { bytes: new Uint8Array(1234), mime: "image/jpeg", name: "storm.jpg", w: 10, h: 10 };
  const t0 = Date.now();
  const shown = await alice.publishChannelPost(cAlice.id, { text: "Radar", prepared: photo });
  check(Date.now() - t0 < 300 && shown?.status === "uploading" && ch(alice).posts.includes(shown), "a photo post shows at once, marked as uploading");
  await until(() => ch(bob).posts.some((p) => p.text === "Radar" && p.file?.name === "storm.jpg"), "the photo post reaches readers once uploaded");
  check(!shown.status && !shown.id.startsWith("tmp"), "the post is marked sent once it went out");
  alice.uploadFile = async () => { throw new Error("no server"); };
  const lost = await alice.publishChannelPost(cAlice.id, { text: "Lost", prepared: photo });
  await until(() => lost.status === "failed", "a failed upload is marked not sent");
  check(await alice.dropUnsentChannelPost(cAlice.id, lost.id) && !ch(alice).posts.includes(lost), "a post not sent can be removed");

  // Views: each reader's app counts once per post, under a random key; only the owner's app keeps the count.
  await bob.channelViewed(ch(bob).id); await carol.channelViewed(ch(carol).id);
  const viewed = () => alice.channelViews(ch(alice).posts.find((p) => p.text === "Take shelter at six"));
  await until(() => viewed() === 2, "two readers counted as two views");
  ch(bob).seenAt = 0; await bob.channelViewed(ch(bob).id); await sleep(1200);
  check(viewed() === 2 && !JSON.stringify(ch(alice).posts).includes("Bob"), "a reader is counted once, without a name");
  check(!ch(bob).posts.find((p) => p.text === "Take shelter at six").viewers, "subscribers do not keep view counts");

  const forged = { ...ch(carol), signKey: await carol.cs(PQ_CIPHERSUITE).impl.signature.keygen() };
  const badPost = await carol._channelSign("post", forged, { text: "I should not post", author: forged.signKey.publicKey, key: forged.signKey.publicKey });
  await carol._publishChannel(forged, "post", badPost);
  await sleep(1200);
  check(!ch(bob).posts.some((p) => p.text === "I should not post"), "a forged subscriber post is dropped");

  // A subscriber who was not asked answers anyway, in his own 1:1 conversation with the owner: ignored.
  await makeDirect(alice, carol);
  await carol._sendPayload(direct(carol, "Alice"), { t: "channel-answer", ch: cAlice.id, key: "AAAA" + "B".repeat(40) }, { kind: "channel-answer", channel: "x" });
  await sleep(1500);
  check(cAlice.mods.length === 0, "an answer nobody asked for names nobody");

  await makeDirect(alice, dave);
  await alice.offerChannelRole(direct(alice, "Dave").id, cAlice.id, "moderator");
  await until(() => offerIn(dave, "Alice"), "the moderator offer arrives in the 1:1 conversation");
  await accept(dave, "Alice");
  await until(() => cAlice.mods.length === 1 && ch(dave).role === "moderator", "the moderator is named and can read");
  await dave.publishChannelPost(ch(dave).id, { text: "Road closed" });
  await until(() => ch(bob).posts.some((p) => p.text === "Road closed" && p.author === "Dave"), "the moderator posts");

  // The same events with the moderator's post before the one that names them (relays keep no order within a
  // second): the post waits, across a restart too, then shows. A post from someone never named does not.
  {
    await until(() => wire.some((w) => w.text === "Road closed") && wire.some((w) => w.t === "roster"), "the events are recorded");
    const road = wire.find((w) => w.text === "Road closed"), roster = wire.find((w) => w.t === "roster"), info = wire.findLast((w) => w.t === "info");
    const before = () => ({ ...ch(carol), replay: true, mods: [], rosters: { 0: { owner: ch(carol).owner, mods: [] } }, posts: [], infoAt: 0, held: undefined, early: undefined, unread: 0 });
    for (const [what, named] of [["roster", roster], ["info", info]]) {
      let late = before();
      await carol.onChannelEvent(late, road.evt); await carol.onChannelEvent(late, road.evt);
      check(!late.posts.length && late.held?.length === 1, `a post from someone not named yet waits, unseen (then ${what})`);
      late = carol.loadStoredChannel(JSON.parse(JSON.stringify(carol.serializeChannel(late)))); late.replay = true;
      await carol.onChannelEvent(late, named.evt);
      check(late.posts.length === 1 && late.posts[0].text === "Road closed" && late.posts[0].author === "Dave" && late.unread === 1 && !late.held.length, `it shows once they are named (${what})`);
      await carol.onChannelEvent(late, road.evt);
      check(late.posts.length === 1, "and only once");
    }
    // A delete by the same moderator, received before the naming too: the post does not come back.
    const seal = async (type, key, data) => { let evt; const c = { ...ch(carol), signKey: key }, real = carol.pool.publishAny; carol.pool.publishAny = async (e) => { evt = e; }; try { await carol._publishChannel(c, type, await carol._channelSign(type, c, data)); } finally { carol.pool.publishAny = real; } return evt; };
    const b64 = (x) => btoa(String.fromCharCode(...x)), dk = ch(dave).signKey, dpk = b64(dk.publicKey);
    const gone = await seal("delete", dk, { to: ch(carol).posts.find((p) => p.text === "Road closed").id, author: dpk, key: dpk });
    let late = before();
    for (const e of [gone, road.evt, roster.evt]) await carol.onChannelEvent(late, e);
    check(late.posts.length === 1 && late.posts[0].deleted && !late.held.length, "a delete that waited too is applied");
    // Strangers: never shown, and they cannot fill the device. A wrong signature is not even kept.
    late = before();
    const sk = await carol.cs(PQ_CIPHERSUITE).impl.signature.keygen(), spk = b64(sk.publicKey);
    for (let i = 0; i < 12; i++) await carol.onChannelEvent(late, await seal("post", sk, { text: `spam ${i}`, author: spk, key: spk }));
    check(late.held.length === 10, "ten at most wait for one person");
    await carol.onChannelEvent(late, await seal("post", sk, { text: "I am Dave", author: dpk, key: dpk }));
    check(late.held.length === 10, "a post that borrows the moderator's key is dropped");
    await carol.onChannelEvent(late, roster.evt); await carol.onChannelEvent(late, info.evt);
    check(!late.posts.length, "someone never named is never shown");
    late.held.forEach((x) => { x.at -= 2 * 86400000; });
    await carol.onChannelEvent(late, roster.evt);
    check(!late.held.length, "after a day, what waited is forgotten");
  }

  const news = await dave.createGroupConv("News", { pq: false });
  const no = await dave.publishPost(news.id, { type: "news", text: "Private note" });
  check((await dave.relayPostToChannel(news.id, no.id, ch(dave).id)) === null, "a non-shareable group post is refused");
  const yes = await dave.publishPost(news.id, { type: "news", text: "Shareable note", shareable: true });
  await dave.relayPostToChannel(news.id, yes.id, ch(dave).id);
  await until(() => ch(bob).posts.some((p) => p.text === "Shareable note" && p.share?.n === "Dave"), "a shareable group post is relayed with the marker");

  const ownerPost = ch(bob).posts.find((p) => p.text === "Take shelter at six");
  // A subscriber signs a delete of the moderator's post with his own key: dropped, also on the moderator's phone.
  const roadClosed = ch(dave).posts.find((p) => p.text === "Road closed");
  const fake = { ...ch(carol), signKey: await carol.cs(PQ_CIPHERSUITE).impl.signature.keygen() };
  const pk = btoa(String.fromCharCode(...fake.signKey.publicKey));
  await carol._publishChannel(fake, "delete", await carol._channelSign("delete", fake, { to: roadClosed.id, author: pk, key: pk }));
  await sleep(1500);
  check(!ch(dave).posts.find((p) => p.id === roadClosed.id).deleted && !ch(bob).posts.find((p) => p.id === roadClosed.id).deleted, "a subscriber cannot delete a moderator's post");
  check((await dave.deleteChannelPost(ch(dave).id, ownerPost.id)) === false && (await dave.rotateChannel(ch(dave).id)) === null, "a moderator cannot delete the owner's post or rotate");
  await bob.reactChannelPost(ch(bob).id, ownerPost.id, "useful"); await carol.reactChannelPost(ch(carol).id, ownerPost.id, "useful");
  await until(() => (ch(alice).posts.find((p) => p.id === ownerPost.id).reactions.useful || []).length >= 2, "two reactions are counted");
  await carol.reactChannelPost(ch(carol).id, ownerPost.id, "useful");
  await until(() => (ch(alice).posts.find((p) => p.id === ownerPost.id).reactions.useful || []).length === 1, "a reaction is replaced");
  await bob.reactChannelPost(ch(bob).id, ownerPost.id, "funny");
  await until(() => !(ch(alice).posts.find((p) => p.id === ownerPost.id).reactions.useful || []).length, "a reaction is withdrawn");
  check(!JSON.stringify(ch(alice).posts.find((p) => p.id === ownerPost.id)).includes("Bob"), "reactions carry no identity");

  await bob.pool.close();
  const r1 = await alice.rotateChannel(cAlice.id), r2 = await alice.rotateChannel(ch(alice).id);
  check(!!r1 && !!r2, "the owner can rotate twice");
  await until(() => ch(carol).epoch === 2, "an online subscriber follows two rotations");
  bob = await client(null, bobStore);
  await until(() => ch(bob).epoch === 2, "an offline subscriber catches up through the rotation chain");
  await alice.publishChannelPost(ch(alice).id, { text: "New route" });
  await until(() => ch(carol).posts.some((p) => p.text === "New route"), "a post after rotation is published");
  await erin.joinChannel(oldLink);
  await until(() => ch(erin).posts.some((p) => p.text === "Take shelter at six"), "the old link opens the old posts");
  await sleep(1200);
  check(ch(erin).posts.some((p) => p.text === "Road closed") && !ch(erin).posts.some((p) => p.text === "New route"), "the old link does not read posts after rotation");

  const modKey = ch(alice).mods[0].k;
  await alice.removeChannelModerator(ch(alice).id, modKey);
  await until(() => ch(dave).role === "subscriber", "a removed moderator loses his local role");
  await dave.publishChannelPost(ch(dave).id, { text: "After removal" });
  await sleep(1200);
  check(!ch(bob).posts.some((p) => p.text === "After removal"), "a removed moderator's new post is dropped");

  await makeDirect(alice, erin);
  await alice.offerChannelRole(direct(alice, "Erin").id, ch(alice).id, "owner");
  await until(() => offerIn(erin, "Alice"), "the ownership offer arrives");
  await accept(erin, "Alice");
  await until(() => ch(alice).role === "subscriber" && ch(erin).role === "owner", "ownership is transferred");
  await erin.rotateChannel(ch(erin).id);
  await until(() => ch(carol).epoch === 4, "the new owner can rotate");
  check((await alice.rotateChannel(ch(alice).id)) === null, "the old owner cannot rotate");
  // After the hand-over and a new link, someone joining with the new owner's link reads the channel and its posts.
  const frank = await client("Frank");
  await frank.joinChannel(erin.channelLink(ch(erin).id));
  await erin.publishChannelPost(ch(erin).id, { text: "Under new owner" });
  await until(() => ch(frank)?.posts.some((p) => p.text === "Under new owner" && p.owner) && ch(carol).posts.some((p) => p.text === "Under new owner"), "a channel handed over and moved keeps working for old and new subscribers");
  await erin.closeChannel(ch(erin).id);
  await until(() => ch(carol).closed && ch(bob).closed, "subscribers see the channel closed");
  console.log("CHANNELS OK");
  Deno.exit(0);
} catch (e) { console.log("CHANNELS FAILED:", e.stack?.split("\n").slice(0, 4).join(" | ")); Deno.exit(1); }
