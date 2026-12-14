// Payment requests in euros (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-pay.js http://127.0.0.1:8800/app/
// Alice (a Client here) asks Bob (the app, in French) to pay: amount, payee, IBAN in groups, the EPC QR
// code, "I paid" back to Alice, a second request with another IBAN flagged, settled requests. Bob asks
// through the form (a wrong IBAN is caught). Only the requester settles or cancels; nobody says they paid
// their own request; a request with a wrong IBAN never leaves.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("PAY SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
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
setTimeout(() => { console.log("PAY FAILED: still running after 6 minutes"); done(1); }, 360000);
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
  const SHOTS = Deno.env.get("PAY_SHOTS");
  const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  const card = (n) => `[...document.querySelectorAll(".msg .pay")][${n}]`;
  const cardText = (n) => ev(`${card(n)}?.innerText || ""`);
  const IBAN_A = "FR7630006000011234567890189", IBAN_A2 = "DE89370400440532013000", IBAN_B = "BE68539007547034";

  // 1. A request that is not one is refused before it leaves.
  let sent = null;
  try { sent = await alice.sendPay(conv().id, { amt: 1250, iban: "FR7630006000011234567890188", name: "Alice Martin" }); } catch {}
  check(!sent && !conv().messages.some((x) => x.pay), "a wrong IBAN (check digits) is refused");

  // 2. Alice asks Bob for 12,50 €: Bob sees the amount, the payee, the IBAN in groups of four.
  await alice.sendPay(conv().id, { amt: 1250, iban: IBAN_A, name: "Alice Martin", why: "Pizza de samedi" });
  await wait(`!!${card(0)}`, "the request at Bob's");
  const t0 = await cardText(0);
  check(/12,50\s€/.test(t0) && t0.includes("Alice Martin") && t0.includes("FR76 3000 6000 0112 3456 7890 189") && t0.includes("Pizza de samedi"), "Bob sees 12,50 €, the payee, the IBAN, the reason");
  check(!(await ev(`!!${card(0)}.querySelector(".pay-alert")`)), "a first request: no warning");
  await shot("1-request");

  // 3. The EPC QR code for another device.
  await ev(`[...${card(0)}.querySelectorAll("button")].find((b) => b.textContent.includes("QR code")).click(), 1`);
  await wait(`!!document.querySelector(".pay-qr svg path")`, "the QR code");
  check(await ev(`document.querySelector(".pay-qr-sum").textContent.includes("Alice Martin")`), "the QR code panel names the payee");
  // What a banking app reads (Chrome's own QR decoder, where it has one).
  const decoded = await ev(`(async () => {
    if (!("BarcodeDetector" in window)) return null;
    const svg = document.querySelector(".pay-qr svg"); const img = new Image();
    img.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(svg).replace('class="qr-bg"', 'fill="#fff"').replace('class="qr-fg"', 'fill="#000"'));
    await img.decode();
    const c = document.createElement("canvas"); c.width = c.height = 600; c.getContext("2d").drawImage(img, 0, 0, 600, 600);
    return (await new BarcodeDetector({ formats: ["qr_code"] }).detect(c))[0]?.rawValue ?? "";
  })()`);
  const epc = "BCD\n002\n1\nSCT\n\nAlice Martin\n" + IBAN_A + "\nEUR12.50\n\n\nPizza de samedi";
  if (decoded === null) console.log("--   no QR decoder in this Chrome: EPC content not read back");
  else check(decoded === epc, `the QR code holds the EPC transfer: ${JSON.stringify(decoded)}`);
  await shot("2-qr");
  await ev(`[...document.querySelectorAll(".sheet.panel button")].find((b) => b.textContent.trim() === "Annuler").click(), 1`);
  await wait(`!document.querySelector(".pay-qr")`, "the panel closed");

  // 4. Bob says he paid: Alice sees it.
  const req = () => conv().messages.find((x) => x.from === "me" && x.pay?.iban === IBAN_A);
  await ev(`[...${card(0)}.querySelectorAll("button")].find((b) => b.textContent.includes("J'ai payé")).click(), 1`);
  for (let i = 0; i < 100 && !Object.keys(req().pay.paid || {}).length; i++) await sleep(200);
  check(Object.keys(req().pay.paid).length === 1, "Alice sees that Bob said he paid");
  await wait(`${card(0)}.innerText.includes("Vous avez indiqué avoir payé")`, "Bob's button says so");

  // 5. Another request from Alice with another IBAN: flagged at Bob's (fake bank details fraud).
  await alice.sendPay(conv().id, { amt: 3000, iban: IBAN_A2, name: "Alice Martin", why: "Loyer" });
  await wait(`!!${card(1)}`, "the second request");
  const alert = await ev(`${card(1)}.querySelector(".pay-alert")?.textContent || ""`);
  check(alert.includes("0189") && alert.includes("Alice"), `another IBAN than last time is flagged: "${alert.slice(0, 90)}…"`);
  await shot("3-changed");

  // 6. Alice settles the first one: Bob's card says so, no more buttons.
  await alice.closePay(conv().id, req().id, "done");
  await wait(`${card(0)}.innerText.includes("Réglée") && !${card(0)}.querySelector(".pay-actions")`, "settled at Bob's");
  check(true, "the requester settles: 'Réglée' on Bob's side");

  // 7. Bob asks Alice through the form: wrong IBAN first, then right, amount typed as "1 234,5".
  await ev(`document.querySelector("button.attach").click(), 1`);
  await wait(`!!document.querySelector(".sheet.panel .tiles")`, "the + menu");
  await ev(`[...document.querySelectorAll(".tile")].find((b) => b.textContent.includes("Demande de paiement")).click(), 1`);
  await wait(`!!document.getElementById("payiban")`, "the request form");
  const fill = (id, v) => ev(`(() => { const i = document.getElementById(${JSON.stringify(id)}); i.value = ${JSON.stringify(v)}; return 1; })()`);
  await fill("payamt", "1 234,5"); await fill("paywhy", "Billets de train"); await fill("payname", "Bob Durand"); await fill("payiban", "BE68 5390 0754 7035");
  const sendBtn = `[...document.querySelectorAll(".sheet.panel button")].find((b) => b.textContent.trim() === "Envoyer la demande")`;
  await ev(`${sendBtn}.click(), 1`);
  await wait(`!document.querySelector(".sheet.panel .warn").hidden`, "the error");
  check((await ev(`document.querySelector(".sheet.panel .warn").textContent`)).includes("IBAN"), "a wrong IBAN is caught in the form");
  await shot("4-form");
  await fill("payiban", "be68 5390 0754 7034");
  await ev(`${sendBtn}.click(), 1`);
  const fromBob = () => conv().messages.find((x) => x.from === "peer" && x.pay);
  for (let i = 0; i < 150 && !fromBob(); i++) await sleep(200);
  const pb = fromBob()?.pay;
  check(pb?.amt === 123450 && pb.iban === IBAN_B && pb.name === "Bob Durand" && pb.why === "Billets de train", `Alice receives 1 234,50 € to ${pb?.iban}`);

  // 8. Someone else than the requester cannot settle or cancel it; they can say they paid.
  await alice.enqueue(() => alice._sendControl(conv(), { t: "pay-close", to: alice.refOf(conv(), fromBob()), st: "cancel" }));
  await alice.markPaid(conv().id, fromBob().id, true);
  await wait(`${card(2)}.innerText.includes("Alice indique avoir payé")`, "Alice's word at Bob's");
  check(!(await ev(`${card(2)}.innerText.includes("annulée")`)), "a cancel sent by Alice for Bob's request changes nothing");
  await alice.markPaid(conv().id, req().id, true);
  check(!Object.keys(req().pay.paid).some((k) => k === conv().myPerson), "the requester cannot say they paid themself");
  await shot("5-paid");
  await ev(`[...${card(2)}.querySelectorAll("button")].find((b) => b.textContent.includes("Marquer comme réglée")).click(), 1`);
  for (let i = 0; i < 100 && fromBob().pay.st !== "done"; i++) await sleep(200);
  check(fromBob().pay.st === "done", "Bob settles his request: Alice sees it settled");
  console.log("\nPAY OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
