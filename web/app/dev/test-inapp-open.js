// Opened in another app's built-in browser (Instagram on Android): the "open in my browser" button keeps the
// whole address, "&" included (#i=…&c=…). Deno + headless Chrome:
//   deno run -A web/app/dev/test-inapp-open.js http://127.0.0.1:8800/app/
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const chrome = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("INAPP SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
if (!target) { console.log("INAPP FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
try {
  await send("Page.enable");
  // Built-in browsers often have no service worker: the page that offers the real browser is shown then.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `delete Navigator.prototype.serviceWorker; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel 5; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 Instagram 400.0.0.0.0 Android" });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  const hash = "#i=AbCdEfGh_ij-KL&c=0123456789abcdef0123456789abcdef";
  await send("Page.navigate", { url: APP + hash });
  await wait(`!!document.getElementById("open")`, "the 'open in my browser' page");
  const href = await ev(`document.getElementById("open").getAttribute("href")`);
  check(href.includes(`/app/${hash}#Intent;`), `the link keeps the whole address, "&" included (${href})`);
  console.log("INAPP OK");
  await done(0);
} catch (e) { console.log("INAPP FAILED", e.message); await done(1); }
