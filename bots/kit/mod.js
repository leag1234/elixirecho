// Echo bot kit (Deno). A bot is an ordinary Echo client running without a screen: same
// protocol code as the web app (../../web/app/src/proto.js, unchanged), same encryption, keys kept in
// a local folder. You write handlers; the kit does the cryptography, the relays and the bookkeeping.
//
//   import { Bot } from "../kit/mod.js";
//   const bot = new Bot({ name: "Parrot", avatar: "🦜", description: "I repeat everything." });
//   bot.command("shout", (ctx) => ctx.reply(ctx.args.toUpperCase()), "I repeat it, shouting");
//   bot.on("message", (ctx) => ctx.reply(ctx.text));
//   bot.start();
//
//   deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/examples/parrot.js
import { Client, decodeInvite, isDomain } from "../../web/app/src/proto.js";
import en from "../../web/app/src/i18n/en.js";

// The app's English texts, for the few lines the protocol writes itself (notices, system lines).
function t(key, params = {}) {
  let v = en[key] ?? key;
  if (typeof v === "object") v = (params.n === 1 ? v.one : v.other) ?? v.other ?? key;
  return String(v).replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? `{${k}}`));
}

// --- storage: one JSON file per key in the bot's data folder ------------------------------------
// Values may contain byte arrays (keys, MLS state): written as {"__u8": base64}. Each write goes to a
// temporary file then is renamed, so a crash never leaves a half-written state. The folder holds the
// bot's private keys: keep it private (it is created with mode 0700).
function encodeValue(v) {
  return JSON.stringify(v, (_, x) => {
    if (x instanceof Uint8Array) {
      let s = "";
      for (let i = 0; i < x.length; i += 0x8000) s += String.fromCharCode(...x.subarray(i, i + 0x8000));
      return { __u8: btoa(s) };
    }
    return x;
  });
}
function decodeValue(text) {
  return JSON.parse(text, (_, x) => (x && typeof x === "object" && typeof x.__u8 === "string" ? Uint8Array.from(atob(x.__u8), (c) => c.charCodeAt(0)) : x));
}
export async function fileStore(dir) {
  await Deno.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = (k) => `${dir}/${encodeURIComponent(k)}.json`;
  const chains = new Map(); // writes of one key happen one after the other, in call order
  return {
    locked: false,
    mode: "file",
    async get(k) {
      try { return decodeValue(await Deno.readTextFile(file(k))); } catch (e) { if (e instanceof Deno.errors.NotFound) return undefined; throw e; }
    },
    set(k, v) {
      const data = encodeValue(v); // snapshot now, even if the object changes before the write
      const run = async () => {
        const tmp = `${file(k)}.${crypto.randomUUID().slice(0, 8)}.tmp`;
        await Deno.writeTextFile(tmp, data, { mode: 0o600 });
        await Deno.rename(tmp, file(k));
      };
      const next = (chains.get(k) || Promise.resolve()).then(run, run);
      chains.set(k, next);
      return next;
    },
    async del(k) { try { await Deno.remove(file(k)); } catch {} },
    async persist() { return true; },
  };
}

// --- the bot ---------------------------------------------------------------------------------------
const parseCommand = (text, name) => {
  // "/weather Paris", "/weather@Bot Paris", "@Bot /weather Paris"
  const t = text.trim().replace(new RegExp(`^@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+`, "i"), "");
  const m = t.match(/^\/([a-z0-9_]{1,24})(?:@\S+)?(?:\s+([\s\S]*))?$/i);
  return m ? { command: m[1].toLowerCase(), args: (m[2] || "").trim() } : null;
};

export class Bot {
  constructor({ name, avatar = null, description = "", operator = "", data = `./${name.toLowerCase().replace(/\W+/g, "-")}-data`, appUrl } = {}) {
    if (!name) throw new Error("A bot needs a name.");
    this.name = name;
    this.avatar = avatar;
    this.description = description;
    this.operator = operator;
    this.data = data;
    this.appUrl = appUrl || Deno.env.get("OC_APP_URL") || "http://localhost:8787/app/";
    this.commands = new Map(); // name -> { handler, description }
    this.buttons = []; // { match: string | RegExp, handler }
    this.handlers = { message: [], join: [], button: [], start: [] };
    this.timers = [];
  }

