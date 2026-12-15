// Notifications that say something (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-bg-notify.js http://127.0.0.1:8800/app/
// Bob is the page, as in the Android app (its bridge stubbed: notifications recorded). 1. Bob's page is
// closed; Alice writes; the app, woken, opens the page unseen ("#bg"): it fetches what came, posts "Alice ·
// Rendez-vous à 18 h" (not the generic "New message"), then says it is done. 2. The same with the discreet
// level: "Echo · Nouveau message". 3. Bob's page open but hidden: Carol joins Alice's group, Bob is told
// "Carol a rejoint le groupe."; Dave accepts Bob's invitation, Bob is told "Dave a accepté votre invitation".
import { Client, decodeInvite } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("BG NOTIFY SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("BG NOTIFY SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
const pageErrors = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") pageErrors.push(m.params.exceptionDetails?.exception?.description?.slice(0, 300) || m.params.exceptionDetails?.text);
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) pageErrors.push(m.params.args.map((x) => x.value ?? x.description ?? "").join(" ").slice(0, 300)); };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 30000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(200); } throw new Error("timeout: " + what); };
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(200); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("BG NOTIFY FAILED: still running after 6 minutes"); done(1); }, 360000);
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const client = async (name) => { const c = new Client(mem(), {}); await c.init(); await c.setName(name); return c; };
// The Android app's bridge: notifications and "done" recorded (they survive the page's reloads).
const stub = `window.OC_APP = "android";
window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
  const log = JSON.parse(sessionStorage.getItem("bg") || '{"notify":[],"done":0}');
  if (k === "notify") { log.notify.push({ title: a[0], body: a[1], conv: a[2] }); sessionStorage.setItem("bg", JSON.stringify(log)); return; }
  if (k === "bgDone") { log.done++; sessionStorage.setItem("bg", JSON.stringify(log)); return; }
  if (k === "allContacts") { setTimeout(() => window.EchoAndroidDone(a[0], "[]"), 20); return; }
  return ({ pushDistributors: "[]", pushState: "{}", updateInfo: "{}", contactsAllowed: true, notificationsAllowed: true, transferMark: "" })[k] ?? "";
} });`;
const log = async () => JSON.parse((await ev(`sessionStorage.getItem("bg")`)) || '{"notify":[],"done":0}');
// The page really gone (Page.navigate answers before the old page has unloaded).
const closePage = async () => { await send("Page.navigate", { url: "about:blank" }); await wait(`location.href === "about:blank" && !window.__echo`, "the page closed"); await sleep(800); };
const hidden = `(Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }), 1)`;
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; ${stub}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  const alice = await client("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob" });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "the invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  for (let i = 0; i < 100 && !alice.convs.length; i++) await sleep(300);
  const convId = await ev(`window.__echo.client.convs.find((c) => c.kind === "direct").id`);
  await ev(`window.__echo.client.setPrefs({ notify: true }).then(() => 1)`);
  await sleep(1500);
  check(alice.convs.length === 1, "Bob (the page) and Alice talk; Bob's notifications are on");

  // 1. Page closed; Alice writes; the app wakes the page unseen.
  await closePage();
  await alice.send(alice.convs[0].id, "Rendez-vous à 18 h");
  await sleep(1000);
  await send("Page.navigate", { url: `${APP}#bg` });
  await until(async () => (await log()).done >= 1, "the woken page says it is done", 40000);
  let l = await log();
  check(l.notify.length === 1 && l.notify[0].title === "Alice" && l.notify[0].body === "Rendez-vous à 18 h" && l.notify[0].conv === convId,
    `woken while closed, the page posts what came: « ${l.notify[0]?.title} · ${l.notify[0]?.body} », then is done`);
  check(!(await ev(`!!document.querySelector(".tabbar, .messages")`)), "nothing drawn in the background");

  // 2. Discreet: neither who nor what.
  await send("Page.navigate", { url: APP });
  await wait(`!!document.querySelector(".tabbar")`, "the app again");
  await ev(`window.__echo.client.setPrefs({ notifyLevel: "discreet" }).then(() => 1)`);
  await closePage();
  await alice.send(alice.convs[0].id, "Encore un message");
  await sleep(1000);
  await send("Page.navigate", { url: `${APP}#bg` });
  await until(async () => (await log()).done >= 2, "the second wake", 40000);
  l = await log();
  const d = l.notify.at(-1);
  check(l.notify.length === 2 && d.title === "Echo" && d.body === "Nouveau message", `discreet: « ${d.title} · ${d.body} »`);

  // 3. Events, the page open but hidden.
  await send("Page.navigate", { url: APP });
  await wait(`!!document.querySelector(".tabbar")`, "the app, for events");
  await ev(`window.__echo.client.setPrefs({ notifyLevel: "full" }).then(() => 1)`);
  const g = await alice.createGroupConv("Famille");
  const { fragment: gf } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
  await ev(`import("./src/proto.js").then(({ decodeInvite }) => window.__echo.client.acceptInvite(decodeInvite(${JSON.stringify(gf)}))).then(() => 1)`);
  await wait(`window.__echo.client.convs.find((c) => c.kind === "group")?.people?.length === 2`, "Bob in the group", 60000);
  await ev(hidden);
  const carol = await client("Carol");
  const { fragment: cf } = await alice.createInvite({ label: "Carol", groupConvId: g.id });
  await carol.acceptInvite(decodeInvite(cf));
  await until(async () => (await log()).notify.some((n) => n.body === "Carol a rejoint le groupe."), "Carol's join told to Bob", 60000);
  l = await log();
  const j = l.notify.find((n) => n.body === "Carol a rejoint le groupe.");
  check(j.title === "Famille", `a member joining: « ${j.title} · ${j.body} »`);
  const { fragment: df } = JSON.parse(await ev(`window.__echo.client.createInvite({ label: "Dave" }).then((r) => JSON.stringify(r))`));
  const dave = await client("Dave");
  await dave.acceptInvite(decodeInvite(df));
  await until(async () => (await log()).notify.some((n) => n.body === "Dave a accepté votre invitation"), "Dave's acceptance told to Bob", 60000);
  check(true, "an accepted invitation: « Dave · Dave a accepté votre invitation »");
  console.log("\nBG NOTIFY OK");
  await done(0);
} catch (e) {
  console.log("BG NOTIFY FAILED:", e.message);
  try { console.log(JSON.stringify(await log())); } catch {}
  console.log("page errors:", JSON.stringify(pageErrors.slice(-8)));
  try { console.log(JSON.stringify(await ev(`(() => { const c = window.__echo?.client; return c ? { prefs: c.prefs, perm: Notification.permission, vis: document.visibilityState, hash: location.hash, msgs: c.convs.map((x) => x.messages.slice(-3).map((m) => (m.from || "") + ":" + (m.text || m.key))) } : "no client"; })()`))); } catch (x) { console.log("debug failed", x.message); }
  await done(1);
}
