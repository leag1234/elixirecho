// Echo push forwarder: passes a content-free, already signed Web Push "wake-up" from a web page to a
// push service that does not accept requests from web pages (Google FCM, Apple). Keeps nothing, logs
// nothing, reads nothing (there is nothing to read: no payload).
//   node tools/push-forwarder.js [port]                      (on the server: a user service, see tools/server)
//   deno run --allow-net tools/push-forwarder.js [port]       (tests)
// Listens on 127.0.0.1 only (nginx publishes it as https://elixirecho.org/push).
// Request: POST {"endpoint": "...", "authorization": "vapid t=..., k=...", "ttl": 86400, "urgency": "high"}
import http from "node:http";

const PORT = Number((typeof Deno !== "undefined" ? Deno.args[0] : process.argv[2]) || 8791);
const PUSH_HOST = /^(updates\.push\.services\.mozilla\.com|fcm\.googleapis\.com|[a-z0-9.-]*\.push\.apple\.com|[a-z0-9.-]*\.notify\.windows\.com)$/;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type", "Access-Control-Max-Age": "86400" };
const recent = new Map(); // endpoint -> last forward time: at most one wake-up per endpoint every 5 s

async function handle(method, body) {
  if (method === "OPTIONS") return 204;
  if (method !== "POST") return 405;
  let b;
  try { b = JSON.parse(body); } catch { return 400; }
  let u;
  try { u = new URL(b.endpoint); } catch { return 400; }
  if (u.protocol !== "https:" || !PUSH_HOST.test(u.hostname) || b.endpoint.length > 1000) return 400;
  if (typeof b.authorization !== "string" || !b.authorization.startsWith("vapid t=") || b.authorization.length > 2000) return 400;
  const ttl = Number.isInteger(b.ttl) && b.ttl >= 0 && b.ttl <= 604800 ? b.ttl : 86400;
  const urgency = ["very-low", "low", "normal", "high"].includes(b.urgency) ? b.urgency : "normal";
  const now = Date.now();
  if (now - (recent.get(b.endpoint) || 0) < 5000) return 429;
  recent.set(b.endpoint, now);
  if (recent.size > 100000) recent.clear();
  try {
    const r = await fetch(b.endpoint, { method: "POST", headers: { Authorization: b.authorization, TTL: String(ttl), Urgency: urgency } });
    return r.ok ? 201 : r.status === 404 || r.status === 410 ? 410 : 502;
  } catch { return 502; }
}

http.createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c) => { body += c; if (body.length > 4096) req.destroy(); });
  req.on("end", async () => {
    const status = await handle(req.method, body);
    res.writeHead(status, CORS);
    res.end();
  });
}).listen(PORT, "127.0.0.1", () => console.log(`push forwarder on 127.0.0.1:${PORT}`));
