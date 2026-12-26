// The avatar picker: any emoji, the channel's default tile, and the photo crop.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const shots = Deno.env.get("AVATAR_SHOTS") || "";
const pidFile = Deno.env.get("AVATAR_PID_FILE") || "";
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("AVATAR PICKER SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
if (!TEST_RELAY) { console.log("AVATAR PICKER SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
if (shots) await Deno.mkdir(shots, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await Deno.makeTempDir();
const port = 9400 + Math.floor(Math.random() * 400);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], stdout: "null", stderr: "null" }).spawn();
if (pidFile) await Deno.writeTextFile(pidFile, String(proc.pid));
const done = async (code) => {
  try { proc.kill("SIGKILL"); } catch {}
  await sleep(300);
  try { Deno.removeSync(profile, { recursive: true }); } catch {}
  Deno.exit(code);
};
setTimeout(() => { console.log("AVATAR PICKER FAILED: still running after 5 minutes"); done(1); }, 300000);

let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
if (!target) { console.log("AVATAR PICKER FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const start = Date.now(); while (Date.now() - start < ms) { if (await ev(expr)) return; await sleep(100); } const text = await ev(`document.body.innerText.slice(0, 400)`); throw new Error(`timeout: ${what}; page: ${text}`); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const T = async (key) => await ev(`window.__echo.t(${J(key)})`);
const shot = async (file) => { if (!shots) return; await sleep(300); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${file}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };

try {
  await send("Page.enable"); await send("Runtime.enable"); await send("DOM.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: APP });
  await wait(`!!window.__echo?.client?.store`, "the app");
  await ev(`window.__echo.client.setName("Bob").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await wait(`document.querySelectorAll(".tabbar button").length === 3`, "the tabs");

  // Unit: received avatars, including complete flags.
  const avatarChecks = await ev(`(async () => {
    const { cleanAvatar } = await import(new URL("src/proto.js", location).href);
    const yes = ["🐧", "👩‍💻", "👍🏽", "🇪🇺"].map(cleanAvatar);
    const no = ["abc", "1", "A🐧", "<b>", "🇫", "🐧".repeat(17)].map(cleanAvatar);
    return { yes, no };
  })()`);
  check(avatarChecks.yes.every((a) => typeof a === "string") && avatarChecks.no.every((a) => a === null), "cleanAvatar accepts emojis and flags, rejects text");

  // Unit: a source-pixel crop reaches avatarPhoto.
  const cropUnit = await ev(`(async () => {
    const { avatarPhoto } = await import(new URL("src/media.js", location).href);
    const c = document.createElement("canvas"); c.width = c.height = 200; const x = c.getContext("2d");
    x.fillStyle = "#f00"; x.fillRect(0, 0, 100, 100);
    x.fillStyle = "#0f0"; x.fillRect(100, 0, 100, 100);
    x.fillStyle = "#00f"; x.fillRect(0, 100, 100, 100);
    x.fillStyle = "#ff0"; x.fillRect(100, 100, 100, 100);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const file = new File([blob], "quadrants.png", { type: "image/png" });
    const center = await avatarPhoto(file);
    const red = await avatarPhoto(file, { x: 0, y: 0, size: 100 });
    if (!center || !red || center === red) return false;
    const img = new Image(); img.src = "data:image/png;base64," + red; await img.decode();
    const d = document.createElement("canvas"); d.width = d.height = 64; const q = d.getContext("2d");
    q.drawImage(img, 0, 0, 64, 64); const p = q.getImageData(0, 0, 64, 64).data;
    let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] > 180 && p[i + 1] < 90 && p[i + 2] < 90) n++;
    return n / 4096 > 0.8;
  })()`);
  check(cropUnit, "avatarPhoto uses the source-pixel crop");

  // UI: a channel's default tile is its megaphone; the profile's is still the initial.
  await ev(`window.__echo.go({ name: "newChannel" }), 1`);
  await wait(`!!document.getElementById("cname")`, "the channel form");
  await ev(`document.getElementById("cname").value = "Alertes", 1`);
  await ev(`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${J(await T("channel.create"))}).click(), 1`);
  await wait(`!!window.__echo.client.convs.find((c) => c.kind === "channel")`, "the channel");
  // The app opens the channel's info by itself once the channel is sent: wait for it, or that late step
  // would take the screen back from the next ones.
  await wait(`!!document.querySelector(".group-pic .avatar-picks [data-none]")`, "the channel picker");
  await wait(`(() => { const n = document.querySelector(".group-pic .avatar-picks [data-none]"); return !!n && n.innerHTML.includes("megaphone") && !n.textContent.includes("Aa"); })()`, "the channel's no-picture tile is the megaphone");
  check(true, "the channel's no-picture tile is the megaphone");
  await ev(`document.querySelector(".group-pic").scrollIntoView({ block: "center" }), 1`);
  await shot("channel-picker");
  await ev(`window.__echo.go({ name: "security" }), 1`);
  await wait(`!!document.querySelector(".card.profile .avatar-picks [data-none]")`, "the profile picker");
  // A wait, not a one-shot read: an incoming event may re-render the screen in between.
  await wait(`(() => { const n = document.querySelector(".card.profile .avatar-picks [data-none]"); return !!n && n.textContent.includes("Aa") && !n.innerHTML.includes("megaphone"); })()`, "the profile's no-picture tile is still Aa");
  check(true, "the profile's no-picture tile is still Aa");
  await ev(`window.__echo.go({ name: "channelInfo", id: window.__echo.client.convs.find((c) => c.kind === "channel").id }), 1`);
  await wait(`!!document.querySelector(".group-pic .avatar-picks [data-none]")`, "the channel picker again");

  // UI: any emoji, from the grid or typed.
  await ev(`document.querySelector(".group-pic .more-emoji").click(), 1`);
  await wait(`!!document.querySelector(".emoji-sheet")`, "the emoji dialog");
  await shot("emoji-dialog");
  await ev(`[...document.querySelectorAll(".emoji-grid button")].find((b) => b.textContent === "🐧").click(), 1`);
  await wait(`!document.querySelector(".emoji-sheet")`, "the emoji dialog closes");
  await ev(`document.querySelector(".group-pic .primary").click(), 1`);
  await wait(`window.__echo.client.convs.find((c) => c.kind === "channel")?.pic?.a === "🐧"`, "the channel saves 🐧");
  await sleep(1000);
  await wait(`(() => { const p = document.querySelector(".group-pic .more-emoji"); return p.previousElementSibling?.textContent === "🐧" && p.previousElementSibling.classList.contains("on"); })()`, "the custom emoji tile is selected");
  await ev(`document.querySelector(".group-pic .more-emoji").click(), 1`);
  await wait(`!!document.querySelector(".emoji-sheet")`, "the emoji dialog reopens");
  await ev(`(() => { const i = document.querySelector(".emoji-sheet input"); i.value = "abc"; i.form.requestSubmit(); return 1; })()`);
  check(await ev(`!!document.querySelector(".emoji-sheet") && document.querySelector(".emoji-error").textContent === ${J(await T("avatar.notEmoji"))}`), "plain text is rejected and the dialog stays");
  await ev(`(() => { const i = document.querySelector(".emoji-sheet input"); i.value = "🦋"; i.form.requestSubmit(); return 1; })()`);
  await wait(`!document.querySelector(".emoji-sheet")`, "the typed emoji is accepted");
  await ev(`document.querySelector(".group-pic .primary").click(), 1`);
  await wait(`window.__echo.client.convs.find((c) => c.kind === "channel")?.pic?.a === "🦋"`, "the channel saves the typed emoji");
  await ev(`document.querySelector(".group-pic").scrollIntoView({ block: "center" }), 1`);
  await shot("channel-picker-custom");
  await sleep(1000);
  check(await ev(`(() => { const p = document.querySelector(".group-pic .more-emoji"); return p.previousElementSibling?.textContent === "🦋" && p.previousElementSibling.classList.contains("on"); })()`, "the typed emoji tile is selected"), "the typed emoji is selected");

  // UI: crop, move, zoom, then cancel leaves the chosen photo unchanged.
  const setPickerFile = `(async () => {
    const input = document.querySelector(".group-pic input[type=file]:not([capture])");
    const c = document.createElement("canvas"); c.width = c.height = 200; const x = c.getContext("2d");
    x.fillStyle = "#36f"; x.fillRect(0, 0, 200, 200); x.fillStyle = "#fd3"; x.beginPath(); x.arc(100, 100, 70, 0, Math.PI * 2); x.fill();
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const file = new File([blob], "icon-512.png", { type: "image/png" });
    const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return 1;
  })()`;
  await ev(setPickerFile);
  await wait(`!!document.querySelector(".crop-dialog")`, "the crop dialog");
  await shot("crop-dialog");
  await ev(`(() => { const s = document.querySelector(".crop-stage"), r = s.getBoundingClientRect(), z = document.querySelector(".crop-zoom input"); z.value = z.max; z.dispatchEvent(new Event("input", { bubbles: true })); const p = { pointerId: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true }; s.dispatchEvent(new PointerEvent("pointerdown", p)); s.dispatchEvent(new PointerEvent("pointermove", { ...p, clientX: p.clientX - 30, clientY: p.clientY - 20 })); s.dispatchEvent(new PointerEvent("pointerup", p)); return 1; })()`);
  await ev(`[...document.querySelectorAll(".crop-actions button")].find((b) => b.innerText.trim() === ${J(await T("avatar.usePhoto"))}).click(), 1`);
  await wait(`!!document.querySelector(".group-pic .photo-pick img")`, "the cropped photo");
  const before = await ev(`document.querySelector(".group-pic .photo-pick img").src`);
  await ev(setPickerFile);
  await wait(`!!document.querySelector(".crop-dialog")`, "the second crop dialog");
  await ev(`[...document.querySelectorAll(".crop-actions button")].find((b) => b.innerText.trim() === ${J(await T("common.cancel"))}).click(), 1`);
  await wait(`!document.querySelector(".crop-dialog")`, "the second crop closes");
  check(await ev(`document.querySelector(".group-pic .photo-pick img")?.src === ${J(before)}`), "cancel leaves the photo unchanged");

  console.log("\nAVATAR PICKER OK");
  await done(0);
} catch (e) {
  console.log("AVATAR PICKER FAILED:", String(e.message || e));
  await done(1);
}
