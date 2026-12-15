// Posts in groups (Deno, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run --allow-net --allow-env --allow-read --config bots/deno.json web/app/dev/test-posts.js
// Alice runs the group "Garden" (Bob, Carol, Dave, Erin); Bob runs "Bikes" (Dave). Posts, replies, opinions and
// folding, sharing (only when the author allows it, slower at each step), deletions that follow the shares,
// reports only the admin reads, forged messages, and a device that was closed.
import { Client, decodeInvite } from "../src/proto.js";
import { cleanArchivedPosts, shareDelay } from "../src/posts.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory", has: (k) => m.has(k) }; };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
if (!Deno.env.get("OC_TEST_RELAY")) { console.log("POSTS SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
setTimeout(() => { console.log("POSTS FAILED: still running after 5 minutes"); Deno.exit(1); }, 300000);

try {
  const alerts = [];
  const client = async (name, store = mem()) => { const c = new Client(store, { onAlert: (conv, key, p) => alerts.push({ to: name, key, ...p }) }); await c.init(); if (name) await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const stores = { bob: mem(), erin: mem() };
  const alice = await client("Alice"), bob = await client("Bob", stores.bob), carol = await client("Carol"), dave = await client("Dave");
  let erin = await client("Erin", stores.erin);
  const of = (c, name) => c.convs.find((x) => x.kind === "group" && x.name === name);
  const join = async (host, g, who, n) => {
    const { fragment } = await host.createInvite({ label: who.me.name, groupConvId: g.id });
    await who.acceptInvite(decodeInvite(fragment));
    await until(() => of(who, g.name)?.people?.length === n && g.people?.length === n, `${who.me.name} joins ${g.name}`);
  };
  const garden = await alice.createGroupConv("Garden", { pq: false });
  let n = 2; for (const c of [bob, carol, dave, erin]) await join(alice, garden, c, n++);
  const bikes = await bob.createGroupConv("Bikes", { pq: false });
  await join(bob, bikes, dave, 2);
  for (const c of [alice, bob, carol, dave, erin]) await until(() => of(c, "Garden").people.length === 5, "everyone is here");
  const G = (c) => of(c, "Garden"), post = (c, text, g = "Garden") => of(c, g)?.posts?.find((p) => p.text === text);
  const feed = (c) => c.postFeed().map((x) => x.post.text);

  // 1. A post reaches the group's members, in the feed, not in the conversation.
  const before = G(carol).messages.length;
  const p1 = await bob.publishPost(G(bob).id, { type: "good", text: "  Green light for the garden!  " });
  for (const c of [alice, carol, dave, erin]) await until(() => post(c, "Green light for the garden!"), "the post arrives");
  const c1 = post(carol, "Green light for the garden!");
  check(c1.name === "Bob" && c1.type === "good" && !c1.mine && c1.id === p1.id, "everyone gets Bob's post, with its author and kind");
  check(G(carol).messages.length === before && !G(carol).unread, "nothing in the conversation, nothing unread");
  check(carol.hasNewPosts() && !bob.hasNewPosts(), "a dot for the others, not for the author");
  await carol.setPrefs({ postsSeen: Date.now() });
  check(!carol.hasNewPosts(), "no dot once seen");
  await until(() => post(bob, p1.text).status === "sent", "sent");
  check(!bob.convs.filter((c) => c.name === "Bikes")[0].posts?.length, "the other group has nothing");

  // 1b. A relay that is down does not hold "Sending…"; with all of them down the post fails, then goes out again.
  const mute = (r) => { const send = r.send; r.send = (m) => { if (m[0] !== "EVENT") send.call(r, m); }; return () => { r.send = send; }; };
  let unmute = [mute(bob.pool.relays[0])];
  let t0 = Date.now();
  const p1b = await bob.publishPost(G(bob).id, { type: "news", text: "One relay is down" });
  await until(() => post(bob, p1b.text).status !== "sending", "settled");
  check(post(bob, p1b.text).status === "sent" && Date.now() - t0 < 4000, `sent without waiting for the silent relay (${Date.now() - t0} ms)`);
  unmute = [...unmute, ...bob.pool.relays.slice(1).map(mute)];
  const okTimeout = bob.pool.okTimeoutMs; bob.pool.okTimeoutMs = 1500;
  const p1c = await bob.publishPost(G(bob).id, { type: "news", text: "Every relay is down" });
  check(post(bob, p1c.text).status === "sending", "still sending while no relay has answered");
  await until(() => post(bob, p1c.text).status === "failed", "failed");
  bob.pool.okTimeoutMs = okTimeout; unmute.reverse().forEach((f) => f());
  await bob.retryPost(G(bob).id, p1c.id);
  await until(() => post(bob, p1c.text).status === "sent", "sent again");
  for (const c of [alice, carol, dave, erin]) await until(() => post(c, p1b.text) && post(c, p1c.text), "both posts arrive");
  check(G(alice).posts.filter((p) => p.text === p1c.text).length === 1, "a post that failed goes out again, once");

  // 2. Replies under the post; the author is told, nobody else.
  await carol.replyPost(G(carol).id, c1.id, "I bring gloves");
  for (const c of [alice, bob, erin]) await until(() => post(c, p1.text).replies.length === 1, "the reply arrives");
  check(post(alice, p1.text).replies[0].name === "Carol" && post(alice, p1.text).replies[0].text === "I bring gloves", "Carol's reply is under the post");
  check(alerts.filter((a) => a.key === "notify.postReply").map((a) => `${a.to}<${a.name}`).join() === "Bob<Carol", "only Bob is told of the reply");

  // 3. Opinions: one word each, changed or taken back; folded by three members or by the admin.
  const p2 = await dave.publishPost(G(dave).id, { type: "opinion", text: "Only idiots disagree" }), T2 = p2.text;
  for (const c of [alice, bob, carol, erin]) await until(() => post(c, p2.text), "Dave's post");
  const take = async (c, e) => c.takePost(G(c).id, p2.id, e);
  await take(bob, "funny"); await take(bob, "aggressive"); await take(carol, "aggressive");
  await until(() => Object.values(post(erin, p2.text).takes).filter((x) => x.e === "aggressive").length === 2, "two opinions");
  check(erin.foldedBy(G(erin), post(erin, p2.text)) === null, "two members: not folded");
  await take(erin, "aggressive");
  await until(() => Object.values(post(alice, p2.text).takes).length === 3, "three opinions");
  const f = alice.foldedBy(garden, post(alice, p2.text));
  check(f?.take === "aggressive" && f.who.sort().join() === "Bob,Carol,Erin", "three members: folded, with their names");
  check(dave.foldedBy(G(dave), post(dave, p2.text)) === null, "never folded for its author");
  await take(erin, "aggressive");
  await until(() => post(alice, p2.text).takes[G(erin).myPerson].e === null, "taken back");
  check(alice.foldedBy(garden, post(alice, p2.text)) === null, "an opinion taken back unfolds it");
  await take(alice, "dubious");
  await until(() => bob.foldedBy(G(bob), post(bob, p2.text)), "the admin's word");
  check(bob.foldedBy(G(bob), post(bob, p2.text)).who.join() === "Alice", "the admin's word alone folds it");
  await dave.takePost(G(dave).id, p2.id, "insightful");
  check(!post(dave, p2.text).takes[G(dave).myPerson], "no opinion on one's own post");

  // 4. Sharing: only when the author allows it. The shared one says whose it is, and follows the deletion.
  check(!dave.canShare(post(dave, p1.text)) && (await dave.sharePost(G(dave).id, p1.id, of(dave, "Bikes").id)) === null, "not shareable unless its author said so");
  const p3 = await carol.publishPost(G(carol).id, { type: "news", text: "Ride on Sunday", shareable: true }), T3 = p3.text;
  await until(() => post(dave, p3.text) && post(bob, p3.text), "Carol's post");
  const s1 = await dave.sharePost(G(dave).id, p3.id, of(dave, "Bikes").id);
  await until(() => post(bob, p3.text, "Bikes"), "the share arrives");
  const b3 = post(bob, p3.text, "Bikes");
  check(b3.name === "Dave" && b3.share.n === "Carol" && b3.share.h === 1 && !("src" in b3), "shared by Dave, written by Carol; which group it came from is not told");
  check((await dave.sharePost(G(dave).id, p3.id, of(dave, "Bikes").id)) === null, "not shared twice in the same group");
  check(bob.visibleAt(b3) === b3.ts, "a first share shows at once");
  check(shareDelay(2) === 3600000 && shareDelay(3) === 3 * 3600000 && !bob.canShare({ shareable: true, share: { n: "x", h: 3 } }), "then 1 h, 3 h, and no further");
  const late = { ...b3, id: "x", share: { n: "Carol", h: 2 } };
  of(bob, "Bikes").posts.push(late);
  check(!bob.postFeed().some((x) => x.post === late) && bob.nextPostAt() === late.ts + 3600000 && bob.postFeed(late.ts + 3600001).some((x) => x.post === late), "a share of a share waits an hour");
  of(bob, "Bikes").posts.pop();
  await carol.deletePost(G(carol).id, p3.id);
  await until(() => of(bob, "Bikes").posts.find((p) => p.id === s1.id).deleted, "the deletion follows the share");
  check(!post(bob, T3) && !post(bob, T3, "Bikes") && !feed(bob).includes(T3), "deleted by its author: gone from the group and from where it was shared");

  // 5. The admin deletes someone's post for the whole group; a member cannot.
  check((await carol.deletePost(G(carol).id, p2.id)) === false, "a member cannot delete someone else's post");
  await carol._sendControl(G(carol), { t: "post-del", to: p2.ref });
  await sleep(1500);
  check(post(bob, p2.text) && post(dave, p2.text), "and a forged deletion is ignored");
  // 6. Reports: only the admin reads them.
  const sent = []; const pub = erin.pool.publish.bind(erin.pool);
  const ctl = erin._sendControl.bind(erin); erin._sendControl = (c, m, o) => { sent.push(m); return ctl(c, m, o); };
  const open = alice.openSealed.bind(alice); let stale = 0; // the first box cannot be opened (the admin's key had just changed)
  alice.openSealed = (...x) => (stale++ ? open(...x) : null);
  check(await erin.reportPost(G(erin).id, p2.id, "harassment"), "Erin reports the post");
  await until(() => post(alice, p2.text).reports?.length === 1, "the admin gets the report");
  check(post(alice, p2.text).reports[0].name === "Erin" && post(alice, p2.text).reports[0].r === "harassment", "with who and why");
  check(stale === 2, "sealed again after the admin's key changed");
  check(!JSON.stringify(sent).includes("harassment") && !post(bob, p2.text).reports, "the others cannot read it");
  check(!feed(erin).includes(p2.text), "hidden for Erin");
  check(!(await alice.reportPost(garden.id, p1.id, "spam")), "the admin has nobody to report to");
  await alice.deletePost(garden.id, p2.id);
  await until(() => !post(dave, T2) && !post(bob, T2), "the admin deletes it");
  const gone = G(bob).posts.find((p) => p.id === p2.id);
  check(gone.deleted === "admin" && !gone.text && !Object.keys(gone.takes).length, "deleted by the admin: nothing of it is left");
  const r1 = await bob.replyPost(G(bob).id, p1.id, "oops");
  await until(() => post(alice, p1.text).replies.some((r) => r.text === "oops"), "a reply");
  await alice.deletePost(garden.id, p1.id, r1.id);
  await until(() => !post(carol, p1.text).replies.some((r) => r.text === "oops") && !post(bob, p1.text).replies.some((r) => r.text === "oops"), "the admin deletes a reply");
  check(post(carol, p1.text).replies.length === 1, "only that reply");

  // 7. A photo: uploaded once, encrypted; the share carries its key.
  const meta = { x: "ab".repeat(32), k: "k".repeat(44), iv: "i".repeat(16), urls: [], size: 3, name: "p.jpg", mime: "image/jpeg", w: 10, h: 10 };
  let uploads = 0;
  for (const c of [dave]) c.uploadFile = async () => { uploads++; return { ...meta }; };
  const p4 = await dave.publishPost(G(dave).id, { type: "photo", prepared: { bytes: new Uint8Array(3), name: "p.jpg", mime: "image/jpeg", preview: "blob:x" }, shareable: true });
  await until(() => G(bob).posts.some((p) => p.id === p4.id), "the photo");
  check(G(bob).posts.find((p) => p.id === p4.id).file.x === meta.x && uploads === 1, "the photo reaches the group");
  await dave.sharePost(G(dave).id, p4.id, of(dave, "Bikes").id);
  await until(() => of(bob, "Bikes").posts.some((p) => p.file?.x === meta.x), "the shared photo");
  check(uploads === 1, "shared without sending the photo again");
  dave.uploadFile = async () => { throw new Error("no server"); };
  const count = G(dave).posts.length;
  let failed = false; try { await dave.publishPost(G(dave).id, { text: "x", prepared: { bytes: new Uint8Array(3), mime: "image/jpeg" } }); } catch { failed = true; }
  check(failed && G(dave).posts.length === count, "a photo that cannot be sent: nothing is posted");
  await carol._sendControl(G(carol), { t: "post", p: "photo", text: "", file: { ...meta, mime: "application/pdf" } });
  await carol._sendControl(G(carol), { t: "post", p: "news", text: "   " });

  // 8. Muted, for this device only.
  await bob.mutePoster(G(bob).id, G(dave).myPerson);
  check(!bob.postFeed().some((x) => x.conv.name === "Garden" && x.post.name === "Dave") && carol.postFeed().some((x) => x.post.name === "Dave"), "someone's posts hidden here, not for the others");
  await bob.mutePoster(G(bob).id, G(dave).myPerson, false);
  check(bob.postFeed().some((x) => x.conv.name === "Garden" && x.post.name === "Dave"), "and shown again");

  // 9. A closed device gets everything newest first: opinions, replies and deletions before the posts.
  await erin.queue; await erin.save(); erin.pool.close();
  const q1 = await alice.publishPost(garden.id, { type: "question", text: "Who has a ladder?" }); await sleep(1100);
  const q2 = await alice.publishPost(garden.id, { type: "news", text: "A mistake" }), Q2 = q2.text; await sleep(1100);
  await until(() => post(bob, q2.text) && post(bob, q1.text), "Bob has them");
  await bob.replyPost(G(bob).id, q1.id, "I do"); await bob.takePost(G(bob).id, q1.id, "useful"); await sleep(1100);
  await alice.deletePost(garden.id, q2.id); await sleep(1500);
  erin = await client(null, stores.erin);
  await until(() => post(erin, q1.text) && G(erin).posts.some((p) => p.id === q2.id), "Erin is back");
  await sleep(1500);
  const e1 = post(erin, q1.text);
  check(e1.replies[0]?.text === "I do" && Object.values(e1.takes)[0]?.e === "useful", "the reply and the opinion are there");
  check(!post(erin, Q2) && G(erin).posts.find((p) => p.id === q2.id).deleted === "author", "the deleted post never shows");
  check(!G(erin).posts.some((p) => p.file?.mime === "application/pdf" || (!p.text && !p.file && !p.deleted)), "malformed posts are dropped");
  check(feed(erin)[0] === q1.text, "newest first");

  // 10. Old posts go; a linked device's copy is checked.
  const old = { ...e1, id: "old", ts: Date.now() - 31 * 86400000 };
  G(erin).posts.unshift(old); erin.prunePosts(G(erin));
  check(!G(erin).posts.includes(old), "posts go after 30 days");
  const copy = cleanArchivedPosts(JSON.parse(JSON.stringify([...G(erin).posts, { ref: { k: "zz", i: "1" }, text: "bad" }, null])));
  check(copy.length === G(erin).posts.length && copy.find((p) => p.id === e1.id).replies[0].text === "I do", "the history given to a linked device keeps the posts, checked");
  console.log("POSTS OK");
  Deno.exit(0);
} catch (e) { console.log("POSTS FAILED:", e.stack?.split("\n").slice(0, 3).join(" | ")); Deno.exit(1); }
