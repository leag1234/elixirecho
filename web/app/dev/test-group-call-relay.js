// Group calls: video only to those who show it, and relaying through a participant (Deno + headless Chrome,
// synthetic camera and microphone, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-group-call-relay.js http://127.0.0.1:8976/app/
// Four people, each in their own tab. Alice and David cannot reach each other (as two phones on mobile
// networks without IPv6): Bob or Chloé, connected to both, relays the voice of each to the other, and Alice's
// screen says by whom. Alice's screen shows one video (VIDEO_SLOTS is 4; 1 here): the one who spoke last.
// Bob and Chloé send their video to Alice only while she shows it; nobody sends any to a hidden screen. When
// the relay leaves, the other one takes over; when David leaves, his tile goes.
const APP = Deno.args[0] || "http://127.0.0.1:8976/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const SHOTS = Deno.env.get("GROUPCALL_SHOTS");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CALL RELAY SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("CALL RELAY SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr",
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required",
  "--disable-features=WebRtcHideLocalIpsWithMdns", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("CALL RELAY FAILED: still running after 6 minutes"); done(1); }, 360000);

async function tab(name) {
  let list;
  for (let i = 0; i < 50 && !list; i++) { await sleep(200); try { list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 30000); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`); return r?.result?.value; };
  const wait = async (expr, what, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return; await sleep(250); } throw new Error(`timeout (${name}): ${what}`); };
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  // A steady tone as microphone (the speaking detection needs a level), a moving picture as camera.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; window.OC_FAKE_MEDIA = true; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}?p=${name.toLowerCase()}` });
  await wait(`Array.isArray(window.__echo?.client?.convs)`, "app started");
  await ev(`window.__echo.client.setName(${JSON.stringify(name)}).then(() => 1)`);
  return { name, send, ev, wait };
}
const shot = async (t, file) => { if (!SHOTS) return; const r = await t.send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
// Bytes of video sent to `to` so far (outbound-rtp on that connection), and whether that sender is active.
const videoTo = (t, to) => t.ev(`(async () => {
  const p = [...window.__echo.calls.call.peers.values()].find((x) => x.name === ${JSON.stringify(to)});
  let bytes = 0; (await p.pc.getStats()).forEach((s) => { if (s.type === "outbound-rtp" && s.kind === "video") bytes += s.bytesSent; });
  return { bytes, active: p.videoSender.getParameters().encodings[0].active !== false, wanted: p.wanted };
})()`);
const sentOver = async (t, to, ms = 4000) => { const a = await videoTo(t, to); await sleep(ms); const b = await videoTo(t, to); return { kbps: ((b.bytes - a.bytes) * 8) / ms, active: b.active }; };
const shownBy = (t) => t.ev(`[...window.__echo.calls.call.peers.values()].filter((p) => p.show).map((p) => p.name).sort().join(",")`);
const relayOf = (t, who) => t.ev(`(() => { const r = [...window.__echo.calls.call.relayed.values()].find((x) => x.name === ${JSON.stringify(who)}); return r ? r.viaName : null; })()`);
// Audio received on the relayed line, in bytes, so far.
const relayedBytes = (t, who) => t.ev(`(async () => {
  const c = window.__echo.calls.call, r = [...c.relayed.values()].find((x) => x.name === ${JSON.stringify(who)});
  if (!r) return -1;
  let n = 0; (await c.peers.get(r.via).pc.getStats()).forEach((s) => { if (s.type === "inbound-rtp" && s.kind === "audio" && s.mid === r.mid) n += s.bytesReceived; });
  return n;
})()`);

try {
  const [alice, bob, chloe, david] = [await tab("Alice"), await tab("Bob"), await tab("Chloé"), await tab("David")];
  const all = [alice, bob, chloe, david];
  globalThis.__tabs = all;
  await alice.ev(`window.__echo.client.createGroupConv("Famille").then(() => 1)`);
  const gid = await alice.ev(`window.__echo.client.convs.find((c) => c.kind === "group").id`);
  for (const t of [bob, chloe, david]) {
    const fragment = await alice.ev(`window.__echo.client.createInvite({ label: ${JSON.stringify(t.name)}, groupConvId: ${JSON.stringify(gid)} }).then((r) => r.fragment)`);
    await t.ev(`import("./src/proto.js").then(({ decodeInvite }) => window.__echo.client.acceptInvite(decodeInvite(${JSON.stringify(fragment)}))).then(() => 1)`);
    await t.wait(`window.__echo.client.convs.some((c) => c.kind === "group")`, "joins the group", 60000);
  }
  for (const t of all) await t.wait(`window.__echo.client.convs.find((c) => c.kind === "group")?.people?.length === 4`, "sees four members", 60000);
  check(true, "a group of four, each in their own browser profile");

  // Alice and David cannot reach each other; Alice's screen shows one video.
  await alice.ev(`(window.__echo.calls.blocked = new Set(["David"]), window.__echo.calls.videoSlots = 1, 1)`);
  await david.ev(`(window.__echo.calls.blocked = new Set(["Alice"]), 1)`);
  await alice.ev(`window.__echo.calls.start(${JSON.stringify(gid)}, true).then(() => 1)`);
  for (const t of [bob, chloe, david]) await t.wait(`window.__echo.calls.call?.status === "incoming"`, "rings");
  for (const t of [bob, chloe, david]) await t.ev(`window.__echo.calls.accept().then(() => 1)`);
  const live = (n) => `(() => { const c = window.__echo.calls.call; return c?.status === "connected" && [...c.peers.values()].filter((p) => p.connected).length === ${n}; })()`;
  for (const t of [bob, chloe]) await t.wait(live(3), "connected to the three others", 60000);
  for (const t of [alice, david]) await t.wait(live(2), "connected to Bob and Chloé", 60000);
  check(true, "Bob and Chloé reach everyone; Alice and David reach only Bob and Chloé");

  // 3. The relay: each hears the other through Bob or Chloé.
  await alice.wait(`[...window.__echo.calls.call.relayed.values()].some((r) => r.name === "David")`, "David relayed to Alice", 45000);
  await david.wait(`[...window.__echo.calls.call.relayed.values()].some((r) => r.name === "Alice")`, "Alice relayed to David", 45000);
  const via = await relayOf(alice, "David");
  check(["Bob", "Chloé"].includes(via), `Alice hears David through ${via}; David hears Alice through ${await relayOf(david, "Alice")}`);
  const b0 = await relayedBytes(alice, "David"); await sleep(3000); const b1 = await relayedBytes(alice, "David");
  const kbps = ((b1 - b0) * 8) / 3000;
  check(b1 > b0 && kbps < 30, `David's voice arrives on the relayed line (${kbps.toFixed(1)} kbit/s)`);
  const relayT = via === "Bob" ? bob : chloe, otherT = via === "Bob" ? chloe : bob;
  const relaying = (await bob.ev(`window.__echo.calls.call.relaying.length`)) + (await chloe.ev(`window.__echo.calls.call.relaying.length`));
  check(relaying === 2, `two voices relayed in all (David to Alice, Alice to David; each direction chooses its own relay)`);
  await alice.wait(`!!document.querySelector('.call-tile.relayed[data-key] .call-tile-via')?.textContent`, "the relayed tile");
  const tileText = await alice.ev(`document.querySelector(".call-tile.relayed").innerText`);
  check(/David/.test(tileText) && new RegExp(`relayé par ${via}`).test(tileText), `Alice's screen: David's tile says « relayé par ${via} »`);
  check(await alice.ev(`document.querySelectorAll(".call-grid .call-tile").length`) === 4, "Alice's screen: four tiles (three others, herself)");
  await sleep(1500); await shot(alice, "relay-call");

  // 1. Video only to those who show it. Bob is silent, Chloé speaks: Alice shows Chloé.
  await bob.ev(`(window.__echo.calls.toggleMute(), 1)`);
  await alice.wait(`(() => { const p = [...window.__echo.calls.call.peers.values()]; return p.find((x) => x.name === "Chloé")?.show && !p.find((x) => x.name === "Bob")?.show; })()`, "Alice shows Chloé", 20000);
  check(await shownBy(alice) === "Chloé", "Alice's screen shows one video: Chloé's, who speaks (Bob is silent)");
  await bob.wait(`[...window.__echo.calls.call.peers.values()].find((p) => p.name === "Alice")?.wanted === false`, "Bob told", 10000);
  let s = await sentOver(bob, "Alice");
  check(!s.active && s.kbps < 2, `Bob sends no video to Alice (${s.kbps.toFixed(1)} kbit/s): she does not show it`);
  s = await sentOver(chloe, "Alice");
  check(s.active && s.kbps > 5, `Chloé sends hers (${s.kbps.toFixed(1)} kbit/s)`);
  s = await sentOver(bob, "Chloé");
  check(s.active && s.kbps > 5, `Bob still sends his video to Chloé, who shows it (${s.kbps.toFixed(1)} kbit/s)`);
  const tiles = await alice.ev(`[...document.querySelectorAll(".call-grid .call-tile:not(.self)")].map((x) => x.innerText.split("\\n").filter(Boolean).at(-1) + (x.classList.contains("no-video") ? ":picture" : ":video")).sort().join(" ")`);
  check(tiles === "Bob:picture Chloé:video David:picture", `Alice's tiles: ${tiles}`);
  // Then Bob speaks and Chloé is silent: after a few seconds, Bob's video, not Chloé's.
  await bob.ev(`(window.__echo.calls.toggleMute(), 1)`);
  await chloe.ev(`(window.__echo.calls.toggleMute(), 1)`);
  await alice.wait(`(() => { const p = [...window.__echo.calls.call.peers.values()]; return p.find((x) => x.name === "Bob")?.show && !p.find((x) => x.name === "Chloé")?.show; })()`, "Alice shows Bob", 20000);
  await chloe.wait(`[...window.__echo.calls.call.peers.values()].find((p) => p.name === "Alice")?.wanted === false`, "Chloé told", 10000);
  s = await sentOver(chloe, "Alice");
  check(!s.active && s.kbps < 2, `the one who spoke last is shown: Bob; Chloé stops sending her video to Alice (${s.kbps.toFixed(1)} kbit/s)`);
  await chloe.ev(`(window.__echo.calls.toggleMute(), 1)`);
  // A hidden screen shows nobody.
  await alice.ev(`(Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }), document.dispatchEvent(new Event("visibilitychange")), 1)`);
  await bob.wait(`[...window.__echo.calls.call.peers.values()].find((p) => p.name === "Alice")?.wanted === false`, "hidden: Bob told", 10000);
  s = await sentOver(bob, "Alice");
  check(!s.active && s.kbps < 2 && (await shownBy(alice)) === "", `Alice's screen hidden (phone locked): nobody sends her video (Bob: ${s.kbps.toFixed(1)} kbit/s); audio goes on`);
  await alice.ev(`(Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" }), document.dispatchEvent(new Event("visibilitychange")), 1)`);
  await alice.wait(`window.__echo.calls.call && [...window.__echo.calls.call.peers.values()].some((p) => p.show)`, "visible again", 10000);
  check((await shownBy(alice)).split(",").length === 1, `visible again: one video shown (${await shownBy(alice)})`);

  // The relay leaves: the other one takes over.
  await relayT.ev(`(window.__echo.calls.hangup(), 1)`);
  const other = otherT.name;
  await alice.wait(`[...window.__echo.calls.call.relayed.values()].some((r) => r.name === "David" && r.viaName === ${JSON.stringify(other)})`, "the other relay", 40000);
  await david.wait(`[...window.__echo.calls.call.relayed.values()].some((r) => r.name === "Alice" && r.viaName === ${JSON.stringify(other)})`, "the other relay (David)", 40000);
  const c0 = await relayedBytes(alice, "David"); await sleep(3000); const c1 = await relayedBytes(alice, "David");
  check(c1 > c0, `${via} left: ${other} relays now, David's voice still reaches Alice`);
  // David leaves: his tile goes.
  await david.ev(`(window.__echo.calls.hangup(), 1)`);
  await alice.wait(`window.__echo.calls.call && !window.__echo.calls.call.relayed.size && document.querySelectorAll(".call-grid .call-tile").length === 2`, "David's tile gone", 30000);
  check(await otherT.ev(`window.__echo.calls.call.relaying.length`) === 0, `David left: his tile goes, ${other} relays nothing any more`);
  await alice.ev(`(window.__echo.calls.hangup(), 1)`);
  await otherT.wait(`window.__echo.calls.call === null`, "the last one alone ends the call", 30000);
  check(true, "everyone left; the call is over");
  console.log("\nCALL RELAY OK");
  await done(0);
} catch (e) {
  console.log("CALL RELAY FAILED:", e.message);
  for (const t of globalThis.__tabs || []) {
    try { console.log(t.name, JSON.stringify(await t.ev(`(() => { const c = window.__echo.calls.call; if (!c) return null; return { status: c.status, peers: [...c.peers.values()].map((p) => [p.name, p.pc.connectionState, p.connected, p.dc?.readyState, p.show, p.wanted]), unreachable: [...c.unreachable.values()].map((u) => u.name), relayed: [...c.relayed.values()].map((r) => r.name + "<" + r.viaName), relaying: c.relaying.length }; })()`))); } catch (x) { console.log(t.name, "?", x.message); }
  }
  await done(1);
}
