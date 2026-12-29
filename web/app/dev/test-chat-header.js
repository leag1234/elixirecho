// The conversation header: one state line, the full name, a shield when verified. On a computer: the scroll bar
// at the window's edge, the messages lined up with the header and the message box.
import { Client, decodeInvite } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CHAT HEADER SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9800 + Math.floor(Math.random() * 500);
// A server has no mouse, and Chrome then takes it for a touch screen: say that there is one, as on a computer.
const MOUSE = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";
const proc = new Deno.Command(chromePath, { args: ["--headless=new", MOUSE, "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
if (!target) { console.log("CHAT HEADER FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return Date.now() - t; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("CHAT HEADER FAILED: still running after 6 minutes"); done(1); }, 360000);
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = Deno.env.get("HEADER_SHOTS");
const shot = async (name) => { if (!SHOTS) return; await sleep(600); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
const header = `document.querySelector(".chat-bar")`;
const modeLine = `document.querySelector(".chat-bar .mode-line")`;
const barOneLine = `${header} && ${header}.getBoundingClientRect().height <= 84`;
const lineWhole = `${modeLine}.querySelector("span").scrollWidth <= ${modeLine}.querySelector("span").clientWidth`;
const callsVisible = `[...${header}.querySelectorAll(".call-btn")].length === 2 && [...${header}.querySelectorAll(".call-btn")].every((b) => b.getBoundingClientRect().right <= innerWidth)`;

try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob" });
  await send("Page.enable");
  await send("Emulation.setLocaleOverride", { locale: "fr-FR" });
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(300);
  const conv = alice.convs[0];
  const convId = await ev(`window.__echo.client.convs[0].id`);

  // a. The 1:1 header: full name, one state line, no badge.
  await wait(`!!${modeLine}`, "the state line");
  check(await ev(`${header}.querySelector(".chat-name .title").textContent === "Alice"`), "the full name is Alice");
  check(await ev(`${header}.querySelector(".chat-name .title").scrollWidth <= ${header}.querySelector(".chat-name .title").clientWidth`), "Alice's name is not cut");
  const stateText = await ev(`${modeLine}.textContent.trim()`);
  check(stateText === "Chiffré de bout en bout", `the state line says 'Chiffré de bout en bout' (got ${JSON.stringify(stateText)})`);
  check(await ev(`!${header}.querySelector(".mode-badge") && !${header}.textContent.includes("Standard")`), "no mode badge, no 'Standard'");
  check(await ev(barOneLine), `the bar stays compact (${Math.round(await ev(`${header}.getBoundingClientRect().height`))} px high)`);
  check(await ev(lineWhole), "the state line is not cut (it has the width under the call buttons)");
  const gap = await ev(`Math.abs(${modeLine}.querySelector(".i").getBoundingClientRect().left - document.querySelector(".chat-bar .chat-name .title").getBoundingClientRect().left)`);
  check(gap < 3, `the state line starts under the name, not centred (${Math.round(gap)} px apart)`);
  await shot("0-one-to-one");

  // a2. Typing does not draw the send button again on each key (its icon blinked on a computer).
  const keep = await ev(`(() => { const m = document.getElementById("msg"); m.focus(); m.value = "a"; m.dispatchEvent(new Event("input")); window.__sendIcon = document.querySelector(".composer .send svg"); for (const c of "bcdef") { m.value += c; m.dispatchEvent(new Event("input")); } const same = document.querySelector(".composer .send svg") === window.__sendIcon && document.querySelector(".composer .send").classList.contains("has-text"); m.value = ""; m.dispatchEvent(new Event("input")); return same; })()`);
  check(keep, "typing keeps the send button's icon (no redraw on each key)");
  // The icons point into the page, not into a separate file (drawn again from it each time: they blinked
  // when another conversation was opened), and they are drawn.
  const uses = await ev(`(() => { const u = [...document.querySelectorAll("svg.i use")]; return { n: u.length, inPage: u.filter((x) => /^#ic-/.test(x.getAttribute("href")) && document.getElementById(x.getAttribute("href").slice(1))?.tagName === "symbol").length, drawn: document.querySelector(".composer .send svg").getBBox().width }; })()`);
  check(uses.n > 3 && uses.inPage === uses.n && uses.drawn > 0, `the icons come from the page itself (${uses.inPage}/${uses.n}, drawn ${uses.drawn} px wide)`);

  // b. A long name ellipsizes, the call buttons stay on screen.
  await ev(`window.__echo.client.renameConv(${JSON.stringify(convId)}, "Alice Duval-Martin de la Fontaine").then(() => 1)`);
  await wait(`${header}.querySelector(".chat-name .title").textContent.includes("Fontaine")`, "the long name");
  check(await ev(`${header}.querySelector(".chat-name .title").scrollWidth > ${header}.querySelector(".chat-name .title").clientWidth`), "the long name ellipsizes");
  check(await ev(`${barOneLine} && ${callsVisible}`), "the bar stays one line and the call buttons are visible");
  await shot("1-long-name");

  // c. The state line opens the privacy-mode panel.
  await ev(`${modeLine}.click(), 1`);
  await wait(`!!document.querySelector(".panel") || !!document.querySelector(".card")`, "the privacy-mode panel");
  check(true, "tapping the state line opens the privacy-mode panel");
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), 1`);
  await wait(`!document.querySelector(".panel") && !document.querySelector(".card")`, "the panel closed");

  // d. Strict mode.
  await alice.setStrict(conv.id, true, 300);
  await wait(`window.__echo.client.convs[0].strict?.peer`, "Alice's strict request");
  await ev(`window.__echo.client.setStrict(${JSON.stringify(convId)}, true).then(() => 1)`);
  await wait(`${modeLine}.textContent.includes("Strict · effacé après 5 min")`, "strict mode", 60000);
  check(await ev(`${modeLine}.textContent.includes("Strict · effacé après 5 min")`), "the state line says 'Strict · effacé après 5 min'");
  await shot("2-strict");

  // e. Verified: a shield after the name.
  await ev(`window.__echo.client.convs[0].verified = true; window.__echo.client.save().then(() => 1)`);
  await wait(`!!${header}.querySelector(".chat-name .shield")`, "the verified shield");
  check(await ev(`${header}.querySelector(".chat-name .shield")?.getAttribute("aria-label") === "Code de sécurité vérifié"`), "the shield says 'Code de sécurité vérifié'");

  // f. A group: plain text, two members, encrypted.
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the conversation list");
  await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Écrire")).click(), 1`);
  await wait(`[...document.querySelectorAll("main button.row")].some((b) => b.textContent.includes("Nouveau groupe"))`, "new group");
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.textContent.includes("Nouveau groupe")).click(), 1`);
  await wait(`!!document.getElementById("gname")`, "the group name form");
  await ev(`(() => { document.getElementById("gname").value = "Famille"; [...document.querySelectorAll("button")].find((b) => b.dataset.next === "invite").click(); return 1; })()`);
  await wait(`!!document.getElementById("rname")`, "the group invitation form");
  await ev(`(() => { document.getElementById("rname").value = "Alice"; document.getElementById("rname").form.requestSubmit(); return 1; })()`);
  await wait(`!!document.querySelector(".invite-text")`, "the group invitation");
  const groupLink = await ev(`document.querySelector(".invite-text").textContent`);
  const groupFragment = groupLink.match(/#i=([A-Za-z0-9_-]+)/)[1];
  await ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Terminé").click(), 1`);
  await alice.acceptInvite(decodeInvite(groupFragment));
  for (let i = 0; i < 200 && !alice.convs.some((c) => c.kind === "group"); i++) await sleep(300);
  await alice.send(alice.convs.find((c) => c.kind === "group").id, "Bonjour la famille");
  await wait(`document.body.innerText.includes("Bonjour la famille")`, "Alice's group message", 60000);
  await wait(`window.__echo.client.convs.some((c) => c.kind === "group" && c.name === "Famille")`, "joins the group", 60000);
  await ev(`document.querySelector(".chat-bar .back")?.click(), 1`);
  await wait(`!!document.querySelector("main button.row")`, "the conversation list");
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes("Famille"))?.click(), 1`);
  await wait(`${header}.querySelector(".chat-name .title").textContent.includes("Famille")`, "the group header", 60000);
  const groupText = await ev(`${modeLine}.textContent.trim()`);
  check(await ev(`${modeLine}.tagName === "SPAN"`) && groupText === "2 membres · chiffré de bout en bout", `the group state line is plain text: '2 membres · chiffré de bout en bout' (got ${JSON.stringify(groupText)})`);
  await shot("3-group");

  // g. On a computer, with a wallpaper, in a wide window then a narrower one.
  await ev(`[...Array(40).keys()].reduce((p, i) => p.then(() => window.__echo.client.send(window.__echo.client.convs.find((c) => c.name === "Famille").id, "Message " + i)), Promise.resolve()).then(() => 1)`);
  await send("Emulation.setScrollbarsHidden", { hidden: false });
  await ev(`window.echoTheme.look({ wall: "ocean" }), 1`); // as in Settings > Appearance
  for (const width of [1743, 1180, 900]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await ev(`dispatchEvent(new Event("resize")), 1`); await sleep(800);
    const g = JSON.parse(await ev(`(() => { const r = (q) => { const e = document.querySelector(q), b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right) }; }; const m = document.querySelector(".messages"), mine = [...m.querySelectorAll(".msg.me")].pop().getBoundingClientRect(); return JSON.stringify({ pane: r(".pane-main"), list: r(".messages"), bar: r(".chat-bar"), box: r(".composer"), mine: Math.round(mine.right), peer: Math.round(m.querySelector(".msg:not(.me)").getBoundingClientRect().left), sb: m.offsetWidth - m.clientWidth, over: m.scrollWidth - m.clientWidth, bottom: Math.round(m.scrollHeight - m.scrollTop - m.clientHeight) }); })()`));
    console.log(`     ${width}: ${JSON.stringify(g)}`);
    check(g.list.r === g.pane.r && g.list.l === g.pane.l, `${width} px: the scroll bar is at the pane's edge`);
    check(Math.abs(g.mine - g.box.r) <= 1 && Math.abs(g.peer - g.box.l) <= 1 && g.over <= 0, `${width} px: the messages are lined up with the message box`);
    await shot(`4-wide-${width}`);
  }
  console.log("CHAT HEADER OK");
  await done(0);
} catch (e) {
  console.log("CHAT HEADER FAILED", e.message);
  await done(1);
}
