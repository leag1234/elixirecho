// Echo HTTP bridge: write a bot in any language (Python, PHP, Go, shell…) without touching
// cryptography. The bridge is an Echo bot (the kit) that forwards every event, as JSON, to your
// program (the "webhook"), and lets your program send messages through a small local HTTP API.
//
//   deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/kit/bridge.js \
//     --name Oracle --avatar 🔮 --description "Ask a question, I know everything." \
//     --command "ask:Ask your question" --command "dice:Roll a die" \
//     --webhook http://127.0.0.1:5001/ --port 8790
//
// Events POSTed to the webhook:  { type: "message" | "command" | "button" | "join", conversation: {id, kind, name},
//   from: {name, id}, text, command, args, data, message: {id, text} }
// The webhook may answer right away with a reply: { "text": "...", "buttons": [["Label", "data"]] } (or nothing).
// API of the bridge (127.0.0.1 only; with --token, send "Authorization: Bearer <token>"):
//   GET  /me                                  -> { name, link }
//   GET  /conversations                       -> [{ id, kind, name }]
//   POST /send   { conversation, text, buttons? }      -> { ok, message }
//   POST /edit   { conversation, message, text, buttons? }
//   POST /broadcast { text, buttons? }
import { Bot } from "./mod.js";
// --name value / --name=value; --command may be repeated. No dependency beyond the kit.
function parseArgs(argv) {
  const out = { port: "8790", command: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z]+)(?:=(.*))?$/);
    if (!m) continue;
    const v = m[2] ?? argv[++i];
    if (m[1] === "command") out.command.push(v); else out[m[1]] = v;
  }
  return out;
}
const args = parseArgs(Deno.args);
if (!args.name || !args.webhook) {
  console.error("Usage: bridge.js --name NAME --webhook http://127.0.0.1:5001/ [--avatar 🔮] [--description …] [--command name:description] [--port 8790] [--token secret]");
  Deno.exit(1);
}
const bot = new Bot({ name: args.name, avatar: args.avatar || null, description: args.description || "", operator: args.operator || "", data: args.data });

async function forward(event, ctx) {
  const body = {
    type: event, conversation: ctx.conversation, from: ctx.from,
    text: ctx.text, command: ctx.command || null, args: ctx.args || "", data: ctx.data || null, message: ctx.message,
  };
  try {
    const res = await fetch(args.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok || !text.trim()) return;
    const reply = JSON.parse(text);
    if (reply && (reply.text || reply.buttons)) {
      if (event === "button" && reply.edit) await ctx.edit(reply); // replace the pressed message (e.g. a poll)
      else await ctx.reply(reply);
    }
  } catch (e) {
    console.error(`[bridge] webhook ${args.webhook}: ${e.message}`);
  }
}

for (const spec of args.command || []) {
  const [name, ...desc] = String(spec).split(":");
  bot.command(name, (ctx) => forward("command", ctx), desc.join(":"));
}
bot.on("message", (ctx) => forward("message", ctx));
bot.on("button", (ctx) => forward("button", ctx));
bot.on("join", (ctx) => forward("join", ctx));
await bot.start();

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
Deno.serve({ hostname: "127.0.0.1", port: Number(args.port), onListen: ({ port }) => console.log(`HTTP bridge: http://127.0.0.1:${port} (webhook: ${args.webhook})`) }, async (req) => {
  if (args.token && req.headers.get("authorization") !== `Bearer ${args.token}`) return json({ error: "unauthorized" }, 401);
  const url = new URL(req.url);
  try {
    if (req.method === "GET" && url.pathname === "/me") return json({ name: bot.name, link: bot.link });
    if (req.method === "GET" && url.pathname === "/conversations") return json(bot.conversations());
    if (req.method !== "POST") return json({ error: "not found" }, 404);
    const b = await req.json();
    if (url.pathname === "/send") return json({ ok: true, message: await bot.send(b.conversation, { text: b.text, buttons: b.buttons }) ?? null });
    if (url.pathname === "/edit") { await bot.edit(b.conversation, b.message, { text: b.text, buttons: b.buttons }); return json({ ok: true }); }
    if (url.pathname === "/broadcast") { await bot.broadcast({ text: b.text, buttons: b.buttons }); return json({ ok: true }); }
    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: String(e.message || e) }, 400);
  }
});