  // bot.command("weather", (ctx) => ..., "The weather in a city")
  command(name, handler, description = "") {
    if (!/^[a-z0-9_]{1,24}$/.test(name)) throw new Error(`Invalid command name: ${name} (a-z, 0-9, _).`);
    this.commands.set(name, { handler, description });
    return this;
  }
  // bot.button("vote:", (ctx) => ...) : exact data, or a prefix ending with ":", or a RegExp
  button(match, handler) {
    this.buttons.push({ match, handler });
    return this;
  }
  // bot.on("message" | "join" | "button" | "start", handler)
  on(event, handler) {
    if (!this.handlers[event]) throw new Error(`Unknown event: ${event}`);
    this.handlers[event].push(handler);
    return this;
  }
  // bot.every("08:00", fn) every day at that time (local time), or bot.every(60_000, fn) every minute
  every(when, fn) {
    this.timers.push({ when, fn });
    return this;
  }

  async start() {
    const store = await fileStore(this.data);
    this.client = new Client(store, {
      onMessage: (conv, m) => this.#dispatchMessage(conv, m),
      onPress: (ev) => this.#dispatchPress(ev),
      onConv: (conv) => this.#dispatchJoin(conv),
      onNotice: (n) => console.log(`[${this.name}] ${n}`),
    });
    this.client.t = t;
    await this.client.init();
    this.client.updateIntervalMs = 24 * 3600 * 1000;
    const info = { d: this.description, op: this.operator, cmds: [...this.commands].map(([c, v]) => ({ c, d: v.description })) };
    if (!this.client.me || this.client.me.name !== this.name || this.client.me.avatar !== this.avatar) await this.client.setName(this.name, this.avatar);
    await this.client.setBot(info);
    this.fragment = await this.client.botLink();
    this.link = `${this.appUrl.replace(/#.*$/, "")}#i=${this.fragment}`;
    console.log(`\n${this.avatar || "🤖"} ${this.name} is online.`);
    console.log(`Its link (to share): ${this.link}`);
    this.fingerprint = this.client.invites.find((i) => i.reusable)?.invite.f;
    // One stable key per MLS suite: the link's (post-quantum for links made now), and one for
    // conversations of the other suite (groups created with Ed25519). The operator lists both.
    this.fingerprints = (await this.client.botFingerprints()).map((x) => x.fingerprint);
    console.log(`Conversations: ${this.client.convs.length}. Data and keys: ${this.data}\n`);
    if (isDomain(this.operator)) {
      // The operator vouches for the bot by publishing its fingerprint on its own website.
      console.log(`To appear as verified by ${this.operator}, publish this at`);
      console.log(`https://${this.operator}/.well-known/echo-bots.json  (with "Access-Control-Allow-Origin: *"):`);
      console.log(JSON.stringify({ bots: this.fingerprints.map((fingerprint) => ({ name: this.name, fingerprint })) }, null, 2) + "\n");
    }
    for (const t of this.timers) this.#schedule(t);
    for (const h of this.handlers.start) await h(this);
    return this;
  }

  // Send to one conversation: a string, { text, buttons: [["Label", "data"], ...] }, or { file, name, mime, caption }.
  async send(convId, content) {
    const c = typeof content === "string" ? { text: content } : content;
    if (c.file) {
      const bytes = c.file instanceof Uint8Array ? c.file : await Deno.readFile(c.file);
      return this.client.sendFile(convId, { bytes, name: c.name || String(c.file).split("/").pop(), mime: c.mime || "application/octet-stream" }, c.caption || c.text || "");
    }
    if (c.buttons?.length) return this.client.sendCard(convId, { text: c.text || "", buttons: c.buttons, re: c.re });
    await this.client.send(convId, c.text || "", { re: c.re });
  }
  async edit(convId, messageId, content) {
    const c = typeof content === "string" ? { text: content } : content;
    return this.client.editMessage(convId, messageId, { text: c.text, buttons: c.buttons });
  }
  // Every conversation the bot is in (1:1 and groups).
  conversations() {
    return this.client.convs.filter((c) => !c.removed).map((c) => ({ id: c.id, kind: c.kind, name: c.kind === "group" ? c.name : c.peerName }));
  }
  async broadcast(content, { groupsOnly = false } = {}) {
    for (const c of this.conversations()) if (!groupsOnly || c.kind === "group") await this.send(c.id, content);
  }

