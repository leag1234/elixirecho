// A channel's screen, and the buttons beside a message (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-channel-scroll.js http://127.0.0.1:8800/app/
// 1. Reacting to a post further down keeps the list where it is (issue 15).
// 2. On a phone, once a post is sent, the keyboard closes and the new post is in view (issue 14).
// 3. On a computer, the mouse goes from a message to "Reply" without the button vanishing (issue 17).
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CHANNEL SCROLL SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("CHANNEL SCROLL SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=en", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
if (!target) { console.log("CHANNEL SCROLL FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(100); } throw new Error(`timeout: ${what}; page: ${await ev("location.href + ' | ' + document.body.innerText.slice(0, 300)")}`); };
const bad = []; // every check is made, so that one run tells everything that is wrong
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) bad.push(what); };
setTimeout(() => { console.log("CHANNEL SCROLL FAILED: still running after 3 minutes"); done(1); }, 180000);
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const list = `document.querySelector(".channel-list")`;
const phone = async (on) => {
  await send("Emulation.setTouchEmulationEnabled", { enabled: on, maxTouchPoints: on ? 5 : 1 });
  await send("Emulation.setDeviceMetricsOverride", { width: on ? 393 : 1200, height: on ? 700 : 800, deviceScaleFactor: 1, mobile: on });
};
try {
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  await phone(false);
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice"); alice.blobsOff = true;
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Hello Bob" });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "the invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Hi there"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`window.__echo.client.convs.some((c) => c.kind === "direct")`, "the conversation");
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(200);
  await alice.send(alice.convs[0].id, "A message from Alice");
  await ev(`window.__echo.go({ name: "chat", id: window.__echo.client.convs.find((c) => c.kind === "direct").id }), 1`);
  await wait(`[...document.querySelectorAll(".msg.peer")].some((m) => m.innerText.includes("A message from Alice"))`, "Alice's message");
  await sleep(1500); // receipts settle

  // 3. The mouse, pixel by pixel, from the bubble to the button.
  for (const side of ["peer", "me"]) {
    const at = JSON.parse(await ev(`(() => { const all = [...document.querySelectorAll(".msg.${side}")].filter((m) => m.querySelector(".msg-hover")); const m = all.at(-1); m.id = "probe-${side}"; const b = m.querySelector(".bubble").getBoundingClientRect(); return JSON.stringify({ l: b.left, r: b.right, y: b.top + b.height / 2 }); })()`));
    const shown = () => ev(`(() => { const s = getComputedStyle(document.querySelector("#probe-${side} .msg-hover")); return s.display !== "none" && s.opacity === "1" && s.pointerEvents !== "none"; })()`);
    const from = side === "peer" ? at.r - 6 : at.l + 6, step = side === "peer" ? 1 : -1;
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from, y: at.y });
    check(await shown(), `${side}: the buttons show with the mouse on the message`);
    let lost = 0;
    for (let i = 1; i <= 24; i++) { await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from + i * step, y: at.y }); if (!(await shown())) lost++; }
    check(!lost, `${side}: they stay on the way to them (${lost} px where they vanish)`);
    check(await ev(`!!document.elementFromPoint(${from + 24 * step}, ${at.y})?.closest("#probe-${side} .msg-hover button")`), `${side}: the mouse ends on a button`);
  }

  // 4. Enter: sends on a computer. On a phone it starts a new line, and a tap on the button sends, the field
  // staying focused all along (the keyboard neither closes nor comes back).
  const key = async (k, code, text, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code, modifiers, ...(type === "keyDown" && text ? { text } : {}) }); await sleep(60); };
  const openChat = async () => { await ev(`window.__echo.go({ name: "home" }), window.__echo.go({ name: "chat", id: window.__echo.client.convs.find((c) => c.kind === "direct").id }), 1`); await sleep(300); await ev(`document.getElementById("msg").focus(), 1`); };
  const mine = (text) => `window.__echo.client.convs.find((c) => c.kind === "direct").messages.filter((m) => m.from === "me" && m.text === ${JSON.stringify(text)}).length`;
  await openChat();
  await send("Input.insertText", { text: "one" }); await key("Enter", 13, "\r", 8); await send("Input.insertText", { text: "two" });
  check((await ev(`document.getElementById("msg").value`)) === "one\ntwo", "a computer: Shift+Enter starts a new line");
  await key("Enter", 13, "\r"); await sleep(500);
  check((await ev(mine("one\ntwo"))) === 1, "a computer: Enter sends");
  await phone(true); await openChat();
  await send("Input.insertText", { text: "three" }); await key("Enter", 13, "\r"); await send("Input.insertText", { text: "four" });
  check((await ev(`document.getElementById("msg").value`)) === "three\nfour" && (await ev(mine("three"))) === 0, "a phone: Enter starts a new line");
  const tapAt = await ev(`(() => { window.lost = 0; window.watching = true; const see = () => { if (document.activeElement?.id !== "msg") window.lost++; if (window.watching) requestAnimationFrame(see); }; see(); const r = document.querySelector(".composer .send").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [tapAt] }); await sleep(60); await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(1500);
  const lostFocus = await ev(`(window.watching = false, window.lost)`);
  check((await ev(mine("three\nfour"))) === 1, "a phone: a tap on the button sends");
  check(lostFocus === 0 && (await ev(`document.activeElement?.id`)) === "msg", `the keyboard stays up (${lostFocus} frames without it)`);

  // 1. A channel with enough posts to scroll.
  await phone(true);
  await ev(`(async () => { const c = await window.__echo.client.createChannel("News"); window.chan = c.id; for (let i = 1; i <= 14; i++) await window.__echo.client.publishChannelPost(c.id, { text: "Post number " + i }); window.__echo.go({ name: "chat", id: c.id }); return 1; })()`);
  await wait(`document.querySelectorAll(".channel-post").length === 14 && !document.querySelector(".channel-status")`, "fourteen posts");
  await ev(`${list}.scrollTop = 500, 1`);
  const top0 = await ev(`${list}.scrollTop`);
  check(top0 > 300, `scrolled down (${top0} px)`);
  await ev(`document.querySelectorAll(".channel-post")[6].querySelector(".channel-reaction.add").click(), 1`);
  await wait(`document.querySelectorAll(".channel-reaction:not(.add)").length === 6`, "the six reactions open");
  check(await ev(`${list}.scrollTop`) === top0, "opening the reactions keeps the list where it was");
  await ev(`document.querySelector(".channel-reaction:not(.add)").click(), 1`);
  await wait(`document.querySelectorAll(".channel-reaction .n").length === 1`, "the reaction is given");
  check(await ev(`${list}.scrollTop`) === top0, "and giving one too");

  // 2. Posting from a phone.
  await ev(`(() => { const i = document.getElementById("msg"); i.focus(); i.value = "The latest"; i.dispatchEvent(new Event("input")); i.form.requestSubmit(); return 1; })()`);
  await wait(`document.body.innerText.includes("The latest") && !document.querySelector(".channel-status")`, "the post is sent");
  await sleep(500);
  check(await ev(`document.activeElement?.id !== "msg"`), "the field is left: the keyboard closes");
  check(await ev(`Math.abs(${list}.scrollHeight - ${list}.scrollTop - ${list}.clientHeight) < 4`), "the new post is in view");
  check(await ev(`document.getElementById("msg").value === ""`), "the field is empty");
  if (bad.length) throw new Error(bad.join("; "));
  console.log("CHANNEL SCROLL OK");
  await done(0);
} catch (e) { console.log("CHANNEL SCROLL FAILED:", e.message); await done(1); }
