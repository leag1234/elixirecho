// Which public Blossom servers take an anonymous, encrypted file (the list in web/app/src/media.js)?
//   deno run --allow-net --allow-read --config bots/deno.json tools/file-servers.js            the servers Echo uses
//   deno run --allow-net --allow-read --config bots/deno.json tools/file-servers.js host …     others to try
// One random 1.5 kB file per server, read back and compared, with the browser's CORS checks. Light on purpose: run it by hand.
import { signEvent } from "../web/app/src/nostr.js";
import { BLOSSOM_SERVERS } from "../web/app/src/media.js";

const ORIGIN = "https://elixirecho.org";
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));
const signal = () => AbortSignal.timeout(15000);
const servers = Deno.args.length ? Deno.args.map((h) => (h.includes("://") ? h : `https://${h}`)) : BLOSSOM_SERVERS;
const results = await Promise.all(servers.map(async (s) => {
  try {
    const pre = await fetch(`${s}/upload`, { method: "OPTIONS", signal: signal(), headers: { Origin: ORIGIN, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "authorization,content-type" } });
    await pre.body?.cancel();
    if (!pre.ok || !["*", ORIGIN].includes(pre.headers.get("access-control-allow-origin"))) return [s, false, `a browser may not upload (${pre.status})`];
    const body = crypto.getRandomValues(new Uint8Array(1500)), x = await sha(body);
    const evt = signEvent({ kind: 24242, content: "Upload", tags: [["t", "upload"], ["x", x], ["expiration", String(Math.floor(Date.now() / 1000) + 600)]] });
    const up = await fetch(`${s}/upload`, { method: "PUT", body, signal: signal(), headers: { Origin: ORIGIN, Authorization: `Nostr ${btoa(JSON.stringify(evt))}`, "Content-Type": "application/octet-stream" } });
    const text = await up.text();
    if (!up.ok) return [s, false, `${up.status} ${up.headers.get("x-reason") || text.slice(0, 120)}`];
    const back = await fetch(`${s}/${x}`, { signal: signal(), headers: { Origin: ORIGIN } });
    const same = back.ok && (await sha(await back.arrayBuffer())) === x;
    return [s, same, same ? "stored and read back" : `stored, but not read back (${back.status})`];
  } catch (e) { return [s, false, e.message]; }
}));
for (const [s, ok, why] of results) console.log(`${ok ? "ok  " : "FAIL"} ${s}: ${why}`);
Deno.exit(results.every((r) => r[1]) ? 0 : 1);
