// Browser → app on a real phone, the way people do it (Deno, adb):
//   deno run -A --config bots/deno.json web/app/dev/test-transfer-android.js <serial> <ssh host | -> [site]
// Alice (Deno) invites Bob and keeps her phone off. On the phone: Bob opens the invitation in the default
// browser, answers, taps "Install the app" (a real tap). The very file the browser downloaded is installed
// (as Android's installer would), then the app is opened as from the installer ("Open"). The app must
// show Alice's message, without asking anything (it checks with the browser, which sends it straight back); then Alice's
// answer arrives there, and the browser says it is all in the app.
// It wipes Echo on that phone: the app is uninstalled first, and the browser's Echo data and cached code
// are deleted (nothing else of the browser). site: where the browser side runs, default
// https://elixirecho.org/app/; http://localhost:8800/app/ with `adb reverse tcp:8800 tcp:8800` (and an ssh
// -R tunnel to the host) tries a local build before it is published (its echo.apk next to the app).
// The app is read with uiautomator (a release build has no inspectable WebView). Stops after 10 minutes.
import { Client } from "../src/proto.js";
const [SERIAL, HOST, SITE = "https://elixirecho.org/app/"] = Deno.args;
const PKG = "io.github.leag1234.echo";
const ORIGIN = new URL(SITE).origin;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = async (cmd, args) => new TextDecoder().decode((await new Deno.Command(cmd, { args }).output()).stdout).trim();
const LOCAL = HOST === "-";
const adb = (...a) => (LOCAL ? run("adb", ["-s", SERIAL, ...a]) : run("ssh", [HOST, "adb", "-s", SERIAL, ...a]));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
let stepName = "start";
const until = async (p, what, ms = 60000) => { stepName = what; const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(800); } };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const tunnels = [];
const done = (code) => { tunnels.forEach((p) => { try { p.kill(); } catch {} }); Deno.exit(code); };
setTimeout(() => { console.log(`TRANSFER ANDROID FAILED: still running after 10 minutes (at: ${stepName})`); done(1); }, 600000);

