// What people read from the project (Deno + headless Chrome, local relay):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-news.js http://127.0.0.1:8800/app/
// "What's new" shows once after an update, never to someone new; the official channel can be joined from it.
// A notice (notice.js) shows only if signed by the project's key; "OK" and a withdrawal hide it.
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { signEvent } from "../src/nostr.js";
import { NOTICE_CONTEXT, readNotice } from "../src/notice.js";
import { NEWS, OFFICIAL_CHANNEL } from "../src/whatsnew.js";
import "../src/proto.js"; // before channels.js, which needs it
import { decodeChannelLink } from "../src/channels.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("NEWS_SHOTS") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("NEWS SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("NEWS SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };

const profile = await Deno.makeTempDir();
const port = 9400 + Math.floor(Math.random() * 400);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const done = async (code) => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("NEWS FAILED: still running after 6 minutes"); done(1); }, 360000);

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
  await send("Page.enable"); await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  const load = async () => { await send("Page.navigate", { url: "about:blank" }); await send("Page.navigate", { url: APP }); await wait(`Array.isArray(window.__echo?.client?.convs) && !!window.__echo.client._readNotice`, "the app", 40000); await sleep(500); };
  await load();
  const ok = await T("common.ok"), all = await T("news.all"), follow = await T("news.follow");
  const has = (sel) => ev(`!!document.querySelector(${J(sel)})`);

  await ev(`window.__echo.client.setName("Tester").then(() => window.__echo.client.createGroupConv("Famille")).then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await sleep(300);
  check(!(await has(".tip.news")), "someone new: no note about an update they never had");
  // Someone here since before the last entry, on a version without this feature.
  await ev(`(async () => { const c = window.__echo.client; c.me = { ...c.me, created: 1e12 }; await c.store.set("me", c.me); return 1; })()`);
  await load();
  await wait(`!!document.querySelector(".tip.news")`, "the note");
  const card = await ev(`document.querySelector(".tip.news").innerText`);
  check(NEWS[0].notes.fr.every((x) => card.includes(x)), "after an update: what changed, in the app's language");
  await shot("1-news");
  await click(all, ".tip.news");
  await wait(`document.querySelectorAll(".news-list li").length >= ${NEWS[0].notes.fr.length}`, "the screen");
  check(!(await has(".tip.news")), "every change, on its own screen");
  await shot("2-screen");
  // Someone who follows a channel that is not theirs (the screen once failed for them), then the official one.
  await ev(`(async () => { const c = window.__echo.client; const ch = await c.createChannel("Another"); const x = c.convs.find((y) => y.id === ch.id); x.role = "subscriber"; window.__echo.go({ name: "home" }); window.__echo.go({ name: "news" }); return 1; })()`);
  await wait(`document.querySelectorAll(".news-list li").length >= ${NEWS[0].notes.fr.length}`, "the screen, with a channel followed");
  check(await ev(`document.body.innerText.includes(${J(follow)})`), "with another channel followed: the changes show, the official one is still offered");
  await ev(`(() => { const c = window.__echo.client, x = c.convs.find((y) => y.kind === "channel"); window.wasOwner = x.ownerHash; x.ownerHash = ${J(decodeChannelLink(OFFICIAL_CHANNEL).ownerHash)}; window.__echo.go({ name: "home" }); window.__echo.go({ name: "news" }); return 1; })()`);
  check((await ev(`document.querySelectorAll(".news-list li").length > 0`)) && !(await ev(`document.body.innerText.includes(${J(follow)})`)), "the official one followed: no longer offered");
  await ev(`(() => { window.__echo.client.convs.find((y) => y.kind === "channel").ownerHash = window.wasOwner; window.__echo.go({ name: "home" }); window.__echo.go({ name: "news" }); return 1; })()`);
  await click(follow, "main, #app, body");
  await wait(`!!document.querySelector(".view-channelJoin") && window.__echo.client.channelPeeks.size > 0`, "the channel");
  check(true, "the official channel is looked up from there");
  await load();
  check(!(await has(".tip.news")), "shown once only");

  // Notices, with keys of this test.
  const k = ml_dsa87.keygen(crypto.getRandomValues(new Uint8Array(32))), bad = ml_dsa87.keygen(crypto.getRandomValues(new Uint8Array(32)));
  const sk = [...schnorr.utils.randomSecretKey()].map((b) => b.toString(16).padStart(2, "0")).join("");
  const b64 = (u8) => btoa(String.fromCharCode(...u8)), te = new TextEncoder();
  const make = (text, { at = Date.now(), days = 7, by = k, ctx = NOTICE_CONTEXT, from = sk } = {}) => {
    const b = J({ v: 1, at, until: at + days * 86400000, text });
    return signEvent({ content: J({ b, s: b64(ml_dsa87.sign(te.encode(b), by.secretKey, { context: ctx })) }), ...(from ? { sk: from } : {}) });
  };
  const keys = { author: make({ en: "x" }).pubkey, key: b64(k.publicKey) };
  const reads = (e, now) => !!readNotice(e, now ?? Date.now(), keys);
  const hour = 3600000, good = make({ en: "x" });
  check(reads(good) && !readNotice(good), "signed by this key: read with it, refused by the real app");
  check(!reads(make({ en: "x" }, { by: bad })) && !reads(make({ en: "x" }, { from: null })), "another key or another author: refused");
  check(!reads(make({ en: "x" }, { ctx: te.encode("echo-android-update") })), "a signature made for an update: refused");
  check(!reads(make({ en: "x" }, { days: 31 })) && !reads(good, Date.now() + 8 * 24 * hour) && !reads(make({ en: "x" }, { at: Date.now() + 48 * hour })), "too long, expired, or from the future: refused");
  const changed = make({ en: "x" }); changed.content = changed.content.replace('\\"en\\":\\"x', '\\"en\\":\\"y');
  check(!reads(changed), "one letter changed: refused");
  check(readNotice(make({ en: "a\u202eb" }), Date.now(), keys).text.en === "a b", "characters that turn text around are removed");

  const relay = new WebSocket(`${TEST_RELAY}/relay.primal.net`); await new Promise((r) => { relay.onopen = r; });
  const put = (e) => relay.send(J(["EVENT", e]));
  await ev(`(async () => { const c = window.__echo.client; c.noticeKeys = ${J(keys)}; await c.watchNotices(); window.__echo.go({ name: "home" }); return 1; })()`);
  put(make({ en: "Forged", fr: "Faux" }, { by: bad }));
  await sleep(1000);
  check(!(await has(".tip.from-project")), "a forged notice on the relay: nothing shows");
  put(make({ en: "Please update Echo.", fr: "Mettez Echo \u00e0 jour : https://exemple.fr" }));
  await wait(`!!document.querySelector(".tip.from-project")`, "the notice");
  check(await ev(`document.querySelector(".tip.from-project").innerText.includes("Mettez Echo") && !document.querySelector(".tip.from-project a")`), "a signed one shows, in the app's language, without a clickable link");
  await shot("3-notice");
  await click(ok, ".tip.from-project");
  await wait(`!document.querySelector(".tip.from-project")`, "OK");
  put(make({ en: "Second" }));
  await wait(`document.querySelector(".tip.from-project")?.innerText.includes("Second")`, "a later one");
  put(make({}));
  await wait(`!document.querySelector(".tip.from-project")`, "withdrawn");
  check(true, "OK hides it, a later one shows, a withdrawal removes it");
  relay.close();
  check(!logs.some((l) => l.level === "error" && !/favicon|ERR_/.test(l.text)), "no error in the page");
  console.log("NEWS OK");
  await done(0);
} catch (e) {
  console.log("NEWS FAILED:", String(e.message || e));
  for (const l of logs.slice(-10)) console.log("browser:", l.text, l.url || "");
  await done(1);
}
