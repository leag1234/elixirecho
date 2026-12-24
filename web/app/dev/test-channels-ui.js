// The Channels UI, in two real browsers against the local relay.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("CHANNELS_SHOTS") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("CHANNELS UI SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("CHANNELS UI SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(100); } };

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
    const has = async (s) => await ev(`document.body.innerText.includes(${J(s)})`);
    const clickText = async (sel, wanted) => { await ev(`(() => { const el = [...document.querySelectorAll(${J(sel)})].find((b) => b.innerText.trim().includes(${J(wanted)})); if (!el) throw new Error(${J(wanted)}); el.click(); return 1; })()`); };
    const shot = async (file) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
    await send("Page.enable"); await send("Runtime.enable");
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
    await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
    await send("Page.navigate", { url: APP });
    await wait(`!!window.__echo?.client?.store`, `${name} app`, 40000);
    return { name, ev, wait, T, has, clickText, shot, close: async () => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} } };
  } catch (e) {
    try { proc.kill("SIGKILL"); } catch {}
    throw e;
  }
}

let bob, carol;
try {
  bob = await browser("Bob", 9910);
  carol = await browser("Carol", 9911);
  await bob.ev(`window.__echo.client.setName("Bob").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await carol.ev(`window.__echo.client.setName("Carol").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await bob.wait(`document.querySelectorAll(".tabbar button").length === 3`, "Bob tabs");
  await carol.wait(`document.querySelectorAll(".tabbar button").length === 3`, "Carol tabs");

  await bob.ev(`window.__echo.go({ name: "newChannel" }), 1`);
  await bob.wait(`!!document.getElementById("cname")`, "the channel form");
  await bob.ev(`document.getElementById("cname").value = "Alertes", 1`);
  await bob.clickText("button", await bob.T("channel.create"));
  await bob.wait(`!!window.__echo.client.convs.find((c) => c.kind === "channel")`, "the channel is created");
  const link = await bob.ev(`window.__echo.client.channelLink(window.__echo.client.convs.find((c) => c.kind === "channel").id)`);
  if (!link) throw new Error("no channel link");
  await bob.shot("1-channel-info");

  await carol.ev(`window.__echo.go({ name: "channelJoin", link: ${J(link)} }), 1`);
  await carol.wait(`document.body.innerText.includes("Alertes")`, "the join screen");
  await carol.clickText("button", await carol.T("channel.join"));
  await carol.wait(`!!window.__echo.client.convs.find((c) => c.kind === "channel")`, "Carol joins");
  await carol.wait(`document.body.innerText.includes("Canal d'information")`, "Carol returns home");
  await carol.ev(`window.__echo.go({ name: "chat", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await carol.shot("2-channel-joined");

  await bob.ev(`window.__echo.go({ name: "chat", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await bob.wait(`!!document.getElementById("msg")`, "the owner composer");
  await bob.ev(`document.getElementById("msg").value = "Tempête ce soir", document.querySelector("form").requestSubmit(), 1`);
  await carol.wait(`document.body.innerText.includes("Tempête ce soir")`, "Carol sees the post");
  await carol.shot("3-channel-post");

  await carol.ev(`document.querySelector(".channel-reaction.add").click(), 1`);
  await carol.wait(`document.querySelectorAll(".channel-reaction:not(.add)").length === 6`, "the six reactions open");
  await carol.ev(`document.querySelector(".channel-reaction:not(.add)").click(), 1`);
  await bob.wait(`document.querySelector(".channel-reaction .n")?.innerText === "1"`, "the reaction count");
  await bob.wait(`document.querySelector(".channel-views")?.innerText.trim() === "1"`, "the owner sees one view");
  const anonymous = await bob.ev(`![...document.querySelectorAll(".channel-reaction")].some((b) => b.innerText.includes("Carol"))`);
  if (!anonymous) throw new Error("reaction shows a name");
  await bob.shot("4-channel-reaction");

  // The owner renames and describes the channel from its info screen; the reader sees both.
  await bob.ev(`window.__echo.go({ name: "channelInfo", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await bob.wait(`!!document.getElementById("chname")`, "the owner's edit card");
  await bob.ev(`document.getElementById("chname").value = "Alertes météo", document.getElementById("chabout").value = "Les alertes de la vallée, en direct.", document.getElementById("chname").form.requestSubmit(), 1`);
  await carol.wait(`window.__echo.client.convs.find((c) => c.kind === "channel")?.about === "Les alertes de la vallée, en direct."`, "the reader gets the description");
  await carol.ev(`window.__echo.go({ name: "channelInfo", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await carol.wait(`document.body.innerText.includes("Alertes météo") && document.body.innerText.includes("Les alertes de la vallée")`, "the reader's info screen");
  if (await carol.ev(`!!document.getElementById("chname")`)) throw new Error("a reader can edit the channel");
  await bob.wait(`document.body.innerText.includes("1 abonné")`, "the owner sees one subscriber");
  await bob.shot("5-owner-info");
  await carol.shot("6-reader-info");

  // Restarting the app with channels (owner and reader): it starts, with no start error, even briefly.
  for (const who of [bob, carol]) {
    const bad = await who.T("common.startError");
    await who.ev(`location.reload(), 1`);
    await sleep(300);
    for (let i = 0; i < 40; i++) { if (await who.has(bad)) throw new Error(`${who.name}: "${bad}" after a restart`); await sleep(100); }
    await who.wait(`!!window.__echo?.client?.convs?.some((c) => c.kind === "channel") && document.querySelectorAll(".tabbar button").length === 3`, `${who.name} restarts with the channel`);
    if (await who.has(bad)) throw new Error(`${who.name}: "${bad}" after a restart`);
  }
  console.log("CHANNELS UI OK");
  await Promise.all([bob.close(), carol.close()]);
  Deno.exit(0);
} catch (e) {
  console.log("CHANNELS UI FAILED:", String(e.message || e));
  if (carol) console.log("Carol state:", await carol.ev(`JSON.stringify({ text: document.body.innerText.slice(0, 300), convs: window.__echo?.client?.convs?.map((c) => ({ id: c.id, kind: c.kind, name: c.name, left: c.left })) })`));
  await Promise.allSettled([bob?.close(), carol?.close()]);
  Deno.exit(1);
}