async function tunnel(socket) {
  const port = 9700 + Math.floor(Math.random() * 250);
  await adb("forward", `tcp:${port}`, `localabstract:${socket}`);
  if (LOCAL) return port;
  tunnels.push(new Deno.Command("ssh", { args: ["-N", "-o", "ExitOnForwardFailure=yes", "-L", `${port}:127.0.0.1:${port}`, HOST], stdout: "null", stderr: "null" }).spawn());
  await sleep(2500);
  return port;
}
// One DevTools page of the browser; every call answers within 20 s (a paused page does not answer).
async function page(port, pick, what, ms = 45000) {
  let t;
  await until(async () => { try { t = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json()).filter((x) => x.type === "page").find(pick); } catch {} return !!t; }, what, ms);
  try { await fetch(`http://127.0.0.1:${port}/json/activate/${t.id}`, { signal: AbortSignal.timeout(5000) }); } catch {} // a tab in the background is frozen
  await sleep(1000);
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
  const ev = (expr) => send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }).then((r) => r?.result?.value);
  const tap = async (sel) => { // a trusted tap, as a finger
    const r = await ev(`(() => { const e = [...document.querySelectorAll("button, a")].find((x) => ${sel}.test(x.textContent)); if (!e) return null; e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    if (!r) throw new Error("nothing to tap: " + sel);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
  };
  return { ev, tap, close: () => ws.close() };
}
const closeEchoTabs = async (port) => {
  try { for (const t of (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json())) if (t.type === "page" && t.url.startsWith(ORIGIN)) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`, { signal: AbortSignal.timeout(5000) }); } catch {}
};
// What the app shows, read through the accessibility tree.
const screenText = async () => {
  await adb("shell", "uiautomator", "dump", "/sdcard/echo-ui.xml");
  const xml = await adb("shell", "cat", "/sdcard/echo-ui.xml");
  return [...xml.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((m) => m[1]).join(" | ").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
};
const front = async () => (await adb("shell", "dumpsys", "activity", "activities")).match(/topResumedActivity=\S+ \S+ (\S+)\//)?.[1] || "";

try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob, réponds-moi" });
  const held = []; const realOnEvent = alice.onEvent.bind(alice); alice.onEvent = async (e) => { held.push(e); };

  // A phone that never had Echo.
  console.log("uninstall:", await adb("uninstall", PKG)); // "Failure" when not installed: fine
  await adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  await adb("shell", "wm", "dismiss-keyguard");
  const bport = await tunnel("chrome_devtools_remote");
  await closeEchoTabs(bport);
  const browser = (await adb("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", "https://example.org")).split("\n").pop().split("/")[0];
  await adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `${ORIGIN}/robots.txt`, "-p", browser);
  const clean = await page(bport, (t) => t.url.startsWith(`${ORIGIN}/robots.txt`), "a page of the site");
  let left = 1;
  for (let i = 0; i < 5 && left; i++) {
    if (i) await sleep(1500);
    left = await clean.ev(`(async () => { localStorage.clear(); for (const k of await caches.keys()) await caches.delete(k); for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const d of await indexedDB.databases()) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; }); return (await indexedDB.databases()).length; })()`);
  }
  clean.close(); await closeEchoTabs(bport);
  check(left === 0, "browser: no Echo data left");
  const before = new Set((await adb("shell", "ls", "/sdcard/Download")).split("\n"));

  // 1. Bob answers in the browser and taps "Install the app".
  await adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'${SITE}#i=${fragment}'`, "-p", browser);
  const tab = await page(bport, (t) => t.url.startsWith(SITE), "the invitation in the browser");
  await until(async () => await tab.ev(`!!document.getElementById("reply") && document.body.innerText.includes("Coucou Bob")`), "invitation read");
  await tab.ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut Alice, ici le navigateur"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await until(async () => await tab.ev(`[...document.querySelectorAll("button")].some((b) => /Installer l'app/.test(b.textContent))`), "install screen after the reply");
  const t0 = Date.now();
  await tab.tap(`/Installer l'app/`);
  let file = "";
  await until(async () => { file = (await adb("shell", "ls", "/sdcard/Download")).split("\n").find((f) => !before.has(f) && /^echo.*\.apk$/.test(f) ) || ""; return !!file; }, "echo.apk downloaded (a download warning on screen?)", 60000);
  console.log(`browser: ${file} downloaded ${Math.round((Date.now() - t0) / 100) / 10} s after the tap`);
  await until(async () => (await tab.ev(`document.body.innerText`) || "").includes("continue dans l'app Echo"), "browser: says it continues in the app", 20000);
  check(true, "browser: says the conversation continues in the app");
  tab.close();

  // 2. That very file installed, then "Open".
  await sleep(2000); // the download finished writing
  const local = `/tmp/echo-transfer-${Date.now()}.apk`;
  if (LOCAL) await run("adb", ["-s", SERIAL, "pull", `/sdcard/Download/${file}`, local]);
  else await run("ssh", [HOST, "adb", "-s", SERIAL, "pull", `'/sdcard/Download/${file}'`, local]);
  console.log("install:", LOCAL ? await run("adb", ["-s", SERIAL, "install", local]) : await run("ssh", [HOST, "adb", "-s", SERIAL, "install", local]));
  await adb("shell", "rm", `'/sdcard/Download/${file}'`);
  await adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let shown = "";
  await until(async () => { shown = await screenText(); return shown.includes("Coucou Bob, réponds-moi"); }, "app: Alice's message", 90000);
  check(!/Comment vos amis|Votre prénom/.test(shown), "app: opens on Alice's message, nothing asked");
  check((await front()) === PKG, "app: back in front (the browser confirmed the transfer and sent it back)");
  console.log("app shows:", shown.slice(0, 200));

  // 3. Alice comes back; her answer reaches the app.
  alice.onEvent = realOnEvent;
  for (const e of held) alice.enqueue(() => realOnEvent(e));
  await alice.resubscribe();
  await until(() => alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice, ici le navigateur")), "Alice gets Bob's answer", 120000);
  await alice.send(alice.convs[0].id, "Bien reçu dans l'app");
  await until(async () => (await screenText()).includes("Bien reçu dans l'app"), "app: Alice's answer", 120000);
  check(true, "app: Alice's answer arrives");

  // 4. The browser knows.
  await adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", SITE, "-p", browser);
  const after = await page(bport, (t) => t.url.startsWith(SITE), "the site again");
  await until(async () => (await after.ev(`document.body.innerText`) || "").includes("Vos conversations sont dans l'app Echo"), "browser: all in the app", 30000);
  check(true, "browser: says the conversations are in the app");
  await adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  console.log("TRANSFER ANDROID OK");
  done(0);
} catch (e) { console.log("TRANSFER ANDROID FAILED", e.message); try { console.log("screen:", (await screenText()).slice(0, 300)); } catch {} done(1); }
