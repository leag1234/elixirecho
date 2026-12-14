// Sending a photo from a phone (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-attach.js http://127.0.0.1:8800/app/
// Bob, on a phone, in a conversation with Alice: the attach menu offers "Camera" first (it opens the
// camera app: an <input capture>, MainActivity.takePhoto in the Android app). Then a photo is chosen:
// something shows at once, then the photo itself with a spinner while it uploads.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const PHOTO = new URL("../img/icon-192.png", import.meta.url).pathname;
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("ATTACH SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map(); const choosers = [];
let blockFiles = false; // the file servers refuse everything (a phone whose line drops)
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
  if (m.method === "Page.fileChooserOpened") choosers.push(m.params);
  if (m.method === "Fetch.requestPaused") ws.send(JSON.stringify({ id: 900000 + Math.floor(Math.random() * 99999), method: blockFiles ? "Fetch.failRequest" : "Fetch.continueRequest", params: blockFiles ? { requestId: m.params.requestId, errorReason: "ConnectionFailed" } : { requestId: m.params.requestId } }));
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return Date.now() - t; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob" });
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  // A phone that is not Android (no install screen): an iPhone.
  await send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat") && !!document.querySelector("button.attach")`, "the conversation, once Alice's app answered", 90000);

  await send("DOM.enable"); await send("DOM.getDocument", { depth: 0 });
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  await ev(`document.querySelector("button.attach").click(), 1`);
  await wait(`[...document.querySelectorAll(".tiles .tile")].length > 0`, "attach menu");
  const tiles = await ev(`[...document.querySelectorAll(".tiles .tile")].map((b) => b.innerText.trim())`);
  check(tiles[0] === "Caméra", `attach menu: Camera first (${tiles.join(" · ")})`);
  // As a finger: a file chooser opens only from a user gesture.
  await send("Runtime.evaluate", { expression: `[...document.querySelectorAll(".tiles .tile")][0].click(), 1`, userGesture: true });
  await wait(`true`, "");
  for (let i = 0; i < 40 && !choosers.length; i++) await new Promise((r) => setTimeout(r, 100));
  // The very input that opened the chooser (the screen is drawn again meanwhile).
  const node = await send("DOM.resolveNode", { backendNodeId: choosers[0]?.backendNodeId });
  const input = (await send("Runtime.callFunctionOn", { objectId: node?.object?.objectId, functionDeclaration: "function () { return { capture: this.getAttribute('capture'), accept: this.accept }; }", returnByValue: true }))?.result?.value || {};
  check(choosers.length === 1 && input.capture === "environment" && input.accept === "image/*", `Camera opens the camera (capture="${input.capture}", accept="${input.accept}")`);

  // A photo chosen: something at once, then the photo itself with a spinner.
  const t0 = Date.now();
  await send("DOM.setFileInputFiles", { files: [PHOTO], backendNodeId: choosers[0].backendNodeId });
  const first = await wait(`!!document.querySelector(".msg.preparing, .att-link.uploading, .att-img")`, "something on screen after choosing", 5000);
  check(first < 1500, `something shows at once (${first} ms)`);
  await wait(`(document.querySelector(".att-link .att-img")?.src || "").startsWith("blob:")`, "the photo itself", 10000);
  check(true, `the photo itself shows (from this phone) ${Date.now() - t0} ms after choosing`);
  const during = await ev(`({ uploading: !!document.querySelector(".att-link.uploading"), note: document.querySelector(".att-note")?.textContent || "" })`);
  console.log("     while it goes:", JSON.stringify(during));
  // Uploading goes to the public file servers: either it went, or it says it did not; never stuck.
  await wait(`!document.querySelector(".att-link.uploading")`, "upload finished or failed", 90000);
  const after = await ev(`({ failed: !!document.querySelector(".failed-note"), src: (document.querySelector(".att-link .att-img")?.src || "").slice(0, 5) })`);
  console.log(`     after: ${after.failed ? "not sent (file servers refused): said so" : "sent"}, image ${after.src}`);

  // A bigger file (over 1 MB: one server at a time) while the line is down: it says so, and "Not sent,
  // tap to try again" sends it again for real, showing how far it got.
  const big = await Deno.makeTempFile({ suffix: ".bin" });
  Deno.writeFileSync(big, new Uint8Array(1_200_000).map((_, i) => (i * 7919 + Date.now()) & 255));
  await send("Fetch.enable", { patterns: [{ urlPattern: "*nostr.download*" }, { urlPattern: "*yakihonne*" }] });
  blockFiles = true;
  choosers.length = 0;
  await ev(`document.querySelector("button.attach").click(), 1`);
  await wait(`[...document.querySelectorAll(".tiles .tile")].some((b) => b.innerText.trim() === "Fichier")`, "attach menu");
  await send("Runtime.evaluate", { expression: `[...document.querySelectorAll(".tiles .tile")].find((b) => b.innerText.trim() === "Fichier").click(), 1`, userGesture: true });
  for (let i = 0; i < 40 && !choosers.length; i++) await new Promise((r) => setTimeout(r, 100));
  await send("DOM.setFileInputFiles", { files: [big], backendNodeId: choosers[0].backendNodeId });
  await wait(`[...document.querySelectorAll("button.failed-note")].some((b) => b.textContent.includes("touchez pour réessayer"))`, "failed upload with a retry button", 60000);
  const failedMsg = await ev(`(() => { const li = [...document.querySelectorAll("li.msg")].pop(); return { open: [...li.querySelectorAll("button")].some((b) => /Ouvrir|Lire/.test(b.textContent)), note: li.querySelector(".att-note")?.textContent || "" }; })()`);
  check(!failedMsg.open, `failed: nothing to open, it says why (${failedMsg.note.slice(0, 70)}…)`);
  blockFiles = false;
  let seen = "";
  const watcher = setInterval(async () => { const n = await ev(`document.querySelector("li.msg:last-of-type .att-note")?.textContent || ""`); if (/\d+ %/.test(n)) seen = n; }, 150);
  await ev(`[...document.querySelectorAll("button.failed-note")].pop().click(), 1`);
  await wait(`(() => { const li = [...document.querySelectorAll("li.msg")].pop(); return !li.querySelector(".failed-note") && [...li.querySelectorAll("button")].some((b) => /Ouvrir/.test(b.textContent)); })()`, "sent after trying again", 120000);
  clearInterval(watcher);
  check(true, `tap to try again: sent${seen ? `, progress shown ("${seen}")` : ""}`);
  check(!!seen, "progress shown while it goes");
  console.log("\nATTACH OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  try { console.log((await ev(`document.querySelector("main")?.innerText.slice(0, 300)`)) || ""); } catch {}
  await done(1);
}
