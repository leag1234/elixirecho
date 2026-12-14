// The list of conversations and coming back to one (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-convlist.js http://127.0.0.1:8800/app/
// Opening a conversation shows its latest message (scrolled to the bottom), also after going back to the
// list and coming again, with photos in it. A long press on a conversation in the list offers to archive
// it (it moves under "Archived", and comes back by itself with a new message) or to delete it.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CONVLIST SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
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
setTimeout(() => { console.log("CONVLIST FAILED: still running after 6 minutes"); done(1); }, 360000);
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
  await send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  await wait(`alice` && `true`, "");
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(300);
  // A long conversation: Alice writes 40 messages.
  for (let i = 1; i <= 40; i++) await alice.send(alice.convs[0].id, `Message numéro ${i} ${"blabla ".repeat(i % 5 * 4)}`);
  // Then photos (their height is known only once loaded), the last one at the very end.
  const photo = Deno.readFileSync(new URL("../img/icon-512.png", import.meta.url));
  for (let i = 0; i < 3; i++) await alice.sendFile(alice.convs[0].id, { bytes: photo, name: `photo${i}.png`, mime: "image/png", w: 512, h: 512 }, i === 2 ? "Dernière photo" : "");
  await wait(`document.body.innerText.includes("Dernière photo")`, "the photos", 120000);
  await sleep(500);
  check(Math.abs(await gap()) < 30, `while open: the latest message on screen (gap ${await gap()} px)`);
  await home();
  await openConv("Alice");
  await sleep(2500); // the photos load meanwhile
  const g1 = await gap();
  check(Math.abs(g1) < 30, `back to the conversation: scrolled to the latest message (gap ${g1} px)`);

  // Long press in the list: archive, then delete.
  await home();
  const hold = async (name) => {
    const r = await ev(`(() => { const b = [...document.querySelectorAll("main button.row")].find((x) => x.innerText.includes(${JSON.stringify(name)})); const q = b.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; })()`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: r.x, y: r.y }] });
    await sleep(700);
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await hold("Alice");
  await wait(`!!document.querySelector(".sheet")`, "the actions after a long press", 5000);
  const acts = await ev(`[...document.querySelectorAll(".sheet button")].map((b) => b.innerText.trim())`);
  check(acts.includes("Archiver") && acts.includes("Supprimer la conversation"), `long press: ${acts.join(" · ")}`);
  check(await ev(`document.querySelector("main").className.includes("view-home")`), "the long press does not open the conversation");
  await ev(`[...document.querySelectorAll(".sheet button")].find((b) => b.innerText.trim() === "Archiver").click(), 1`);
  await wait(`![...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Alice")) && document.body.innerText.includes("Archivées (1)")`, "archived: out of the list, under Archived (1)");
  check(true, "archive: the conversation goes under 'Archived (1)'");
  await alice.send(alice.convs[0].id, "Tu es là ?");
  await wait(`[...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Alice")) && !document.body.innerText.includes("Archivées (")`, "back in the list with a new message", 60000);
  check(true, "a new message brings it back to the list");
  await hold("Alice");
  await wait(`!!document.querySelector(".sheet")`, "the actions", 5000);
  await ev(`[...document.querySelectorAll(".sheet button")].find((b) => b.innerText.trim() === "Supprimer la conversation").click(), 1`);
  await wait(`document.querySelector(".sheet")?.innerText.includes("Supprimer la conversation avec Alice ?")`, "asks first", 5000);
  check(true, "delete: asks first, saying what it does");
  await ev(`[...document.querySelectorAll(".sheet button")].find((b) => b.innerText.trim() === "Supprimer").click(), 1`);
  await wait(`![...document.querySelectorAll("main button.row")].some((b) => b.innerText.includes("Alice")) && !document.querySelector(".sheet")`, "deleted");
  await ev(`location.reload(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the list after a reload");
  check(!(await ev(`document.body.innerText.includes("Alice")`)), "deleted: gone, also after a reload");
  console.log("\nCONVLIST OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
