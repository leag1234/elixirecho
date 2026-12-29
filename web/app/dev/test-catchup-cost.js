// Catching up: an event already received (from another relay, or before a reconnection) is dropped before its
// signature is checked again; the stored history four relays send back costs one check per event, not four.
// Offline, with stand-in WebSockets.   deno run --config bots/deno.json web/app/dev/test-catchup-cost.js
const N = 1500;
const { Pool, signEvent } = await import("../src/nostr.js");
const history = Array.from({ length: N }, (_, i) => signEvent({ tags: [["h", "conv"]], content: "m".repeat(300) + i }));
class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); }
  send(data) {
    const m = JSON.parse(data);
    if (m[0] !== "REQ") return;
    setTimeout(() => { for (const e of history) this.onmessage?.({ data: JSON.stringify(["EVENT", m[1], e]) }); this.onmessage?.({ data: JSON.stringify(["EOSE", m[1]]) }); }, 5);
  }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeSocket;
const urls = ["wss://a.example", "wss://b.example", "wss://c.example", "wss://d.example"];
let delivered = 0, eose = 0;
const pool = new Pool(urls, { onEvent: () => { delivered++; }, onEose: () => { eose++; } });
const quiet = console.info; console.info = () => {};
const t0 = performance.now();
pool.start();
pool.subscribe("convs", [{ kinds: [445], "#h": ["conv"] }]);
while (eose < urls.length) await new Promise((r) => setTimeout(r, 5));
const ms = Math.round(performance.now() - t0);
// Back to the front after the sockets died: every relay sends the history again, all of it already known.
delivered = 0; eose = 0;
for (const r of pool.relays) { r.ws.onclose = null; r.ws = null; r.state = "idle"; r.connect(); }
const t1 = performance.now();
while (eose < urls.length) await new Promise((r) => setTimeout(r, 5));
const again = Math.round(performance.now() - t1);
console.info = quiet;
let ok = true;
const check = (c, what) => { console.log(`${c ? "ok  " : "FAIL"} ${what}`); ok &&= !!c; };
check(true, `first start: ${N} events from ${urls.length} relays in ${ms} ms`);
check(again < ms / 2, `after a reconnection, the same history again in ${again} ms (known events are not checked again)`);
check(delivered === 0, `nothing delivered twice (${delivered})`);
pool.close();
console.log(ok ? "CATCHUP COST OK" : "CATCHUP COST FAILED");
Deno.exit(ok ? 0 : 1);
