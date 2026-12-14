// Talks to a running bridge bot (here the Python Oracle) like a user would.
//   deno run --allow-net --config bots/deno.json bots/test-bridge.js http://127.0.0.1:8790
import { Client, decodeInvite } from "../web/app/src/proto.js";
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 30000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const me = await (await fetch(`${Deno.args[0] || "http://127.0.0.1:8790"}/me`)).json();
const u = new Client(mem()); await u.init(); await u.setName("Zoe");
await u.acceptInvite(decodeInvite(me.link.split("#i=")[1]));
await until(() => u.convs.length === 1, "conversation with the bridge bot");
const c = u.convs[0];
await until(() => c.messages.some((m) => m.text?.includes("The oracle awakens")), "join greeting from Python");
await u.send(c.id, "/ask Will I make it?");
await until(() => c.messages.some((m) => m.text?.startsWith("🔮 “Will I make it?”")), "oracle answer");
await u.send(c.id, "/dice 20");
await until(() => c.messages.some((m) => m.text?.includes("20-sided die")), "dice");
const dice = c.messages.find((m) => m.text?.includes("20-sided die"));
await u.press(c.id, dice.id, "dice:20");
await until(() => c.messages.some((m) => m.text?.includes("rolls again")), "button handled in Python");
console.log(c.messages.filter((m) => m.from === "peer" && m.kind !== "system").map((m) => `  ${m.text.replace(/\n/g, " ")}${m.buttons ? `  [${m.buttons.map((b) => b[0]).join("] [")}]` : ""}`).join("\n"));
console.log("BRIDGE OK");
Deno.exit(0);
