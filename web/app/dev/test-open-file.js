// Opening a received document in the Android app (Deno + headless Chrome, local relay; the app's bridge stubbed):
//   deno run -A --config bots/deno.json web/app/dev/test-open-file.js http://127.0.0.1:8800/app/
// Alice sends a PDF; in the app, one tap on "Open" hands its decrypted bytes to Android (in pieces), which
// opens it with the phone's PDF reader: the bytes arrive whole, with the file's name and type. A photo or a
// video opens large over the conversation ("Open with…" in the app), closed by a tap beside it, Escape or
// Android's back.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("OPEN FILE SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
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
setTimeout(() => { console.log("OPEN FILE FAILED: still running after 6 minutes"); done(1); }, 360000);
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
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  // The test turns the page's Content-Security-Policy off (to reach the local relay); the real app has no
  // "blob:" in connect-src, so fetching an object URL fails there: the same here.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const f = window.fetch; window.fetch = (u, ...a) => String(u?.url || u).startsWith("blob:") ? Promise.reject(new TypeError("Failed to fetch (blob: is not in connect-src)")) : f(u, ...a); }` });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.OC_APP = "android"; window.__file = { name: "", chunks: [], mime: null };
    window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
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
  // A small PDF, 700 KB (more than one piece through the bridge).
  const pdf = new Uint8Array(700 * 1024);
  const head = new TextEncoder().encode("%PDF-1.4\n");
  pdf.set(head);
  for (let i = head.length; i < pdf.length; i++) pdf[i] = (i * 31) & 255;
  await alice.sendFile(alice.convs[0].id, { bytes: pdf, name: "devis 2026.pdf", mime: "application/pdf" }, "Le devis");
  try { await wait(`[...document.querySelectorAll(".bubble.media > button")].some((b) => b.textContent === "Ouvrir" && !b.disabled)`, "the document, ready to open", 120000); } catch (x) { console.log(await ev(`[...document.querySelectorAll(".msg")].slice(-2).map((m) => m.outerHTML).join("\\n")`)); throw x; }
  await ev(`[...document.querySelectorAll(".bubble.media > button")].find((b) => b.textContent === "Ouvrir").click(), 1`);
  await wait(`window.__file.mime !== null`, "handed to Android", 60000);
  const got = await ev(`({ name: window.__file.name, mime: window.__file.mime, n: window.__file.chunks.length, b64: window.__file.chunks })`);
  const bytes = got.b64.map((c) => Uint8Array.from(atob(c), (x) => x.charCodeAt(0)));
  const all = new Uint8Array(bytes.reduce((a, b) => a + b.length, 0));
  let o = 0; for (const b of bytes) { all.set(b, o); o += b.length; }
  check(got.name === "devis 2026.pdf" && got.mime === "application/pdf", `Android gets its name and type (${got.name}, ${got.mime})`);
  check(got.n >= 2 && all.length === pdf.length && all.every((x, i) => x === pdf[i]), `the bytes arrive whole, in ${got.n} pieces`);
  check(await ev(`[...document.querySelectorAll(".bubble.media > button")].some((b) => b.textContent === "Ouvrir" && !b.disabled)`), "'Open' stays, to open it again");
  // A photo and a video: the viewer.
  const photo = Deno.readFileSync(new URL("../img/icon-512.png", import.meta.url));
  await alice.sendFile(alice.convs[0].id, { bytes: photo, name: "maison.png", mime: "image/png", w: 512, h: 512 }, "");
  await wait(`(document.querySelector(".att-link")?.href || "").startsWith("blob:")`, "the photo", 120000);
  await ev(`document.querySelector(".att-link").click(), 1`);
  await wait(`(document.querySelector(".viewer img")?.src || "").startsWith("blob:")`, "the photo, large", 5000);
  check(await ev(`[...document.querySelectorAll(".viewer button")].some((b) => b.textContent === "Ouvrir avec…")`), "a tap on a photo: large over the conversation, with 'Open with…' in the app");
  await ev(`document.querySelector(".viewer-stage").click(), 1`);
  check(await ev(`!document.querySelector(".viewer")`), "a tap beside it closes it");
  await ev(`document.querySelector(".att-link").click(), 1`);
  await wait(`!!document.querySelector(".viewer")`, "open again", 5000);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await wait(`!document.querySelector(".viewer")`, "closed by Escape", 3000);
  check(true, "Escape closes it");
  await ev(`document.querySelector(".att-link").click(), 1`);
  await wait(`!!document.querySelector(".viewer")`, "open again", 5000);
  check(await ev(`window.echoBack() === true && !document.querySelector(".viewer") && document.querySelector("main").className.includes("view-chat")`), "Android's back closes it, staying in the conversation");
  await alice.sendFile(alice.convs[0].id, { bytes: new Uint8Array(4096), name: "clip.mp4", mime: "video/mp4" }, "");
  await wait(`[...document.querySelectorAll(".bubble.media > button")].some((b) => b.textContent === "Lire la vidéo" && !b.disabled)`, "the video", 120000);
  await ev(`[...document.querySelectorAll(".bubble.media > button")].find((b) => b.textContent === "Lire la vidéo").click(), 1`);
  await wait(`(document.querySelector(".viewer video")?.src || "").startsWith("blob:")`, "the video, large", 30000);
  check(true, "a video plays large over the conversation");
  window_file_reset: {
    await ev(`window.__file = { name: "", chunks: [], mime: null }, 1`);
    await ev(`[...document.querySelectorAll(".viewer button")].find((b) => b.textContent === "Ouvrir avec…").click(), 1`);
    await wait(`window.__file.mime === "video/mp4"`, "the video handed to Android", 10000);
    check(true, "'Open with…' hands the video to Android");
  }
  await ev(`document.querySelector(".viewer-close").click(), 1`);
  check(await ev(`!document.querySelector(".viewer")`), "the close button closes it");
  console.log("\nOPEN FILE OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
