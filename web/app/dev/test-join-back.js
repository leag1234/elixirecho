// Answering an invitation, in the page (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-join-back.js http://127.0.0.1:8800/app/
// 1. Answered before the first message arrived (the app just opened from the SMS, the relays slow): the
//    answer waits for it, and the conversation opens at once (zero wait), the sender being offline.
// 2. The waiting screen (a group whose admin is offline) can be left: back arrow, system back, reload.
//    The invitation stayed in the tab and brought that screen back on every redraw (seen on a phone).
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("JOIN BACK SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("JOIN BACK SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=en", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
if (!target) { console.log("JOIN BACK FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 30000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(200); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("JOIN BACK FAILED: still running after 4 minutes"); done(1); }, 240000);
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const client = async (name) => { const c = new Client(mem(), {}); await c.init(); await c.setName(name); c.blobsOff = true; return c; };
// The first message of an invitation (subscription "peek") reaches the page late, as from slow relays.
const slowPeek = `(() => { const W = WebSocket; window.WebSocket = class extends W {
  set onmessage(f) { super.onmessage = f && ((e) => { const late = window.__peekDelay && typeof e.data === "string" && e.data.startsWith('["EVENT","peek"');
    if (late) setTimeout(() => f.call(this, e), window.__peekDelay); else f.call(this, e); }); }
  get onmessage() { return super.onmessage; } }; })();`;
const viewIs = (name) => `document.querySelector("main")?.className.split(" ")[0] === "view-${name}"`;
try {
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true }); // the local relay is not in the app's connect-src
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "en"); } catch {} ${slowPeek}` });

  // 1. Answered at once, the first message 3 s late: still zero wait.
  const alice = await client("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Nouvelle conversation" });
  alice.pool.close(); // offline from now on: only zero wait can open the conversation
  await send("Page.navigate", { url: APP + "manifest.json" });
  await wait(`document.readyState === "complete"`, "a page of the app");
  await ev(`sessionStorage.setItem("peekDelay", "3000"), 1`);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__peekDelay = Number(sessionStorage.getItem("peekDelay")) || 0;` });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "the invitation");
  check(!(await ev(`document.body.textContent.includes("Nouvelle conversation")`)), "the first message has not arrived yet");
  await ev(`(() => { document.getElementById("name").value = "Bob"; document.getElementById("reply").value = "👍"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(viewIs("chat"), "the conversation", 30000);
  const zw = await ev(`window.__echo.client.joins[0]?.zw === true && window.__echo.client.joins[0].status === "joined"`);
  check(zw, "answered before the first message came: the conversation opened at once, the sender offline");
  check(await ev(`document.body.textContent.includes("Nouvelle conversation") && document.body.textContent.includes("👍")`), "the first message and the answer are in it");
  await ev(`sessionStorage.removeItem("peekDelay"), 1`);

  // 2. The waiting screen can be left.
  const carol = await client("Carol");
  const g = await carol.createGroupConv("Famille");
  const { fragment: gf } = await carol.createInvite({ label: "Bob", groupConvId: g.id });
  carol.pool.close(); // the group's admin offline: Bob waits
  await send("Page.navigate", { url: "about:blank" }); // a new page load (a fragment alone does not reload)
  await wait(`location.href === "about:blank"`, "a blank page");
  await send("Page.navigate", { url: `${APP}#i=${gf}` });
  await wait(`!!document.querySelector("form.card button.primary")`, "the group invitation");
  await ev(`document.querySelector("form.card").requestSubmit(), 1`);
  await wait(`${viewIs("join")} && !!document.querySelector(".hint.pulse") && !!document.querySelector("header .back")`, "the waiting screen");
  check(!(await ev(`sessionStorage.length && Object.keys(sessionStorage).some((k) => k.startsWith("oc-invite"))`)), "the invitation is no longer kept in the tab");
  await ev(`document.querySelector("header .back").click(), 1`);
  await sleep(1500);
  await ev(`window.__echo.client.onChange?.(), 1`); // a redraw, as an incoming event makes
  await sleep(500);
  check(await ev(viewIs("home")), "the back arrow leaves the waiting screen, and it stays left after a redraw");
  await wait(`[...document.querySelectorAll("button.row.muted")].some((b) => b.textContent.includes("Carol"))`, "the waiting invitation in the list");
  await ev(`[...document.querySelectorAll("button.row.muted")].find((b) => b.textContent.includes("Carol")).click(), 1`);
  await wait(viewIs("join"), "the waiting screen again, from the list");
  check(await ev(`window.echoBack()`) === true, "the system back button is handled");
  await sleep(1000);
  check(await ev(viewIs("home")), "the system back button leaves it too");
  await send("Page.reload");
  await sleep(1500);
  await wait(`!!document.querySelector("main")`, "the app again");
  await sleep(1500);
  check(await ev(viewIs("home")), "after a reload, the list (not the waiting screen)");
  console.log("JOIN BACK OK");
  await done(0);
} catch (e) {
  console.log("JOIN BACK FAILED:", e.message);
  console.log(await ev(`JSON.stringify({ view: document.querySelector("main")?.className, joins: window.__echo?.client?.joins?.map((j) => ({ s: j.status, zw: j.zw, hello: !!j.hello, k: !!j.hello?.k })), peeks: [...(window.__echo?.client?.peeks?.values() || [])].map((p) => !!p.hello), text: document.body.innerText.slice(0, 400) })`));
  await done(1);
}
