// Notifications when the app is closed, end to end with Mozilla's real push service (Deno):
//   deno run --allow-net --config bots/deno.json web/app/dev/test-push.js
// A tiny autopush client stands in for Firefox: it registers with Mozilla's push service and receives
// the wake-ups. Bob gives Alice his push address inside their conversation; Alice's messages then wake
// Bob's "browser", directly (Mozilla accepts web pages) and through the forwarder (as for Google/Apple).
import { Client, decodeInvite } from "../src/proto.js";
import { newVapid, PUSH_FORWARDERS } from "../src/push.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 45000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);

// --- a minimal autopush client (the protocol Firefox speaks with push.services.mozilla.com) ---
const vapid = await newVapid();
const channelID = crypto.randomUUID();
const wakes = [];
const ws = new WebSocket("wss://push.services.mozilla.com/");
const replies = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.messageType === "notification") { wakes.push(m); ws.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: m.channelID, version: m.version }] })); } else replies.push(m); };
await new Promise((r) => { ws.onopen = r; });
ws.send(JSON.stringify({ messageType: "hello", use_webpush: true }));
await until(() => replies.some((m) => m.messageType === "hello"), "autopush hello");
ws.send(JSON.stringify({ messageType: "register", channelID, key: vapid.pub }));
await until(() => replies.some((m) => m.messageType === "register"), "autopush register");
const endpoint = replies.find((m) => m.messageType === "register").pushEndpoint;
log("subscribed to Mozilla's push service:", new URL(endpoint).hostname);

// --- Alice and Bob ---
const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
alice.wakeGapMs = 0;
const { fragment } = await alice.createInvite({ label: "Bob", text: "hi" });
await bob.acceptInvite(decodeInvite(fragment));
await until(() => alice.convs.length === 1 && bob.convs.length === 1, "1:1");
const a = alice.convs[0], b = bob.convs[0];
await until(() => a.people?.length === 2 && b.people?.length === 2, "members");

// 1. Direct: Mozilla's push service accepts the signed wake-up from Alice's app itself.
await bob.setPushTarget({ e: endpoint, vp: vapid.pub, vk: vapid.priv, via: null });
await until(() => Object.keys(a.pushTargets || {}).length === 1, "Alice got Bob's push address (inside the conversation)");
const wakeResults = [];
alice.onWake = (ok) => wakeResults.push(ok);
await alice.send(a.id, "wake up, Bob");
await until(() => wakes.length >= 1, "wake-up received by Bob's push channel", 60000);
log("direct: Alice's message woke Bob's device through Mozilla (no server of ours), payload:", wakes[0].data ? "present" : "none");
if (wakes[0].data) throw new Error("a wake-up must carry no content");

// 2. Through the forwarder (the path for Google FCM and Apple).
// FORWARDER=https://elixirecho.org/push uses the release's forwarder on the server instead of a local one.
const FWD = Deno.env.get("FORWARDER") || "http://127.0.0.1:8791/";
const fwd = Deno.env.get("FORWARDER") ? null : new Deno.Command("deno", { args: ["run", "--allow-net", new URL("../../../tools/push-forwarder.js", import.meta.url).pathname, "8791"], stdout: "piped", stderr: "piped" }).spawn();
await new Promise((r) => setTimeout(r, 1500));
if (!PUSH_FORWARDERS.includes(FWD)) PUSH_FORWARDERS.push(FWD); // test only: the release list is fixed
// Bob's device uses the forwarder; to force that path for a Mozilla endpoint, Alice sees it as non-direct.
const push = await import("../src/push.js");
push.DIRECT_PUSH_HOSTS.length = 0;
await bob.setPushTarget({ e: endpoint, vp: vapid.pub, vk: vapid.priv, via: FWD });
await until(() => Object.values(a.pushTargets || {})[0]?.via === FWD, "new address with forwarder");
await alice.send(a.id, "again, via the forwarder");
await until(() => wakes.length >= 2, "wake-up through the forwarder", 60000);
log("forwarder: wake-up delivered through the forwarder, payload:", wakes[1].data ? "present" : "none");

// 3. Strict conversations never send wake-ups.
await alice.setStrict(a.id, true, 60);
await until(() => b.strict?.peer, "strict request");
await bob.setStrict(b.id, true);
await until(() => a.strict?.active, "strict on");
const before = wakes.length;
await alice.send(a.id, "strict message");
await new Promise((r) => setTimeout(r, 6000));
if (wakes.length !== before) throw new Error("a strict message sent a wake-up");
log("strict mode: no wake-up sent");

// 4. Turning notifications off withdraws the address.
await bob.setPushTarget(null);
await until(() => Object.keys(a.pushTargets || {}).length === 0, "address withdrawn");
log("notifications off: Alice's app no longer has Bob's address");
// 5. An invitation wakes its sender: Carol (notifications on) invites Dave; when Dave joins, his app
// wakes Carol's device once, before any conversation exists.
push.DIRECT_PUSH_HOSTS.push("updates.push.services.mozilla.com");
const carol = new Client(mem()); await carol.init(); await carol.setName("Carol");
await carol.setPushTarget({ e: endpoint, vp: vapid.pub, vk: vapid.priv, via: null });
const dave = new Client(mem()); await dave.init(); await dave.setName("Dave");
const daveWakes = [];
dave.onWake = (ok, who) => daveWakes.push([ok, who]);
const invite = decodeInvite((await carol.createInvite({ label: "Dave", text: "hello Dave" })).fragment);
if (JSON.stringify(invite).includes(endpoint)) throw new Error("the push address must not be in the link");
const before5 = wakes.length;
await dave.peekInvite(invite);
await until(() => dave.peeks.size && [...dave.peeks.values()][0].hello, "Dave reads the first message");
if (![...dave.peeks.values()][0].hello.w) throw new Error("the first message should carry Carol's wake-up address");
await dave.acceptInvite(invite);
await until(() => wakes.length > before5, "Carol's device woken by Dave's join", 60000);
await new Promise((r) => setTimeout(r, 3000));
if (wakes.length !== before5 + 1 || daveWakes.length !== 1 || daveWakes[0][1] !== "inviter") throw new Error(`one wake-up expected, got ${wakes.length - before5}`);
log("invitation: Dave's join woke Carol's device once, before the conversation existed");
await until(() => carol.convs.length === 1 && dave.convs.length === 1, "Carol and Dave's conversation");
fwd?.kill();
ws.close();
console.log("\nPUSH OK");
Deno.exit(0);
