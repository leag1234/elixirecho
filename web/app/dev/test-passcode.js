// The passcode, as a person uses it (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-passcode.js http://127.0.0.1:8800/app/
// The form opens on demand, warns first, survives a redraw, refuses a short code or two different ones;
// then Echo asks for the code at each start, refuses a wrong one, and everything is still there.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("PASS_SHOTS") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("PASSCODE SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("PASSCODE SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };

const profile = await Deno.makeTempDir();
const port = 9400 + Math.floor(Math.random() * 400);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const done = async (code) => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("PASSCODE FAILED: still running after 6 minutes"); done(1); }, 360000);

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
  const click = async (text, where = ".passcode") => await ev(`(() => { const b = [...document.querySelectorAll(${J(where)} + " button")].find((x) => x.innerText.trim() === ${J(text)}); if (!b) throw new Error("no button " + ${J(text)}); b.click(); return 1; })()`);
  const type = async (id, text) => { await ev(`(() => { const i = document.getElementById(${J(id)}); i.focus(); i.value = ""; return 1; })()`); await send("Input.insertText", { text }); };
  const card = () => ev(`document.querySelector(".passcode").innerText`);
  const see = async (file) => { if (!shots) return; await ev(`document.querySelector(".passcode").scrollIntoView({ block: "center" }), 1`); await shot(file); };

  await send("Page.enable"); await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: APP });
  await wait(`!!window.__echo?.client?.store && Array.isArray(window.__echo.client.convs)`, "the app", 40000); // loaded: convs come at the end of the app's start
  const S = Object.fromEntries(await Promise.all(["setPass", "changePass", "lockNow", "removePass", "passForget", "passTooShort", "passMismatch", "dataPasscode"].map(async (k) => [k, await T(`settings.${k}`)])));
  const error = await T("error.wrongPasscode"), unlock = await T("unlock.button"), cancel = await T("common.cancel");
  await ev(`window.__echo.client.setName("Tester").then(() => window.__echo.client.createGroupConv("Famille")).then(() => { window.__echo.go({ name: "security" }); return 1; })`);
  await wait(`!!document.querySelector(".passcode")`, "the card");
  await see("1-off");
  check(!(await ev(`!!document.getElementById("p1")`)), "no form before asking for it");
  await click(S.setPass);
  await wait(`document.activeElement?.id === "p1"`, "the form");
  check((await card()).includes(S.passForget), "the warning comes before choosing a code");
  await type("p1", "court");
  await type("p2", "court");
  await click(S.setPass);
  check((await card()).includes(S.passTooShort), "too short: said");
  await type("p1", "trois petits mots");
  await type("p2", "trois petits mot");
  await click(S.setPass);
  check((await card()).includes(S.passMismatch), "two different ones: said");
  await see("2-form");
  await ev(`window.__echo.render?.() ?? window.__echo.client.onChange(), 1`);
  await sleep(300);
  check(await ev(`document.getElementById("p1")?.value`) === "trois petits mots", "a message that comes in meanwhile does not empty the form");
  await click(cancel);
  check(!(await ev(`!!document.getElementById("p1")`)) && await ev(`window.__echo.client.store.mode`) !== "passcode", "cancel: nothing changed");
  await click(S.setPass);
  await type("p1", "trois petits mots");
  await type("p2", "trois petits mots");
  await click(S.setPass);
  await wait(`window.__echo.client.store.mode === "passcode" && !document.getElementById("p1")`, "the passcode set", 20000);
  const on = await card();
  check([S.dataPasscode, S.changePass, S.lockNow, S.removePass].every((x) => on.includes(x)), "on: what it does, change, lock, remove");
  await see("3-on");

  await click(S.lockNow);
  await sleep(500);
  await wait(`!!document.getElementById("pass")`, "the passcode asked", 40000);
  check(!(await ev(`document.body.innerText`)).includes("Famille"), "locked: nothing shown");
  await type("pass", "autre chose");
  await click(unlock, "form");
  await wait(`document.body.innerText.includes(${J(error)})`, "a wrong code refused", 20000);
  await type("pass", "trois petits mots");
  await click(unlock, "form");
  await wait(`document.body.innerText.includes("Famille")`, "the chats after the right code", 40000);
  check(true, "a wrong code is refused, the right one opens everything");
  await ev(`window.__echo.go({ name: "security" }), 1`);
  await wait(`!!document.querySelector(".passcode")`, "the card");
  await click(S.removePass);
  await wait(`window.__echo.client.store.mode !== "passcode" && document.querySelector(".passcode").innerText.includes(${J(S.setPass)})`, "the passcode removed");
  await ev(`location.reload(), 1`);
  await sleep(500);
  await wait(`document.body.innerText.includes("Famille")`, "the chats without a code", 40000);
  check(true, "removed: Echo opens without it");

  console.log("\nPASSCODE OK");
  await done(0);
} catch (e) {
  console.log("PASSCODE FAILED:", String(e.message || e));
  for (const l of logs.slice(-10)) console.log("browser:", l.text, l.url || "");
  await done(1);
}
