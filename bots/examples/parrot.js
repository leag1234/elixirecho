// 🦜 Parrot: the first bot. It repeats what you write to it… in its own way.
//   deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/examples/parrot.js
import { Bot } from "../kit/mod.js";

const bot = new Bot({ name: "Parrot", avatar: "🦜", description: "I repeat everything you say. Polly wants a cracker!" });

bot.command("shout", (ctx) => ctx.reply(`${(ctx.args || "POLLY").toUpperCase()}!!! 🦜`), "I repeat it, shouting");
bot.command("help", (ctx) => ctx.reply(`Write me anything, I'll repeat it.\n${bot.help()}`), "What I can do");

bot.on("message", (ctx) => {
  const last = ctx.text.trim().split(/\s+/).at(-1);
  return ctx.reply(`${ctx.text}… ${last}… ${last}… 🦜`);
});

bot.on("join", (ctx) => ctx.conversation.kind === "direct" && ctx.reply("Polly wants a cracker! I'm a parrot. Write me something 🦜"));

await bot.start();
