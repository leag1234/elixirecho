// Android browser: after a reply, a choice instead of a wall (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-install-choice.js http://127.0.0.1:8800/app/
// Alice invites Bob. Bob answers in his phone's browser, then sees the app and home-screen choices in
// the order the browser supports. Nothing is downloaded. INSTALL_SHOTS=dir saves the screens.
import { Client } from "../src/proto.js";

const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const SHOTS = Deno.env.get("INSTALL_SHOTS");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("INSTALL CHOICE SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (SHOTS) Deno.mkdirSync(SHOTS, { recursive: true });

const UA = "Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 600);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error(`timeout: ${what} | ${(await ev(`document.querySelector("main")?.innerText || ""`))?.replace(/\n+/g, " | ").slice(0, 200)}`); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const text = () => ev(`document.body.innerText`);
const click = (expr) => ev(`(() => { const b = ${expr}; if (!b) return false; b.click(); return true; })()`);
const shot = async (name) => {
  if (!SHOTS) return;
  await new Promise((r) => setTimeout(r, 200));
  const s = await send("Page.captureScreenshot", { format: "png" });
  Deno.writeFileSync(`${SHOTS}/${name}.png`, Uint8Array.from(atob(s.data), (c) => c.charCodeAt(0)));
};
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };

let step = "start";
try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob, c'est Alice" });
  const held = []; const realOnEvent = alice.onEvent.bind(alice); alice.onEvent = async (e) => { held.push(e); };

  step = "choice";
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__nativeInstallPromptBlocked = true;
    const realAddEventListener = window.addEventListener.bind(window); let installListeners = 0;
    window.addEventListener = function(type, listener, options) { if (type === "beforeinstallprompt") { installListeners++; if (installListeners === 1) return; } return realAddEventListener(type, listener, options); };
    const realDispatchEvent = window.dispatchEvent.bind(window);
    window.dispatchEvent = function(event) { if (event?.type === "beforeinstallprompt" && window.__nativeInstallPromptBlocked) return true; return realDispatchEvent(event); };` });
  await send("Emulation.setUserAgentOverride", { userAgent: UA });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply") && document.body.innerText.includes("Coucou Bob")`, "invitation read");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut Alice"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelectorAll(".install-choice").length === 2 && document.body.innerText.includes("Continuer dans le navigateur")`, "choice screen after the reply");
  check(!(await ev(`!!document.querySelector("textarea")`)), "no reply textarea is left");
  const first = await ev(`document.querySelector(".install-choice")?.innerText || ""`);
  await shot("choice");
  const firstClass = await ev(`document.querySelector(".install-choice")?.className || ""`);
  check(first.includes("Installer l'app Echo") && firstClass.includes("primary"), `without a prompt: the app comes first and is primary (${first.replace(/\n+/g, " ")} / ${firstClass})`);

  step = "pwa guide";
  check(await click(`[...document.querySelectorAll(".install-choice")][1]`), "tap the home-screen choice");
  await wait(`document.body.innerText.includes("Touchez ⋮ en haut à droite")`, "home-screen guide");
  await shot("guide");
  check(await click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("J'ai compris"))`), "close the home-screen guide");
  await wait(`!document.body.innerText.includes("Touchez ⋮ en haut à droite")`, "guide closed");

  step = "prompt";
  await ev(`window.__nativeInstallPromptBlocked = false; window.__prompted = 0; const e = new Event("beforeinstallprompt", { cancelable: true }); e.prompt = async () => { window.__prompted = 1; }; e.userChoice = Promise.resolve({ outcome: "dismissed" }); window.dispatchEvent(e), 1`);
  await wait(`document.querySelector(".install-choice")?.innerText.includes("Ajouter Echo à l'écran d'accueil")`, "prompt reorders the choices");
  check(await click(`document.querySelector(".install-choice")`), "tap the home-screen prompt choice");
  await wait(`window.__prompted === 1`, "the browser prompt was used");

  step = "apk steps";
  // Declined: the browser's offer is used up, but this browser can install: the home screen stays first.
  await new Promise((r) => setTimeout(r, 500));
  check((await ev(`document.querySelector(".install-choice")?.innerText || ""`)).includes("Ajouter Echo à l'écran d'accueil"), "home screen still first after a declined prompt");
  check(await click(`[...document.querySelectorAll(".install-choice")].find((b) => b.innerText.includes("Installer l'app Echo"))`), "tap the app choice");
  await wait(`document.body.innerText.includes("Android va vous poser deux questions")`, "app install steps");
  check((await text()).includes("Télécharger Echo (1 Mo)"), "the existing download button is shown");
  await shot("steps");
  check(await click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Retour")`), "back from the app steps");
  await wait(`document.querySelectorAll(".install-choice").length === 2`, "back on the choice");

  step = "browser";
  check(await click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Continuer dans le navigateur"))`), "continue in the browser");
  await wait(`!!document.querySelector(".tabbar")`, "home in the browser");
  check(await ev(`localStorage.getItem("echo-web-ok") === "1"`), "the browser choice is remembered");
  await shot("home");
  await send("Page.reload");
  await wait(`!!document.querySelector(".tabbar") && !document.querySelector(".install-choice")`, "still home after a reload");
  check((await text()).includes("Installez l'app Echo : vos contacts et des notifications fiables."), "the top bar still offers the app");

  step = "added";
  // The bar's button: the same choices; this time the browser's install is accepted -> home, with a word.
  check(await click(`[...document.querySelectorAll(".topbar button")].pop()`), "tap the bar's install button");
  await wait(`document.querySelectorAll(".install-choice").length === 2`, "the choices from the bar");
  await ev(`window.__nativeInstallPromptBlocked = false; window.__prompted = 0; const e = new Event("beforeinstallprompt", { cancelable: true }); e.prompt = async () => { window.__prompted = 1; }; e.userChoice = Promise.resolve({ outcome: "accepted" }); window.dispatchEvent(e), 1`);
  await wait(`document.querySelector(".install-choice")?.innerText.includes("Ajouter Echo à l'écran d'accueil")`, "home screen first with the prompt");
  check(await click(`document.querySelector(".install-choice")`), "tap the home-screen choice");
  await wait(`window.__prompted === 1 && !!document.querySelector(".tabbar")`, "accepted: back home");
  check((await text()).includes("Echo est sur votre écran d'accueil."), "says Echo is on the home screen");

  step = "alice";
  alice.onEvent = realOnEvent;
  for (const e of held) alice.enqueue(() => realOnEvent(e));
  await alice.resubscribe();
  const t0 = Date.now();
  while (!alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice")) && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 500));
  check(alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice")), "Alice gets Bob's answer");
  console.log("\nINSTALL CHOICE OK");
  await done(0);
} catch (e) {
  console.log(`error at ${step}:`, e.message);
  await done(1);
}
