// End-to-end test of the bot kit over the public relays (Deno):
//   deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/test-bots.js
// A user (plain client, like the web app) opens a bot's link, talks to it, presses a button under a card,
// creates a group and adds the bot; a second member sees the bot's badge and its answer.
import { Bot } from "./kit/mod.js";
import { Client, decodeInvite, verifyBotOperator, looksOfficial } from "../web/app/src/proto.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const until = async (p, what, ms = 45000) => { const t = Date.now(); while (!p()) { if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const log = (...a) => console.log(`[${((performance.now()) / 1000).toFixed(1)}s]`, ...a);
const dir = await Deno.makeTempDir();

const bot = new Bot({ name: "Tester", avatar: "🧪", description: "Test bot", operator: "tests", data: `${dir}/bot` });
bot.command("shout", (ctx) => ctx.reply(`${ctx.args.toUpperCase()}!`), "I shout");
bot.command("choose", (ctx) => ctx.reply({ text: "Heads or tails?", buttons: [["Heads", "h"], ["Tails", "t"]] }), "A choice");
bot.button("h", (ctx) => ctx.edit({ text: `${ctx.from.name} chose heads`, buttons: [] }));
bot.on("message", (ctx) => ctx.reply(`echo: ${ctx.text}`));
bot.on("join", (ctx) => ctx.conversation.kind === "group" && ctx.reply("Hello, group!"));
await bot.start();

const alice = new Client(mem()); await alice.init(); await alice.setName("Alice");
const inv = decodeInvite(bot.fragment);
if (!inv.bot) throw new Error("bot flag missing in the link");
const peek = await alice.peekInvite(inv);
await until(() => peek.hello, "bot presentation");
log("presentation read before starting:", peek.hello.b.d, "| commands:", peek.hello.b.cmds.map((c) => `/${c.c}`).join(" "));
await alice.acceptInvite(inv);
await until(() => alice.convs.length === 1, "1:1 with the bot");
const d = alice.convs[0];
log("1:1 with the bot; it is flagged as a bot:", d.people.find((p) => !p.me)?.bot?.d === "Test bot");

await alice.send(d.id, "hello");
await until(() => d.messages.some((m) => m.text === "echo: hello"), "free text reply");
await alice.send(d.id, "/shout hi there");
await until(() => d.messages.some((m) => m.text === "HI THERE!"), "command reply");
await alice.send(d.id, "/choose");
await until(() => d.messages.some((m) => m.buttons?.length === 2), "card with buttons");
const card = d.messages.find((m) => m.buttons?.length === 2);
await alice.press(d.id, card.id, "h");
await until(() => card.text === "Alice chose heads" && card.edited, "card edited after the press");
log("free text, /command, card with buttons, press -> edit: OK");

// A second user (Bob) opens the SAME link: his own conversation, nobody refused.
const bob = new Client(mem()); await bob.init(); await bob.setName("Bob");
await bob.acceptInvite(decodeInvite(bot.fragment));
await until(() => bob.convs.length === 1, "bob's own 1:1 with the bot");
log("same bot link, second person: own conversation, not refused:", bob.joins[0].status === "joined");

// Alice creates a group, adds Bob (by link) and the bot (through her 1:1 with it).
const g = await alice.createGroupConv("Team");
const { fragment: gl } = await alice.createInvite({ label: "Bob", groupConvId: g.id });
await bob.acceptInvite(decodeInvite(gl));
await until(() => bob.convs.some((c) => c.kind === "group"), "bob in the group");
await alice.inviteContactsToGroup(g.id, [d.id]);
await until(() => g.people?.some((p) => p.bot), "bot in the group", 60000);
const bg = bob.convs.find((c) => c.kind === "group");
await until(() => bg.people?.some((p) => p.bot) && bg.messages.some((m) => m.bot && m.kind === "system"), "bob sees the bot and the notice");
log("bot added to the group; Bob sees:", bg.messages.find((m) => m.bot && m.kind === "system").text);
await until(() => bg.messages.some((m) => m.text === "Hello, group!"), "bot greets the group");
await bob.send(bg.id, "we talk without the bot");
await bob.send(bg.id, "/shout group");
await until(() => bg.messages.some((m) => m.text === "GROUP!"), "command in the group");
await new Promise((r) => setTimeout(r, 2500));
const echoed = bg.messages.some((m) => m.text === "echo: we talk without the bot");
log("in the group the bot answers commands only (no echo of plain text):", !echoed);
if (echoed) throw new Error("bot answered plain text in a group");

