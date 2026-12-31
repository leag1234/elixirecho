// Editing and deleting a sent message (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-edit-delete.js http://127.0.0.1:8800/app/
// A long press on one's own message: "Edit" puts its text back in the field (what was being typed waits
// aside), sending changes it on the other side ("edited"). "Delete for everyone" leaves "Message
// deleted" on both sides; "Delete for me" only here. Someone else's message: "Delete for me" only, and
// an edit or a deletion sent by someone who did not write the message changes nothing.
import { Client } from "../src/proto.js";
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const chromePath = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chromePath) { console.log("EDIT SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9800 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chromePath, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=fr", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) res(undefined); }, 20000); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const wait = async (expr, what, ms = 45000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr)) return Date.now() - t; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("EDIT FAILED: still running after 6 minutes"); done(1); }, 360000);
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How far from the bottom the open conversation is (0: the latest message is on screen, at the bottom).
const gap = () => ev(`(() => { const l = document.querySelector(".messages"); return l ? Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) : -1; })()`);
const home = async () => { await ev(`window.echoBack(), 1`); await wait(`!!document.querySelector(".tabbar")`, "the list"); };
const openConv = async (name) => {
  await ev(`[...document.querySelectorAll("main button.row")].find((b) => b.innerText.includes(${JSON.stringify(name)})).click(), 1`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation");
};
try {
  const alice = new Client(mem(), {}); await alice.init(); await alice.setName("Alice");
  const { fragment } = await alice.createInvite({ label: "Bob", text: "Coucou Bob" });
  await send("Page.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};` });
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 851, deviceScaleFactor: 1, mobile: true });
  await send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await wait(`!!document.getElementById("reply")`, "invitation");
  await ev(`(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut"; document.getElementById("reply").form.requestSubmit(); return 1; })()`);
  await wait(`document.querySelector("main")?.className.includes("view-chat")`, "the conversation", 90000);
  for (let i = 0; i < 60 && !alice.convs.length; i++) await sleep(300);
  const conv = () => alice.convs[0];
  const atAlice = (text) => conv()?.messages.find((x) => x.from === "peer" && x.text === text);
  const say = async (text) => {
    await ev(`(() => { const i = document.getElementById("msg"); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event("input")); i.form.requestSubmit(); return 1; })()`);
    for (let i = 0; i < 150 && !atAlice(text); i++) await sleep(200);
    check(!!atAlice(text), `"${text}" reaches Alice`);
  };
  const bubbleOf = (text) => `[...document.querySelectorAll(".msg .bubble")].find((b) => b.querySelector(".text, .caption")?.textContent === ${JSON.stringify(text)})`;
  const sheetFor = async (text) => {
    await ev(`${bubbleOf(text)}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), 1`);
    await wait(`!!document.querySelector(".sheet")`, "the message's actions");
    return ev(`[...document.querySelectorAll(".sheet button")].map((b) => b.textContent.trim())`);
  };
  // EDIT_SHOTS=<folder>: screenshots of the edit bar, the menu and the deleted lines.
  const SHOTS = Deno.env.get("EDIT_SHOTS");
  const shot = async (name) => { if (!SHOTS) return; await sleep(600); const r = await send("Page.captureScreenshot", { format: "png" }); await Deno.writeFile(`${SHOTS}/${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); };
  const tap = (label) => ev(`[...document.querySelectorAll(".sheet button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click(), 1`);

  // 1. Bob edits his message; what he was typing waits aside and comes back.
  await say("Bonjour à tous");
  await ev(`(() => { const i = document.getElementById("msg"); i.value = "brouillon"; i.dispatchEvent(new Event("input")); return 1; })()`);
  const mine = await sheetFor("Bonjour à tous");
  check(mine.includes("Modifier") && mine.includes("Supprimer"), `his own message: ${mine.join(" · ")}`);
  await shot("0-menu");
  await tap("Modifier");
  await wait(`!!document.querySelector(".edit-bar")`, "the edit bar");
  check(await ev(`document.getElementById("msg").value === "Bonjour à tous"`), "Edit: the text is back in the field");
  await shot("1-editing");
  await ev(`(() => { const i = document.getElementById("msg"); i.value = "Bonjour à toutes"; i.dispatchEvent(new Event("input")); i.form.requestSubmit(); return 1; })()`);
  await wait(`!document.querySelector(".edit-bar") && !!${bubbleOf("Bonjour à toutes")}`, "the edited bubble");
  check(await ev(`${bubbleOf("Bonjour à toutes")}.querySelector(".meta").textContent.includes("modifié")`), "his bubble says 'modifié'");
  check(await ev(`document.getElementById("msg").value === "brouillon"`), "what he was typing is back in the field");
  for (let i = 0; i < 150 && !atAlice("Bonjour à toutes"); i++) await sleep(200);
  check(atAlice("Bonjour à toutes")?.edited === true, "Alice sees the new text, marked edited");
  // Escape gives up an edit.
  await sheetFor("Bonjour à toutes"); await tap("Modifier");
  await wait(`!!document.querySelector(".edit-bar")`, "the edit bar");
  await ev(`document.getElementById("msg").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), 1`);
  await wait(`!document.querySelector(".edit-bar") && document.getElementById("msg").value === "brouillon"`, "Escape: no edit, the draft back");
  check(true, "Escape gives up the edit");
  await ev(`(() => { const i = document.getElementById("msg"); i.value = ""; i.dispatchEvent(new Event("input")); return 1; })()`);

  // 2. Alice edits hers: Bob sees it. On her message, Bob has no "Modifier", and only "for me".
  await alice.send(conv().id, "Message d'Alice");
  await wait(`!!${bubbleOf("Message d'Alice")}`, "Alice's message", 60000);
  const theirs = await sheetFor("Message d'Alice");
  check(!theirs.includes("Modifier") && theirs.includes("Supprimer"), `someone else's message: ${theirs.join(" · ")}`);
  await tap("Supprimer");
  const delTheirs = await ev(`[...document.querySelectorAll(".sheet button")].map((b) => b.textContent.trim())`);
  check(!delTheirs.includes("Supprimer pour tout le monde") && delTheirs.includes("Supprimer pour moi"), `deleting it: ${delTheirs.join(" · ")}`);
  await tap("Annuler");
  const hers = conv().messages.find((x) => x.from === "me" && x.text === "Message d'Alice");
  await alice.editMessage(conv().id, hers.id, { text: "Message d'Alice (corrigé)" });
  await wait(`!!${bubbleOf("Message d'Alice (corrigé)")}`, "Alice's edit", 60000);
  check(true, "Alice's edit reaches Bob");

  // 3. Someone who did not write a message cannot change it: Alice forges an edit and a deletion of Bob's.
  // In her queue, as the app always does: beside it, a receipt coming in at that moment set her keys back.
  const bobs = atAlice("Salut");
  await alice.enqueue(() => alice._sendControl(conv(), { t: "edit", to: alice.refOf(conv(), bobs), text: "piraté", buttons: [] }));
  await alice.enqueue(() => alice._sendControl(conv(), { t: "del", to: alice.refOf(conv(), bobs) }));
  await alice.send(conv().id, "après");
  await wait(`!!${bubbleOf("après")}`, "the next message", 60000);
  check(await ev(`!!${bubbleOf("Salut")} && !${bubbleOf("piraté")}`), "a forged edit or deletion changes nothing");

  // 4. Bob deletes his message for everyone.
  await sheetFor("Bonjour à toutes"); await tap("Supprimer");
  await shot("2-delete-ask");
  await tap("Supprimer pour tout le monde");
  await wait(`[...document.querySelectorAll(".msg.me .text.deleted")].some((x) => x.textContent === "Vous avez supprimé ce message")`, "his deleted message");
  check(await ev(`!${bubbleOf("Bonjour à toutes")}`), "for everyone: gone from his screen, 'Vous avez supprimé ce message' instead");
  let gone;
  for (let i = 0; i < 150 && !(gone = conv().messages.find((x) => x.from === "peer" && x.deleted)); i++) await sleep(200);
  check(gone && gone.text === undefined && !conv().messages.some((x) => x.text === "Bonjour à toutes"), "and from Alice's: 'Message supprimé', the text gone");

  // 5. Alice deletes hers for everyone: Bob sees "Message supprimé".
  await alice.deleteMessage(conv().id, hers.id, { everyone: true });
  await wait(`[...document.querySelectorAll(".msg.peer .text.deleted")].some((x) => x.textContent === "Message supprimé")`, "her deleted message", 60000);
  check(await ev(`!${bubbleOf("Message d'Alice (corrigé)")}`), "Alice deletes hers for everyone: 'Message supprimé' on Bob's screen");
  await shot("3-deleted");
  // A deleted message: only "Supprimer" (for me) is left.
  const left = await ev(`(() => { [...document.querySelectorAll(".msg.peer .bubble.deleted")][0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); return [...document.querySelectorAll(".sheet button")].map((b) => b.textContent.trim()); })()`);
  check(!left.includes("Répondre") && !left.includes("Modifier") && left.includes("Supprimer"), `a deleted message: ${left.join(" · ")}`);
  await tap("Supprimer"); await tap("Supprimer pour moi");
  await wait(`!document.querySelector(".msg.peer .bubble.deleted")`, "the line gone");
  check(true, "and the 'Message supprimé' line can go too");

  // 6. For me: gone here, still there.
  await say("Juste pour moi");
  await sheetFor("Juste pour moi"); await tap("Supprimer"); await tap("Supprimer pour moi");
  await wait(`!${bubbleOf("Juste pour moi")}`, "gone here");
  await sleep(1500);
  check(!!atAlice("Juste pour moi"), "Delete for me: gone from this device, still with Alice");
  console.log("\nEDIT OK");
  await done(0);
} catch (e) {
  console.log("error:", e.message);
  await done(1);
}
