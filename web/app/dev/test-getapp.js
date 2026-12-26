// Android browser: the Echo app is offered from the first screen (Deno + headless Chrome posing as an
// Android phone):
//   deno run -A web/app/dev/test-getapp.js http://127.0.0.1:8800/app/
// First screen: install the app (direct APK), open it if installed, or continue in the browser. Then no
// contacts step (contacts come with the app), a standing bar offering the app, and the Contacts tab says
// contacts are used in the app. Nothing is downloaded or opened. SHOTS=dir saves the screens.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const SHOTS = Deno.env.get("SHOTS");
const chrome = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("GETAPP SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
const opened = []; // links to other apps the page opened (WhatsApp): recorded, the navigation stopped
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
  if (m.method === "Fetch.requestPaused") { opened.push(m.params.request.url); ws.send(JSON.stringify({ id: 99999 + opened.length, method: "Fetch.failRequest", params: { requestId: m.params.requestId, errorReason: "Aborted" } })); }
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout: " + what); };
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const text = () => ev(`document.querySelector("main")?.innerText || ""`);
const shot = async (name) => {
  if (!SHOTS) return;
  await new Promise((r) => setTimeout(r, 200));
  const s = await send("Page.captureScreenshot", { format: "png" });
  Deno.writeFileSync(`${SHOTS}/${name}.png`, Uint8Array.from(atob(s.data), (c) => c.charCodeAt(0)));
};
const click = (re) => ev(`(() => { const b = [...document.querySelectorAll("button, a")].find((x) => ${re}.test(x.textContent)); if (!b) return false; b.click(); return true; })()`);
try {
  const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: APP });
  await wait(`document.body.innerText.includes("Installez l'app Echo")`, "get-app screen");
  await shot("1-getapp");
  const apk = await ev(`[...document.querySelectorAll("a")].find((a) => /Installer l'app/.test(a.textContent))?.href || ""`);
  check(/\/echo\.apk$/.test(apk), `first screen: direct APK (${apk})`);
  const open = await ev(`[...document.querySelectorAll("a")].find((a) => /déjà installée/.test(a.textContent))?.href || ""`);
  check(open.startsWith("intent://elixirecho.org/app/#Intent;") && open.includes("package=io.github.leag1234.echo"), "first screen: open the app if installed");
  check(!(await text()).includes("Comment vos amis"), "no name asked before the choice");
  // A channel link opened in a browser (LinkedIn's, for one): "open the app" carries the channel.
  const chan = "AQbvoClymKeJKiZTSjQSsisOszA_Wqc-bwxhMpEtT8IxyrT6tNzt4UtcpRlU-RtquQAAAAA";
  await send("Page.navigate", { url: `${APP}#c=${chan}` });
  await wait(`document.body.innerText.includes("Installez l'app Echo") && location.hash.includes("c=")`, "get-app screen, channel link");
  const openChan = await ev(`[...document.querySelectorAll("a")].find((a) => /déjà installée/.test(a.textContent))?.href || ""`);
  check(openChan.startsWith(`intent://elixirecho.org/app/?c=${chan}#Intent;`), "channel link: the app opens on the channel");
  await send("Page.navigate", { url: APP });
  await wait(`document.body.innerText.includes("Installez l'app Echo") && !location.hash`, "get-app screen again");

  await click(/Continuer dans le navigateur/);
  await wait(`!!document.getElementById("name")`, "onboarding in the browser");
  check(!(await text()).includes("Rien à installer"), "no 'nothing to install' in an Android browser");
  await ev(`(() => { const i = document.getElementById("name"); i.value = "Alice"; i.form.requestSubmit(); return 1; })()`);
  await wait(`!!document.querySelector(".tabbar")`, "home");
  const t1 = await ev(`document.body.innerText`);
  check(!/accès à vos contacts/.test(t1), "no contacts step nor contacts warning");
  check(t1.includes("Installez l'app Echo : vos contacts et des notifications fiables."), "standing bar offers the app");
  await shot("2-home");

  await ev(`[...document.querySelectorAll(".tabbar button")][1].click(), 1`);
  await wait(`document.body.innerText.includes("Sur Android, vos contacts s'utilisent dans l'app Echo")`, "contacts tab");
  await shot("3-contacts");
  await click(/^Installer l'app$/);
  await wait(`document.querySelectorAll(".install-choice").length === 2 && document.body.innerText.includes("Plus tard")`, "get-app screen with a profile");
  check(await ev(`[...document.querySelectorAll(".install-choice")].some((b) => b.textContent.includes("Installer l'app Echo"))`), "with a profile: the app choice");
  check(await ev(`[...document.querySelectorAll(".install-choice")].some((b) => b.textContent.includes("Ajouter Echo à l'écran d'accueil"))`), "with a profile: the home-screen choice");
  await shot("4-getapp-profile");
  await click(/Plus tard/);
  await wait(`!!document.querySelector(".tabbar")`, "back home");

  // A second visit without a profile: the choice made on this device is remembered.
  check(await ev(`localStorage.getItem("echo-web-ok") === "1"`), "browser choice remembered on this device");

  // Same profile inside the Android app (its bridge stubbed): the links it makes must lead to the website,
  // not to the app's own address (https://appassets.androidplatform.net/app/, which exists only inside it).
  // The bridge, stubbed: the phone's contacts are one person, Rik, whose card lists a landline first.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__book = [{ name: "Rik Work", tels: ["06 11 22 33 44", "02 31 12 34 56"], emails: ["rik@example.org"] }]; // as MainActivity orders them: the mobile (by its Android type) first
  window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
    if (k === "allContacts") { setTimeout(() => window.EchoAndroidDone(a[0], JSON.stringify(window.__book)), 50); return; }
    return ({ pushDistributors: "[]", pushState: "{}", updateInfo: "{}", contactsAllowed: true, notificationsAllowed: false })[k] ?? "";
  } });` });
  await send("Page.reload");
  await wait(`window.OC_APP === "android" && !!document.querySelector(".tabbar")`, "home in app mode");
  // "Write" opens "To whom?" (new contact, new group, the contacts); someone new is written to on the
  // same screen as someone from the contacts, with the ways to send that follow what is typed.
  const toNew = async (name, tel = "") => {
    await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "home");
    await ev(`[...document.querySelectorAll("button")].find((b) => /Écrire/.test(b.textContent)).click(), 1`);
    await wait(`document.querySelector("main")?.className.includes("view-contacts") && !document.querySelector(".tabbar")`, "To whom?");
    await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.textContent.includes("Nouveau contact")).click(), 1`);
    await wait(`!!document.getElementById("wname")`, "write to someone new");
    await ev(`(() => { const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
      set("wname", ${JSON.stringify(name)}); set("wphone", ${JSON.stringify(tel)}); set("wtext", "Coucou"); return 1; })()`);
    await new Promise((r) => setTimeout(r, 100));
    return ev(`[...document.querySelectorAll("main .card.write .actions button")].map((b) => b.textContent)`);
  };
  const startWith = async (label) => {
    await ev(`[...document.querySelectorAll("main .card.write .actions button")].find((b) => b.textContent === ${JSON.stringify(label)}).click(), 1`);
    await wait(`document.querySelector("main").className.includes("view-pending")`, "waiting conversation");
  };
  check(await ev(`(() => { [...document.querySelectorAll("button")].find((b) => /Écrire/.test(b.textContent)).click(); return true; })()`), "home: Write");
  await wait(`!document.querySelector(".tabbar")`, "To whom?");
  const tools = await ev(`[...document.querySelectorAll("main .list.tools button")].map((b) => b.textContent.trim())`);
  check(tools.includes("Nouveau contact") && tools.includes("Nouveau groupe"), `"Write" opens "To whom?": ${tools.join(" · ")}`);
  check(await ev(`document.activeElement?.id === "csearch"`), "To whom?: the search is ready to type in");
  check(!(await ev(`!!document.querySelector(".home-bar [aria-label='Nouveau groupe']")`)), "no 'new group' icon left in the list's header (it looked like Contacts)");
  // No number: the Share menu, where the person is chosen. Shared = sent: nothing left to confirm.
  await ev(`Object.defineProperty(navigator, "share", { configurable: true, value: async (d) => { window.__shared = d.text; } }), 1`);
  let b0 = await toNew("Bob");
  check(b0[0] === "Démarrer via une autre app (Signal, Telegram…)", `someone new, no number: the Share menu (${b0.join(" · ")})`);
  await startWith(b0[0]);
  await wait(`!!window.__shared`, "shared");
  const sent = await ev(`window.__shared`);
  check(/ https:\/\/elixirecho\.org\/app\/#i=/.test(sent), `in the app, the invitation link leads to elixirecho.org (${sent.match(/https?:\/\/[^/#]+/)?.[0]})`);
  await wait(`!document.querySelector(".not-sent") && document.body.innerText.includes("n'a pas encore ouvert votre lien")`, "shared: counts as sent");
  check(true, "shared from the Share menu: counts as sent, no 'not sent yet'");
  // A number: the SMS app opens with the text. Until Echo has been in the background (the SMS app in
  // front), it says the SMS is not sent; back in Echo, it counts as sent without asking.
  b0 = await toNew("Carla", "06 12 34 56 78");
  check(b0[0] === "Démarrer via SMS" && b0.includes("Démarrer via WhatsApp"), `someone new with a number: SMS first, WhatsApp (${b0.join(" · ")})`);
  await startWith("Démarrer via SMS");
  await wait(`!!document.querySelector(".not-sent")`, "not-sent card (SMS)");
  const ticks = await ev(`[...document.querySelectorAll("main .ticks")].map((x) => x.getAttribute("aria-label"))`);
  check(ticks.length === 1 && ticks[0] === "Sera lu à l'ouverture du lien", `first message: no sent tick (${ticks})`);
  check(await ev(`(document.querySelector(".not-sent a.button")?.getAttribute("href") || "").startsWith("sms:0612345678?body=")`), "while the SMS app is open: 'Open the SMS app' reopens the SMS");
  check(await ev(`document.querySelector(".not-sent").innerText.includes("Echo ne peut pas l'envoyer à votre place")`), "says Echo cannot send it");
  check(await ev(`document.querySelector("header").innerText.includes("Pas encore envoyé")`), "the header says it too");
  await shot("5-not-sent-sms");
  await ev(`window.echoResumed(), 1`); // Android: Echo back in front, after the SMS app
  await wait(`!document.querySelector(".not-sent") && document.body.innerText.includes("n'a pas encore ouvert votre lien")`, "back in Echo: sent");
  check(await ev(`document.querySelector("header").innerText.includes("n'a pas encore ouvert")`), "back in Echo after the SMS app: counts as sent, no question");
  check(await ev(`(document.querySelector("main .system a.link")?.getAttribute("href") || "").startsWith("sms:0612345678?body=")`), "'Send the link again' reopens the SMS");
  await shot("6-sent-waiting");
  // The SMS app never opened (Echo stayed in front): the card stays, with "It's sent" by hand.
  await toNew("Dan", "06 98 76 54 32");
  await startWith("Démarrer via SMS");
  await wait(`!!document.querySelector(".not-sent")`, "not-sent card");
  await ev(`[...document.querySelectorAll(".not-sent button")].find((b) => b.textContent === "C'est envoyé").click(), 1`);
  await wait(`!document.querySelector(".not-sent")`, "card gone");
  check(true, "SMS app not opened: the card stays; 'It's sent' removes it");

  // Writing to someone from the phone's contacts: Echo says the person sends it, from the app they
  // choose (SMS, WhatsApp, email, another app); each opens with the text and the link ready.
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://wa.me/*" }] });
  const writeTo = async () => {
    await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "home");
    await ev(`[...document.querySelectorAll(".tabbar button")][1].click(), 1`);
    await wait(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Rik Work") || /Utiliser mes contacts/.test(b.textContent))`, "contacts");
    await ev(`(() => { const u = [...document.querySelectorAll("button")].find((b) => /Utiliser mes contacts/.test(b.textContent)); u?.click(); return 1; })()`);
    await wait(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Rik Work"))`, "Rik in the contacts");
    await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Rik Work")).click(), 1`);
    await wait(`[...document.querySelectorAll("button")].some((b) => /Écrire à Rik/.test(b.textContent))`, "Rik's page");
    await ev(`[...document.querySelectorAll("button")].find((b) => /Écrire à Rik/.test(b.textContent)).click(), 1`);
    await wait(`!!document.getElementById("wtext")`, "write view");
  };
  await writeTo();
  await shot("7-write");
  check(await ev(`(document.getElementById("wtel")?.value || "") === "0611223344"`), "the mobile (first, by its Android type) gets the SMS, the landline offered too");
  const w = await ev(`({ text: document.querySelector("main").innerText, buttons: [...document.querySelectorAll("main .card.write button")].map((b) => b.textContent) })`);
  check(w.text.includes("C'est vous qui envoyez ce premier message, depuis l'app de votre choix"), "write: says you send it yourself, from the app you choose");
  check(["Démarrer via SMS", "Démarrer via WhatsApp", "Démarrer via email"].every((x) => w.buttons.includes(x)) && w.buttons.some((b) => /autre app/.test(b)), `write: SMS, WhatsApp, email, another app (${w.buttons.join(" · ")})`);
  await ev(`document.getElementById("wtext").value = "Hi Rik, new test", [...document.querySelectorAll("main .card.write button")].find((b) => b.textContent === "Démarrer via WhatsApp").click(), 1`);
  await wait(`document.querySelector("main").className.includes("view-pending")`, "waiting conversation after WhatsApp");
  for (let i = 0; i < 20 && !opened.length; i++) await new Promise((r) => setTimeout(r, 200));
  check(opened.some((u) => u.startsWith("https://wa.me/33611223344?text=") && decodeURIComponent(u).includes("#i=")), `WhatsApp opens in Rik's chat with the link (${(opened[0] || "").slice(0, 40)}…)`);
  check(await ev(`[...document.querySelectorAll(".not-sent a.button")].some((a) => a.textContent === "Ouvrir WhatsApp")`), "not sent yet: 'Open WhatsApp' reopens the app chosen");
  // A contact added in the phone's Contacts app shows in Echo when it comes back to the front.
  await ev(`window.__book.push({ name: "Zoé Nouvelle", tels: ["07 98 76 54 32"], emails: [] }), window.echoResumed(), 1`);
  await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "home");
  await ev(`[...document.querySelectorAll(".tabbar button")][1].click(), 1`);
  await wait(`document.body.innerText.includes("Zoé Nouvelle")`, "the new contact", 10000);
  check(await ev(`document.body.innerText.includes("0798765432")`), "a contact added in the phone shows in Echo when it comes back");
  check(await ev(`[...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Rik Work") && b.innerText.includes("0611223344") && b.innerText.includes("rik@example.org"))`), "the contacts list shows the mobile and the email");

  // Contacts search, typed letter by letter at the caret like a keyboard: the letters stay in order.
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "home");
  await ev(`[...document.querySelectorAll(".tabbar button")][1].click(), 1`);
  await wait(`!!document.getElementById("csearch")`, "contacts search");
  await ev(`document.getElementById("csearch").focus(), 1`);
  for (const ch of "Car") { await send("Input.insertText", { text: ch }); await new Promise((r) => setTimeout(r, 120)); }
  const typed = await ev(`document.getElementById("csearch").value`);
  check(typed === "Car", `search keeps the letters in order ("${typed}")`);
  const found = await ev(`document.getElementById("contacts-results").innerText`);
  check(found.includes("Carla") && !found.includes("Bob"), "results follow the search");

  console.log("\nGETAPP OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  try { console.log((await text()).slice(0, 400)); } catch {}
  await done(1);
}
