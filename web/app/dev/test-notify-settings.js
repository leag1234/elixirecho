// Notification choices (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-notify-settings.js http://127.0.0.1:8976/app/
// Alice (the page, in the background) is in a group "Famille" with Bob (a Deno client). Settings →
// Notifications offers what a notification shows (everything, who, discreet, nothing) and calls (ring,
// silent). For each level, Bob writes and the notification Alice's page shows is checked. A muted
// conversation shows nothing; unmuted, it does again; the list shows it muted. Calls set to silent: an
// incoming call does not ring.
import { Client, decodeInvite } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8976/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("NOTIFY SETTINGS SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("NOTIFY SETTINGS SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r?.result?.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(150); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("NOTIFY SETTINGS FAILED: still running after 4 minutes"); done(1); }, 240000);
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
try {
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Browser.grantPermissions", { permissions: ["notifications"] });
  // The page as if in the background; notifications captured instead of shown.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};
    window.__notes = []; window.__hidden = false;
    Object.defineProperty(document, "visibilityState", { get: () => (window.__hidden ? "hidden" : "visible") });
    if (navigator.serviceWorker) navigator.serviceWorker.getRegistration = async () => ({ showNotification: async (title, o) => { window.__notes.push({ title, body: o.body, silent: !!o.silent }); } });` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: APP });
  await wait(`Array.isArray(window.__echo?.client?.convs)`, "app started");
  await ev(`window.__echo.client.setName("Alice").then(() => 1)`);
  await ev(`window.__echo.client.createGroupConv("Famille").then(() => 1)`);
  const gid = await ev(`window.__echo.client.convs.find((c) => c.kind === "group").id`);
  const { fragment } = await ev(`window.__echo.client.createInvite({ label: "Bob", groupConvId: ${JSON.stringify(gid)} })`);
  const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
  await bob.acceptInvite(decodeInvite(fragment));
  for (let i = 0; i < 200 && !bob.convs.some((c) => c.kind === "group"); i++) await sleep(300);
  const bg = bob.convs.find((c) => c.kind === "group");
  await wait(`window.__echo.client.convs.find((c) => c.kind === "group").people?.length === 2`, "two members", 60000);
  await ev(`window.__echo.client.setPrefs({ notify: true }).then(() => 1)`);
  check(true, "Alice and Bob in « Famille »; notifications on");

  // Settings → Notifications: the four levels, the calls.
  await wait(`!!document.querySelector(".me-btn")`, "home");
  await ev(`document.querySelector(".me-btn").click(), 1`);
  await wait(`!!document.querySelector(".choices")`, "notification choices");
  const groups = await ev(`[...document.querySelectorAll(".choices-block")].map((b) => b.querySelector(".choices-label").textContent + ": " + [...b.querySelectorAll(".choice")].map((c) => c.querySelector(".choice-text span").textContent + (c.getAttribute("aria-checked") === "true" ? " ✓" : "")).join(" / "))`);
  groups.forEach((g) => console.log("     " + g));
  check(groups.length === 2 && groups[0].includes("Tout ✓") && groups[0].includes("Discret") && groups[1].startsWith("Appels: Sonner ✓"), "Settings: what a notification shows (Tout by default), and calls (Sonner by default)");

  const say = async (text) => { await ev(`(window.__hidden = true, window.__notes.length)`); const n = await ev(`window.__notes.length`); await bob.send(bg.id, text); await sleep(2500); return (await ev(`window.__notes.slice(${n})`)); };
  const pick = (label) => ev(`[...document.querySelectorAll(".choice")].find((c) => c.querySelector(".choice-text span").textContent === ${JSON.stringify(label)}).click(), 1`);
  let notes = await say("On se retrouve à 8h ?");
  check(notes.length === 1 && notes[0].title === "Bob · Famille" && notes[0].body === "On se retrouve à 8h ?", `« Tout »: ${JSON.stringify(notes[0])}`);
  await ev(`(window.__hidden = false, 1)`); await pick("Qui écrit"); await sleep(300);
  notes = await say("Deuxième message");
  check(notes.length === 1 && notes[0].title === "Bob · Famille" && notes[0].body === "Nouveau message", `« Qui écrit »: ${JSON.stringify(notes[0])}`);
  await ev(`(window.__hidden = false, 1)`); await pick("Discret"); await sleep(300);
  notes = await say("Troisième message");
  check(notes.length === 1 && notes[0].title === "Echo" && notes[0].body === "Nouveau message", `« Discret »: ${JSON.stringify(notes[0])}`);
  await ev(`(window.__hidden = false, 1)`); await pick("Rien"); await sleep(300);
  notes = await say("Quatrième message");
  check(notes.length === 0, "« Rien »: no notification");
  await ev(`(window.__hidden = false, 1)`); await pick("Tout"); await sleep(300);
  check(await ev(`window.__echo.client.prefs.notifyLevel`) === "full", "the choice is kept with the other preferences");

  // Muting the conversation (its menu in the list), then turning notifications back on.
  await ev(`(window.__echo.client.setMuted(${JSON.stringify(gid)}, null), 1)`);
  notes = await say("Pendant la sourdine");
  check(notes.length === 0, "muted conversation: no notification");
  await ev(`(window.__hidden = false, window.echoBack(), 1)`);
  await wait(`!!document.querySelector(".muted-mark")`, "the list shows it muted");
  check(true, "the list shows « Famille » muted");
  await ev(`window.__echo.client.setMuted(${JSON.stringify(gid)}, undefined).then(() => 1)`);
  notes = await say("Après la sourdine");
  check(notes.length === 1 && notes[0].body === "Après la sourdine", "unmuted: notified again");

  // Calls set to silent: an incoming call shows, never rings.
  await ev(`window.__echo.client.setPrefs({ callMode: "silent" }).then(() => 1)`);
  await ev(`(window.__rang = 0, window.__echo.calls.ringback = window.__echo.calls.ringback, (() => { const real = window.AudioContext; window.AudioContext = function () { window.__rang++; return new real(); }; })(), 1)`);
  check(await ev(`(() => { const c = window.__echo.calls; c.call = { convId: ${JSON.stringify(gid)} }; c.ring(); const rang = !!c.ringTimer; c.stopRing(); c.call = null; return !rang; })()`), "calls set to silent: an incoming call does not ring");
  await ev(`window.__echo.client.setPrefs({ callMode: "ring" }).then(() => 1)`);
  check(await ev(`(() => { const c = window.__echo.calls; c.call = { convId: ${JSON.stringify(gid)} }; c.ring(); const rang = !!c.ringTimer; c.stopRing(); c.call = null; return rang; })()`), "calls set to ring: it rings");
  console.log("\nNOTIFY SETTINGS OK");
  await done(0);
} catch (e) {
  console.log("NOTIFY SETTINGS FAILED:", e.message);
  await done(1);
}
