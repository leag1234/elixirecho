// The Posts screen, in a real browser (local relay): Bob in the page, Alice (who runs the group) and Carol beside it.
import { Client, decodeInvite } from "../src/proto.js";

const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const shots = Deno.env.get("POSTS_SHOTS") || "";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("POSTS UI SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9800 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
if (!target) { console.log("POSTS UI FAILED: Chrome debugger not ready"); try { proc.kill(); } catch {} Deno.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { if (await ev(expr)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${shots}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
const T = async (key, args) => await ev(`window.__echo.t(${JSON.stringify(key)}, ${JSON.stringify(args || {})})`);
const text = () => `document.body.innerText`;
const has = async (s) => await ev(`${text()}.includes(${JSON.stringify(s)})`);
const clickText = async (sel, wanted) => { await ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.innerText.trim().includes(${JSON.stringify(wanted)})); if (!el) throw new Error(${JSON.stringify(wanted)}); el.click(); return 1; })()`); };

const J = JSON.stringify;
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!(await p())) { if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(100); } };
const tab = async (n) => { await ev(`document.querySelectorAll(".tabbar button")[${n}].click(), 1`); await sleep(200); };
const cardOf = (words) => `[...document.querySelectorAll(".so-card")].find((c) => c.innerText.includes(${J(words)}))`;
const inCard = (words, sel, i = 0) => `${cardOf(words)}?.querySelectorAll(${J(sel)})[${i}]`;
const act = async (words, label) => ev(`[...${cardOf(words)}.querySelectorAll(".so-act")].find((b) => b.innerText.includes(${J(label)})).click(), 1`);
const opens = (words) => ev(`${cardOf(words)}.querySelector("header .so-icon-btn").click(), 1`);

try {
  if (!TEST_RELAY) { console.log("POSTS UI SKIPPED: needs the local test relay (OC_TEST_RELAY)"); await done(0); }
  const client = async (name) => { const c = new Client(mem(), {}); await c.init(); await c.setName(name); c.blobsOff = true; c.batchMs = 300; return c; };
  const alice = await client("Alice"), carol = await client("Carol");
  await send("Page.enable"); await send("Runtime.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${J(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "fr"); } catch {}` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: APP });
  await wait(`!!window.__echo?.client?.store`, "the app");
  await ev(`window.__echo.client.setName("Bob").then(() => { window.__echo.go({ name: "home" }); return 1; })`);
  await wait(`document.querySelectorAll(".tabbar button").length === 3`, "three tabs");

  // 1. No group: nothing invented, nothing to write in.
  await tab(2);
  check(await has(await T("posts.noGroup")) && await ev(`!document.querySelector(".so-compose-closed, .so-card, .so-typebar")`), "without a group: it says so, no composer, no post");
  check(await ev(`!/Léa|Marc|Sofia|null|undefined|posts\\./.test(document.querySelector(".so-screen").innerText)`), "no invented people, no missing word");
  await shot("1-no-group");

  // 2. In a group (Alice runs it, Carol is in it), still empty.
  const jardin = await alice.createGroupConv("Jardin", { pq: false }), second = await alice.createGroupConv("Vélo", { pq: false });
  for (const [g, n] of [[jardin, 2], [second, 2]]) {
    const { fragment } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
    await ev(`import("./src/proto.js").then(({ decodeInvite }) => window.__echo.client.acceptInvite(decodeInvite(${J(fragment)}))).then(() => 1)`);
    await until(() => g.people.length === n, "Bob joins");
  }
  const { fragment } = await alice.createInvite({ label: "Carol", groupConvId: jardin.id });
  await carol.acceptInvite(decodeInvite(fragment));
  await until(() => jardin.people.length === 3 && carol.convs[0]?.people?.length === 3, "Carol joins");
  await wait(`window.__echo.client.convs.find((c) => c.name === "Jardin")?.people.length === 3`, "Bob sees everyone");
  await ev(`window.__echo.go({ name: "home" }), 1`); await tab(2);
  check(await has(await T("posts.empty")) && await ev(`!!document.querySelector(".so-compose-closed")`), "in a group: empty, and one can write");
  await shot("2-empty");

  // 3. Alice posts: a dot on the tab, gone once the tab is open.
  await tab(0);
  check(await ev(`!document.querySelector(".tab-dot")`), "no dot yet");
  await alice.publishPost(jardin.id, { type: "good", text: "Le jardin a le feu vert ! https://example.org/plan" });
  await wait(`!!document.querySelector(".tab-dot")`, "the dot");
  await tab(2);
  await wait(`!!${cardOf("feu vert")}`, "Alice's post");
  check(await ev(`${cardOf("feu vert")}.innerText.includes("Alice") && ${cardOf("feu vert")}.innerText.includes("Jardin")`), "the post shows, with its author and its group");
  check(await ev(`${cardOf("feu vert")}.querySelector("a.msg-link")?.href === "https://example.org/plan"`), "its link can be tapped");
  await tab(0); await sleep(500);
  check(await ev(`!document.querySelector(".tab-dot")`), "the dot is gone once seen");
  await tab(2);

  // 4. Bob writes; what he types and ticks survives a post arriving meanwhile.
  await ev(`document.querySelector(".so-compose-closed").click(), 1`); await sleep(200);
  check(await ev(`document.activeElement?.id === "so-text" && document.getElementById("so-shareable").checked === false`), "the composer opens on the text; sharing is not allowed by default");
  await send("Input.insertText", { text: "Qui a une échelle" });
  await clickText(".so-compose .so-type-chip", await T("posts.type.question"));
  await ev(`document.getElementById("so-shareable").click(), document.getElementById("so-text").focus(), 1`);
  await alice.publishPost(jardin.id, { type: "news", text: "Deuxième nouvelle" });
  await wait(`!!${cardOf("Deuxième nouvelle")}`, "the second post");
  await send("Input.insertText", { text: " ?" });
  check(await ev(`document.getElementById("so-text").value === "Qui a une échelle ?" && document.activeElement.id === "so-text" && document.getElementById("so-shareable").checked`), "a post arriving keeps the text, the focus and the tick");
  await shot("3-composer");
  await ev(`[...document.querySelectorAll(".so-compose .so-btn.primary")][0].click(), 1`);
  await until(() => jardin.posts?.some((p) => p.text === "Qui a une échelle ?"), "Bob's post");
  const q = jardin.posts.find((p) => p.text === "Qui a une échelle ?");
  check(q.type === "question" && q.shareable === true && q.name === "Bob", "Alice gets it, with its kind and the permission to share");
  await wait(`window.__echo.client.postFeed().find((x) => x.post.mine)?.post.status === "sent"`, "sent"); await sleep(300);
  check(await ev(`!document.querySelector(".so-compose") && !!${cardOf("échelle")} && !${cardOf("échelle")}.querySelector(".so-status")`), "the composer closes; nothing says \"sending\" any more");

  // 5. A photo.
  check(await ev(`(async () => { document.querySelector(".so-compose-closed").click(); await new Promise((r) => setTimeout(r, 100));
    const c = document.createElement("canvas"); c.width = 900; c.height = 600; const x = c.getContext("2d"); x.fillStyle = "#3a7"; x.fillRect(0, 0, 900, 600); x.fillStyle = "#fd5"; x.fillRect(300, 150, 300, 300);
    const f = new File([await new Promise((r) => c.toBlob(r, "image/png"))], "a.png", { type: "image/png" }), d = new DataTransfer(); d.items.add(f);
    window.__echo.client.uploadFile = async (bytes, info) => ({ x: "ab".repeat(32), k: "k".repeat(44), iv: "i".repeat(16), urls: [], size: bytes.length, ...info });
    const i = document.querySelector(".so-photo-btn input"); i.files = d.files; i.dispatchEvent(new Event("change", { bubbles: true }));
    for (let n = 0; n < 50 && !document.querySelector(".so-photo img"); n++) await new Promise((r) => setTimeout(r, 100));
    return !!document.querySelector(".so-photo img"); })()`), "a chosen photo is shown before posting");
  await ev(`document.querySelector(".so-compose .so-btn.primary").click(), 1`);
  await until(() => jardin.posts.some((p) => p.file), "the photo");
  await wait(`!!document.querySelector(".so-card .att-img")?.naturalWidth`, "the photo in the feed");
  check(await ev(`(() => { const i = document.querySelector(".so-card .att-img").getBoundingClientRect(), c = document.querySelector(".so-card .att-img").closest(".so-card").getBoundingClientRect(); return i.width > 200 && i.right <= c.right && i.height <= innerHeight * 0.61; })()`), "it fits in its card");

  // 6. An opinion, a reply; names, no numbers.
  await act("feu vert", await T("posts.opinion"));
  await clickText(".so-take-pick .so-chip", await T("posts.take.touching"));
  await carol.takePost(carol.convs[0].id, carol.convs[0].posts[0].id, "useful");
  await act("feu vert", await T("posts.reply")); await sleep(200);
  check(await ev(`document.activeElement?.id.startsWith("so-reply-")`), "Reply opens a field, ready to type");
  await send("Input.insertText", { text: "J'apporte des gants" });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  const first = jardin.posts[0];
  await until(() => first.replies[0]?.text === "J'apporte des gants" && Object.values(first.takes).length === 2, "the reply and the opinions");
  await wait(`${cardOf("feu vert")}.innerText.includes("J'apporte des gants") && ${cardOf("feu vert")}.innerText.includes("Carol")`, "shown");
  check(await ev(`[...${cardOf("feu vert")}.querySelectorAll(".so-take-line")].every((x) => !/\\d/.test(x.textContent))`), "the opinions have names, no number");
  await ev(`${cardOf("feu vert")}.scrollIntoView(), 1`);
  await shot("4-feed");

  // 7. Sharing: only where the author allowed it.
  const share = await T("posts.share");
  check(await ev(`![...${cardOf("feu vert")}.querySelectorAll(".so-act")].some((b) => b.innerText.includes(${J(share)}))`), "no Share button on a post whose author did not allow it");
  await act("échelle", share);
  await wait(`!!document.querySelector(".so-sheet .so-menu-item")`, "the share sheet");
  check(await ev(`document.querySelectorAll(".so-sheet .so-menu-item").length === 1 && document.querySelector(".so-sheet .so-menu-item").innerText.includes("Vélo")`), "the other group is offered, not the same one");
  await shot("5-share");
  await ev(`document.querySelector(".so-sheet .so-menu-item").click(), 1`);
  await until(() => second.posts?.some((p) => p.share?.n === "Bob"), "the share");
  check(true, "shared in the other group");
  await wait(`[...document.querySelectorAll(".so-shared")].length === 1`, "the share in the feed");

  // 8. Folded by the admin's word, opened by a tap.
  await carol.publishPost(carol.convs[0].id, { type: "opinion", text: "Vous avez tous tort" });
  await until(() => jardin.posts.some((p) => p.text === "Vous avez tous tort"), "Carol's post");
  await alice.takePost(jardin.id, jardin.posts.find((p) => p.text === "Vous avez tous tort").id, "aggressive");
  await wait(`!!document.querySelector(".so-folded") && !${cardOf("tous tort")}`, "folded");
  check(await ev(`document.querySelector(".so-folded").innerText.includes("Alice")`), "folded to one line, saying by whom");
  await ev(`document.querySelector(".so-folded .so-link").click(), 1`); await wait(`!!${cardOf("tous tort")}`, "opened");

  // 9. A report: only Alice reads it; the post goes from Bob's screen.
  await opens("tous tort"); await wait(`!!document.querySelector(".so-sheet")`, "the menu"); await shot("6-menu");
  await clickText(".so-menu-item", await T("posts.report")); await sleep(200);
  check(await ev(`document.querySelectorAll(".so-sheet .so-menu-item").length === 7 && document.querySelector(".so-sheet").innerText.includes("Alice")`), "the reasons, and who will read the report");
  check(await ev(`!document.querySelector(".so-toast") && [...document.querySelectorAll(".so-sheet .so-menu-item")].every((b) => getComputedStyle(b).justifyContent !== "center")`), "nothing over the sheet");
  await shot("7-report");
  await clickText(".so-menu-item", await T("posts.reason.harassment"));
  await until(() => jardin.posts.find((p) => p.text === "Vous avez tous tort").reports?.length === 1, "the report");
  await wait(`!${cardOf("tous tort")} && !document.querySelector(".so-folded")`, "hidden for Bob");
  check(true, "reported to Alice, gone from Bob's screen");

  // 10. The admin deletes Bob's post: one line says so. Bob deletes his own: no line.
  await alice.deletePost(jardin.id, q.id);
  await wait(`!!document.querySelector(".so-gone")`, "the notice");
  check(await ev(`document.querySelector(".so-gone").innerText.includes("Jardin") && !${cardOf("échelle")}`), "deleted by the admin: one line says so, the share is gone too");
  await ev(`document.querySelector(".so-card .att-img").closest(".so-card").querySelector("header .so-icon-btn").click(), 1`); await sleep(200);
  await clickText(".so-menu-item", await T("posts.delete")); await sleep(200);
  await ev(`document.querySelector(".ask-ok").click(), 1`);
  await until(() => !jardin.posts.some((p) => p.file), "Bob's deletion");
  await wait(`!document.querySelector(".so-card .att-img") && !document.querySelector(".so-sheet")`, "gone");
  check(await ev(`document.querySelectorAll(".so-gone").length === 1`), "Bob's own deleted post leaves nothing");

  // 11. Filters are kept; nothing sticks out on a small screen, in light and dark.
  await clickText(".so-typebar .so-chip", await T("posts.type.good"));
  await wait(`!${cardOf("feu vert")}`, "filtered"); await tab(0); await tab(2);
  check(await ev(`!${cardOf("feu vert")}`), "a kind one does not want stays hidden");
  await clickText(".so-typebar .so-chip", await T("posts.type.good")); await wait(`!!${cardOf("feu vert")}`, "back");
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
  await ev(`document.querySelector(".so-compose-closed").click(), 1`); await sleep(300);
  check(await ev(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".so-card, .so-compose, .so-compose *")].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)`), "nothing wider than a 320 px screen");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await shot("8-small-dark");
  console.log("POSTS UI OK");
  await done(0);
} catch (e) {
  console.log("POSTS UI FAILED:", String(e.message || e));
  await shot("failed");
  await done(1);
}
