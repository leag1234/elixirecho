// On a computer, with the page's own security policy (not bypassed, unlike the other screen tests):
//   OC_TEST_RELAY=ws://127.0.0.1:7711 deno run -A --config bots/deno.json web/app/dev/test-keyboard.js http://127.0.0.1:8800/app/
// The accent colours show (issue 19); every control shows the keyboard focus (issue 18); Tab reaches "Reply" and
// "More" (issue 20), centred on the bubble (issue 17); a chat's actions, "Delete chat" included, have a button (issue 22).
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("KEYBOARD_SHOTS") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("KEYBOARD SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("KEYBOARD SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bad = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) bad.push(what); };
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], stdout: "null", stderr: "null" }).spawn();
const done = async (code) => { try { proc.kill("SIGKILL"); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("KEYBOARD FAILED: still running after 2 minutes"); done(1); }, 120000);
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
  if (!target) throw new Error("Chrome debugger not ready");
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map(), logs = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } else if (m.method === "Log.entryAdded") logs.push(m.params.entry.text); };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r?.result?.value; };
  const wait = async (expr, what, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(100); } throw new Error(`timeout: ${what}; page: ${await ev(`document.body.innerText.slice(0, 300)`)}`); };
  const key = async (k, code, mod = 0) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code, modifiers: mod, ...(k === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); await sleep(40); };
  const tab = () => key("Tab", 9);
  const shot = async (file) => { if (!shots) return; await sleep(300); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "en"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: APP });
  await wait(`Array.isArray(window.__echo?.client?.convs)`, "the app", 40000);
  await ev(`window.__echo.client.setName("Tester").then(() => window.__echo.client.createGroupConv("Family")).then((c) => {
    window.conv = window.__echo.client.convs.find((x) => x.kind === "group");
    const k = window.__echo.client.myKey(conv), now = Date.now();
    conv.messages.push({ id: "a1", from: "peer", sender: "Ann", uid: "k1:a1", text: "Short", ts: now - 3000 }, { id: "a2", from: "peer", sender: "Ann", uid: "k1:a2", text: "With a reaction", ts: now - 2000, reactions: { "👍": ["x"] } },
      { id: "m1", from: "me", text: "Mine", ts: now - 1000, status: "failed", reactions: { "😢": ["x"] } });
    return 1; })`);

  // 1. Appearance: the colours, and nothing refused by the page's policy.
  logs.length = 0;
  await ev(`window.__echo.go({ name: "appearance" }), 1`);
  await wait(`document.querySelectorAll(".accent-dot").length > 5`, "the colours");
  const dots = await ev(`[...document.querySelectorAll(".accent-dot:not(.auto)")].map((d) => getComputedStyle(d).backgroundColor)`);
  check(new Set(dots).size === dots.length && !dots.includes("rgba(0, 0, 0, 0)"), `${dots.length} accent colours, all visible and different`);
  const sizes = await ev(`[...document.querySelectorAll(".text-size > span")].map((d) => parseFloat(getComputedStyle(d).fontSize))`);
  check(sizes[1] > sizes[0] + 4, `a small and a large A (${sizes.join(", ")} px)`);
  check(!logs.some((l) => /inline style/i.test(l)), "no style refused by the page's security policy");
  await ev(`document.querySelector(".accent-dots").scrollIntoView({ block: "center" }), 1`);
  await shot("1-appearance");

  // 2. The focus ring, with the Tab key.
  const ring = `(() => { const a = document.activeElement, s = getComputedStyle(a); return { what: a.type || a.tagName, ring: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2 || !!a.closest(".composer .field") }; })()`;
  const tour = async (name, view, n) => {
    await ev(`window.__echo.go(${view}), 1`); await sleep(300);
    await ev(`document.activeElement.blur(), 1`);
    const seen = new Set(), without = new Set();
    for (let i = 0; i < n; i++) { await tab(); const r = await ev(ring); if (r.what === "BODY") continue; seen.add(r.what); if (!r.ring) without.add(r.what); }
    check(seen.size > 1 && !without.size, `${name}: a ring on every control (${[...seen].join(", ")})${without.size ? `; none on ${[...without].join(", ")}` : ""}`);
    return seen;
  };
  const a = await tour("Appearance", `{ name: "appearance" }`, 45);
  check(a.has("range") && a.has("checkbox"), "the text size slider and the switches were among them");
  await tour("Settings", `{ name: "settings" }`, 25);
  await tour("New channel", `{ name: "newChannel" }`, 12);
  await ev(`document.getElementById("cname").focus(), 1`);
  await shot("2-field");

  // 3. "Reply" and "More" with the Tab key, and where they are.
  await ev(`window.__echo.go({ name: "chat", id: conv.id }), 1`);
  await wait(`document.querySelectorAll(".msg").length >= 3`, "the messages");
  await ev(`document.activeElement.blur(), 1`);
  const reached = new Set();
  for (let i = 0; i < 40; i++) {
    await tab();
    const r = await ev(`(() => { const b = document.activeElement, h = b.closest(".msg-hover"); return h ? { m: b.closest(".msg").dataset.id, name: b.getAttribute("aria-label"), seen: getComputedStyle(h).opacity === "1" } : null; })()`);
    if (r?.seen) reached.add(`${r.m} ${r.name}`);
    if (r?.m === "a2" && r.name === "Reply") await shot("3-reply");
  }
  check(["a1", "a2"].every((m) => reached.has(`${m} Reply`) && reached.has(`${m} More`)) && reached.has("m1 More"), `Tab reaches them, and they show (${[...reached].join(", ")})`);
  const off = await ev(`["a1", "a2", "m1"].map((m) => { const li = document.querySelector(\`.msg[data-id="\${m}"]\`), b = li.querySelector(".bubble").getBoundingClientRect(), h = li.querySelector(".msg-hover").getBoundingClientRect(); return { dy: Math.round(Math.abs(b.top + b.height / 2 - h.top - h.height / 2)), dx: Math.round(li.matches(".me") ? b.left - h.right : h.left - b.right) }; })`);
  check(off.every((o) => o.dy <= 1 && Math.abs(o.dx) <= 1), `centred on the bubble and against it, with a reaction or "Not sent" under it (${JSON.stringify(off)})`);
  for (const w of [1200, 900, 768, 420]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(200);
    const wide = await ev(`document.documentElement.scrollWidth - innerWidth`);
    check(wide <= 0, `no sideways scroll at ${w} px`);
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`document.querySelector('.msg[data-id="a1"] .msg-hover button').focus(), 1`);
  await key("Enter", 13); await sleep(300);
  check(await ev(`!!document.querySelector(".composer") && document.activeElement?.id === "msg" && /Short/.test(document.querySelector(".composer-wrap").innerText)`), "Enter on Reply: answering that message");

  // 4. The chat's actions from the list.
  await ev(`window.__echo.go({ name: "home" }), 1`); await sleep(300);
  const box = await ev(`(() => { const r = document.querySelector(".has-more").getBoundingClientRect(); return { x: r.left + 80, y: r.top + r.height / 2 }; })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...box }); await sleep(150);
  check(await ev(`getComputedStyle(document.querySelector(".row-more")).opacity === "1"`), "the mouse on a chat of the list: its menu button shows");
  await shot("4-row");
  const b = await ev(`(() => { const r = document.querySelector(".row-more").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...b });
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...b, button: "left", clickCount: 1 });
  await sleep(300);
  check(await ev(`!!document.querySelector(".sheet") && /Delete chat/.test(document.querySelector(".sheet").innerText)`), 'a click on it: the actions, with "Delete chat"');
  await shot("5-actions");
  console.log(bad.length ? `KEYBOARD FAILED: ${bad.length}` : "KEYBOARD OK");
  await done(bad.length ? 1 : 0);
} catch (e) { console.log("KEYBOARD FAILED:", e.message); await done(1); }
