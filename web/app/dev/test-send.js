// Sending is not held up by a slow relay (Deno): neither the invitation (the SMS app opens at once) nor
// the messages.
//   deno run --allow-net --allow-read --allow-env --config bots/deno.json web/app/dev/test-send.js
// One of the default relays is reached through a local proxy that holds its answers ("OK") for 6 s.
// Two messages sent in a row must show at once in the sender's conversation, and the second one must
// reach the other person without waiting for the slow relay to answer about the first.
import { Client, decodeInvite, DEFAULT_RELAYS } from "../src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 45000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };
const log = (...a) => console.log(`[${(performance.now() / 1000).toFixed(1)}s]`, ...a);

const SLOW_MS = 6000;
const slow = DEFAULT_RELAYS[0];
const server = Deno.serve({ port: 9311, hostname: "127.0.0.1", onListen() {} }, (req) => {
  const { socket, response } = Deno.upgradeWebSocket(req);
  const local = Deno.env.get("OC_TEST_RELAY"); // the local test relay, when the suite uses it
  const up = new WebSocket(local ? `${local}/${slow.replace(/^wss?:\/\//, "")}` : slow);
  const pending = [];
  up.onopen = () => { for (const m of pending.splice(0)) up.send(m); };
  socket.onmessage = (e) => (up.readyState === 1 ? up.send(e.data) : pending.push(e.data));
  up.onmessage = (e) => {
    const late = String(e.data).startsWith('["OK"');
    setTimeout(() => { if (socket.readyState === 1) socket.send(e.data); }, late ? SLOW_MS : 0);
  };
  up.onclose = () => { try { socket.close(); } catch {} };
  socket.onclose = () => { try { up.close(); } catch {} };
  return response;
});
globalThis.OC_RELAY_ROUTE = { [slow]: "ws://127.0.0.1:9311" };

const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
await new Promise((r) => setTimeout(r, 2000)); // relays connected, as in the app
const tInv = Date.now();
const { fragment } = await alice.createInvite({ label: "Bob", text: "hi" });
const invMs = Date.now() - tInv;
log(`invitation ready to send after ${invMs} ms (one relay answers ${SLOW_MS / 1000} s late)`);
if (invMs >= SLOW_MS) throw new Error(`the invitation waited for the slow relay (${invMs} ms): the SMS app would open late`);
await bob.acceptInvite(decodeInvite(fragment));
await until(() => alice.convs.length === 1 && bob.convs.length === 1, "1:1", 90000);
const a = alice.convs[0], b = bob.convs[0];
await until(() => a.people?.length === 2 && b.people?.length === 2, "members", 60000);
await new Promise((r) => setTimeout(r, SLOW_MS + 1000)); // let the set-up traffic settle
log("conversation ready;", slow, "answers 6 s late");

const t0 = Date.now();
const p1 = alice.send(a.id, "one");
const p2 = alice.send(a.id, "two");
const shown = a.messages.filter((m) => m.from === "me" && ["one", "two"].includes(m.text));
if (shown.length !== 2 || shown.some((m) => m.status !== "sending")) throw new Error("both messages must show at once, as sending");
log("both messages shown at once in Alice's conversation (sending)");
await until(() => b.messages.some((m) => m.text === "two"), "Bob gets the second message", 30000);
const got = Date.now() - t0;
log(`Bob got the second message after ${got} ms`);
if (got >= SLOW_MS) throw new Error(`the second message waited for the slow relay (${got} ms)`);
await Promise.all([p1, p2]);
const sent = a.messages.filter((m) => ["one", "two"].includes(m.text)).map((m) => m.status);
if (sent.some((s) => s !== "sent")) throw new Error(`statuses after the relays answered: ${sent}`);
log("then both marked sent once the relays answered:", `${Date.now() - t0} ms`);
await server.shutdown();
console.log("\nSEND OK");
Deno.exit(0);
