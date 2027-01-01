// Deleting an invitation nobody answered (Deno, then headless Chrome; local relay only):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-invite-delete.js http://127.0.0.1:8800/app/
// 1. Off the list, for good; the link then says so, and answering is refused (no conversation nobody reads).
// 2. Someone already waiting (classic join) is told. A forged "withdrawn" changes nothing.
// 3. Answered in the meantime, or a group's invitation: not deleted.
// 4. On screen: a long press in the list, the button on the invitation's screen, a received one.
import { Client, decodeInvite } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("INVITE_SHOTS") || "";
if (!TEST_RELAY) { console.log("INVITE DELETE SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(100); } };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const mk = async (name, store = mem()) => { const c = new Client(store, {}); await c.init(); if (!c.me) await c.setName(name); c.batchMs = 200; c.updateIntervalMs = 1e12; return c; };
const helloOf = (c) => [...c.peeks.values()][0]?.hello;

try {
  await Promise.all([
    (async () => { // 1
      const store = mem(), alice = await mk("Alice", store), bob = await mk("Bob");
      const { fragment, id } = await alice.createInvite({ label: "Bob", text: "Salut" });
      await alice.queueMessage({ inviteId: id }, "Tu es là ?");
      check(await alice.deleteInvite(id) === true && !alice.invites.length, "deleted: off the list");
      check(!(await store.get("invites")).length, "and still gone after a restart");
      check(await alice.deleteInvite(id) === false, "deleting it twice does nothing");
      await sleep(500);
      const inv = decodeInvite(fragment);
      await bob.peekInvite(inv);
      await until(() => helloOf(bob)?.x, "the link says it was withdrawn");
      await sleep(500); // the first hello, whatever the order they come in
      check(helloOf(bob).x === 1 && !helloOf(bob).m && !helloOf(bob).k, "the link opened later: withdrawn, no message");
      let said = ""; bob.onNotice = (n) => { said = n; };
      await bob.acceptInvite(inv, { reply: "Coucou" });
      check(said.includes("Alice") && !bob.convs.length && !bob.joins.length, `answering is refused: ${said}`);
    })(),
    (async () => { // 2
      const alice = await mk("Alice"), carol = await mk("Carol"), dave = await mk("Dave");
      const { fragment, id } = await alice.createInvite({ label: "Carol" });
      alice.onJoin = alice.onWelcomeBack = async () => {}; // Alice's app has not seen the answer
      const join = await carol.acceptInvite(decodeInvite(fragment)); // without reading the hello first: the classic way
      check(join.status === "waiting", "someone waits for the answer");
      const rec = alice.invites[0];
      const other = (await dave.createInvite({ label: "X" }), dave.invites[0]);
      await dave.withdrawHello({ ...rec, kp: other.kp, priv: other.priv }); // has the link, not the key
      await sleep(1000);
      check(join.status === "waiting", "withdrawn by someone else who has the link: ignored");
      await alice.deleteInvite(id);
      await until(() => join.status === "withdrawn", "the one who waits is told");
      check(true, "the one who waits is told");
      await carol.forgetJoin(join.id);
      check(!carol.joins.length, "and can take it off the list");
    })(),
    (async () => { // 3
      const alice = await mk("Alice"), bob = await mk("Bob");
      const { fragment, id } = await alice.createInvite({ label: "Bob", text: "Salut" });
      await bob.acceptInvite(decodeInvite(fragment), { reply: "Coucou" });
      await until(() => alice.convs[0]?.messages.some((m) => m.text === "Coucou"), "the conversation");
      check(await alice.deleteInvite(id) === false && alice.convs.length === 1 && alice.invites.length === 1, "answered in the meantime: the conversation stays");
      const g = await alice.createGroupConv("Famille");
      await alice.groupLink(g.id);
      check(await alice.deleteInvite(alice.invites.find((i) => i.shared).id) === false, "a group's link has its own button");
    })(),
  ]);
} catch (e) { console.log("INVITE DELETE FAILED:", String(e.message || e)); Deno.exit(1); }

// --- 4. on screen
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("no Chrome found (set CHROME): screen not checked\nINVITE DELETE OK"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9400 + Math.floor(Math.random() * 400);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const done = async (code) => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("INVITE DELETE FAILED: still running after 6 minutes"); done(1); }, 360000);

const logs = [];
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
  if (!target) throw new Error("Chrome debugger not ready");
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } else if (m.method === "Log.entryAdded") logs.push(m.params.entry); };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r?.result?.value;
  };
  const wait = async (expr, what, ms = 30000) => { const start = Date.now(); while (Date.now() - start < ms) { if (await ev(expr)) return; await sleep(100); } const text = await ev(`document.body.innerText.slice(0, 500)`); throw new Error(`timeout: ${what}; page: ${text}`); };
  const T = async (key) => await ev(`window.__echo.t(${J(key)})`);
  const shot = async (file) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  const row = (name) => `[...document.querySelectorAll("main button.row")].find((x) => x.innerText.includes(${J(name)}))`;
  const hold = async (name) => {
    const r = await ev(`(() => { const q = ${row(name)}.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; })()`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: r.x, y: r.y }] });
    await sleep(700);
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await wait(`!!document.querySelector(".sheet")`, `the actions for ${name}`, 5000);
  };
  const press = async (text) => await ev(`(() => { const b = [...document.querySelectorAll(".sheet button")].find((x) => x.innerText.trim() === ${J(text)}); if (!b) throw new Error("no button " + ${J(text)}); b.click(); return 1; })()`);
  const home = async () => { await ev(`window.__echo.go({ name: "home" }), 1`); await wait(`!!document.querySelector("main ul.list")`, "the list"); };

  await send("Page.enable"); await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: APP });
  await wait(`!!window.__echo?.client?.store && Array.isArray(window.__echo.client.convs)`, "the app", 40000); // loaded: convs come at the end of the app's start
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
  await ev(`window.__echo.client.setName("Tester").then(() => 1)`);
  for (const n of ["Hugo", "Iris"]) await ev(`window.__echo.client.createInvite({ label: ${J(n)}, text: "Salut" }).then(() => 1)`);
  await home();
  await wait(`!!${row("Hugo")} && !!${row("Iris")}`, "two invitations waiting");
  await hold("Hugo");
  await shot("1-held");
  await press(await T("common.cancel"));
  await wait(`!document.querySelector(".sheet") && !!${row("Hugo")}`, "cancelled: nothing changes");
  await hold("Hugo");
  await press(await T("invite.delete"));
  await wait(`document.querySelector(".sheet")?.innerText.includes("Hugo")`, "the question");
  await shot("2-confirm");
  check(await ev(`window.__echo.client.invites.length`) === 2, "nothing deleted before the confirmation");
  check(await ev(`(() => { const p = document.querySelector(".sheet p"); return p.scrollWidth <= p.clientWidth; })()`), "the whole question can be read");
  await press(await T("conv.deleteYes"));
  await wait(`!document.querySelector(".sheet") && !${row("Hugo")} && !!${row("Iris")}`, "Hugo off the list, Iris still there");
  check(true, "a long press in the list deletes the invitation");

  const trash = `.chat-bar button.icon-btn[aria-label=${J(await T("invite.delete"))}]`;
  await ev(`${row("Iris")}.click(), 1`);
  await wait(`!!document.querySelector(${J(trash)})`, "the button on its screen");
  await shot("3-screen");
  await ev(`document.querySelector(${J(trash)}).click(), 1`);
  await wait(`!!document.querySelector(".sheet")`, "the question");
  await press(await T("conv.deleteYes"));
  await wait(`!document.querySelector(".sheet") && window.__echo.client.invites.length === 0 && !document.querySelector(".chat-bar")`, "back to the list");
  check(true, "the button on its screen deletes it, then back to the list");

  // Received: withdrawn, opened from its link; then one that waits, taken off the list.
  const zoe = await mk("Zoe");
  const a = await zoe.createInvite({ label: "Tester", text: "Salut" });
  await zoe.deleteInvite(a.id);
  await sleep(500);
  await ev(`location.hash = ${J("#i=" + a.fragment)}, 1`);
  await ev(`location.reload(), 1`);
  await sleep(500);
  await wait(`document.querySelector("main")?.innerText.includes(window.__echo?.t("join.withdrawn", { name: "Zoe" }))`, "the withdrawn invitation's screen", 40000);
  await shot("4-withdrawn");
  check(await ev(`!document.getElementById("reply")`), "a withdrawn invitation: said, nothing to answer");
  await ev(`[...document.querySelectorAll("main button")].find((b) => b.innerText.trim() === ${J(await T("common.backToChats"))}).click(), 1`);
  zoe.onJoin = zoe.onWelcomeBack = async () => {};
  const b = await zoe.createInvite({ label: "Tester" });
  await ev(`import("./src/proto.js").then((p) => window.__echo.client.acceptInvite(p.decodeInvite(${J(b.fragment)}))).then(() => 1)`);
  await home();
  await wait(`!!${row("Zoe")}`, "the received invitation waiting");
  await hold("Zoe");
  await press(await T("join.forget"));
  await press(await T("conv.deleteYes"));
  await wait(`!${row("Zoe")} && !window.__echo.client.joins.length`, "off the list");
  check(true, "a received invitation still waiting can be taken off the list");

  console.log("\nINVITE DELETE OK");
  await done(0);
} catch (e) {
  console.log("INVITE DELETE FAILED:", String(e.message || e));
  for (const l of logs.slice(-10)) console.log("browser:", l.text, l.url || "");
  await done(1);
}