// One stable key per signature type: the link and the 1:1 (post-quantum) show one fingerprint, a
// classical group the other; the operator publishes both (bot.fingerprints).
const direct = [bot.fingerprint, inv.f, d.people.find((p) => p.bot).fpr];
const group = [g.people.find((p) => p.bot).fpr, bg.people.find((p) => p.bot).fpr];
const okFpr = new Set(direct).size === 1 && new Set(group).size === 1 && bot.fingerprints.includes(direct[0]) && bot.fingerprints.includes(group[0]);
log("bot fingerprints: same in link and 1:1, same for every member of the group, both published:", okFpr);
if (!okFpr) throw new Error(`fingerprints: ${direct.join(" ")} | ${group.join(" ")} | published ${bot.fingerprints.join(" ")}`);

// Operator check against a (mocked) well-known file.
const realFetch = globalThis.fetch;
const served = {};
globalThis.fetch = async (url, opts) => {
  if (opts?.credentials !== "omit" || opts?.redirect !== "error") throw new Error("unsafe fetch options");
  const host = new URL(url).host;
  if (host === "down.example") throw new TypeError("network");
  if (!(host in served)) return new Response("not found", { status: 404 });
  return new Response(served[host], { status: 200 });
};
served["club.example"] = JSON.stringify({ bots: [{ name: "Tester", fingerprint: bot.fingerprint }] });
served["other.example"] = JSON.stringify({ bots: [{ name: "Tester", fingerprint: "AAAAAAAAAAAAAAAAAAAAAA" }] });
served["broken.example"] = "{nope";
const checks = {
  ok: await verifyBotOperator("club.example", bot.fingerprint),
  notListed: await verifyBotOperator("other.example", bot.fingerprint),
  notFound: await verifyBotOperator("nothing.example", bot.fingerprint),
  invalid: await verifyBotOperator("broken.example", bot.fingerprint),
  unreachable: await verifyBotOperator("down.example", bot.fingerprint),
  notDomain: await verifyBotOperator("localhost", bot.fingerprint),
};
globalThis.fetch = realFetch;
for (const [want, got] of Object.entries(checks)) if (want === "ok" ? !got.ok : got.ok || got.reason !== want) throw new Error(`operator check ${want}: ${JSON.stringify(got)}`);
if (!looksOfficial("Echo Support") || looksOfficial("Parrot")) throw new Error("looksOfficial");
log("operator check: listed, not listed, no file, unreadable, unreachable, not a domain: OK");

// Blocking the bot in the 1:1: its answers are dropped; unblocking lets them through again.
await alice.setBlocked(d.id, true);
await alice.send(d.id, "/shout blocked");
await new Promise((r) => setTimeout(r, 6000));
if (d.messages.some((m) => m.text === "BLOCKED!")) throw new Error("blocked bot's message was shown");
await alice.setBlocked(d.id, false);
await alice.send(d.id, "/shout free");
await until(() => d.messages.some((m) => m.text === "FREE!"), "reply after unblocking");
log("block: answers dropped while blocked, received again after unblocking: OK");

// The creator removes the bot from the group: Bob no longer sees it, the bot's group is closed.
const botPerson = g.people.find((p) => p.bot).person;
await alice.removeMember(g.id, botPerson);
await until(() => !g.people.some((p) => p.bot), "bot gone for Alice");
await until(() => !bg.people.some((p) => p.bot), "bot gone for Bob", 60000);
const botGroup = bot.client.convs.find((c) => c.kind === "group");
await until(() => botGroup.removed, "bot knows it was removed", 60000);
await bob.send(bg.id, "/shout gone");
await new Promise((r) => setTimeout(r, 4000));
if (bg.messages.some((m) => m.text === "GONE!")) throw new Error("removed bot still answers");
log("remove from group: Alice and Bob no longer list it, it no longer answers: OK");
// Bob leaves the group: Alice's app removes him (all his devices) with its next batch.
await bob.leaveGroup(bg.id);
if (!bg.left) throw new Error("not marked as left");
await until(() => !g.people.some((p) => p.name === "Bob"), "Bob removed after leaving", 60000);
await until(() => bg.removed, "Bob's app sees the removal", 60000);
log("leave: Bob asked, Alice's app removed him, Bob's group is closed");
console.log("\nBOTS OK");
Deno.exit(0);
