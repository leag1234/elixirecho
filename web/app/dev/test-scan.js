// In-app QR scanner, end to end (Deno + headless Chrome):
//   deno run -A --config bots/deno.json web/app/dev/test-scan.js http://127.0.0.1:8800/app/
// Alice (Deno) makes a real invitation; its QR code is Chrome's fake camera. Bob's Echo scans it with
// the in-app scanner and must land on the invitation with Alice's message, camera off. Then the same
// without a QR decoder (iPhone, /e/OS today): the scanner says so and a pasted SMS text opens it.
// Env: NODETECT=1 runs only the second part, SHOT=file.png saves the scanner screen at phone size.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const SP = await Deno.makeTempDir();
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const alice = new Client(mem(), {});
await alice.init(); await alice.setName("Alice");
const { fragment } = await alice.createInvite({ label: "Bob", text: "Bonjour depuis un QR" });
const link = `${APP}#i=${fragment}`;
console.log("link", link.length, "chars");
// QR code -> 640x480 grey frames (y4m) for Chrome's fake camera.
const qrcode = new Function(Deno.readTextFileSync(new URL("../vendor/qrcode-generator-1.4.4.js", import.meta.url)) + "; return qrcode;")();
const qr = qrcode(0, "M"); qr.addData(link); qr.make();
const n = qr.getModuleCount(), W = 640, H = 480, k = Math.floor(400 / (n + 8)), size = k * (n + 8), ox = (W - size) / 2 | 0, oy = (H - size) / 2 | 0;
const Y = new Uint8Array(W * H).fill(90);
for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
  const r = Math.floor(y / k) - 4, c = Math.floor(x / k) - 4;
  Y[(oy + y) * W + ox + x] = r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c) ? 10 : 245;
}
const UV = new Uint8Array(W * H / 4).fill(128);
const frames = [new TextEncoder().encode(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)];
for (let i = 0; i < 10; i++) frames.push(new TextEncoder().encode("FRAME\n"), Y, UV, UV);
const y4m = `${SP}/qr.y4m`;
Deno.writeFileSync(y4m, new Uint8Array(await new Blob(frames).arrayBuffer()));

