// Tor mode, end to end through the real Tor network (Deno):
//   1. start Tor (for instance the tor binary of Tor Browser) with a SOCKS port, e.g. 9250;
//   2. python3 web/app/dev/tor-forward.py 9250 9301=<onion relay 1> 9302=<onion relay 2>
//   3. deno run --allow-net --config bots/deno.json web/app/dev/test-tor.js
// Checks: in Tor mode a client connects to the onion relays only; invitations carry onion relays only;
// two Tor-mode clients talk (strict mode included) through the onion relays; and a client outside Tor
// mode refuses a Tor invitation, a Tor-mode client refuses an ordinary one.
import { Client, decodeInvite, ONION_RELAYS, DEFAULT_RELAYS, inviteNeedsTor } from "../src/proto.js";

// Deno has no SOCKS for WebSocket: route each onion relay to its local Tor forwarder.
globalThis.OC_RELAY_ROUTE = { [ONION_RELAYS[0]]: "ws://127.0.0.1:9301", [ONION_RELAYS[1]]: "ws://127.0.0.1:9302" };
const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 90000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 200)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);

const tor = async (name) => { const c = new Client(mem({ prefs: { tor: true } })); await c.init(); await c.setName(name); return c; };
const alice = await tor("Alice"), bob = await tor("Bob");
const urls = alice.pool.relays.map((r) => r.url);
if (urls.length !== ONION_RELAYS.length || urls.some((u) => !ONION_RELAYS.includes(u))) throw new Error(`Tor mode uses other relays: ${urls}`);
log("Tor mode: connects only to", urls.length, "onion relays");
await until(() => alice.pool.relays.some((r) => r.state === "open") && bob.pool.relays.some((r) => r.state === "open"), "connected through Tor");
log("connected through Tor:", alice.pool.relays.filter((r) => r.state === "open").length, "relay(s) open");

const { fragment } = await alice.createInvite({ label: "Bob", text: "Hello through Tor" });
const inv = decodeInvite(fragment);
if (!inviteNeedsTor(inv)) throw new Error("a Tor-mode invitation names ordinary relays");
log("invitation names onion relays only:", inv.r.map((h) => h.slice(0, 10) + "…").join(", "));

// Outside Tor mode, the invitation is refused (nothing would arrive, and answering would leave Tor).
const plain = new Client(mem()); await plain.init(); await plain.setName("Carol");
if (plain.networkMismatch(inv) !== "needsTor") throw new Error("ordinary client accepts a Tor invitation");
// (Errors become a notice for the user: the proof is that no join was created.)
await plain.acceptInvite(inv);
const refused = plain.joins.length === 0;
const { fragment: f2 } = await plain.createInvite({ label: "Dan" });
await bob.acceptInvite(decodeInvite(f2));
const refused2 = bob.joins.length === 0;
if (!refused || !refused2) throw new Error("mixing Tor and ordinary invitations was not refused");
log("mixing refused both ways: ordinary client vs Tor invitation, Tor client vs ordinary invitation");
if (plain.pool.relays.some((r) => r.url.endsWith(".onion"))) throw new Error("ordinary client contacts onion relays");

await bob.acceptInvite(inv);
await until(() => alice.convs.length === 1 && bob.convs.length === 1, "1:1 set up through Tor", 180000);
const a = alice.convs[0], b = bob.convs[0];
if (a.relays.some((u) => !u.endsWith(".onion")) || b.relays.some((u) => !u.endsWith(".onion"))) throw new Error("conversation on ordinary relays");
await until(() => b.messages.some((m) => m.text === "Hello through Tor"), "first message");
await bob.send(b.id, "Got it, over Tor too");
await until(() => a.messages.some((m) => m.text === "Got it, over Tor too"), "reply through Tor", 120000);
log("1:1 through Tor: invitation, first message and reply");

// Strict mode on top: ephemeral events through the onion relays.
await alice.setStrict(a.id, true, 60);
await until(() => b.strict?.peer, "strict request", 120000);
await bob.setStrict(b.id, true);
await until(() => a.strict?.active && b.strict?.active, "strict on", 120000);
await alice.send(a.id, "ephemeral, through Tor");
await until(() => b.messages.some((m) => m.text === "ephemeral, through Tor" && m.eph), "ephemeral message through Tor", 120000);
log("strict mode through Tor: ephemeral message delivered");
console.log("\nTOR OK");
Deno.exit(0);
