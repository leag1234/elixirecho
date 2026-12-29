// Safari → home-screen app, with nothing to do for the person (Deno + headless Chrome, local relay):
//   deno run -A --config bots/deno.json web/app/dev/test-ios-move.js http://127.0.0.1:8800/app/
// iOS keeps Safari and a home-screen web app in separate storage. The test emulates that with separate
// Chrome profiles: Safari answers an invitation and taps "Install"; the home-screen profile (standalone,
// empty storage) opens the exact saved address and takes the state once. Uploads and downloads use a
// local in-process file server: no public file server is used.
import { b64u, Client, DEFAULT_RELAYS } from "../src/proto.js";
import { transferState } from "../src/transfer.js";

const APP = Deno.args[0] || "http://127.0.0.1:8800/app/";
const TEST_RELAY = Deno.env.get("OC_TEST_RELAY");
const SHOTS = Deno.env.get("IOS_MOVE_SHOTS");
const blobs = new Map();
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
};
const blobServer = Deno.serve({ port: 0 }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method === "PUT" && url.pathname === "/upload") {
    const body = new Uint8Array(await req.arrayBuffer());
    const x = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    blobs.set(x, body);
    return new Response(
      JSON.stringify({ sha256: x, url: `${url.origin}/${x}` }),
      { headers: { ...cors, "content-type": "application/json" } },
    );
  }
  const x = url.pathname.slice(1);
  if (blobs.has(x)) return new Response(blobs.get(x), { headers: cors });
  return new Response("not found", { status: 404 });
});
const BLOB_URL = `http://127.0.0.1:${blobServer.addr.port}`;
const chromePath = [
  Deno.env.get("CHROME"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean).find((p) => {
  try {
    return Deno.statSync(p).isFile;
  } catch {
    return false;
  }
});
if (!chromePath) {
  console.log("IOS MOVE SKIPPED: no Chrome found (set CHROME)");
  Deno.exit(0);
}
if (SHOTS) Deno.mkdirSync(SHOTS, { recursive: true });

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 20_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/20.2 Mobile/15E148 Safari/604.1";
const uploadStub = `
const realFetch = window.fetch.bind(window);
const RealXHR = window.XMLHttpRequest;
window.XMLHttpRequest = class extends RealXHR {
  open(method, url, ...rest) { this.__upload = method === "PUT" && String(url).endsWith("/upload"); return super.open(method, url, ...rest); }
  async send(body) {
    if (!this.__upload) return super.send(body);
    const x = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await realFetch(${JSON.stringify(BLOB_URL + "/upload")}, {
      method: "PUT",
      body,
    });
    Object.defineProperty(this, "status", { value: 200, configurable: true });
    Object.defineProperty(this, "responseText", { value: JSON.stringify({ sha256: x, url: ${
  JSON.stringify(BLOB_URL)
} + "/" + x }), configurable: true });
    Object.defineProperty(this, "response", { value: this.responseText, configurable: true });
    this.onload?.();
  }
};
`;

const procs = [], dirs = [], usedPorts = new Set();
async function chrome({ standalone = false } = {}) {
  const profile = await Deno.makeTempDir();
  dirs.push(profile);
  let port;
  do port = 9900 + Math.floor(Math.random() * 500); while (usedPorts.has(port));
  usedPorts.add(port);
  procs.push(new Deno.Command(chromePath, {
    args: [
      "--headless=new",
      "--mute-audio",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn());
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json())
        .find((t) => t.type === "page");
    } catch {}
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => {
    ws.onopen = r;
  });
  let id = 0;
  const pend = new Map();
  const reqUrls = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (pend.has(m.id)) {
      pend.get(m.id)(m.result);
      pend.delete(m.id);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") {
      console.log(
        "page error:",
        m.params.exceptionDetails?.text,
        m.params.exceptionDetails?.exception?.description?.slice(0, 300),
      );
    }
    if (m.method === "Network.loadingFailed") {
      console.log(
        "network failed:",
        m.params.errorText,
        reqUrls.get(m.params.requestId) || m.params.requestId,
      );
    }
    if (m.method === "Network.responseReceived") {
      reqUrls.set(m.params.requestId, m.params.response.url);
    }
    if (
      m.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(m.params.type)
    ) {
      console.log(
        "page console:",
        m.params.type,
        m.params.args?.map((a) => a.value || a.description).join(" ").slice(
          0,
          300,
        ),
      );
    }
  };
  const send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      pend.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev = async (expr) =>
    (await send("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    }))?.result?.value;
  const wait = async (expr, what, ms = 60000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (await ev(expr)) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    const debug = await ev(
      `JSON.stringify({ href: location.href, ready: document.readyState, body: document.body.innerText.slice(0, 200), echo: !!window.__echo, scripts: [...document.scripts].map((s) => s.src).slice(-3) })`,
    );
    throw new Error(`timeout: ${what} | ${debug}`);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  if (TEST_RELAY) {
    await send("Page.setBypassCSP", { enabled: true });
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `globalThis.OC_TEST_RELAY = ${JSON.stringify(TEST_RELAY)};`,
    });
  }
  await send("Page.addScriptToEvaluateOnNewDocument", { source: uploadStub });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("oc-lang", "fr"); } catch {}`,
  });
  if (standalone) {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });",
    });
  }
  await send("Emulation.setUserAgentOverride", { userAgent: UA });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 393,
    height: 851,
    deviceScaleFactor: 2,
    mobile: true,
  });
  return {
    send,
    ev,
    wait,
    text: () => ev(`document.querySelector("main")?.innerText || ""`),
    shot: async (name) => {
      if (!SHOTS) return;
      const r = await send("Page.captureScreenshot", { format: "png" });
      Deno.writeFileSync(
        `${SHOTS}/${name}.png`,
        Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)),
      );
    },
  };
}
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) throw new Error(what);
};
const done = async (code) => {
  for (const p of procs) {
    try {
      p.kill();
    } catch {}
  }
  await new Promise((r) => setTimeout(r, 300));
  for (const d of dirs) {
    try {
      Deno.removeSync(d, { recursive: true });
    } catch {}
  }
  await blobServer.shutdown();
  Deno.exit(code);
};
const mem = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => {
      m.set(k, v);
    },
    del: async (k) => {
      m.delete(k);
    },
    persist: async () => true,
    locked: false,
    mode: "memory",
  };
};
const makeBrowserProfile = async (name) => {
  const page = await chrome();
  await page.send("Page.navigate", { url: APP });
  await page.wait(`!!document.getElementById("name")`, `${name}: first name`);
  await page.ev(
    `(() => { const i = document.getElementById("name"); i.value = ${
      JSON.stringify(name)
    }; i.form.requestSubmit(); return 1; })()`,
  );
  await page.wait(`!!window.__echo?.client?.me`, `${name}: home`);
  return page;
};
const startMove = async (page, what) => {
  await page.wait(
    `!!document.querySelector(".topbar button.primary")`,
    `${what}: install bar`,
  );
  await page.ev(`document.querySelector(".topbar button.primary").click(), 1`);
  await page.wait(
    `location.hash.startsWith("#move=")`,
    `${what}: move address`,
  );
  const hash = await page.ev("location.hash");
  const mark = new TextDecoder().decode(b64u.dec(hash.slice(6)));
  return { hash, mark, seed: JSON.parse(mark).s };
};

let step = "start";
try {
  if (TEST_RELAY) globalThis.OC_TEST_RELAY = TEST_RELAY;
  // Alice invites Bob, then her phone is off: Bob's answer waits for her.
  const alice = new Client(mem(), {});
  await alice.init();
  await alice.setName("Alice");
  const { fragment } = await alice.createInvite({
    label: "Bob",
    text: "Coucou Bob, c'est Alice",
  });
  const held = [];
  const realOnEvent = alice.onEvent.bind(alice);
  alice.onEvent = async (e) => {
    held.push(e);
  };

  // a) Safari: answer, tap Install, keep the exact address and pause.
  step = "safari";
  const safari = await chrome();
  await safari.send("Page.navigate", { url: `${APP}#i=${fragment}` });
  await safari.wait(
    `!!document.getElementById("reply") && document.body.innerText.includes("Coucou Bob")`,
    "invitation read",
  );
  // iOS saves, for the home screen, the address a page was LOADED from: the invitation's secret must leave
  // it by a real load, not only by a rewrite of the address bar (seen on a real iPhone).
  check(
    await safari.ev(`location.hash === "" && performance.getEntriesByType("navigation")[0]?.type === "reload"`),
    "Safari: the invitation's address is loaded again, clean",
  );
  await safari.ev(
    `(() => { const n = document.getElementById("name"); if (n) n.value = "Bob"; document.getElementById("reply").value = "Salut Alice"; document.getElementById("reply").form.requestSubmit(); return 1; })()`,
  );
  await safari.ev(`window.__beforeInstall = 1`);
  const moved = await startMove(safari, "Safari");
  await safari.wait(`!window.__beforeInstall && location.hash.startsWith("#move=") && !!window.__echo?.client`, "Safari: loaded again at the move address");
  check(true, "Safari: the move address is the one the page was loaded from");
  check(
    moved.hash.length < 2000,
    `Safari: the move address is short (${moved.hash.length} bytes)`,
  );
  const parsed = JSON.parse(moved.mark);
  check(
    !parsed.d && !!parsed.m,
    "Safari: the mark points to an upload, never inline state",
  );
  await safari.wait(
    `document.body.innerText.includes("Ajoutez Echo à votre écran d'accueil")`,
    "Safari: moved screen",
  );
  check(
    !(await safari.text()).includes("Télécharger Echo") &&
      !(await safari.ev(`!!document.querySelector('a[href^="intent:"]')`)),
    "Safari: no APK button",
  );
  check(
    !(await safari.ev(`!!document.querySelector("textarea")`)),
    "Safari: keeps still (nothing to write there)",
  );
  await safari.shot("safari-moved");

  // b) Home-screen app: separate, empty storage; opens the exact saved address.
  step = "home screen";
  const home = await chrome({ standalone: true });
  await home.send("Page.navigate", { url: `${APP}${moved.hash}` });
  await home.wait(
    `!!window.__echo?.client?.convs?.some((c) => c.messages?.some((m) => m.text === "Coucou Bob, c'est Alice"))`,
    "home screen: the conversation is there",
    90000,
  );
  check(
    (await home.ev("location.hash")) === "",
    "home screen: the address is clean",
  );
  check(
    !(await home.ev(`!!document.getElementById("name")`)),
    "home screen: nothing asked",
  );
  const convId = await home.ev(
    `window.__echo.client.convs.find((c) => c.messages.some((m) => m.text === "Coucou Bob, c'est Alice")).id`,
  );
  await home.ev(
    `window.__echo.go({ name: "chat", id: ${JSON.stringify(convId)} }), 1`,
  );
  await home.wait(
    `document.body.innerText.includes("Coucou Bob, c'est Alice")`,
    "home screen: Alice's message shown",
  );
  alice.onEvent = realOnEvent;
  for (const e of held) alice.enqueue(() => realOnEvent(e));
  await alice.resubscribe();
  const t0 = Date.now();
  while (
    !alice.convs.some((c) =>
      c.messages.some((m) => m.text === "Salut Alice")
    ) && Date.now() - t0 < 60000
  ) await new Promise((r) => setTimeout(r, 500));
  check(
    alice.convs.some((c) => c.messages.some((m) => m.text === "Salut Alice")),
    "Alice: gets Bob's answer",
  );
  await alice.send(alice.convs[0].id, "Bien reçu sur l'iPhone");
  await home.wait(
    `document.body.innerText.includes("Bien reçu sur l'iPhone")`,
    "home screen: Alice's answer",
    60000,
  );

  // c) iOS reopens the saved address at every launch: nothing happens the second time.
  step = "reopen";
  await home.send("Page.navigate", { url: `${APP}${moved.hash}` });
  await home.send("Page.reload");
  await home.wait(
    `!!window.__echo?.client?.me && location.hash === ""`,
    "reopen: starts normally with a clean address",
  );
  // The profile is loaded a moment before the first screen is drawn.
  await home.wait(
    `document.body.innerText.includes("Bien reçu sur l'iPhone")`,
    "reopen: the same state is there",
  );
  check(
    !(await home.text()).includes("annulé") &&
      !(await home.text()).includes("expiré"),
    "reopen: no notice",
  );

  // d) Safari, opened again, knows the home-screen app has taken it.
  step = "safari done";
  await safari.send("Page.reload");
  await safari.wait(
    `document.body.innerText.includes("Echo est maintenant sur votre écran d'accueil")`,
    "Safari: done screen",
  );
  check(
    (await safari.ev("location.hash")) === "",
    "Safari: the address is clean",
  );
  await safari.shot("safari-done");

  // e) A #move made by another Safari cannot be saved by this Safari.
  step = "foreign";
  const foreignMaker = await makeBrowserProfile("Mallory");
  const foreign = await startMove(foreignMaker, "foreign Safari");
  const victim = await chrome();
  await victim.send("Page.navigate", { url: `${APP}${foreign.hash}` });
  await victim.wait(
    `!!document.getElementById("name") && location.hash === ""`,
    "foreign mark: removed before anything else",
  );
  check(
    await victim.ev(`performance.getEntriesByType("navigation")[0]?.type === "reload"`),
    "foreign mark: removed by a real load (what iOS would save is clean)",
  );
  check(
    !(await victim.ev(`!!window.__echo?.client?.me`)),
    "foreign mark: no profile taken",
  );
  check(
    await transferState(DEFAULT_RELAYS, foreign.seed) === null,
    "foreign mark: not taken",
  );

  // f) "Stay in Safari" cancels; the home-screen app refuses the cancelled mark.
  step = "cancel";
  const stayer = await makeBrowserProfile("Carol");
  const cancelled = await startMove(stayer, "cancel Safari");
  await stayer.wait(
    `[...document.querySelectorAll("button")].some((b) => b.textContent.includes("Rester dans le navigateur"))`,
    "cancel: Stay in Safari",
  );
  await stayer.ev(
    `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Rester dans le navigateur")).click(), 1`,
  );
  await stayer.wait(
    `!!window.__echo?.client?.me && !window.__echo.client.isMoved() && location.hash === ""`,
    "Safari goes on, not paused",
  );
  const refused = await chrome({ standalone: true });
  await refused.send("Page.navigate", { url: `${APP}${cancelled.hash}` });
  await refused.wait(
    `!!document.getElementById("name")`,
    "cancelled mark: starts afresh",
  );
  check(
    (await refused.text()).includes(
      "Vous avez choisi de rester dans le navigateur",
    ),
    "cancelled mark: says why",
  );
  const cancelT = Date.now();
  while (
    await transferState(DEFAULT_RELAYS, cancelled.seed) !== "cancelled" &&
    Date.now() - cancelT < 10000
  ) await new Promise((r) => setTimeout(r, 500));
  check(
    await transferState(DEFAULT_RELAYS, cancelled.seed) === "cancelled",
    "cancelled mark: marked cancelled",
  );
  console.log("\nIOS MOVE OK");
  await done(0);
} catch (e) {
  console.log(`error at ${step}:`, e.message);
  await done(1);
}
