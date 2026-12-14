// Runs web/app/dev/selftest.html in headless Chrome and reports its result (Deno, no dependency: talks to
// Chrome through the DevTools protocol).
//   deno run --allow-run --allow-net --allow-env --allow-read --allow-write tools/selftest-headless.js http://127.0.0.1:8799/app/dev/selftest.html
// Chrome: $CHROME, else the usual install paths (macOS, Linux).
const url = Deno.args[0];
const TIMEOUT_MS = Number(Deno.env.get("SELFTEST_TIMEOUT_MS") || 900000);
const candidates = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
const chrome = candidates.find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("SELFTEST SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, {
  args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=IntensiveWakeUpThrottling",
    "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", ...(Deno.env.get("CI") ? ["--no-sandbox"] : []), "about:blank"],
  stdout: "null", stderr: "null",
}).spawn();
const finish = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { await Deno.remove(profile, { recursive: true }); } catch {} Deno.exit(code); };
let target;
for (let i = 0; i < 50 && !target; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {}
}
if (!target) { console.log("SELFTEST FAILED: Chrome did not start"); await finish(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
// A headless page counts as hidden: its timers would be slowed down (and the relays' latency with them).
// Some relays turn away a browser that calls itself "HeadlessChrome": present the ordinary name.
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
await send("Network.setUserAgentOverride", { userAgent: String(version["User-Agent"]).replace("HeadlessChrome", "Chrome") });
await send("Page.bringToFront");
await send("Emulation.setFocusEmulationEnabled", { enabled: true });
// Local test relay (tools/test-relay.js): the page gets its address before any of its scripts run, and
// its CSP (which only allows secure relays) is bypassed for this test browser only.
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
if (TEST_RELAY) {
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
}
await send("Page.navigate", { url });
const t0 = Date.now();
let last = "";
while (Date.now() - t0 < TIMEOUT_MS) {
  await new Promise((r) => setTimeout(r, 2000));
  const r = await send("Runtime.evaluate", { expression: "document.body ? document.body.innerText : ''", returnByValue: true });
  const text = r?.result?.value || "";
  const lines = text.trim().split("\n");
  if (lines.at(-1) !== last) { last = lines.at(-1); if (Deno.env.get("VERBOSE")) console.log(last); }
  if (/\bALL OK\b/.test(text)) { console.log(lines.slice(-3).join("\n")); console.log("SELFTEST OK"); await finish(0); }
  if (/\bFAILED\b/.test(text)) { console.log(text.slice(-2000)); console.log("SELFTEST FAILED"); await finish(1); }
}
console.log(`SELFTEST FAILED: timeout, last line: ${last}`);
await finish(1);