  // --- internals -------------------------------------------------------------------------------
  #ctx(conv, m, extra = {}) {
    const bot = this;
    const sender = extra.sender || Object.values(conv.memberByIndex || {}).find((x) => m && m.uid?.startsWith(`${x.key}:`));
    return {
      bot,
      conversation: { id: conv.id, kind: conv.kind, name: conv.kind === "group" ? conv.name : conv.peerName },
      from: sender ? { name: sender.name, id: sender.person, avatar: sender.avatar || null, isBot: !!sender.bot } : null,
      message: m ? { id: m.id, text: m.text || "", ref: this.client.refOf(conv, m) } : null,
      text: m?.text || "",
      ...extra,
      reply: (content) => bot.send(conv.id, typeof content === "string" ? { text: content, re: m && conv.kind === "group" ? this.client.refOf(conv, m) : undefined } : content),
      react: (emoji) => (m ? bot.client.react(conv.id, m.id, emoji) : undefined),
    };
  }
  // Called inside the client's processing queue: never wait there (sending waits for the queue).
  #dispatchMessage(conv, m) {
    setTimeout(() => this.#onMessage(conv, m).catch((e) => console.error(`[${this.name}]`, e)), 0);
  }
  async #onMessage(conv, m) {
    if (m.kind === "group-invite") {
      // Someone invites the bot into a group (through their 1:1 with it): accept. The group's creator
      // adds it; every member then sees it is a bot.
      if (!m.accepted) { await this.client.acceptInvite(m.inv); await this.client.markInviteAccepted(conv.id, m.id); }
      return;
    }
    const ctx = this.#ctx(conv, m);
    if (ctx.from?.isBot) return; // bots do not talk to each other (no loops)
    const cmd = parseCommand(ctx.text, this.name);
    if (cmd) {
      const c = this.commands.get(cmd.command);
      if (c) return c.handler({ ...ctx, command: cmd.command, args: cmd.args });
      if (conv.kind === "direct") return ctx.reply(`I don't know /${cmd.command}. ${this.#help()}`);
      return; // in a group, maybe another bot's command
    }
    if (conv.kind === "group") return; // in groups, bots only answer commands
    // Polls, locations, files without a caption: not text. Handlers see them through ctx.message.
    if (!ctx.text && !m.file) return;
    for (const h of this.handlers.message) await h(ctx);
  }
  #dispatchPress({ conv, sender, message, data }) {
    const ctx = this.#ctx(conv, message, { sender, data, edit: (content) => this.edit(conv.id, message.id, content) });
    const hit = this.buttons.find((b) => (b.match instanceof RegExp ? b.match.test(data) : b.match.endsWith(":") ? data.startsWith(b.match) : b.match === data));
    const run = async () => {
      if (hit) await hit.handler(ctx);
      for (const h of this.handlers.button) await h(ctx);
    };
    run().catch((e) => console.error(`[${this.name}]`, e));
  }
  #dispatchJoin(conv) {
    setTimeout(async () => {
      try { for (const h of this.handlers.join) await h(this.#ctx(conv, null)); } catch (e) { console.error(`[${this.name}]`, e); }
    }, 1500); // let the conversation settle (welcome processed, first messages arriving)
  }
  #help() {
    const list = [...this.commands].map(([c, v]) => `/${c}${v.description ? `: ${v.description}` : ""}`).join("\n");
    return list ? `What I can do:\n${list}` : "";
  }
  #schedule({ when, fn }) {
    const run = () => Promise.resolve(fn(this)).catch((e) => console.error(`[${this.name}]`, e));
    if (typeof when === "number") { setInterval(run, when); return; }
    const m = String(when).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error(`Invalid time: ${when} (e.g. "08:00" or a number of milliseconds)`);
    const next = () => {
      const d = new Date();
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      if (d <= new Date()) d.setDate(d.getDate() + 1);
      return d - new Date();
    };
    const loop = () => setTimeout(async () => { await run(); loop(); }, next());
    loop();
  }
  help() { return this.#help(); }
}

export { decodeInvite };
