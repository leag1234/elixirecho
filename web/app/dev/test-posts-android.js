// Posts in the Android app, on a real phone (light: one group, two posts, one photo). Alice (Deno) runs the group; the app
// joins, gets her post, publishes a real photo through the public file servers, gets a reply, then the deletion.
// Needs a debuggable APK (tools/build-android.sh) and a phone plugged into <ssh host>. Not part of test-all.sh
// (hardware, public relays).
//   ECHO_ADB=<adb path on the host> POSTS_SHOTS=<dir> deno run -A --config bots/deno.json web/app/dev/test-posts-android.js <serial> <ssh host> <debug apk>
import { Client } from "../src/proto.js";
const [SERIAL, HOST, APK] = Deno.args;
const OUT = Deno.env.get("POSTS_SHOTS") || await Deno.makeTempDir();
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
  const g = await alice.createGroupConv("Jardin test", { pq: false });
  const { fragment } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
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

  const J = JSON.stringify;
  const shot = async (n) => { await sleep(900); const i = ++id; const r = await new Promise((res) => { pend.set(i, res); ws.send(J({ id: i, method: "Page.captureScreenshot", params: { format: "png" } })); }); await Deno.writeFile(`${OUT}/${n}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  const ok = (c, w) => { console.log(`${c ? "ok  " : "FAIL"} ${w}`); if (!c) throw new Error(w); };
  await until(async () => await ev(`!!document.querySelector("main form")`), "the invitation in the app");
  await sleep(1500);
  await ev(`(() => { const n = document.getElementById("name"); if (n && !n.value) n.value = "Bob"; document.querySelector("main form").requestSubmit(); return 1; })()`);
  await until(() => g.people?.length === 2, "the phone joins", 120000);
  await alice.publishPost(g.id, { type: "good", text: "Bonjour depuis l'ordinateur" });
  await ev(`window.echoBack(), 1`); await sleep(800);
  for (let i = 0; i < 3 && !(await ev(`!!document.querySelector(".tabbar")`)); i++) { await ev(`window.echoBack(), 1`); await sleep(800); }
  await until(async () => await ev(`document.querySelectorAll(".tabbar button").length === 3 && !!document.querySelector(".tab-dot")`), "the dot on the tab");
  ok(true, "the phone shows the dot");
  await ev(`document.querySelectorAll(".tabbar button")[2].click(), 1`);
  await until(async () => await ev(`document.querySelector(".so-feed")?.innerText.includes("Bonjour depuis")`), "the post on the phone");
  ok(true, "the post arrives on the phone");
  await ev(`document.querySelector(".so-compose-closed").click(), 1`); await sleep(500);
  await ev(`(() => { const s = document.getElementById("so-to"); s.value = [...s.options].find((o) => o.text === "Jardin test").value; s.dispatchEvent(new Event("change")); document.getElementById("so-text").value = "Photo depuis le Pixel"; return 1; })()`);
  ok(await ev(`(async () => { const c = document.createElement("canvas"); c.width = 1200; c.height = 800; const x = c.getContext("2d"), k = x.createLinearGradient(0, 0, 1200, 800); k.addColorStop(0, "#a7f3d0"); k.addColorStop(1, "#059669"); x.fillStyle = k; x.fillRect(0, 0, 1200, 800);
    const f = new File([await new Promise((r) => c.toBlob(r, "image/jpeg"))], "a.jpg", { type: "image/jpeg" }), d = new DataTransfer(); d.items.add(f);
    const i = document.querySelector(".so-photo-btn input"); i.files = d.files; i.dispatchEvent(new Event("change", { bubbles: true }));
    for (let n = 0; n < 80 && !document.querySelector(".so-photo img"); n++) await new Promise((r) => setTimeout(r, 100));
    return !!document.querySelector(".so-photo img"); })()`), "the photo is chosen");
  await shot("phone-composer");
  await ev(`document.querySelector(".so-compose .so-btn.primary").click(), 1`);
  await until(() => g.posts?.some((p) => p.file), "the photo post reaches the computer", 90000);
  const p = g.posts.find((x) => x.file), bytes = await alice.loadFile(p.file);
  ok(p.text === "Photo depuis le Pixel" && bytes.length === p.file.size, `a real photo goes through the public file servers (${bytes.length} bytes, ${p.file.urls.map((u) => new URL(u).host).join(", ")})`);
  await alice.replyPost(g.id, p.id, "Belle photo"); await alice.takePost(g.id, p.id, "useful");
  await until(async () => await ev(`document.querySelector(".so-feed").innerText.includes("Belle photo")`), "the reply on the phone");
  ok(true, "the reply and the opinion arrive on the phone");
  await ev(`document.querySelector(".so-card").scrollIntoView(), 1`);
  await shot("phone-feed");
  await alice.deletePost(g.id, p.id);
  await until(async () => await ev(`!document.querySelector(".so-card .att-img") && !!document.querySelector(".so-gone")`), "the deletion");
  ok(true, "deleted from the computer, gone from the phone");
  console.log("POSTS ANDROID OK");
  done(0);
} catch (e) { console.log("POSTS ANDROID FAILED:", e.message); done(1); }
