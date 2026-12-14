// Invitation sent from a computer (Deno + headless Chrome):
//   deno run -A web/app/dev/test-send-desktop.js http://127.0.0.1:8800/app/
// A computer has no SMS app: writing to someone must offer WhatsApp (text prefilled, in the person's chat
// when the number can be put in international form) and Signal (when the number is known). A French number
// written the national way, an international one, and no number at all. Nothing is opened or sent: the
// links the page would open are recorded.
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const chrome = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("SEND DESKTOP SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout: " + what); };
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
try {
  const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  await send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Paris" }); // browser set to "fr" alone: the country comes from the time zone
  await send("Page.navigate", { url: APP });
  await wait(`!!document.getElementById("name")`, "onboarding");
  await ev(`(() => { const i = document.getElementById("name"); i.value = "Alice"; i.form.requestSubmit(); return 1; })()`);
  await ev(`window.__opened = [], window.open = () => ({ close() {}, location: { set href(u) { window.__opened.push(u); } } }), 1`);
  // Writes to the person, starts with the button given, and returns the buttons and what opened.
  const links = async (person, how) => {
    await wait(`[...document.querySelectorAll("button")].some((b) => /Écrire/.test(b.textContent))`, "home");
    await ev(`[...document.querySelectorAll("button")].find((b) => /Écrire/.test(b.textContent)).click(), 1`);
    await wait(`[...document.querySelectorAll("main button.row")].some((b) => b.textContent.includes("Nouveau contact"))`, "To whom?");
    await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.textContent.includes("Nouveau contact")).click(), 1`);
    await wait(`!!document.getElementById("wname")`, "write");
    await ev(`(() => { const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
      set("wname", ${JSON.stringify(person.name)}); set("wphone", ${JSON.stringify(person.tel)}); set("wtext", "Coucou"); return 1; })()`);
    const buttons = await ev(`[...document.querySelectorAll("main .card.write .actions button")].map((b) => ({ text: b.textContent, primary: b.classList.contains("primary") }))`);
    if (Deno.env.get("SHOT") && person.name === "Bob") { // SHOT=file.png saves Bob's screen
      await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 760, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 200));
      const shot = await send("Page.captureScreenshot", { format: "png" });
      Deno.writeFileSync(Deno.env.get("SHOT"), Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0)));
    }
    console.log(`\n${person.name} (${person.tel || "no number"}):`, buttons.map((b) => `${b.primary ? "[" : ""}${b.text}${b.primary ? "]" : ""}`).join(" · "));
    const before = await ev(`window.__opened.length`);
    await ev(`[...document.querySelectorAll("main .card.write .actions button")].find((b) => b.textContent === ${JSON.stringify(how)}).click(), 1`);
    await wait(`document.querySelector("main").className.includes("view-pending") && window.__opened.length > ${before}`, "opened");
    const url = await ev(`window.__opened.at(-1)`);
    await ev(`window.dispatchEvent(new Event("blur")), window.dispatchEvent(new Event("focus")), 1`); // back from the other tab
    await wait(`!document.querySelector(".not-sent")`, "back in Echo: sent");
    await ev(`(window.echoBack ? window.echoBack() : history.back()), 1`); // back to the list
    return { buttons, url };
  };
  const has = (o, label) => o.buttons.find((b) => b.text === label);

  let o = await links({ name: "Bob", tel: "06 12 34 56 78" }, "Démarrer via WhatsApp");
  check(has(o, "Démarrer via WhatsApp")?.primary, "national French number → WhatsApp, main button");
  check(o.url.startsWith("https://wa.me/33612345678?text=") && decodeURIComponent(o.url.split("text=")[1]).includes("#i="), "WhatsApp opens in Bob's chat, the text carrying the invitation link");
  check(has(o, "Démarrer via Signal") && has(o, "Copier le lien") && o.buttons.length <= 4, "Signal and 'copy the link' offered too, no more than 4 ways");
  check(true, "back from WhatsApp's tab: counts as sent");

  o = await links({ name: "Carol", tel: "+44 7700 900123" }, "Démarrer via Signal");
  check(o.url === "https://signal.me/#p/+447700900123", `Signal opens Carol's chat with the international number (${o.url})`);

  o = await links({ name: "Dan", tel: "" }, "Démarrer via WhatsApp");
  check(has(o, "Démarrer via WhatsApp")?.primary && o.url.startsWith("https://wa.me/?text="), "no number → WhatsApp, the person is chosen there");
  check(!has(o, "Démarrer via Signal"), "no number → no Signal button");
  console.log("\nSEND DESKTOP OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  try { console.log(await ev(`document.querySelector("main")?.innerText.slice(0, 400)`)); } catch {}
  await done(1);
}
