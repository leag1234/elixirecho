// Who is who in a group (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-group-member.js http://127.0.0.1:8800/app/
// Alice (the page) makes a group and invites "Robert" by SMS; he joins under the name "Bobby". In the
// group's members, a tap on Bobby opens his page: the invitation's name and number, and the phone's
// contact with that number. His name above his messages leads there too. "Not the right person" unties
// them; the page then asks which invitation it was, and a tap ties them again. Mentions: "@bo" in the
// message bar offers Bobby; a tap puts "@Bobby " in; his Echo knows he was named. Named by him, Alice's
// bubble is marked, and the list shows "@" until she reads it. Swiping one of his messages to the right
// answers it: the reply quotes it. Renaming the group and a 1:1; handing the group over to Bobby, then
// leaving it.
import { Client, decodeInvite } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("GROUP MEMBER SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return; await sleep(150); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const done = async (code) => { try { proc.kill(); } catch {} await sleep(300); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
setTimeout(() => { console.log("GROUP MEMBER FAILED: still running after 5 minutes"); done(1); }, 300000);
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const clickText = (sel, re) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test(x.textContent)); if (!b) return false; b.click(); return true; })()`);
const main = () => ev(`document.querySelector("main")?.innerText || ""`);
const SHOTS = Deno.env.get("GM_SHOTS");
const shot = async (name) => { if (!SHOTS) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
try {
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  // The Android app, its contacts stubbed: Robert's card has the number the invitation goes to.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.OC_APP = "android"; window.__book = [{ name: "Robert Dupont", tels: ["06 12 34 56 78"], emails: ["robert@example.org"] }];
    window.EchoAndroid = new Proxy({}, { get: (_, k) => (...a) => {
      if (k === "allContacts") { setTimeout(() => window.EchoAndroidDone(a[0], JSON.stringify(window.__book)), 50); return; }
      return ({ pushDistributors: "[]", pushState: "{}", updateInfo: "{}", contactsAllowed: true, notificationsAllowed: true, transferMark: "" })[k] ?? "";
    } });` });
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: APP });
  await wait(`!!document.getElementById("name")`, "onboarding");
  await ev(`(() => { const i = document.getElementById("name"); i.value = "Alice"; i.form.requestSubmit(); return 1; })()`);
  await wait(`[...document.querySelectorAll("button")].some((b) => /Utiliser mes contacts/.test(b.textContent))`, "contacts step");
  await clickText("button", /Utiliser mes contacts/);
  await wait(`document.body.innerText.includes("Robert Dupont")`, "the contacts");
  // A group, and an invitation by SMS to Robert.
  await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "home");
  await clickText("button", /Écrire/);
  await wait(`[...document.querySelectorAll("main button.row")].some((b) => /Nouveau groupe/.test(b.textContent))`, "To whom?");
  await clickText("main button.row", /Nouveau groupe/);
  await wait(`!!document.getElementById("gname")`, "new group");
  check(await ev(`/Ajouter une image/.test(document.querySelector("details.new-group-pic summary")?.textContent || "")`), "new group: 'Ajouter une image', folded");
  await ev(`(() => { document.getElementById("gname").value = "Famille"; [...document.querySelectorAll("button")].find((b) => b.dataset.next === "invite").click(); return 1; })()`);
  await wait(`!!document.getElementById("rname")`, "group invitation form");
  await ev(`(() => { document.getElementById("rname").value = "Robert"; document.querySelector("details.known").open = true; document.getElementById("rtel").value = "06 12 34 56 78"; document.getElementById("rname").form.requestSubmit(); return 1; })()`);
  await wait(`!!document.querySelector(".invite-text")`, "the invitation's text");
  const link = await ev(`document.querySelector(".invite-text").textContent`);
  const fragment = link.match(/#i=([A-Za-z0-9_-]+)/)[1];
  await clickText("button", /^Terminé$/);
  // Robert joins as "Bobby", and writes.
  const bob = new Client(mem(), {}); await bob.init(); await bob.setName("Bobby");
  await bob.acceptInvite(decodeInvite(fragment));
  for (let i = 0; i < 200 && !bob.convs.some((c) => c.kind === "group"); i++) await sleep(300);
  check(bob.convs.some((c) => c.kind === "group"), "Bobby is in the group");
  await bob.send(bob.convs.find((c) => c.kind === "group").id, "Coucou la famille");
  await wait(`document.body.innerText.includes("Coucou la famille")`, "his message", 60000);
  // His name above his message: a tap opens his page.
  check(await ev(`!!document.querySelector("button.sender")`), "his name above his message can be tapped");
  await ev(`document.querySelector("button.sender").click(), 1`);
  await wait(`document.querySelector("main").className.includes("view-member")`, "member page");
  let page = await main();
  check(page.includes("Bobby") && page.includes("Envoyée à") && page.includes("Robert") && page.includes("0612345678"), "his page: the invitation went to Robert, 0612345678");
  check(page.includes("Dans vos contacts") && page.includes("Robert Dupont") && page.includes("robert@example.org"), "his page: the phone's contact with that number");
  // In the group's members: who he is, at a glance.
  await ev(`document.querySelector("header .back").click(), 1`);
  await wait(`document.querySelector("main").className.includes("view-group")`, "group details");
  check((await main()).includes("c'est Robert Dupont"), "the members list says Bobby is Robert Dupont");
  // Untied, then tied again by hand (as for invitations made before Echo noted who used which).
  await ev(`[...document.querySelectorAll("button.member-btn")].find((b) => b.textContent.includes("Bobby")).click(), 1`);
  await wait(`document.querySelector("main").className.includes("view-member")`, "member page from the list");
  await clickText("main button", /Ce n'est pas la bonne personne/);
  await wait(`document.body.innerText.includes("Laquelle de vos invitations a servi")`, "asks which invitation");
  check(true, "untied: asks which invitation it was");
  await clickText("main button.row", /Robert/);
  await wait(`document.body.innerText.includes("0612345678") && document.body.innerText.includes("Envoyée à")`, "tied again");
  check(true, "a tap on the invitation ties them again");
  // Mentions.
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the list");
  await clickText("main button.row", /Famille/);
  await wait(`!!document.getElementById("msg")`, "the group");
  await ev(`document.getElementById("msg").focus(), 1`);
  for (const ch of "@bo") await send("Input.insertText", { text: ch });
  await wait(`!document.querySelector(".mention-list").hidden`, "suggestions", 5000);
  const sugg = await ev(`[...document.querySelectorAll(".mention-pick")].map((b) => b.textContent)`);
  check(sugg.length === 1 && sugg[0].includes("Bobby"), `"@bo" offers Bobby (${sugg.join(", ")})`);
  await ev(`document.querySelector(".mention-pick").click(), 1`);
  check(await ev(`document.getElementById("msg").value === "@Bobby "`), "a tap puts '@Bobby ' in the message");
  await send("Input.insertText", { text: "tu viens dimanche ?" });
  await ev(`document.getElementById("msg").form.requestSubmit(), 1`);
  const g = () => bob.convs.find((c) => c.kind === "group");
  for (let i = 0; i < 100 && !g().messages.some((m) => m.text?.includes("dimanche")); i++) await sleep(300);
  const got = g().messages.find((m) => m.text?.includes("dimanche"));
  check(got?.mentionsMe === true && g().mentions === 1, "Bobby's Echo knows he was named");
  const alicePerson = g().people.find((p) => p.name === "Alice").person;
  await bob.send(g().id, "@Alice oui, je viens", { mn: [alicePerson] });
  await wait(`!!document.querySelector(".bubble.mentions-me .mention")`, "named by Bobby", 60000);
  check(true, "named by Bobby: Alice's bubble is marked, her name set off");
  await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the list");
  check(!(await ev(`!!document.querySelector(".mention-count")`)), "read already (the conversation was open): no '@' in the list");
  await bob.send(g().id, "@Alice et apporte le dessert", { mn: [alicePerson] });
  await wait(`!!document.querySelector(".mention-count")`, "the @ in the list", 60000);
  check(true, "named while away: '@' in the list");
  // Swipe to reply.
  await clickText("main button.row", /Famille/);
  await wait(`[...document.querySelectorAll(".msg.peer .bubble")].some((b) => b.innerText.includes("dessert"))`, "the group again");
  const at = await ev(`(() => { const b = [...document.querySelectorAll(".msg.peer .bubble")].find((x) => x.innerText.includes("dessert")); const r = b.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
  for (const d of [15, 35, 55, 75]) { await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x + d, y: at.y + 1 }] }); await sleep(30); }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(`!!document.querySelector(".reply-bar")`, "the reply bar", 3000);
  check(await ev(`document.querySelector(".reply-bar").innerText.includes("dessert") && !document.querySelector(".sheet")`), "swiping his message to the right: answering it (no menu)");
  await ev(`(() => { const i = document.getElementById("msg"); i.value = "Avec plaisir"; i.form.requestSubmit(); return 1; })()`);
  for (let i = 0; i < 100 && !g().messages.some((m) => m.text === "Avec plaisir"); i++) await sleep(300);
  const rep = g().messages.find((m) => m.text === "Avec plaisir");
  check(!!rep?.re && bob.findByRef(g(), rep.re)?.text?.includes("dessert"), "the reply quotes his message, on his side too");
  // Writing privately to a group member. (a) From a group message's menu: Alice invites Bobby; the
  // invitation goes in the group sealed for his device; he accepts; the 1:1 opens on her side.
  await ev(`(() => { const b = [...document.querySelectorAll(".msg.peer .bubble")].find((x) => x.innerText.includes("dessert")); b.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); return 1; })()`);
  await wait(`!!document.querySelector(".sheet")`, "the message's actions");
  await shot("1-sheet");
  check(await clickText(".sheet button", /Écrire en privé à Bobby/), "his message's menu: 'Écrire en privé à Bobby'");
  await wait(`document.querySelector("main").className.includes("view-pending")`, "waiting for Bobby");
  check((await main()).includes("pas encore accepté votre invitation privée"), "Alice waits for Bobby; nothing to send by SMS");
  await shot("2-pending");
  for (let i = 0; i < 150 && !g().messages.some((m) => m.kind === "dm-invite"); i++) await sleep(200);
  const card = g().messages.find((m) => m.kind === "dm-invite");
  check(card?.sender === "Alice", "Bobby's group: a private invitation from Alice");
  for (let i = 0; i < 100 && ![...bob.peeks.values()].some((p) => p.hello?.k); i++) await sleep(200);
  await bob.acceptInvite(card.inv);
  const dm = () => bob.convs.find((c) => c.kind === "direct");
  check(!!dm(), "Bobby accepts: a 1:1 with Alice at once");
  await wait(`document.querySelector("main").className.includes("view-chat") && !!document.getElementById("msg")`, "the 1:1 opens on Alice's page", 60000);
  await bob.send(dm().id, "Salut, en privé");
  await wait(`document.body.innerText.includes("Salut, en privé")`, "his private message", 60000);
  check(true, "Alice's waiting page became the conversation; his private message is there");
  // The member page now opens that conversation.
  await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list");
  await clickText("main button.row", /Famille/);
  await wait(`!!document.querySelector("button.sender")`, "the group");
  await ev(`document.querySelector("button.sender").click(), 1`);
  await wait(`document.querySelector("main").className.includes("view-member")`, "his page");
  await shot("3-member");
  check(await clickText("main button", /Ouvrir la conversation privée/), "his page: 'Ouvrir la conversation privée'");
  await wait(`document.body.innerText.includes("Salut, en privé")`, "the private conversation again");
  // (b) Bobby invites Alice: a card in her group, seen by her only; a tap on "Accepter" opens it.
  await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list");
  const ap = g().people.find((p) => p.name === "Alice").person;
  const bobDmBefore = bob.convs.filter((c) => c.kind === "direct").length;
  await bob.dmInvite(g().id, ap);
  await wait(`document.body.innerText.includes("Invitation à une conversation privée")`, "the list shows the invitation", 60000);
  await clickText("main button.row", /Famille/);
  await wait(`!!document.querySelector(".dm-card")`, "the card in the group");
  const cardText = await ev(`document.querySelector(".dm-card").innerText`);
  await ev(`document.querySelector(".dm-card").scrollIntoView({ block: "center" }), 1`); await shot("4-card");
  check(cardText.includes("Bobby vous propose une conversation privée") && cardText.includes("visible que par vous"), "Alice's group: 'Bobby vous propose une conversation privée'");
  await clickText(".dm-card button", /Accepter/);
  await wait(`document.querySelector("main").className.includes("view-chat") && !document.querySelector(".dm-card") && !!document.getElementById("msg")`, "the new 1:1", 30000);
  await ev(`(() => { const i = document.getElementById("msg"); i.value = "Bien reçu Bobby"; i.form.requestSubmit(); return 1; })()`);
  const bobNew = () => bob.convs.filter((c) => c.kind === "direct")[bobDmBefore];
  for (let i = 0; i < 150 && !bobNew()?.messages.some((m) => m.text === "Bien reçu Bobby"); i++) await sleep(300);
  check(!!bobNew()?.messages.some((m) => m.text === "Bien reçu Bobby"), "Alice accepts from the card: Bobby reads her in the new 1:1");

  // (c) The group's picture: Alice created the group, her page has the card; Bobby gets the emoji.
  await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list again");
  await clickText("main button.row", /Famille/);
  await wait(`!!document.querySelector(".chat-bar .title-button")`, "the group");
  await ev(`document.querySelector(".chat-bar .title-button").click(), 1`);
  await wait(`!!document.querySelector(".group-pic")`, "the group's page, with 'Image du groupe'");
  check(/Image du groupe/.test(await ev(`document.querySelector(".group-pic").innerText`)), "the creator's group page: 'Image du groupe'");
  const emoji = await ev(`(() => { const b = [...document.querySelectorAll(".group-pic .avatar-picks .pick")].find((x) => !x.classList.contains("photo-pick") && x.textContent !== "Aa"); b.click(); return b.textContent; })()`);
  await clickText(".group-pic button.primary", /Enregistrer/);
  await wait(`document.querySelector(".details-head .avatar")?.textContent === ${JSON.stringify(emoji)}`, "the page shows the new picture");
  await shot("5-group-pic");
  for (let i = 0; i < 150 && g().pic?.a !== emoji; i++) await sleep(300);
  check(g().pic?.a === emoji, `Bobby's group has the picture (${emoji})`);
  await ev(`window.echoBack(), 1`); await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list, last");
  check(await ev(`[...document.querySelectorAll("main button.row")].some((b) => /Famille/.test(b.textContent) && b.querySelector(".avatar")?.textContent === ${JSON.stringify(emoji)})`), "the list shows the group with its picture");

  // (d) Renaming: the group from its page (the pencil, Alice created it), for everyone; a 1:1 from its
  // row's menu (a long press; a right click here), on her device only.
  const fill = (v) => ev(`(() => { const i = document.getElementById("rename-input"); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input")); return 1; })()`);
  await clickText("main button.row", /Famille/);
  await wait(`!!document.querySelector(".chat-bar .title-button")`, "the group, to rename it");
  await ev(`document.querySelector(".chat-bar .title-button").click(), 1`);
  await wait(`!!document.querySelector(".details-head .rename-btn")`, "the pencil next to the group's name");
  await ev(`document.querySelector(".details-head .rename-btn").click(), 1`);
  await wait(`!!document.getElementById("rename-input")`, "the rename sheet");
  check(/Renommer le groupe/.test(await ev(`document.querySelector(".sheet").innerText`)) && (await ev(`document.getElementById("rename-input").value`)) === "Famille", "the sheet: 'Renommer le groupe', the current name in the field");
  await fill("Famille Duval");
  await sleep(1500); await shot("6-rename-group");
  await clickText(".sheet button.primary", /Enregistrer/);
  await wait(`document.querySelector(".details-head h1")?.textContent === "Famille Duval" && !document.querySelector(".sheet")`, "the page shows the new name");
  for (let i = 0; i < 150 && g().name !== "Famille Duval"; i++) await sleep(300);
  check(g().name === "Famille Duval", "Bobby's group is now 'Famille Duval'");
  check(g().messages.some((m) => m.key === "system.groupRenamed" && m.params.name === "Alice"), "Bobby's conversation says Alice renamed it");
  await ev(`window.echoBack(), 1`); await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list, after renaming the group");
  check(await ev(`[...document.querySelectorAll("main button.row .row-title")].some((x) => x.textContent === "Famille Duval")`), "the list shows 'Famille Duval'");
  const dmRows = `[...document.querySelectorAll("main button.row")].filter((b) => b.querySelector(".row-title")?.textContent === "Bobby")`;
  const before = await ev(`${dmRows}.length`);
  check(before >= 1, "the list has her 1:1 with Bobby");
  await ev(`${dmRows}[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), 1`);
  await wait(`!!document.querySelector(".sheet")`, "the conversation's menu");
  check(await clickText(".sheet button", /^Renommer$/), "the menu: 'Renommer'");
  await wait(`!!document.getElementById("rename-input")`, "the rename sheet, 1:1");
  check(/Seulement sur cet appareil/.test(await ev(`document.querySelector(".sheet").innerText`)), "the sheet says it is on this device only");
  await fill("Bobby le cousin");
  await ev(`document.getElementById("rename-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })), 1`);
  await wait(`!document.querySelector(".sheet") && [...document.querySelectorAll("main button.row .row-title")].some((x) => x.textContent === "Bobby le cousin")`, "the list shows the new name");
  await shot("7-rename-dm");
  check(true, "Enter saves: the 1:1 is 'Bobby le cousin' in her list");
  check(bob.convs.filter((c) => c.kind === "direct").every((c) => !c.label || c.label === "Alice"), "nothing changes on Bobby's side");

  // (e) Handing the group over, then leaving: Alice manages the group, so she cannot simply leave it. From
  // its page she picks Bobby and confirms; Bobby's Echo now manages the group and takes her out.
  const hasBtn = (re) => ev(`[...document.querySelectorAll("main button")].some((b) => ${re}.test(b.textContent))`);
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.querySelector(".row-title")?.textContent === "Famille Duval").click(), 1`);
  await wait(`!!document.querySelector(".chat-bar .title-button")`, "the group, to hand it over");
  await ev(`document.querySelector(".chat-bar .title-button").click(), 1`);
  await wait(`[...document.querySelectorAll("main button")].some((b) => /Le confier et quitter/.test(b.textContent))`, "the group's page: 'Le confier et quitter'");
  check(/pour le quitter, confiez-le d'abord/.test(await main()) && !(await hasBtn(/^Quitter le groupe$/)), "no plain 'Leave' for her: she must hand the group over first");
  check(/gère le groupe/.test(await main()), "the members list says who manages the group");
  await clickText("main button.member-btn", /Bobby/);
  await wait(`[...document.querySelectorAll("main button")].some((b) => /Confier le groupe à Bobby/.test(b.textContent))`, "Bobby's page");
  check(true, "Bobby's page offers 'Confier le groupe à Bobby'");
  await ev(`document.querySelector("header.bar button").click(), 1`); // its back arrow: the group's page
  await wait(`[...document.querySelectorAll("main button")].some((b) => /Le confier et quitter/.test(b.textContent))`, "back on the group's page");
  await clickText("main button", /Le confier et quitter/);
  await wait(`/À qui confier le groupe/.test(document.querySelector("main")?.innerText || "")`, "the picker");
  check(/Choisissez qui gérera le groupe/.test(await main()), "the picker: 'À qui confier le groupe ?', then she leaves");
  await shot("8-handover-pick");
  await clickText("main .handover-list button", /Bobby/);
  await wait(`!!document.querySelector(".sheet.ask")`, "the confirmation");
  const askText = await ev(`document.querySelector(".sheet.ask").innerText`);
  check(/Confier « Famille Duval » à Bobby et le quitter/.test(askText) && /Seul·e Bobby pourra vous rendre ce rôle/.test(askText), "the confirmation names the group and Bobby, and says what she gives up");
  await sleep(1000); await shot("9-handover-ask");
  await clickText(".sheet.ask button", /Le confier et quitter/);
  for (let i = 0; i < 150 && !bob.isAdmin(g()); i++) await sleep(300);
  check(bob.isAdmin(g()) && g().messages.some((m) => m.key === "system.youAreAdmin"), "Bobby's Echo now manages the group, and says so");
  for (let i = 0; i < 150 && g().people.some((p) => p.name === "Alice"); i++) await sleep(300);
  check(!g().people.some((p) => p.name === "Alice"), "then takes Alice out: she left");
  await wait(`/Vous avez quitté ce groupe/.test(document.querySelector("main")?.innerText || "")`, "Alice's conversation says she left");
  await shot("10-handover-left");
  check(true, "Alice's conversation: 'Vous avez confié le groupe à Bobby', then 'Vous avez quitté ce groupe'");

  // (f) Contacts: the room kept at the bottom for the "Write" button follows the last list only, not each one.
  await ev(`window.echoBack(), 1`); await ev(`window.echoBack(), 1`);
  await wait(`!!document.querySelector(".tabbar")`, "the list, for Contacts");
  await clickText(".tabbar button", /Contacts/);
  await wait(`!!document.getElementById("contacts-results")?.querySelector(".list")`, "the Contacts tab");
  const pads = await ev(`[...document.querySelectorAll("#contacts-results > .list")].map((l) => parseFloat(getComputedStyle(l).paddingBottom))`);
  check(pads.length >= 1 && pads.slice(0, -1).every((x) => x <= 16) && pads.at(-1) >= 80, `Contacts: no big gap between sections (bottom room ${pads.join(", ")} px: the last list only)`);
  await shot("11-contacts");
  console.log("\nGROUP MEMBER OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  try { console.log((await main()).slice(0, 500)); } catch {}
  await done(1);
}
