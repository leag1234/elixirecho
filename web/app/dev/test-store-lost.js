// Storage after a sudden restart (#8): a value the browser cannot read back no longer stops Echo from
// starting; long values are kept in small pieces, written in one transaction. Deno + headless Chrome:
//   deno run -A web/app/dev/test-store-lost.js http://127.0.0.1:8800/app/
const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
if (!TEST_RELAY) { console.log("STORE LOST SKIPPED: needs the local test relay (OC_TEST_RELAY)"); Deno.exit(0); }
const chrome = [Deno.env.get("CHROME"), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => { try { return Deno.statSync(p).isFile; } catch { return false; } });
if (!chrome) { console.log("STORE LOST SKIPPED: no Chrome found (set CHROME)"); Deno.exit(0); }
const profile = await Deno.makeTempDir();
const port = 9300 + Math.floor(Math.random() * 500);
const proc = new Deno.Command(chrome, { args: ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--lang=en", "about:blank"], stdout: "null", stderr: "null" }).spawn();
let target;
for (let i = 0; i < 50 && !target; i++) { await new Promise((r) => setTimeout(r, 200)); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch {} }
const done = async (code) => { try { proc.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { Deno.removeSync(profile, { recursive: true }); } catch {} Deno.exit(code); };
if (!target) { console.log("STORE LOST FAILED: Chrome debugger not ready"); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r?.result?.value; };
const wait = async (expr, what, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
// Raw records of a profile's database, as the browser keeps them.
const RAW = `(p) => new Promise((res, rej) => { const q = indexedDB.open("opencontact-" + p, 1); q.onerror = () => rej(q.error);
  q.onsuccess = () => { const db = q.result; const t = db.transaction("kv"); const s = t.objectStore("kv"); const ks = s.getAllKeys(); const vs = s.getAll();
    t.oncomplete = () => { const out = ks.result.map((k, i) => ({ k, size: vs.result[i]?.byteLength ?? vs.result[i]?.ct?.byteLength ?? 0, n: vs.result[i]?.n })); db.close(); res(out); }; }; })`;
try {
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)}; try { localStorage.setItem("oc-lang", "en"); } catch {}` });
  await send("Page.navigate", { url: APP + "manifest.json" }); // any page of the app's origin, nothing started
  await wait(`document.readyState === "complete"`, "a page of the app");

  // 1. A long value goes in pieces, none of them large, and comes back whole.
  const r1 = await ev(`(async () => {
    const { openStore } = await import("${APP}src/store.js");
    const s = await openStore("pieces");
    const big = new Uint8Array(300000); for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536));
    await s.set("convs", [{ id: "c1", bytes: big, text: "é".repeat(50000) }]);
    const back = await s.get("convs");
    const same = back[0].bytes.length === big.length && back[0].bytes.every((b, i) => b === big[i]) && back[0].text === "é".repeat(50000);
    const raw1 = await (${RAW})("pieces");
    await s.set("convs", [{ id: "c1" }]);
    const raw2 = await (${RAW})("pieces");
    const small = (await s.get("convs"))[0].id === "c1";
    await s.set("convs", [{ bytes: big }]); await s.del("convs");
    const raw3 = await (${RAW})("pieces");
    return { same, small, pieces1: raw1.filter((r) => r.k.includes("\\u0000")).length, max1: Math.max(...raw1.map((r) => r.size)),
      pieces2: raw2.filter((r) => r.k.includes("\\u0000")).length, left3: raw3.filter((r) => r.k.startsWith("convs")).length };
  })()`);
  check(r1.same, "a 400 KB value comes back whole");
  check(r1.pieces1 > 5 && r1.max1 <= 32 * 1024, `kept in ${r1.pieces1} pieces, the largest ${r1.max1} bytes (under 64 KiB, inside the database)`);
  check(r1.small && r1.pieces2 === 0, "a shorter value written again leaves no old piece");
  check(r1.left3 === 0, "deleting a value deletes its pieces");

  // 2. Data from before (a large value in one record) is still read.
  const r2 = await ev(`(async () => {
    const { openStore } = await import("${APP}src/store.js");
    const s = await openStore("old");
    await s.set("seen", ["a"]);
    // Rewrite it as the previous version did: one record, whatever its size.
    const ids = Array.from({ length: 5000 }, (_, i) => "id" + i + "x".repeat(60));
    const db = await new Promise((r) => { const q = indexedDB.open("opencontact-old", 1); q.onsuccess = () => r(q.result); });
    const head = await new Promise((r) => { const g = db.transaction("kv").objectStore("kv").get("seen"); g.onsuccess = () => r(g.result); });
    // A sealed value cannot be made outside the store: store it plain, as the very first version did.
    await new Promise((r) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(ids, "legacy"); t.oncomplete = r; });
    db.close();
    const s2 = await openStore("old"); // migrates the plain value
    const back = await s2.get("legacy");
    return { ok: back?.length === 5000 && back[4999] === ids[4999], had: !!head };
  })()`);
  check(r2.ok, "a large value of the first version (one record, unencrypted) is still read and moved");

  // 3. A value the browser cannot read: set aside, the rest opens.
  const r3 = await ev(`(async () => {
    const { openStore } = await import("${APP}src/store.js");
    const s = await openStore("lost");
    await s.set("me", { name: "Julien", created: 1 });
    await s.set("prefs", { lang: "en" });
    await s.set("convs", [{ bytes: new Uint8Array(200000) }]);
    // Lose a piece, as a file never written before a sudden restart.
    const db = await new Promise((r) => { const q = indexedDB.open("opencontact-lost", 1); q.onsuccess = () => r(q.result); });
    await new Promise((r) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").delete("convs\\u000000002"); t.oncomplete = r; });
    db.close();
    const s2 = await openStore("lost");
    const t0 = Date.now();
    const convs = await s2.get("convs");
    const me = await s2.get("me");
    // And the browser's own error ("UnknownError: Failed to read large IndexedDB value").
    const orig = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (k) { if (k === "seen") throw new DOMException("Failed to read large IndexedDB value", "UnknownError"); return orig.call(this, k); };
    let seen, threw = null;
    try { seen = await s2.get("seen"); } catch (e) { threw = e.message; } finally { IDBObjectStore.prototype.get = orig; }
    const list = s2.unreadable.slice().sort().join(",");
    await s2.set("convs", []);
    return { convs, me: me?.name, ms: Date.now() - t0, seen, threw, list, after: s2.unreadable.join(","), again: JSON.stringify(await s2.get("convs")) };
  })()`);
  check(r3.convs === undefined && r3.me === "Julien", "a value with a lost piece is set aside, the others are read");
  check(r3.threw === null && r3.seen === undefined, "the browser's 'Failed to read large IndexedDB value' is set aside too");
  check(r3.list === "convs,seen", `the values set aside are listed (${r3.list})`);
  check(r3.after === "seen" && r3.again === "[]", "written again, a value is readable and no longer listed");

  // 4. The app starts with such a value, and says so once.
  await ev(`(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open("opencontact-lost", 1); q.onsuccess = () => r(q.result); });
    await new Promise((r) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put({ oc_enc: 1, iv: new Uint8Array(12), n: 3, len: 90000 }, "convs"); t.oncomplete = r; });
    db.close(); return true;
  })()`);
  await send("Page.navigate", { url: APP + "?p=lost" });
  await wait(`!!document.querySelector(".home-bar")`, "the conversation list", 40000).catch(async (e) => { console.log("page:", (await ev("document.body.innerText")).slice(0, 400)); throw e; });
  check(await ev(`!document.body.innerText.includes("Could not start")`), "Echo starts");
  check(await ev(`document.body.innerText.includes("Part of the saved data was lost")`), "the conversation list says part of the data was lost");
  await ev(`[...document.querySelectorAll(".tip button")].find((b) => b.textContent === "OK").click(), true`);
  await new Promise((r) => setTimeout(r, 300));
  check(await ev(`!document.body.innerText.includes("Part of the saved data was lost")`), "OK hides it");
  console.log("STORE LOST OK");
  await done(0);
} catch (e) { console.log("STORE LOST FAILED", e.message); await done(1); }