const chrome = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("SCAN SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${y4m}`, "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout: " + what); };
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); Deno.removeSync(SP, { recursive: true }); } catch {} Deno.exit(code); };
// Runs this file again for one of its other parts.
const runPart = (env) => new Deno.Command(Deno.execPath(), { args: ["run", "-A", "--config", new URL("../../../bots/deno.json", import.meta.url).pathname, new URL(import.meta.url).pathname, APP], env }).output(); // OC_TEST_RELAY is inherited
try {
// Local test relay (tools/test-relay.js): the page gets its address before any of its scripts run, and
  // its CSP (which only allows secure relays) is bypassed for this test browser only.
  const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
  if (TEST_RELAY) {
    await send("Page.enable");
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  const NODETECT = !!Deno.env.get("NODETECT");
  if (NODETECT) { await send("Page.enable"); await send("Page.addScriptToEvaluateOnNewDocument", { source: "delete window.BarcodeDetector; delete Window.prototype.BarcodeDetector;" }); }
  // STALL: a phone that refuses to play the camera (seen on a Blackview): the picture stays black until a tap.
  const STALL = !!Deno.env.get("STALL");
  if (STALL) { await send("Page.enable"); await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__block = true;
    const realPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { if (window.__block) { this.pause(); return Promise.reject(new DOMException("blocked", "NotAllowedError")); } return realPlay.call(this); };
    document.addEventListener("playing", (e) => { if (window.__block) e.target.pause(); }, true);
    navigator.mediaDevices.getUserMedia = async () => { const c = document.createElement("canvas"); c.width = 64; c.height = 64; const g = c.getContext("2d"); setInterval(() => { g.fillStyle = "#" + (100 + Math.floor(Math.random() * 800)); g.fillRect(0, 0, 64, 64); }, 100); return c.captureStream(10); };` }); }
  await send("Page.navigate", { url: APP });
  await wait(`!!document.getElementById("name")`, "onboarding");
  console.log("BarcodeDetector:", await ev(`("BarcodeDetector" in window) ? BarcodeDetector.getSupportedFormats().then(f => f.join(",")) : "absent"`));
  // Chrome on Linux has no QR decoder: only the part without one can run there.
  if (!NODETECT && !STALL && !(await ev(`"BarcodeDetector" in window`))) {
    const fallback = new TextDecoder().decode((await runPart({ NODETECT: "1" })).stdout).includes("SCAN FALLBACK OK");
    console.log(fallback ? "SCAN OK (this Chrome has no QR decoder: only the pasted link is checked)" : "SCAN FAILED (fallback)");
    await done(fallback ? 0 : 1);
  }
  await ev(`(() => { const i = document.getElementById("name"); i.value = "Bob"; i.form.requestSubmit(); return 1; })()`);
  await wait(`!!document.querySelector('button[aria-label="Scanner un code"]')`, "home with scan button");
  await ev(`document.querySelector('button[aria-label="Scanner un code"]').click(), 1`);
  await wait(`!!document.querySelector(".scan-video, .notice")`, "scanner view");
  if (Deno.env.get("SHOT")) {
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 150));
    const shot = await send("Page.captureScreenshot", { format: "png" });
    Deno.writeFileSync(Deno.env.get("SHOT"), Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0)));
  }
  console.log("scanner:", await ev(`document.querySelector("main").innerText.replace(/\\n+/g, " | ").slice(0, 200)`));
  if (STALL) {
    await wait(`!!document.querySelector(".scan-start")`, "the tap-to-start button on a stalled camera", 10000);
    if (Deno.env.get("SHOT")) { const shot = await send("Page.captureScreenshot", { format: "png" }); Deno.writeFileSync(Deno.env.get("SHOT"), Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))); }
    await ev(`window.__block = false; document.querySelector(".scan-start").click(), 1`);
    await wait(`!document.querySelector(".scan-start") && !document.querySelector(".scan-video").paused`, "the camera plays after the tap", 10000);
    console.log("SCAN STALL OK");
    await done(0);
  }
  if (NODETECT) {
    await wait(`document.body.innerText.includes("ne sait pas encore lire")`, "no-decoder message");
    await ev(`(() => { const i = document.getElementById("scanpaste"); i.value = ${JSON.stringify("Rejoins-moi : " + link)}; i.form.requestSubmit(); return 1; })()`);
  }
  await wait(`document.body.innerText.includes("Bonjour depuis un QR")`, "invitation opened from the QR", 40000);
  const camOff = await ev(`!document.querySelector(".scan-video")`);
  console.log("after scan:", await ev(`document.querySelector("main").innerText.replace(/\\n+/g, " | ").slice(0, 200)`), "| camera released:", camOff);
  if (!camOff) throw new Error("scanner still shown");
  if (NODETECT) { console.log("SCAN FALLBACK OK"); await done(0); }
  console.log("scan with the browser's decoder: ok");
  try { proc.kill(); } catch {}
  const child = await runPart({ NODETECT: "1" });
  const out = new TextDecoder().decode(child.stdout);
  console.log(out.trim().split("\n").slice(-2).join("\n"));
  const stall = new TextDecoder().decode((await runPart({ STALL: "1" })).stdout);
  console.log(stall.trim().split("\n").slice(-1).join("\n"));
  const ok = out.includes("SCAN FALLBACK OK") && stall.includes("SCAN STALL OK");
  console.log(ok ? "SCAN OK" : "SCAN FAILED (fallback or stalled camera)");
  await done(ok ? 0 : 1);
} catch (e) { console.log("SCAN FAILED", e.message, await ev(`document.body.innerText.slice(0, 400)`)); await done(1); }
