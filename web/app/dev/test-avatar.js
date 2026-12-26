// A photo as one's avatar (Deno + headless Chrome, local relay; the app's bridge stubbed):
//   deno run -A --config bots/deno.json web/app/dev/test-avatar.js http://127.0.0.1:8800/app/
// In "Profile and settings", "Photo" takes a picture; it becomes 64 px, 16 colours, 1.5 KB at most, and
// reaches the people of the conversations that exist already (in a message, no file server). An emoji
// chosen later by the other person shows here too, in the same conversation.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("AVATAR SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return Date.now() - t; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("AVATAR FAILED: still running after 6 minutes"); done(1); }, 360000);
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How far from the bottom the open conversation is (0: the latest message is on screen, at the bottom).
const gap = () => ev(`(() => { const l = document.querySelector(".messages"); return l ? Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) : -1; })()`);
const home = async () => { await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list"); };
const openConv = async (name) => {
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes(${JSON.stringify(name)})).click(), 1`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation");
};
try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob" });
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  }
  // The test turns the page's Content-Security-Policy off (to reach the local relay); the real app has no
  // "blob:" in connect-src, so fetching an object URL fails there: the same here.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const f = window.fetch; window.fetch = (u, ...a) => String(u?.url || u).startsWith("blob:") ? Promise.reject(new TypeError("Failed to fetch (blob: is not in connect-src)")) : f(u, ...a); }` });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.OC_APP = "android"; window.__file = { name: "", chunks: [], mime: null };
    window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
      if (k === "frontCamera") { window.__front = a[0]; return; }
      if (k === "fileStart") { window.__file = { name: a[0], chunks: [], mime: null }; return true; }
      if (k === "fileChunk") { window.__file.chunks.push(a[0]); return true; }
      if (k === "fileOpen") { window.__file.mime = a[0]; return; }
      if (k === "allContacts") { setTimeout(() => window.EchoAndroidDone(a[0], "[]"), 50); return; }
      return ({ pushDistributors: "[]", pushState: "{}", updateInfo: "{}", contactsAllowed: false, notificationsAllowed: true, transferMark: "" })[k] ?? "";
    } });` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(300);
  const conv = () => alice.convs[0];
  // Profile and settings: "Photo".
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".me-btn")`, "the list");
  await ev(`document.querySelector(".me-btn").click(), 1`);
  await wait(`!!document.querySelector(".photo-pick")`, "the Photo tile");
  check(await ev(`document.querySelector(".photo-pick").innerText.trim() === "Photo"`), "the tile says 'Photo'");
  // The tile offers a selfie (the front camera) or a photo of the phone.
  await ev(`document.querySelector(".photo-pick").click(), 1`);
  const ways = await ev(`[...document.querySelectorAll(".photo-ways button")].map((b) => b.textContent)`);
  check(ways.includes("Prendre un selfie") && ways.includes("Choisir une photo"), `"Photo": ${ways.join(" · ")}`);
  await ev(`(() => { const i = document.querySelector(".card.profile input[capture=user]"); i.click = () => { window.__selfieOpened = true; }; [...document.querySelectorAll(".photo-ways button")].find((b) => b.textContent === "Prendre un selfie").click(); return 1; })()`);
  check(await ev(`window.__front === true && window.__selfieOpened === true`), "a selfie: the camera, asked for the front one");
  await send("DOM.enable");
  const doc = await send("DOM.getDocument", { depth: -1 });
  const node = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: ".card.profile input[type=file]:not([capture])" });
  await send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [new URL("../img/icon-512.png", import.meta.url).pathname] });
  await wait(`!!document.querySelector(".crop-dialog")`, "the photo crop");
  await ev(`document.querySelector(".crop-actions .primary").click(), 1`);
  await wait(`!!document.querySelector(".profile-head .avatar.photo img")`, "the photo, made small", 20000);
  const bytes = await ev(`atob(document.querySelector(".profile-head .avatar.photo img").src.split(",")[1]).length`);
  check(bytes > 100 && bytes <= 1536, `the photo is made small: ${bytes} bytes`);
  await ev(`[...document.querySelectorAll(".card.profile button")].find((b) => b.textContent === "Enregistrer").click(), 1`);
  await wait(`!!document.querySelector(".me-btn .avatar.photo") || !!document.querySelector(".profile-head .avatar.photo")`, "saved", 5000);
  // Alice sees it in the conversation that existed before.
  for (let i = 0; i < 100 && !conv().people?.some((p) => !p.me && String(p.avatar).startsWith("data:image/png;base64,")); i++) await sleep(300);
  const seen = conv().people.find((p) => !p.me);
  check(String(seen?.avatar).startsWith("data:image/png;base64,"), "it reaches the other person, in the conversation that existed before");
  // Alice chooses an emoji: this screen shows it in the same conversation.
  await alice.setProfile({ name: "Alice", avatar: "🦊", photo: null });
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the list");
  await wait(`[...document.querySelectorAll("main button.row .avatar")].some((a) => a.textContent === "🦊")`, "her new emoji", 60000);
  check(true, "an emoji chosen later shows in the existing conversation too");
  console.log("\nAVATAR OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
