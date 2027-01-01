// When the network comes back late (Deno, local servers only):
//   deno run --allow-net --allow-read --config bots/deno.json web/app/dev/test-network-retry.js
// Files: a server that cannot be reached is tried again, up to 45 s from the start, before the error shows;
// a server that refuses (4xx) is not. Relays: a connection that hangs is given up and tried again; one that
// began before Echo came back to the front is started again at once.
import { encryptAndUpload, BLOSSOM_SERVERS, UPLOAD_RETRY } from "../src/media.js";
import { Pool } from "../src/nostr.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const until = async (p, what, ms) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(50); } return Date.now() - t; };
setTimeout(() => { console.log("NETWORK RETRY FAILED: still running after 3 minutes"); Deno.exit(1); }, 180000);

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
// A file server (BUD-02 upload), or one that refuses everything.
const blossom = (port, refuse = false) => Deno.serve({ port, hostname: "127.0.0.1", onListen() {} }, async (req) => {
  const body = new Uint8Array(await req.arrayBuffer());
  if (refuse) return new Response("no", { status: 413, headers: { "X-Reason": "too big" } });
  const sha256 = hex(await crypto.subtle.digest("SHA-256", body));
  return Response.json({ sha256, url: `http://127.0.0.1:${port}/${sha256}`, size: body.length });
});
const ports = [9421, 9422];
const servers = ports.map((p) => `http://127.0.0.1:${p}`);
BLOSSOM_SERVERS.splice(0, BLOSSOM_SERVERS.length, ...servers); // tests only: the release list is fixed
const voice = crypto.getRandomValues(new Uint8Array(20000));

try {
  // 1. No server can be reached for 3 s (the network is not back yet): no error, the file goes once it is.
  let t0 = Date.now();
  const up = encryptAndUpload(voice, { name: "voice.webm", voice: true });
  await sleep(3000);
  const s1 = blossom(ports[0]), s2 = blossom(ports[1]);
  const meta = await up;
  check(meta.urls.length >= 1 && Date.now() - t0 >= 3000, `sent once the servers can be reached (after ${Date.now() - t0} ms, ${meta.urls.length} server(s))`);
  await s1.shutdown(); await s2.shutdown();

  // 2. Both servers refuse: the error shows at once.
  const r1 = blossom(ports[0], true), r2 = blossom(ports[1], true);
  t0 = Date.now();
  let err = await encryptAndUpload(voice).then(() => null, (e) => e);
  check(err?.key === "error.uploadFailed" && Date.now() - t0 < 1500, `a refusal is not tried again (${Date.now() - t0} ms: ${err?.message})`);
  await r1.shutdown(); await r2.shutdown();

  // 3. The network never comes back: the error shows at the end of the window (here 6 s instead of 45).
  const ms = UPLOAD_RETRY.ms;
  UPLOAD_RETRY.ms = 6000;
  t0 = Date.now();
  err = await encryptAndUpload(voice).then(() => null, (e) => e);
  const took = Date.now() - t0;
  check(err?.key === "error.uploadOffline" && /network|connect|refused|fail/i.test(err.message) && took >= 5500 && took < 8000, `no network at all: the error after ${took} ms (${err?.message.slice(0, 90)})`);
  UPLOAD_RETRY.ms = ms;
  check(UPLOAD_RETRY.ms === 45000, "45 s in the app");
  t0 = Date.now();
  err = await encryptAndUpload(voice, {}, { retryMs: 0 }).then(() => null, (e) => e);
  check(err && Date.now() - t0 < 1500, "retryMs: 0 fails at once (big events, made in the queue)");

  // 3b. One server refuses (it changed its rules): the next one of the list takes its copy, so there are still two.
  BLOSSOM_SERVERS.push("http://127.0.0.1:9424");
  for (const size of [20000, 1_200_000]) {
    const a = blossom(ports[0]), b = blossom(ports[1], true), c = blossom(9424);
    const m = await encryptAndUpload(new Uint8Array(size));
    const at = m.urls.map((u) => new URL(u).port).sort().join();
    check(at === (size > 1048576 ? "9421" : "9421,9424"), `${size} bytes, the second server refuses: stored at ${at}`);
    await a.shutdown(); await b.shutdown(); await c.shutdown();
  }
  {
    const a = blossom(ports[0], true), b = blossom(ports[1], true), c = blossom(9424);
    for (const size of [20000, 1_200_000]) {
      const m = await encryptAndUpload(new Uint8Array(size));
      check(m.urls.length === 1 && m.urls[0].includes(":9424/"), `${size} bytes, two servers refuse: the third has it`);
    }
    await a.shutdown(); await b.shutdown(); await c.shutdown();
  }
  BLOSSOM_SERVERS.pop();

  // 4. A relay connection that hangs (the server takes the TCP connection and never answers).
  const held = [];
  const hole = Deno.listen({ port: 9423, hostname: "127.0.0.1" });
  (async () => { for await (const c of hole) held.push(c); })();
  const relay = Deno.serve({ port: 9424, hostname: "127.0.0.1", onListen() {} }, (req) => {
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onmessage = () => {};
    return response;
  });
  const URL_ = "wss://relay.test.invalid";
  globalThis.OC_RELAY_ROUTE = { [URL_]: "ws://127.0.0.1:9423" };
  let pool = new Pool([URL_], {});
  pool.connectTimeoutMs = 1500;
  const r = pool.relays[0];
  pool.start();
  await sleep(2300);
  check(r.state !== "open" && r.lastError === "connect timeout", `a hanging connection is given up (${r.state}, ${r.lastError})`);
  globalThis.OC_RELAY_ROUTE[URL_] = "ws://127.0.0.1:9424"; // the network is back
  const back = await until(() => r.state === "open", "connected again", 8000);
  check(true, `then tried again: connected ${back} ms later`);
  pool.close();

  // 5. Back to the front: a connection begun earlier (still hanging) is started again at once.
  globalThis.OC_RELAY_ROUTE[URL_] = "ws://127.0.0.1:9423";
  pool = new Pool([URL_], {});
  pool.connectTimeoutMs = 60000;
  const r5 = pool.relays[0];
  pool.start();
  await sleep(4500);
  check(r5.state === "connecting", "still connecting after 4.5 s");
  globalThis.OC_RELAY_ROUTE[URL_] = "ws://127.0.0.1:9424";
  pool.wake();
  const woke = await until(() => r5.state === "open", "open after wake", 3000);
  check(woke < 1500, `back to the front: connected ${woke} ms later, without waiting for the old attempt`);
  pool.close();
  held.forEach((c) => { try { c.close(); } catch {} });
  hole.close(); await relay.shutdown();
  console.log("NETWORK RETRY OK");
  Deno.exit(0);
} catch (e) {
  console.log("NETWORK RETRY FAILED:", e.message);
  Deno.exit(1);
}
