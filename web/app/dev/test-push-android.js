// Notifications in the Android app through UnifiedPush, on a real phone (light: one conversation, two
// messages, one wake-up). Alice (Deno) invites; the app replies, turns notifications on (the phone's
// distributor gives an address); the app goes to the background; Alice writes: her Echo sends an
// encrypted wake-up to that address, and Android shows "New message". The app's process is killed first
// (as Android does in the background): the wake-up runs the page unseen, which replaces it with the real
// notification ("Alice · Tu reçois la notification ?").
// Needs a debuggable APK (tools/build-android.sh) and a phone with a UnifiedPush distributor (ntfy,
// built into /e/OS), plugged into <ssh host>. Not part of test-all.sh (hardware, public relays).
//   ECHO_ADB=<adb path on the host, default adb> deno run -A --config bots/deno.json web/app/dev/test-push-android.js <serial> <ssh host> <debug apk>
import { Client } from "../src/proto.js";
const [SERIAL, HOST, APK] = Deno.args;
const PKG = "io.github.leag1234.echo";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = async (cmd, args) => new TextDecoder().decode((await new Deno.Command(cmd, { args }).output()).stdout).trim();
const adb = (...a) => run("ssh", ["-o", "BatchMode=yes", HOST, Deno.env.get("ECHO_ADB") || "adb", "-s", SERIAL, ...a]);
const until = async (p, what, ms = 60000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(700); } };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const tunnels = [];
const done = (code) => { tunnels.forEach((p) => { try { p.kill(); } catch {} }); Deno.exit(code); };
const notifs = async () => (await adb("shell", "dumpsys", "notification", "--noredact")).split("\n").filter((l) => l.includes(PKG) && l.includes("NotificationRecord")).length;

try {
  const wakes = [];
  const alice = new Client(mem(), {}); alice.onWake = (ok, who) => wakes.push(ok); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou, active tes notifications" });
  await run("scp", ["-q", APK, `${HOST}:/tmp/echo-debug.apk`]);
  console.log("install:", await adb("install", "-r", "/tmp/echo-debug.apk"));
  await adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS");
  await adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  await sleep(800);
  await adb("shell", "input", "swipe", "540", "1900", "540", "500", "300"); // the lock screen (no code on this phone)
  await sleep(1200);
  await adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'https://leag1234.github.io/echo-app/app/#i=${fragment}'`, "-n", `${PKG}/.MainActivity`);
  let pid = ""; await until(async () => (pid = await adb("shell", "pidof", PKG)), "app started");
  const port = 9700 + Math.floor(Math.random() * 250);
  await sleep(1500);
  await adb("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  tunnels.push(new Deno.Command("ssh", { args: ["-N", "-L", `${port}:127.0.0.1:${port}`, HOST], stdout: "null", stderr: "null" }).spawn());
  await sleep(2500);
  let t; await until(async () => { try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page"); } catch {} return !!t; }, "devtools");
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; pend.set(i, (r) => res(r?.result?.value)); ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } })); });

  // The app answers (zero wait), then turns notifications on in its settings.
  await until(async () => await ev(`!!document.getElementById("reply") && document.body.innerText.includes("Coucou") && document.body.innerText.includes(new Date().toTimeString().slice(0, 2))`), "invitation in the app");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Je les active"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await until(() => alice.convs.some((c) => c.messages.some((m) => m.text === "Je les active")), "Alice gets the reply", 90000);
  await ev(`window.echoBack(), 1`);
  await until(async () => await ev(`!!document.querySelector(".me-btn")`), "chats");
  await ev(`document.querySelector(".me-btn").click(), 1`);
  await until(async () => await ev(`!!document.getElementById("p-notify")`), "settings");
  await ev(`(() => { const x = document.getElementById("p-notify"); if (!x.checked) x.click(); return 1; })()`);
  await until(async () => await ev(`window.EchoPush.state().endpoint || ""`), "address from the distributor", 45000);
  const endpoint = await ev(`window.EchoPush.state().endpoint`);
  console.log("distributor:", JSON.stringify(await ev(`window.EchoPush.distributors()`)), "| address on", new URL(endpoint).host);
  console.log("settings say:", await ev(`[...document.querySelectorAll("main .hint")].map((e) => e.innerText).find((x) => /Echo/.test(x) && /ferm|closed/.test(x)) || ""`));
  await until(() => Object.keys(alice.convs[0].pushTargets || {}).length > 0, "Alice learns the app's wake-up address", 90000);
  console.log("Alice has the app's address (with RFC 8291 keys):", !!Object.values(alice.convs[0].pushTargets)[0].k);

  // The app leaves the screen; Alice writes.
  const before = await notifs();
  await adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await sleep(4000);
  await adb("shell", "am", "kill", PKG); // the process goes, as Android does with an app in the background
  await sleep(3000);
  console.log("app process after kill:", (await adb("shell", "pidof", PKG)) || "none");
  await adb("logcat", "-c");
  await alice.send(alice.convs[0].id, "Tu reçois la notification ?");
  await until(() => wakes.length > 0, "Alice's wake-up sent", 30000);
  console.log("Alice's wake-up accepted by the push server:", wakes[0]);
  await until(async () => (await notifs()) > before, "notification shown by Android", 60000);
  console.log("Android shows Echo's notification");
  // Then the page, run unseen, replaces it with the real one.
  const text = async () => (await adb("shell", "dumpsys", "notification", "--noredact")).split("\n").filter((l) => l.includes("android.text") || l.includes("android.title")).join(" | ");
  await until(async () => (await text()).includes("Tu reçois la notification"), "the real notification (who and what)", 90000);
  console.log("notification now says:", (await text()).replace(/\s+/g, " ").slice(0, 300));
  console.log("background run:", (await adb("logcat", "-d", "-s", "EchoBg")).split("\n").filter((l) => l.includes("EchoBg")).map((l) => l.slice(18)).join(" / "));
  console.log("PUSH ANDROID OK");
  done(0);
} catch (e) { console.log("PUSH ANDROID FAILED", e.message); done(1); }
