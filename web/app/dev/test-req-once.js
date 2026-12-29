// Start-up: each subscription reaches each relay once (it went twice: queued while the socket opened, and
// sent again with all subscriptions when it opened). Offline, with a stand-in WebSocket.
//   deno run --config bots/deno.json web/app/dev/test-req-once.js
const sent = [];
class FakeSocket {
  constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 50); }
  send(data) { sent.push([this.url, JSON.parse(data)]); }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeSocket;
const { Pool } = await import("../src/nostr.js");
const urls = ["wss://a.example", "wss://b.example", "wss://c.example"];
const pool = new Pool(urls);
pool.start();
pool.subscribe("s1", [{ kinds: [445], "#h": ["x"] }]); // before the sockets are open
pool.subscribe("s2", [{ kinds: [445], "#h": ["y"] }]);
pool.unsubscribe("s2"); // never needed once open
await new Promise((r) => setTimeout(r, 200));
const reqs = sent.filter(([, m]) => m[0] === "REQ");
const closes = sent.filter(([, m]) => m[0] === "CLOSE");
let ok = true;
for (const u of urls) {
  const n = reqs.filter(([url, m]) => url === u && m[1] === "s1").length;
  console.log(`${n === 1 ? "ok  " : "FAIL"} ${u}: s1 asked ${n} time(s)`); ok &&= n === 1;
}
const s2 = reqs.filter(([, m]) => m[1] === "s2").length + closes.length;
console.log(`${s2 === 0 ? "ok  " : "FAIL"} a subscription closed before opening is never sent (${s2} frame(s))`); ok &&= s2 === 0;
// Once open, a new subscription and its end go out at once.
sent.length = 0;
pool.subscribe("s3", [{ kinds: [445] }]); pool.unsubscribe("s3");
const live = sent.filter(([, m]) => m[1] === "s3").map(([, m]) => m[0]).join(",");
console.log(`${live === "REQ,REQ,REQ,CLOSE,CLOSE,CLOSE" ? "ok  " : "FAIL"} open sockets: REQ and CLOSE sent at once (${live})`); ok &&= live === "REQ,REQ,REQ,CLOSE,CLOSE,CLOSE";
pool.close();
console.log(ok ? "REQ ONCE OK" : "REQ ONCE FAILED");
Deno.exit(ok ? 0 : 1);
