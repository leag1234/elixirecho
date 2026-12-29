// Browser → app, with nothing to do for the person (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-transfer.js http://127.0.0.1:8800/app/
// Bob answers Alice's invitation in his phone's browser and taps "Install the app": the browser writes its
// state into the APK it downloads (transfer.js). The test reads that very file, starts "the app" (a Chrome
// whose Android bridge returns what MainActivity.transferMark reads from the installed APK) and checks:
// the app asks the browser of this phone to confirm it made this transfer (a one-time code, sent back by
// the browser), then opens on the conversation without asking anything; the browser keeps still, then says
// it is all in the app; the same APK a second time takes nothing; a mark the browser did not make (a
// copy of the APK with someone else's state in it) takes nothing; Alice's answer reaches the app.
// Needs an APK next to the app (web/echo.apk): copied from android/build/ for the test if missing.
import { Client } from "../src/proto.js";
import { readMark } from "../src/transfer.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const root = new URL("../../", import.meta.url).pathname; // web/
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("TRANSFER SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
let placedApk = false;
try { Deno.statSync(`${root}echo.apk`); } catch {
  let built;
  try { built = [...Deno.readDirSync(`${root}../android/build`)].find((f) => /^echo-.*\.apk$/.test(f.name)); } catch {} // no build folder at all
  if (!built) { console.log("TRANSFER SKIPPED: no APK (tools/build-android.sh)"); Deno.exit(0); }
  Deno.copyFileSync(`${root}../android/build/${built.name}`, `${root}echo.apk`);
  placedApk = true;
}
const UA = "Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const stub = (mark) => `window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
  if (k === "transferMark") return ${JSON.stringify(mark)};
  if (k === "openInBrowser") { window.__opened = [...(window.__opened || []), a[0]]; return ""; }
  return ({ pushDistributors: "[]", pushState: "{}", updateInfo: "{}", contactsAllowed: false, notificationsAllowed: false })[k] ?? "";
} });`;
const procs = [], dirs = [], usedPorts = new Set();
async function chrome({ mark = null, downloads = null } = {}) {
  const profile = await Deno.makeTempDir(); dirs.push(profile);
  let port; do port = 9300 + Math.floor(Math.random() * 600); while (usedPorts.has(port)); usedPorts.add(port); // one per Chrome
  procs.push(new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn());
  let target, version;
  for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch {} }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  const navs = []; // where the page tried to go (an intent: URL opens the app on a phone)
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === "Page.frameRequestedNavigation") navs.push(m.params.url); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
  const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error(`timeout: ${what} | ${(await ev(`document.querySelector("main")?.innerText || ""`))?.replace(/\n+/g, " | ").slice(0, 200)}`); };
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  if (mark !== null) await send("Page.addScriptToEvaluateOnNewDocument", { source: stub(mark) });
  await send("Emulation.setUserAgentOverride", { userAgent: UA });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  if (downloads) { // downloads land there (browser-wide setting, through the browser target)
    const bws = new WebSocket(version.webSocketDebuggerUrl); await new Promise((r) => { bws.onopen = r; });
    await new Promise((r) => { bws.onmessage = r; bws.send(JSON.stringify({ id: 1, method: "Browser.setDownloadBehavior", params: { behavior: "allow", downloadPath: downloads } })); });
  }
  return { send, ev, wait, navs, text: () => ev(`document.querySelector("main")?.innerText || ""`) };
}
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => {
  for (const p of procs) { try { p.kill(); } catch {} }
  await new Promise((r) => setTimeout(r, 300));
  for (const d of dirs) { try { Deno.removeSync(d, { recursive: true }); } catch {} }
  if (placedApk) { try { Deno.removeSync(`${root}echo.apk`); } catch {} }
  Deno.exit(code);
};
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };

let step = "start";
try {
  // Alice invites Bob, then her phone is off: Bob's answer waits for her.
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob, c'est Alice" });
  const held = []; const realOnEvent = alice.onEvent.bind(alice); alice.onEvent = async (e) => { held.push(e); };

  // 1. Bob, in his phone's browser: reads, answers, taps "Install the app".
  step = "browser";
  const dl = await Deno.makeTempDir(); dirs.push(dl);
  const browser = await chrome({ downloads: dl });
  await browser.send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await browser.wait(`!!document.getElementById("reply") && document.body.innerText.includes("Coucou Bob")`, "invitation read");
  await browser.ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut Alice"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await browser.wait(`document.querySelectorAll(".install-choice").length === 2`, "install choice after the reply");
  await browser.ev(`[...document.querySelectorAll(".install-choice")].find((b) => b.textContent.includes("Installer l'app")).click(), 1`);
  await browser.wait(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Télécharger Echo"))`, "download button");
  await browser.ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Télécharger Echo")).click(), 1`);
  let apk = null;
  for (let i = 0; i < 100 && !apk; i++) { await new Promise((r) => setTimeout(r, 300)); try { apk = Deno.readFileSync(`${dl}/echo.apk`); } catch {} }
  check(!!apk, "browser: echo.apk downloaded");
  const mark = readMark(apk.buffer);
  check(!!mark && JSON.parse(mark).d?.ct, `the APK carries the sealed state itself (${mark?.length} bytes in its signing block)`);
  await browser.wait(`document.body.innerText.includes("Votre conversation continue dans l'app Echo")`, "browser: says it continues in the app");
  check(!(await browser.ev(`!!document.getElementById("reply") || !!document.querySelector("textarea")`)), "browser: keeps still (nothing to write there)");

  // 2. The app's first launch ("Open" after installing).
  step = "app";
  const app = await chrome({ mark });
  await app.send("Page.navigate", { url: APP });
  // The app asks this phone's browser (Android opens it) whether it made this transfer; the browser
  // answers with the one-time code through an intent, which Android hands to the app.
  const ask = async (a) => {
    await a.wait(`(window.__opened || []).some((u) => u.includes("#tv="))`, "app: asks the browser", 30000);
    const url = (await a.ev(`window.__opened.find((u) => u.includes("#tv="))`));
    const before = browser.navs.length;
    await browser.send("Page.navigate", { url: url.replace("https://elixirecho.org/app/", APP) }); // the site under test
    const t0 = Date.now();
    while (!browser.navs.slice(before).some((u) => u.includes("transfer-ok=")) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 200));
    const back = browser.navs.slice(before).find((u) => u.includes("transfer-ok="));
    check(!!back && back.startsWith("intent://elixirecho.org/app/?transfer-ok="), "browser: answers the app through an intent");
    const answer = back.match(/transfer-ok=([^#&]+)/)[1];
    await a.ev(`location.hash = ${JSON.stringify(`#transfer-ok=${answer}`)}, 1`);
    return { code: url.split(".").pop(), answer };
  };
  const first = await ask(app);
  check(first.answer === first.code, "browser: confirms its own transfer with the app's one-time code");
  await app.wait(`/view-(chat|join)\\b/.test(document.querySelector("main")?.className || "")`, "app: opens on the conversation", 90000);
  await app.wait(`document.body.innerText.includes("Coucou Bob, c'est Alice")`, "app: Alice's message shown", 30000);
  check(!(await app.ev(`!!document.getElementById("name")`)), "app: on the conversation with Alice's message, nothing asked");
  check(!(await app.ev(`(window.__opened || []).length`)), "app: does not open the browser again once taken");

  // 3. The browser, opened again, knows it is all in the app.
  step = "browser after";
  await browser.send("Page.reload");
  await browser.wait(`document.body.innerText.includes("Vos conversations sont dans l'app Echo")`, "browser: all in the app", 30000);
  check(true, "browser: says the conversations are in the app");

  // 4. The same APK installed again (or elsewhere): takes nothing.
  step = "again";
  const app2 = await chrome({ mark });
  await app2.send("Page.navigate", { url: APP });
  check((await ask(app2)).answer === "taken", "second app: the browser says it was taken already");
  await app2.wait(`!!document.getElementById("name")`, "second app: starts afresh", 60000);
  check((await app2.ev(`document.body.innerText`)).includes("déjà dans une app Echo"), "second app: says these conversations were taken already");

  // 4b. Someone else's copy of the APK, with a mark this browser did not make (same sealed state, another
  //     seed: anyone can write one): the browser says no, nothing is taken.
  step = "forged";
  const forged = JSON.stringify({ ...JSON.parse(mark), s: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))) });
  const app3 = await chrome({ mark: forged });
  await app3.send("Page.navigate", { url: APP });
  check((await ask(app3)).answer === "no", "forged mark: the browser says it did not make it");
  await app3.wait(`!!document.getElementById("name")`, "forged mark: starts afresh", 60000);
  check((await app3.ev(`document.body.innerText`)).includes("ne vient pas du navigateur de ce téléphone"), "forged mark: nothing taken, and it says why");
  // 4c. The same, sent as an app link (?transfer=…): checked the same way.
  const app4 = await chrome({ mark: "" });
  await app4.send("Page.navigate", { url: `${APP}#transfer=${encodeURIComponent(forged.replace(/"s":"[^"]+"/, `"s":"${btoa("other-seed-00000")}"`))}` });
  check((await ask(app4)).answer === "no", "forged app link: the browser says no");
  await app4.wait(`!!document.getElementById("name")`, "forged app link: starts afresh", 60000);
  check(true, "forged app link: nothing taken");

  // 5. Alice comes back: Bob's answer reaches her, hers reaches the app.
  step = "alice";
  alice.onEvent = realOnEvent;
  for (const e of held) alice.enqueue(() => realOnEvent(e));
  await alice.resubscribe();
  const t0 = Date.now();
  while (!alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice")) && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 500));
  check(alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice")), "Alice: gets Bob's answer");
  await alice.send(alice.convs[0].id, "Bien reçu dans l'app");
  await app.wait(`document.body.innerText.includes("Bien reçu dans l'app")`, "app: Alice's answer", 60000);
  check(true, "app: Alice's answer arrives in the app");
  // 6. "Open the Echo app" with no app installed: Android comes back to the page (#reinstall), which
  //    downloads the app with the conversations in it, by itself.
  step = "reinstall";
  const dl2 = await Deno.makeTempDir(); dirs.push(dl2);
  const carol = await chrome({ downloads: dl2 });
  await carol.send("Page.navigate", { url: APP });
  await carol.wait(`document.body.innerText.includes("Continuer dans le navigateur")`, "get-app screen");
  await carol.ev(`[...document.querySelectorAll("button")].find((b) => /Continuer dans le navigateur/.test(b.textContent)).click(), 1`);
  await carol.wait(`!!document.getElementById("name")`, "first name");
  await carol.ev(`(() => { const i = document.getElementById("name"); i.value = "Carol"; i.form.requestSubmit(); return 1; })()`);
  await carol.wait(`!!document.querySelector(".tabbar")`, "home");
  await carol.send("Page.navigate", { url: `${APP}#reinstall` });
  let apk2 = null;
  for (let i = 0; i < 100 && !apk2; i++) { await new Promise((r) => setTimeout(r, 300)); try { apk2 = Deno.readFileSync(`${dl2}/echo.apk`); } catch {} }
  check(!!apk2 && !!readMark(apk2.buffer), "no app: back on the page, the app downloads with the conversations in it");
  await carol.wait(`document.body.innerText.includes("Votre conversation continue dans l'app Echo")`, "then says it continues in the app");
  console.log("\nTRANSFER OK");
  await done(0);
} catch (e) {
  console.log(`error at ${step}:`, e.message);
  await done(1);
}
