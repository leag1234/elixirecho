// 📊 Poll: polls with buttons, results updated live.
//   /poll Where do we eat Saturday? Pizza place | Crêpe place | My place
// Add it to a group: everyone votes with one tap, can change their mind, the bars move for everyone.
//   deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/examples/poll.js
import { Bot } from "../kit/mod.js";

const bot = new Bot({ name: "Poll", avatar: "📊", description: "Polls in one message. Add me to a group!" });

// Polls are kept in a file, next to the bot's keys: they survive a restart.
const file = () => `${bot.data}/polls.json`;
let polls = {};
try { polls = JSON.parse(await Deno.readTextFile(file())); } catch {}
const save = () => Deno.writeTextFile(file(), JSON.stringify(polls));

function render(p) {
  const counts = p.options.map((_, i) => Object.values(p.votes).filter((v) => v === i).length);
  const total = counts.reduce((a, b) => a + b, 0);
  const lines = p.options.map((o, i) => {
    const filled = total ? Math.round((counts[i] / total) * 8) : 0;
    return `${o}\n${"🟩".repeat(filled)}${"⬜".repeat(8 - filled)} ${counts[i]}`;
  });
  return {
    text: `📊 ${p.question}\n\n${lines.join("\n")}\n\n${total} vote${total === 1 ? "" : "s"}${p.closed ? " · closed" : ""}`,
    buttons: p.closed ? [] : [...p.options.map((o, i) => [o, `vote:${p.id}:${i}`]), ["Close", `close:${p.id}`]],
  };
}

bot.command("poll", async (ctx) => {
  const [question, rest] = ctx.args.includes("?") ? [ctx.args.slice(0, ctx.args.indexOf("?") + 1), ctx.args.slice(ctx.args.indexOf("?") + 1)] : [ctx.args, ""];
  const options = rest.split("|").map((s) => s.trim()).filter(Boolean).slice(0, 8);
  if (!question.trim() || options.length < 2) return ctx.reply("Example: /poll Where do we eat Saturday? Pizza place | Crêpe place | My place");
  const p = { id: crypto.randomUUID().slice(0, 8), question: question.trim(), options, votes: {}, conv: ctx.conversation.id, author: ctx.from?.id };
  p.message = await ctx.bot.send(ctx.conversation.id, render(p));
  polls[p.id] = p;
  await save();
}, "Create a poll: question? choice 1 | choice 2");

bot.button("vote:", async (ctx) => {
  const [, id, i] = ctx.data.split(":");
  const p = polls[id];
  if (!p || p.closed || !ctx.from) return;
  p.votes[ctx.from.id] = Number(i); // one vote per person, you can change your mind
  await save();
  await ctx.edit(render(p));
});

bot.button("close:", async (ctx) => {
  const p = polls[ctx.data.split(":")[1]];
  if (!p || p.closed) return;
  if (p.author && ctx.from?.id !== p.author) return ctx.reply("Only the person who started the poll can close it.");
  p.closed = true;
  await save();
  await ctx.edit(render(p));
});

bot.command("help", (ctx) => ctx.reply(bot.help()), "How it works");
bot.on("message", (ctx) => ctx.reply("Start a poll: /poll Where do we eat? Pizza place | Crêpe place"));
bot.on("join", (ctx) => ctx.reply(ctx.conversation.kind === "group"
  ? "Hello! Start a poll with /poll Question? Choice 1 | Choice 2 📊"
  : "Hello! I make polls. Try: /poll Pizza or crêpes? Pizza | Crêpes"));

await bot.start();
