// Group video call without any server (Deno + headless Chrome with a fake camera and microphone, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-group-call.js http://127.0.0.1:8976/app/
// Four people in a group, each in their own tab (?p=…). Alice calls the group; Bob and Chloé pick up at
// once; David declines, sees "Call going on" in the group, closes Echo (a reload) and, a minute later,
// opens it again: the banner is still there (participants say "here" every 40 s), he joins from it. Checks: everyone is connected to the three others directly (a mesh,
// 6 connections), each sees 3 tiles plus their own with live video; the streams keep to the budget
// (video 160×120 at 5 frames per second and at most 60 kbit/s, audio at most 24 kbit/s); when Chloé
// leaves, the others drop her and carry on; the last one alone ends the call; the line in the
// conversation gives the duration. GROUPCALL_SHOTS=<dir>: screenshots of Alice's call screen.
const APP = Deno.args[0] || "http://127.0.0.1:8976/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const SHOTS = Deno.env.get("GROUPCALL_SHOTS");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("GROUP CALL SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("GROUP CALL SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr",
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required",
  "--disable-features=WebRtcHideLocalIpsWithMdns", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("GROUP CALL FAILED: still running after 6 minutes"); done(1); }, 360000);

async function tab(name) {
  let list;
  for (let i = 0; i < 50 && !list; i++) { await sleep(200); try { list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch {} }
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 30000); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`); return r?.result?.value; };
  const wait = async (expr, what, ms = 45000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return; await sleep(200); } throw new Error(`timeout (${name}): ${what}`); };
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });` }); // every tab counts as on screen (headless: only the front one is)
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}?p=${name.toLowerCase()}` });
  await wait(`Array.isArray(window.__echo?.client?.convs)`, "app started");
  await ev(`window.__echo.client.setName(${JSON.stringify(name)}).then(() => 1)`);
  return { name, send, ev, wait };
}

const call = (t, expr) => t.ev(`(() => { const c = window.__echo.calls.call; return ${expr}; })()`);
// Sent and received per stream over a few seconds, from each connection's statistics.
const STATS = `(async () => {
  const c = window.__echo.calls.call; const out = [];
  for (const p of c.peers.values()) {
    const r = await p.pc.getStats(); const codecs = new Map();
    r.forEach((s) => { if (s.type === "codec") codecs.set(s.id, s.mimeType); });
    // Each person's own voice and video (not the spare lines kept for relaying, silent here).
    const mids = new Set([p.audioSender, p.videoSender].map((sd) => p.pc.getTransceivers().find((t) => t.sender === sd)?.mid));
    r.forEach((s) => { if (s.type === "outbound-rtp" && mids.has(s.mid)) out.push({ peer: p.name, kind: s.kind, bytes: s.bytesSent, frames: s.framesEncoded, w: s.frameWidth, h: s.frameHeight, codec: codecs.get(s.codecId) }); });
  }
  return out;
})()`;

try {
  const [alice, bob, chloe, david] = [await tab("Alice"), await tab("Bob"), await tab("Chloé"), await tab("David")];
  const all = [alice, bob, chloe, david];
  // A group of four.
  await alice.ev(`window.__echo.client.createGroupConv("Famille").then(() => 1)`);
  const gid = await alice.ev(`window.__echo.client.convs.find((c) => c.kind === "group").id`);
  for (const t of [bob, chloe, david]) {
    const fragment = await alice.ev(`window.__echo.client.createInvite({ label: ${JSON.stringify(t.name)}, groupConvId: ${JSON.stringify(gid)} }).then((r) => r.fragment)`);
    await t.ev(`import("./src/proto.js").then(({ decodeInvite }) => window.__echo.client.acceptInvite(decodeInvite(${JSON.stringify(fragment)}))).then(() => 1)`);
    await t.wait(`window.__echo.client.convs.some((c) => c.kind === "group")`, "joins the group", 60000);
  }
  await alice.wait(`window.__echo.client.convs.find((c) => c.kind === "group")?.people?.length === 4`, "four members", 60000);
  for (const t of all) await t.wait(`window.__echo.client.convs.find((c) => c.kind === "group")?.people?.length === 4`, "sees four members", 60000);
  check(true, "a group of four, each in their own browser profile");
  // The call buttons are in the group's header: Alice taps "Appel vidéo" there.
  await alice.wait(`[...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Famille"))`, "the group in the list");
  await alice.ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes("Famille")).click(), 1`);
  await alice.wait(`document.querySelector("main")?.className.includes("view-chat")`, "the group's conversation");
  check(await alice.ev(`document.querySelectorAll(".call-btn").length`) === 2, "the group's header has the two call buttons");
  const t0 = Date.now();
  await alice.ev(`document.querySelector('.call-btn[aria-label="Appel vidéo"]').click(), 1`);
  for (const t of [bob, chloe, david]) await t.wait(`window.__echo.calls.call?.status === "incoming" && window.__echo.calls.call.group`, "rings");
  check(true, `it rings for Bob, Chloé and David (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  check(await bob.ev(`document.querySelector(".call-screen.group .call-status")?.textContent || ""`) === "Alice lance un appel de groupe", "Bob's screen: « Alice lance un appel de groupe »");
  check(!(await bob.ev(`/null|undefined/.test(document.querySelector(".call-screen").innerText)`)), "the incoming screen shows no stray « null »");
  if (SHOTS) { const r = await bob.send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/group-incoming.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); }
  await bob.ev(`window.__echo.calls.accept().then(() => 1)`);
  await chloe.ev(`window.__echo.calls.accept().then(() => 1)`);
  await david.ev(`(window.__echo.calls.decline(), 1)`);
  for (const t of [alice, bob, chloe]) await t.wait(`(() => { const c = window.__echo.calls.call; return c?.status === "connected" && [...c.peers.values()].filter((p) => p.connected).length === 2; })()`, "three in the call", 60000);
  check(true, "Bob and Chloé picked up, David declined: three in the call");
  const openGroup = async (t) => {
    await t.wait(`[...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Famille"))`, "the group in the list");
    await t.ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes("Famille")).click(), 1`);
    await t.wait(`document.querySelector("main")?.className.includes("view-chat")`, "the group's conversation");
  };
  await openGroup(david);
  await david.wait(`/Appel en cours : Alice, Bob, Chloé|Appel en cours : /.test(document.querySelector(".call-banner")?.innerText || "")`, "the banner");
  check(true, `David's group: « ${(await david.ev(`document.querySelector(".call-banner-text").innerText`))} » with « Rejoindre »`);
  if (SHOTS) { const r = await david.send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/group-banner.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); }
  // David closes Echo; he opens it again a minute later, after the ringing is long over.
  await david.ev(`(location.reload(), 1)`);
  await sleep(62000 - (Date.now() - t0));
  await david.wait(`Array.isArray(window.__echo?.client?.convs) && window.__echo.client.convs.length > 0`, "Echo again");
  await openGroup(david);
  await david.wait(`!!document.querySelector(".call-banner")`, "the banner after reopening", 60000);
  check(!(await david.ev(`!!window.__echo.calls.call`)), `a minute later, Echo reopened: no ringing, the banner « ${(await david.ev(`document.querySelector(".call-banner-text").innerText`))} »`);
  await david.ev(`[...document.querySelectorAll(".call-banner button")].find((b) => b.textContent === "Rejoindre").click(), 1`);
  for (const t of all) await t.wait(`(() => { const c = window.__echo.calls.call; return c?.status === "connected" && [...c.peers.values()].filter((p) => p.connected).length === 3; })()`, "connected to the three others", 60000);
  check(true, "David joined from the banner: everyone connected directly to the three others, 6 connections, no server");
  check(!(await alice.ev(`!!document.querySelector(".call-banner")`)), "no banner for those in the call");
  const ice = await alice.ev(`import("./src/call.js").then(({ STUN_POOL }) => { const u = window.__echo.calls.call.ice[0].urls; return { u, ok: u.length === 2 && u[0] !== u[1] && u.every((x) => STUN_POOL.includes(x)) }; })`);
  check(ice.ok, `this call's STUN servers: two drawn from the European pool (${ice.u.map((x) => x.split(":")[1]).join(", ")})`);
  const draws = await alice.ev(`import("./src/call.js").then(({ drawStun }) => new Set(Array.from({ length: 20 }, () => drawStun()[0].urls.join())).size)`);
  check(draws > 5, `another call, another draw (${draws} different pairs in 20 draws)`);
  // The tiles: three others with live video, and our own.
  await sleep(3000);
  for (const t of all) {
    const v = await t.ev(`[...document.querySelectorAll(".call-grid .call-tile:not(.self) video")].map((x) => x.videoWidth + "x" + x.videoHeight + (x.paused ? " paused" : ""))`);
    const tiles = await t.ev(`document.querySelectorAll(".call-grid .call-tile").length`);
    check(tiles === 4 && v.length === 3 && v.every((x) => /^\d+x\d+$/.test(x) && !x.startsWith("0x")), `${t.name}: 4 tiles, the 3 others' videos playing (${v.join(", ")})`);
  }
  check(!(await alice.ev(`/null|undefined/.test(document.querySelector(".call-screen").innerText)`)), "the call screen shows no stray « null »");
  if (SHOTS) { const r = await alice.send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/group-call.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); }
  // The budget, measured over 8 seconds on Alice's side.
  const a = await alice.ev(STATS); await sleep(8000); const b = await alice.ev(STATS);
  for (const s of b) {
    const before = a.find((x) => x.peer === s.peer && x.kind === s.kind);
    const kbps = Math.round(((s.bytes - (before?.bytes || 0)) * 8) / 8 / 1000);
    if (s.kind === "video") {
      const fps = (s.frames - (before?.frames || 0)) / 8;
      check(s.w <= 160 && s.h <= 120 && fps <= 6 && kbps <= 70, `video to ${s.peer}: ${s.w}×${s.h}, ${fps.toFixed(1)} frames/s, ${kbps} kbit/s, ${s.codec}`);
    } else check(kbps <= 30, `audio to ${s.peer}: ${kbps} kbit/s, ${s.codec}`);
  }
  const up = b.reduce((n, s) => n + (s.bytes - (a.find((x) => x.peer === s.peer && x.kind === s.kind)?.bytes || 0)), 0) * 8 / 8 / 1000;
  check(up < 350, `Alice's whole uplink for 3 others: ${Math.round(up)} kbit/s`);

  // Adaptive levels: the decision, then each level measured on Alice's side.
  const dec = await alice.ev(`import("./src/call.js").then(({ tierFor }) => [
    tierFor({ avail: 2000000, loss: 0, rtt: 0.02 }, "normal"), tierFor({ avail: 40000, loss: 0, rtt: 0.1 }, "normal"),
    tierFor({ avail: 200000, loss: 0.12, rtt: 0.1 }, "normal"), tierFor({ avail: 20000, loss: 0, rtt: 0.1 }, "normal"),
    tierFor({ avail: 500000, loss: 0, rtt: 0.05 }, "audio"), tierFor({ avail: 500000, loss: 0, rtt: 0.05 }, "low"),
    tierFor({ avail: 72000, loss: 0, rtt: 0.058 }, "low"), tierFor({ avail: 72000, loss: 0, rtt: 0.058 }, "normal")])`);
  check(dec.join() === "normal,low,low,audio,low,normal,normal,normal", `levels chosen from the network: good → normal, collapsed bandwidth or losses → low, very little → audio only, back up one level at a time; a modest estimate with no loss (seen on 4G) is not a reason to stay low (${dec.join(", ")})`);
  const measure = async (what) => {
    const a1 = await alice.ev(STATS); await sleep(8000); const b1 = await alice.ev(STATS);
    const r = { video: 0, audio: 0, w: 0, fps: 0 };
    for (const s of b1) {
      const before = a1.find((x) => x.peer === s.peer && x.kind === s.kind);
      const kbps = ((s.bytes - (before?.bytes || 0)) * 8) / 8 / 1000;
      if (s.kind === "video") { r.video = Math.max(r.video, kbps); r.w = Math.max(r.w, s.w || 0); r.fps = Math.max(r.fps, (s.frames - (before?.frames || 0)) / 8); } else r.audio = Math.max(r.audio, kbps);
    }
    return r;
  };
  await alice.ev(`(window.__echo.calls.forceTier = "low", 1)`);
  await alice.wait(`[...window.__echo.calls.call.peers.values()].every((p) => p.tier === "low")`, "low level", 15000);
  await sleep(4000);
  let m = await measure("low");
  check(m.video <= 13 && m.fps <= 2.6 && m.w <= 80 && m.audio <= 15, `level "low": video ${m.w} px wide, ${m.fps.toFixed(1)} frames/s, ${m.video.toFixed(1)} kbit/s; audio ${m.audio.toFixed(1)} kbit/s (per person)`);
  await alice.ev(`(window.__echo.calls.forceTier = "audio", 1)`);
  await alice.wait(`[...window.__echo.calls.call.peers.values()].every((p) => p.tier === "audio")`, "audio level", 15000);
  await sleep(4000);
  m = await measure("audio");
  check(m.video < 1 && m.audio <= 13, `level "audio only": video ${m.video.toFixed(1)} kbit/s, audio ${m.audio.toFixed(1)} kbit/s (per person)`);
  await alice.ev(`(window.__echo.calls.forceTier = "normal", 1)`);
  await alice.wait(`[...window.__echo.calls.call.peers.values()].every((p) => p.tier === "normal")`, "normal level", 15000);
  await sleep(4000);
  m = await measure("normal");
  check(m.video > 15 && m.w === 160, `back to "normal": video ${m.w} px wide, ${m.video.toFixed(1)} kbit/s`);
  await alice.ev(`(window.__echo.calls.forceTier = null, 1)`);

  // Chloé leaves: the others drop her and carry on.
  await chloe.ev(`(window.__echo.calls.hangup(), 1)`);
  for (const t of [alice, bob, david]) await t.wait(`(() => { const c = window.__echo.calls.call; return c && c.peers.size === 2 && document.querySelectorAll(".call-grid .call-tile").length === 3; })()`, "Chloé gone", 30000);
  check(await call(chloe, `c === null`), "Chloé left; the three others carry on with 3 tiles");
  await chloe.wait(`window.__echo.client.convs.find((c) => c.kind === "group").messages.some((m) => m.key === "call.groupLine")`, "her line");
  const line = await chloe.ev(`(() => { const m = window.__echo.client.convs.find((c) => c.kind === "group").messages.findLast((m) => m.key === "call.groupLine"); return m.params.dur; })()`);
  check(/^\d+:\d\d$/.test(line), `Chloé's conversation: « Appel de groupe · ${line} »`);
  // Alice and Bob leave: David, alone, ends the call by himself.
  await alice.ev(`(window.__echo.calls.hangup(), 1)`);
  await bob.wait(`window.__echo.calls.call?.peers.size === 1`, "Alice gone");
  await bob.ev(`(window.__echo.calls.hangup(), 1)`);
  await david.wait(`window.__echo.calls.call === null`, "David alone: the call ends", 30000);
  check(!(await david.ev(`!!document.querySelector(".call-screen")`)), "the last one alone: the call ends, the call screen closes");
  await chloe.wait(`!window.__echo.calls.ongoingIn(window.__echo.client.convs.find((c) => c.kind === "group").id)`, "no call going on any more", 30000);
  check(true, "once everyone has left, no « Appel en cours » any more for Chloé");
  // 1:1 calls are unchanged: Alice calls Bob in their own conversation, full size.
  const frag = await alice.ev(`window.__echo.client.createInvite({ label: "Bob" }).then((r) => r.fragment)`);
  await bob.ev(`import("./src/proto.js").then(({ decodeInvite }) => window.__echo.client.acceptInvite(decodeInvite(${JSON.stringify(frag)}))).then(() => 1)`);
  await alice.wait(`window.__echo.client.convs.some((c) => c.kind === "direct" && c.people?.some((p) => p.name === "Bob"))`, "Bob's direct conversation", 60000);
  const did = await alice.ev(`window.__echo.client.convs.find((c) => c.kind === "direct" && c.people?.some((p) => p.name === "Bob")).id`);
  await alice.ev(`window.__echo.calls.start(${JSON.stringify(did)}, true).then(() => 1)`);
  await bob.wait(`window.__echo.calls.call?.status === "incoming" && !window.__echo.calls.call.group`, "1:1 rings");
  await bob.ev(`window.__echo.calls.accept().then(() => 1)`);
  await alice.wait(`window.__echo.calls.call?.status === "connected"`, "1:1 connected", 30000);
  await bob.wait(`window.__echo.calls.call?.status === "connected"`, "1:1 connected", 30000);
  await sleep(2000);
  const w = await alice.ev(`document.querySelector(".call-remote")?.videoWidth || 0`);
  check(w > 160, `1:1 call still connects, at full size (${w} px wide)`);
  await alice.ev(`(window.__echo.calls.hangup(), 1)`);
  await bob.wait(`window.__echo.calls.call === null`, "1:1 hang-up reaches Bob");
  check(true, "1:1 hang-up ends it on both sides");
  console.log("\nGROUP CALL OK");
  await done(0);
} catch (e) {
  console.log("GROUP CALL FAILED:", e.message);
  await done(1);
}
