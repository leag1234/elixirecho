// Clickable links, forwarding, search (Deno + headless Chrome, local relay; one small file through the
// public file servers):
//   deno run -A --config bots/deno.json web/app/dev/test-forward.js http://127.0.0.1:8800/app/
// Links: clickable, trailing punctuation left out, a look-alike name (another alphabet) asks first.
// Forwarding: a text and a file go to another conversation as copies marked "forwarded" (the file under a
// new key). Search: accents and case ignored, results from every conversation, a result opens the message.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("FORWARD SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9800 + Math.floor(Math.random() * 500);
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
setTimeout(() => { console.log("FORWARD FAILED: still running after 6 minutes"); done(1); }, 360000);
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
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(300);
  const conv = () => alice.convs[0];
  const atAlice = (text) => conv()?.messages.find((x) => x.from === "peer" && x.text === text);
  const say = async (text) => {
    await ev(`(() => { const i = document.getElementById("msg"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event("input")); i.form.requestSubmit(); return 1; })()`);
    for (let i = 0; i < 150 && !atAlice(text); i++) await sleep(200);
    check(!!atAlice(text), `"${text}" reaches Alice`);
  };
  const bubbleOf = (text) => `[...document.querySelectorAll(".msg .bubble")].find((b) => b.querySelector(".text, .caption")?.textContent === ${JSON.stringify(text)})`;
  const sheetFor = async (text) => {
    await ev(`${bubbleOf(text)}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), 1`);
    await wait(`!!document.querySelector(".sheet")`, "the message's actions");
    return ev(`[...document.querySelectorAll(".sheet button")].map((b) => b.textContent.trim())`);
  };
  const SHOTS = Deno.env.get("FORWARD_SHOTS");
  const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  const bubbleWith = (text) => `[...document.querySelectorAll(".msg .bubble")].find((b) => b.textContent.includes(${JSON.stringify(text)}))`;
  const fromAlice = async (text) => { await alice.send(conv().id, text); await wait(`!!${bubbleWith(text)}`, `"${text.slice(0, 30)}" at Bob's`); };
  const tapSheet = (label) => ev(`[...document.querySelectorAll(".sheet button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click(), 1`);

  // 1. Links: clickable, punctuation left out, a bracket kept when it belongs to the address.
  await fromAlice("Regarde https://fr.wikipedia.org/wiki/Echo_(mythologie). Et www.exemple.fr!");
  const links = await ev(`[...${bubbleWith("Regarde")}.querySelectorAll("a.msg-link")].map((a) => [a.textContent, a.href, a.rel, a.target])`);
  check(links.length === 2 && links[0][0] === "https://fr.wikipedia.org/wiki/Echo_(mythologie)" && links[1][1] === "https://www.exemple.fr/", `two links: ${links.map((l) => l[1]).join(" , ")}`);
  check(links.every((l) => l[2].includes("noopener") && l[2].includes("noreferrer") && l[3] === "_blank"), "links open outside, without telling the site where they come from");
  check(await ev(`${bubbleWith("Regarde")}.querySelector(".text").textContent === "Regarde https://fr.wikipedia.org/wiki/Echo_(mythologie). Et www.exemple.fr!"`), "the text itself is unchanged");

  // 1b. A touch screen: the text is not selectable, and a tap in the empty space beside a message opens
  // its actions at once (no long press); a tap on the bubble itself does not.
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
  await wait(`matchMedia("(hover: none)").matches`, "touch screen emulated", 5000);
  check(await ev(`getComputedStyle(${bubbleWith("Regarde")}).userSelect === "none"`), "touch: a message's text is not selectable");
  const tap = async (x, y) => {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await sleep(60);
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(400);
  };
  // A tap beside the menu closes it (not within 0.7 s of opening: that is the finger lifting).
  const closeMenu = async () => { await sleep(800); await ev(`document.querySelector(".msg-menu-backdrop").click(), 1`); await wait(`!document.querySelector(".msg-menu")`, "the menu closed"); };
  const rect = (sel) => ev(`(() => { const r = ${sel}.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()`);
  const [bl, bt, br, bb] = await rect(bubbleWith("Regarde"));
  await tap(bl + 12, bt + 10); // on the bubble: nothing
  check(!(await ev(`!!document.querySelector(".sheet")`)), "touch: a short tap on the bubble opens nothing");
  await tap(Math.min(br + 40, 380), (bt + bb) / 2); // beside it (a message from Alice: on its right)
  await wait(`!!document.querySelector(".sheet")`, "the actions after a tap beside the message", 3000);
  check(await ev(`[...document.querySelectorAll(".sheet button")].some((b) => b.textContent.trim() === "Transférer")`), "touch: a tap beside a message opens its actions at once");
  // A small menu next to the message (below it, on its side), inside the screen; the message raised above.
  const place = await ev(`(() => { const m = document.querySelector(".msg-menu").getBoundingClientRect(), b = ${bubbleWith("Regarde")}.getBoundingClientRect();
    return { below: m.top >= b.bottom - 1 && m.top - b.bottom < 20, above: m.bottom <= b.top + 1 && b.top - m.bottom < 20, left: Math.abs(m.left - b.left) < 2 || m.left === 8, inside: m.left >= 0 && m.right <= innerWidth && m.top >= 0 && m.bottom <= innerHeight, w: Math.round(m.width), raised: (() => { const sp = document.querySelector(".msg-menu-spot").getBoundingClientRect(); return Math.abs(sp.top - b.top) < 1 && Math.abs(sp.left - b.left) < 1 && Math.abs(sp.width - b.width) < 1 && getComputedStyle(document.querySelector(".msg-menu-backdrop")).backgroundColor === "rgba(0, 0, 0, 0)"; })() }; })()`);
  check((place.below || place.above) && place.left && place.inside && place.w < 260 && place.raised, `the actions: a small menu (${place.w} px wide) ${place.below ? "below" : "above"} Alice's message, on its side, inside the screen; the screen dimmed around the message, not over it`);
  await shot("0-sidetap");
  await closeMenu();
  const [ml, mt, , mb] = await rect(bubbleOf("Salut")); // Bob's own message: the space is on its left
  await tap(Math.max(ml - 40, 10), (mt + mb) / 2);
  await wait(`!!document.querySelector(".sheet")`, "the actions after a tap beside one's own message", 3000);
  check(await ev(`[...document.querySelectorAll(".sheet button")].some((b) => b.textContent.trim() === "Modifier")`), "touch: a tap beside one's own message opens its actions (Edit…)");
  const mineRight = await ev(`Math.abs(document.querySelector(".msg-menu").getBoundingClientRect().right - ${bubbleOf("Salut")}.getBoundingClientRect().right) < 2`);
  check(mineRight, "on one's own message the menu lines up on the right, with the message");
  await shot("0-menu-mine");
  await closeMenu();
  // The zone reaches past the list's edge, which hides it: a sideways drag there must not move the list.
  const y = (bt + bb) / 2;
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 370, y }] });
  for (let x = 350; x >= 150; x -= 50) { await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] }); await sleep(30); }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(400);
  check(await ev(`document.querySelector(".messages").scrollLeft === 0 && getComputedStyle(document.querySelector(".messages")).overflowX === "hidden"`), "touch: a sideways drag beside a message does not move the list");
  if (await ev(`!!document.querySelector(".msg-menu")`)) await closeMenu();
  await send("Emulation.setEmitTouchEventsForMouse", { enabled: false });
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });

  // 2. A look-alike name (Cyrillic "а" in "аpple.com"): asks first, shows the real name.
  await fromAlice("Connecte-toi ici https://аpple.com/login");
  await ev(`${bubbleWith("Connecte-toi")}.querySelector("a.msg-link").click(), 1`);
  await wait(`!!document.querySelector(".link-ask")`, "the question before opening");
  const ask = await ev(`document.querySelector(".link-ask").innerText`);
  check(ask.includes("Ouvrir ce lien") && ask.includes("xn--pple-43d.com") && ask.includes("autres alphabets"), "a look-alike name asks first and shows xn--pple-43d.com");
  await shot("1-lookalike");
  await tapSheet("Annuler");
  await wait(`!document.querySelector(".link-ask")`, "closed");

  // 3. Forwarding to another conversation (Carol): marked "Transféré", the author not named.
  const carol = new Client(mem(), {}); await carol.init(); await carol.setName("Carol");
  const inv = await carol.createInvite({ label: "Bob", text: "Coucou c'est Carol" });
  await home(); // an invitation opened from a link waits for the list (never on top of a conversation)
  await ev(`location.hash = ${JSON.stringify("#i=" + inv.fragment)}, 1`);
  await wait(`!!document.getElementById("reply")`, "Carol's invitation");
  await ev(`(() => { document.getElementById("reply").value = "Salut Carol"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  for (let i = 0; i < 150 && !carol.convs[0]?.messages.some((x) => x.text === "Salut Carol"); i++) await sleep(200);
  check(!!carol.convs[0], "Bob has a second conversation, with Carol");
  await home(); await openConv("Alice");
  await fromAlice("Le café est prêt à 10 h");
  await ev(`${bubbleWith("Le café est prêt")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), 1`);
  await wait(`!!document.querySelector(".sheet")`, "the message's actions");
  await tapSheet("Transférer");
  await wait(`document.querySelector("main")?.className.includes("view-forward")`, "Forward to…");
  await shot("2-forward");
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes("Carol")).click(), 1`);
  const atCarol = () => carol.convs[0].messages.find((x) => x.text === "Le café est prêt à 10 h");
  for (let i = 0; i < 150 && !atCarol(); i++) await sleep(200);
  check(atCarol()?.fw === true, "Carol receives the copy, marked as forwarded");
  await wait(`!!${bubbleWith("Le café est prêt")}?.querySelector(".fw")`, "Bob's copy says Transféré");
  await shot("3-forwarded");

  // 4. A file: fetched, encrypted again, sent again (another key, another blob).
  const bytes = new TextEncoder().encode("Liste des courses : pain, lait, café\n");
  await alice.sendFile(conv().id, { bytes, name: "courses.txt", mime: "text/plain" }, "la liste");
  const sentFile = () => conv().messages.find((x) => x.from === "me" && x.file?.name === "courses.txt");
  for (let i = 0; i < 300 && !sentFile()?.file?.x; i++) await sleep(200);
  await home(); await openConv("Alice");
  await wait(`!!${bubbleWith("courses.txt")}`, "the file at Bob's", 60000);
  await ev(`${bubbleWith("courses.txt")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), 1`);
  await wait(`!!document.querySelector(".sheet")`, "the file's actions");
  await tapSheet("Transférer");
  await wait(`document.querySelector("main")?.className.includes("view-forward")`, "Forward to…");
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes("Carol")).click(), 1`);
  const fileAtCarol = () => carol.convs[0].messages.find((x) => x.file?.name === "courses.txt");
  for (let i = 0; i < 300 && !fileAtCarol(); i++) await sleep(200);
  const f = fileAtCarol()?.file;
  check(!!f && f.x !== sentFile().file.x && f.k !== sentFile().file.k && fileAtCarol().fw === true && fileAtCarol().text === "la liste", "the file reaches Carol under a new key, with its caption");
  const got = f ? await carol.loadFile(f) : null;
  check(got && new TextDecoder().decode(got) === new TextDecoder().decode(bytes), "Carol opens the same content");

  // 5. Search, from the list: case and accents do not matter; a result opens the message.
  await home();
  await ev(`[...document.querySelectorAll(".home-bar button")].find((b) => b.getAttribute("aria-label") === "Rechercher").click(), 1`);
  await wait(`document.querySelector("main")?.className.includes("view-search")`, "search");
  await ev(`(() => { const i = document.getElementById("searchq"); i.value = "CAFE EST PRET"; i.dispatchEvent(new Event("input")); return 1; })()`);
  await wait(`document.querySelectorAll(".search-hits button.row").length > 0`, "results");
  const res = await ev(`[...document.querySelectorAll(".search-hits button.row")].map((b) => b.innerText.replace(/\\s+/g, " "))`);
  check(res.length === 2 && res.every((r) => /café est prêt/i.test(r)) && res.some((r) => r.includes("Carol")) && res.some((r) => r.includes("Alice")), `"CAFE EST PRET" finds the message and its copy: ${res.join(" | ")}`);
  check(await ev(`document.querySelector(".search-hits mark")?.textContent === "café est prêt"`), "the match is highlighted");
  await shot("4-search");
  await ev(`[...document.querySelectorAll(".search-hits button.row")].find((b) => b.innerText.includes("Alice")).click(), 1`);
  await wait(`document.querySelector("main")?.className.includes("view-chat") && !!document.querySelector("li.flash")`, "the message, shown");
  check(true, "a result opens the conversation at that message");
  await ev(`(() => { window.echoBack(); return 1; })()`);
  await wait(`!!document.querySelector(".tabbar")`, "the list");
  await ev(`[...document.querySelectorAll(".home-bar button")].find((b) => b.getAttribute("aria-label") === "Rechercher").click(), 1`);
  await ev(`(() => { const i = document.getElementById("searchq"); i.value = "zz-introuvable"; i.dispatchEvent(new Event("input")); return 1; })()`);
  await wait(`document.querySelector("main [role=status]")?.textContent.includes("Aucun résultat")`, "no result");
  check(true, "nothing found says so");
  // 5. Settings: the region list stays inside its card; turning Tor mode on asks in Echo's own sheet
  // (window.confirm would show the app's internal address), and "Cancel" changes nothing.
  await home();
  await ev(`window.__confirms = 0; window.confirm = () => { window.__confirms++; return false; }, 1`);
  await ev(`document.querySelector(".me-btn").click(), 1`);
  await wait(`!!document.getElementById("p-region")`, "settings");
  check(await ev(`(() => { const s = document.getElementById("p-region"), c = s.closest(".card").getBoundingClientRect(), r = s.getBoundingClientRect(); return r.right <= c.right + 0.5 && r.left >= c.left - 0.5; })()`), "settings: the region list stays inside its card");
  await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Activer le mode Tor").click(), 1`);
  await wait(`!!document.querySelector(".sheet.ask")`, "the question before Tor mode");
  const askText = await ev(`document.querySelector(".sheet.ask").innerText`);
  check(askText.includes("Activer le mode Tor ?") && askText.includes("adresse IP") && askText.includes("en pause") && !askText.includes("androidplatform"), "Tor mode: Echo's own question, in plain words");
  await sleep(600); await shot("5-tor-ask");
  await ev(`[...document.querySelectorAll(".sheet.ask button")].find((b) => b.textContent.trim() === "Annuler").click(), 1`);
  await wait(`!document.querySelector(".sheet.ask")`, "closed");
  await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Activer le mode Tor").click(), 1`);
  await wait(`!!document.querySelector(".sheet.ask")`, "the question again");
  check(await ev(`window.echoBack()`) === true, "Android's Back closes the question");
  await wait(`!document.querySelector(".sheet.ask")`, "closed by Back");
  await sleep(500);
  check(await ev(`window.__confirms === 0 && !!document.getElementById("p-region")`), "Cancel: nothing changes, no browser dialog");
  if (SHOTS) { await ev(`document.getElementById("p-region").scrollIntoView({ block: "center" }), 1`); await sleep(300); await shot("6-settings"); }

  // Data saved with nothing new on screen (receipts, keys…): the screen is not rebuilt, so what the browser
  // holds there (a computer's mouse hover showing a message's buttons, scrolling) stays: no flicker.
  await ev(`(() => { window.__rebuilt = 0; const root = document.querySelector("main").parentElement; new MutationObserver((ms) => { if (ms.some((m) => m.target === root)) window.__rebuilt++; }).observe(root, { childList: true }); return 1; })()`);
  for (let i = 0; i < 3; i++) { await ev(`window.__echo.client.save().then(() => 1)`); await sleep(200); }
  check(await ev(`window.__rebuilt`) === 0, "a save with nothing new on screen rebuilds nothing (no flicker)");
  console.log("\nFORWARD OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
