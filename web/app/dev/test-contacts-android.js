// Contacts flow in the Android app (emulator or phone): name → "Use my contacts" → Contacts tab →
// a person → "Start by text message" → the SMS app opens with the number and the link.
// Needs a debuggable APK installed (tools/build-android.sh) and a contact on the device. NOSEND=1 stops
// before the SMS app (on a phone with real contacts); WHO=<name> picks the person; REMOTE=1 when adb runs
// on the "eo-fire" ssh host. Not part of test-all.sh (hardware).
//   deno run -A web/app/dev/test-contacts-android.js [serial] [adb command] [screenshots dir]
const SERIAL = Deno.args[0] || "", ADBCMD = (Deno.args[1] || `${Deno.env.get("HOME")}/Library/Android/sdk/platform-tools/adb`).split(" "), SHOTS = Deno.args[2] || "";
const PKG = "io.github.leag1234.echo";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adbRaw = async (...a) => (await new Deno.Command(ADBCMD[0], { args: [...ADBCMD.slice(1), ...(SERIAL ? ["-s", SERIAL] : []), ...a] }).output()).stdout;
const adb = async (...a) => new TextDecoder().decode(await adbRaw(...a)).trim();
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(400); } };
let shot = 0;
const snap = async (name) => { if (SHOTS) Deno.writeFileSync(`${SHOTS}/c${++shot}-${name}.png`, await adbRaw("exec-out", "screencap", "-p")); };

await adb("shell", "pm", "clear", PKG);
await adb("shell", "pm", "grant", PKG, "android.permission.READ_CONTACTS");
await adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
let pid = ""; await until(async () => (pid = await adb("shell", "pidof", PKG)), "app started");
const port = 9400 + Math.floor(Math.random() * 300);
let tunnel = null;
if (Deno.env.get("REMOTE")) { await sleep(1500); await adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`); tunnel = new Deno.Command("ssh", { args: ["-N", "-L", `${port}:127.0.0.1:${port}`, "eo-fire"], stdout: "null", stderr: "null" }).spawn(); await sleep(2500); }
globalThis.addEventListener("unload", () => { try { tunnel?.kill(); } catch {} });
await until(async () => { await adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`); try { return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).some((t) => t.type === "page"); } catch { return false; } }, "devtools");
const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page");
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const ev = (expr) => new Promise((res) => { const i = ++id; pend.set(i, (r) => res(r?.result?.value)); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } })); });
const main = () => ev(`document.querySelector("main") ? document.querySelector("main").className + " | " + document.querySelector("main").innerText.replace(/\\n+/g, " | ").slice(0, 220) : ""`);
const click = (sel) => ev(`(() => { const b = ${sel}; if (!b) return false; b.click(); return true; })()`);
try {
  await until(async () => await ev(`!!document.getElementById("name")`), "onboarding");
  await ev(`(() => { const i = document.getElementById("name"); i.value = "Gaël"; i.form.requestSubmit(); return 1; })()`);
  await until(async () => (await main()).startsWith("view-contactsAsk"), "contacts question");
  await sleep(600); await snap("ask"); console.log("1.", await main());
  await click(`document.querySelector("main .card button.primary")`);
  await until(async () => (await main()).startsWith("view-contacts "), "contacts tab", 20000);
  await sleep(600); await snap("contacts"); console.log("2.", await main());
  await click(`[...document.querySelectorAll("main .list button.row")].find((b) => b.innerText.includes(${JSON.stringify(Deno.env.get("WHO") || "David")})) || document.querySelector("main .list button.row")`);
  await until(async () => (await main()).startsWith("view-person"), "person");
  await sleep(400); await snap("person"); console.log("3.", await main());
  await click(`document.querySelector("main .card.person button.primary")`);
  await until(async () => (await main()).startsWith("view-write"), "write");
  await ev(`(() => { document.getElementById("wtext").value = "Salut David, c'est Gaël. Je passe sur une messagerie chiffrée, tu me réponds ici ?"; return 1; })()`);
  await sleep(400); await snap("write"); console.log("4.", await main());
  if (Deno.env.get("NOSEND")) { console.log("CONTACTS FLOW OK (stopped before the SMS app)"); try { tunnel?.kill(); } catch {} Deno.exit(0); }
  await click(`document.querySelector("main .card.write button.primary")`);
  await until(async () => !(await adb("shell", "dumpsys", "activity", "activities")).match(/topResumedActivity=.*io\.github\.leag1234\.echo/), "SMS app opened", 20000);
  await sleep(2500); await snap("sms");
  const top = (await adb("shell", "dumpsys", "activity", "activities")).match(/topResumedActivity=ActivityRecord\{\S+ \S+ (\S+)/)?.[1];
  console.log("5. SMS app in front:", top);
  await adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`); await sleep(1500);
  console.log("6. back in Echo:", await main());
  console.log("CONTACTS FLOW OK");
  try { tunnel?.kill(); } catch {}
  Deno.exit(0);
} catch (e) { console.log("CONTACTS FLOW FAILED", e.message, await main()); await snap("fail"); try { tunnel?.kill(); } catch {} Deno.exit(1); }
