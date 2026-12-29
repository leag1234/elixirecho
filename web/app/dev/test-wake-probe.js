// Back to the front: a socket that looks open but is dead (the system cut the network in the background)
// is found and replaced, and the subscriptions go out again; a live one is kept. Offline, with a stand-in
// WebSocket.   deno run --config bots/deno.json web/app/dev/test-wake-probe.js
const sockets = [];
class FakeSocket {
  constructor(url) {
    this.url = url; this.readyState = 0; this.sent = []; this.dead = false; sockets.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 20);
  }
  send(data) {
    const m = JSON.parse(data); this.sent.push(m);
    if (!this.dead && m[0] === "REQ") setTimeout(() => this.onmessage?.({ data: JSON.stringify(["EOSE", m[1]]) }), 10);
  }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeSocket;
const { Pool } = await import("../src/nostr.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pool = new Pool(["wss://live.example", "wss://dead.example"]);
pool.probeMs = 300;
pool.start();
pool.subscribe("convs", [{ kinds: [445], "#h": ["x"] }]);
await sleep(100);
const [live, dead] = sockets;
dead.dead = true; // the system cut it: still "open", nothing comes back
pool.wake();
await sleep(600);
let ok = true;
const check = (c, what) => { console.log(`${c ? "ok  " : "FAIL"} ${what}`); ok &&= !!c; };
const now = sockets.filter((s) => s.url === "wss://dead.example");
check(now.length === 2, `the silent socket is replaced (${now.length} socket(s) to that relay)`);
check(now[1]?.sent.some((m) => m[0] === "REQ" && m[1] === "convs"), "the new socket asks for the conversations again");
check(sockets.filter((s) => s.url === "wss://live.example").length === 1, "the live socket is kept");
check(live.sent.some((m) => m[0] === "CLOSE" && /^probe-/.test(m[1])), "the live relay's check is closed after its answer");
check(!live.sent.some((m) => m[0] === "REQ" && m[1] === "convs" && live.sent.indexOf(m) > 0), "the live relay is not asked again for the conversations");
pool.wake(); pool.wake(); // twice in a row (back to the front and network back): one check per relay
await sleep(50);
check(live.sent.filter((m) => m[0] === "REQ" && /^probe-/.test(m[1])).length === 2, "one check at a time per relay");
pool.close();
console.log(ok ? "WAKE PROBE OK" : "WAKE PROBE FAILED");
Deno.exit(ok ? 0 : 1);
