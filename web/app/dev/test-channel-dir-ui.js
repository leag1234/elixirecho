// The public channel directory UI, in two real browsers against the local relay.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("CHANNELS_SHOTS") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CHANNEL DIR UI SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("CHANNEL DIR UI SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(100); } };

async function browser(name, port) {
  const profile = await Deno.makeTempDir();
  const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
  try {
    let target;
    for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
    if (!target) throw new Error(`${name}: Chrome debugger not ready`);
    const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
    let id = 0; const pend = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
    const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
    const wait = async (expr, what, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { if (await ev(expr)) return; await sleep(100); } const text = await ev(`document.body.innerText.slice(0, 500)`); throw new Error(`timeout: ${what}; page: ${text}`); };
    const T = async (key, args) => await ev(`window.__echo.t(${J(key)}, ${J(args || {})})`);
    const clickText = async (sel, wanted) => { await ev(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((b) => b.innerText.trim().includes(${J(wanted)})); if (!el) throw new Error(${J(wanted)}); el.click(); return 1; })()`); };
    const shot = async (file) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
    await send("Page.enable"); await send("Runtime.enable"); await send("Page.setBypassCSP", { enabled: true }); await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
    await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
    await send("Page.navigate", { url: APP });
    await wait(`!!window.__echo?.client?.store`, `${name} app`, 40000);
    return { name, ev, wait, T, clickText, shot, close: async () => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} } };
  } catch (e) { try { proc.kill("SIGKILL"); } catch {} throw e; }
}

let owner, stranger;
try {
  owner = await browser("Owner", 9912);
  stranger = await browser("Stranger", 9913);
  await owner.ev(`window.__echo.client.setName("Owner").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await stranger.ev(`window.__echo.client.setName("Stranger").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  // Both profiles in place before going on (on a busy machine, setting a name can take a while).
  await owner.wait(`!!window.__echo.client.me && document.querySelectorAll(".tabbar button").length === 3`, "Owner's profile", 40000);
  await stranger.wait(`!!window.__echo.client.me && document.querySelectorAll(".tabbar button").length === 3`, "Stranger's profile", 40000);
  await owner.ev(`window.__echo.go({ name: "newChannel" }), 1`);
  await owner.wait(`!!document.getElementById("cname")`, "the channel form");
  await owner.ev(`document.getElementById("cname").value = "Café public", document.getElementById("cname").form.requestSubmit(), 1`);
  await owner.wait(`!!window.__echo.client.convs.find((c) => c.kind === "channel")`, "the channel is created");
  await owner.ev(`window.__echo.go({ name: "channelInfo", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await owner.wait(`!!document.getElementById("channel-public")`, "the public switch");
  await owner.shot("channel-dir-public-switch");
  await owner.ev(`document.getElementById("channel-public").click(), 1`);
  await owner.wait(`window.__echo.client.convs.find((c) => c.kind === "channel")?.public`, "the channel is public");

  await stranger.ev(`window.__echo.go({ name: "channelDir" }), 1`);
  await stranger.wait(`!!document.getElementById("channel-dir-search")`, "the search screen");
  await stranger.ev(`(() => { const i = document.getElementById("channel-dir-search"); i.value = "cafe"; i.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
  await stranger.wait(`document.body.innerText.includes("Café public")`, "the search result");
  await stranger.shot("channel-dir-search-results");
  // Left and opened again, twice: the search works every time (issue 24).
  for (let i = 0; i < 2; i++) {
    await stranger.ev(`window.__echo.go({ name: "home" }), 1`); await sleep(500);
    await stranger.ev(`window.__echo.go({ name: "channelDir" }), 1`);
    await stranger.wait(`!!document.querySelector(".channel-dir-item") && document.body.innerText.includes("Café public")`, `the results again (${i + 2})`, 12000);
  }
  await stranger.clickText(".channel-dir-item .row", "Café public");
  await stranger.wait(`document.body.innerText.includes(${J(await stranger.T("channel.join"))})`, "the join screen");
  // The listing is checked against the channel's owner: joining is allowed (it once said "Joining is disabled").
  await stranger.wait(`[...document.querySelectorAll(".actions button.primary")].some((b) => !b.disabled)`, "the Join button is enabled", 20000);
  if (await stranger.ev(`document.body.innerText.includes(${J(await stranger.T("channel.listingBad"))})`)) throw new Error("a genuine listing is said not to match its owner");
  await stranger.ev(`[...document.querySelectorAll(".actions button.primary")].find((b) => !b.disabled).click(), 1`);
  await stranger.wait(`window.__echo.client.convs.some((c) => c.kind === "channel" && c.name === "Café public")`, "joined from the directory", 20000);
  // A channel already followed: marked in the results, and a tap opens it (issue 25). Its link too.
  await stranger.wait(`!!document.querySelector(".view-chat")`, "the channel opens", 20000);
  await stranger.ev(`window.__echo.go({ name: "channelDir" }), 1`);
  await stranger.wait(`!!document.querySelector(".channel-have")`, "the mark of a followed channel", 12000);
  await stranger.shot("channel-dir-followed");
  await stranger.clickText(".channel-dir-item .row", "Café public");
  await stranger.wait(`!!document.querySelector(".view-chat") && !document.querySelector(".view-channelJoin")`, "a followed channel opens from the results", 5000);
  const link = await owner.ev(`window.__echo.client.channelLink(window.__echo.client.convs.find((c) => c.kind === "channel").id)`);
  await stranger.ev(`window.__echo.go({ name: "home" }), window.__echo.go({ name: "channelJoin", link: ${J(link)} }), 1`);
  await stranger.wait(`!!document.querySelector(".view-chat") && !document.querySelector(".view-channelJoin")`, "a followed channel opens from its link", 5000);
  // A phone: the bar of a channel where only its owners post stays low, its text has the width (#11 on GitHub).
  await stranger.wait(`!!document.querySelector(".channel-foot")`, "the channel's bottom bar", 20000);
  const foot = await stranger.ev(`(() => { const f = document.querySelector(".channel-foot"), x = f.querySelector(".channel-foot-text"), b = f.querySelector(".channel-foot-btn"); return { h: Math.round(f.getBoundingClientRect().height), text: Math.round(x.getBoundingClientRect().width), w: Math.round(f.getBoundingClientRect().width), label: getComputedStyle(b.querySelector(".channel-foot-label")).display, name: b.getAttribute("aria-label") }; })()`);
  console.log("bottom bar:", JSON.stringify(foot));
  if (!(foot.h <= 72 && foot.text >= foot.w * 0.6 && foot.label === "none" && foot.name)) throw new Error(`the channel's bottom bar takes too much room: ${JSON.stringify(foot)}`);
  console.log("CHANNEL DIR UI OK");
  await Promise.all([owner.close(), stranger.close()]);
  Deno.exit(0);
} catch (e) {
  console.log("CHANNEL DIR UI FAILED:", String(e.message || e));
  await Promise.allSettled([owner?.close(), stranger?.close()]);
  Deno.exit(1);
}
