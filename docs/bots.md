# Writing an Echo bot

A bot is a participant like any other, driven by a small program: it answers commands
(`/poll`, `/weather Paris`…), sends messages with buttons, updates a poll live,
posts something every morning. Messages stay end-to-end encrypted between people and
the bot: **the bot is part of the conversation**, nobody else reads it.

Two ways to write one:
- **the JavaScript bot kit**: ten lines are enough, the kit takes care of everything else;
- **the HTTP bridge**: your program, in any language (Python, PHP, Go…), receives each
  message as JSON and replies in JSON. No cryptography to touch.

In both cases, the bot runs on a machine of yours (computer, small server, Raspberry Pi) and
keeps its keys in a local folder. There is no sign-up, no "BotFather", no central server.

## 1. Your first bot in five minutes: 🦜 Parrot

You need [Deno](https://deno.com) 2 (a single command to install, nothing else).

The complete bot, [bots/examples/parrot.js](../bots/examples/parrot.js):

```js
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
```

Run it from the repository root:

```bash
deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/examples/parrot.js
```

It prints its link:

```
🦜 Parrot is online.
Its link (to share): https://<your app>/app/#i=A0MCgFv…
```

Open this link in Echo: you see its introduction, a warning ("this is a program,
it reads what you write to it"), its commands, and a **Start** button. Write "hello" to it,
then `/shout hi there`. That's it.

Unlike a personal invitation, a bot's link **is meant to be shared**: each person who
opens it has their own conversation with the bot. The app address in the link is set with the
`OC_APP_URL` variable (default `http://localhost:8787/app/`).

## 2. Buttons and live updates: 📊 Poll

[bots/examples/poll.js](../bots/examples/poll.js). In a group, someone types:

```
/poll Where do we eat on Saturday? Pizzeria | Crêperie | My place
```

The bot replies with a message with one button per choice. Each press counts one vote (one per person,
you can change your mind) and the message **updates for everyone**, bars included:

```
📊 Where do we eat on Saturday?
Pizzeria
🟩🟩⬜⬜⬜⬜⬜⬜ 1
Crêperie
🟩🟩🟩🟩🟩🟩⬜⬜ 3
[Pizzeria] [Crêperie] [My place] [Close]
```

The three ideas to remember:

```js
// 1. Send a message with buttons: [label, data]
await ctx.bot.send(ctx.conversation.id, { text: "📊 …", buttons: [["Pizzeria", `vote:${id}:0`], ["Crêperie", `vote:${id}:1`]] });

// 2. React to presses; "vote:" catches all data starting with "vote:"
bot.button("vote:", async (ctx) => {
  const [, id, choice] = ctx.data.split(":");
  // ctx.from.id identifies the person (stable within the conversation)
  // 3. Edit the message whose button was pressed
  await ctx.edit({ text: "📊 … new results", buttons: [...] });
});
```

Polls are saved in a file in the bot's data folder: they survive a restart.

## 3. A Python bot, without cryptography: 🔮 Oracle

[bots/examples/oracle.py](../bots/examples/oracle.py) is a small Python web server (standard
library only). The **HTTP bridge** acts as the Echo bot and forwards each event to it.

In one terminal, the Python program:

```bash
python3 bots/examples/oracle.py
```

In another, the bridge:

```bash
deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/kit/bridge.js \
  --name Oracle --avatar 🔮 --description "Ask a question, the oracle knows everything." \
  --command "ask:Ask the oracle your question" --command "dice:Roll a die (e.g. /dice 20)" \
  --command "flip:Heads or tails" --webhook http://127.0.0.1:5001/
```

The heart of the Python bot:

```python
def answer(event):
    if event["command"] == "ask":
        return {"text": f"🔮 {random.choice(ANSWERS)}", "buttons": [["Another one 🔮", "again"]]}
    if event["command"] == "dice":
        faces = int(event["args"] or 6)
        return {"text": f"🎲 {random.randint(1, faces)}!", "buttons": [["Roll again 🎲", f"dice:{faces}"]]}
```

Each event arrives as a `POST` with JSON; the JSON response (optional) is sent into the
conversation. Result:

```
You     /ask Will I succeed?
Oracle  🔮 "Will I succeed?" Yes, but only on Tuesdays.  [Another one 🔮]
You     /dice 20
Oracle  🎲 Zoé rolls a 20-sided die… 17!  [Roll again 🎲]
```

## 4. Adding a bot to a group

1. Open the bot's link and press **Start** (you now have a conversation with it).
2. In the group you created: group name → **🤖 Add a bot** → **Add**.
3. The bot accepts on its own. All members see "🤖 The bot … joined the group: it reads the messages
   of this group", its badge, and the group's safety code changes.

In a group, a bot-kit bot **only answers commands** (`/poll …`, or `@Poll /poll …`),
never ordinary conversation. Bots do not answer each other.

## 5. Bot kit reference (`bots/kit/mod.js`)

```js
const bot = new Bot({
  name: "Weather",           // required
  avatar: "🌦️",             // an emoji
  description: "…",          // shown before starting
  operator: "my-club.org",   // who runs it: a domain you control can vouch for it (see §7)
  data: "./weather-data",    // folder for keys and state (default ./<name>-data)
  appUrl: "https://…/app/",  // app address in the link (or OC_APP_URL variable)
});
```

| Method | Role |
|---|---|
| `bot.command(name, handler, description)` | `/name` command (a-z, 0-9, _); shown in the app as a suggestion |
| `bot.on("message", f)` | free text in a 1:1 conversation |
| `bot.on("join", f)` | the bot has just joined a conversation (1:1 or group) |
| `bot.on("button", f)` | any button press |
| `bot.button(data, f)` | button press: exact data, prefix ending with `:`, or `RegExp` |
| `bot.every("08:00", f)` / `bot.every(60000, f)` | daily task at a fixed time, or periodic task |
| `bot.send(conversationId, content)` | send; returns the message id (to edit it) |
| `bot.edit(conversationId, messageId, content)` | edit one of its messages |
| `bot.broadcast(content, { groupsOnly })` | send to all its conversations |
| `bot.conversations()` | `[{ id, kind, name }]` |
| `bot.help()` | the list of commands and descriptions |
| `await bot.start()` | starts; `bot.link` contains the link |

**Content**: a string, `{ text, buttons: [["Label", "data"], …] }` (12 buttons at most,
label 40 characters, data 64), or a file `{ file: "path" | Uint8Array, name, mime, caption }`.

**Context `ctx`** received by handlers:

| Field | Content |
|---|---|
| `ctx.text`, `ctx.command`, `ctx.args` | text received; for a command, its name and the rest of the line |
| `ctx.data` | data of the pressed button |
| `ctx.from` | `{ name, id, avatar, isBot }`; `id` is stable within a conversation |
| `ctx.conversation` | `{ id, kind: "direct" | "group", name }` |
| `ctx.message` | `{ id, text }` of the received message (or of the message whose button was pressed) |
| `ctx.reply(content)` | reply (in a group, quoting the message) |
| `ctx.edit(content)` | after a press: edit the message with the buttons |
| `ctx.react(emoji)` | react (❤️ 👍 😂 😮 😢 🙏) |
| `ctx.bot` | the bot |

## 6. HTTP bridge reference (`bots/kit/bridge.js`)

Options: `--name`, `--avatar`, `--description`, `--operator`, `--command name:description` (repeatable),
`--webhook URL`, `--port` (8790 by default), `--data folder`, `--token secret`.

**Events** sent as `POST` (JSON) to the webhook:

```json
{ "type": "command", "conversation": { "id": "…", "kind": "group", "name": "Family" },
  "from": { "name": "Zoé", "id": "…" }, "text": "/dice 20", "command": "dice", "args": "20",
  "data": null, "message": { "id": "…", "text": "/dice 20" } }
```

`type` is `message` (free text in 1:1), `command`, `button` (with `data`) or `join`. The webhook's
response, if it contains `text` or `buttons`, is sent; for a button, `"edit": true` edits the
message instead of sending a new one.

**API** of the bridge (listens on `127.0.0.1` only; with `--token`, header `Authorization: Bearer <token>`):

| Request | Body | Response |
|---|---|---|
| `GET /me` | | `{ name, link }` |
| `GET /conversations` | | `[{ id, kind, name }]` |
| `POST /send` | `{ conversation, text, buttons? }` | `{ ok, message }` |
| `POST /edit` | `{ conversation, message, text, buttons? }` | `{ ok }` |
| `POST /broadcast` | `{ text, buttons? }` | `{ ok }` |

Example: `curl -X POST 127.0.0.1:8790/broadcast -d '{"text":"Hello!"}'`.

## 7. Running a bot for real

- **It must stay on.** While it is off, messages wait for it on the relays (30 days) and it answers them
  when it restarts.
- **Its data folder contains its private keys**: protect it (created with mode 0700), back it up.
  Losing it means losing the bot (new link, new conversations).
- A bot only keeps what you save yourself (in its folder); the messages it receives
  are in its MLS state, encrypted at rest by the file system only.

### Proving who runs your bot

Anyone can call a bot "Bank Support". To let people check that a bot really is yours, give it a
domain you control as `operator`, and publish the bot's fingerprint on that domain. When the bot
starts, the kit prints what to publish:

```
To appear as verified by my-club.org, publish this at
https://my-club.org/.well-known/echo-bots.json  (with "Access-Control-Allow-Origin: *"):
{
  "bots": [
    { "name": "Weather", "fingerprint": "Qm4t…" },
    { "name": "Weather", "fingerprint": "x9Lw…" }
  ]
}
```

- One file lists all the bots of a domain. The fingerprint identifies the bot's signature key: it
  stays the same for as long as you keep the bot's data folder.
- The kit prints **two** fingerprints for one bot: its link's key (ML-DSA-65, post-quantum, for links
  made from December 2026) and a second key used only in conversations created with the older Ed25519
  suite (groups created before, or created as large groups). Publish both, under the same name. A bot
  whose link was made before keeps its Ed25519 link and fingerprint; to move it to a post-quantum link,
  start it with a new data folder (new link, new fingerprints).
- The file must be served over HTTPS, without a redirect, with `Access-Control-Allow-Origin: *`
  (the app reads it from the browser).
- In the app, people see "Operator: my-club.org" and a **Check with the website** button. Nothing
  is fetched until they tap it (the check reveals their IP address to your website). If the
  fingerprint is listed, the bot shows **✓ my-club.org** everywhere on that device.
- No authority is involved: whoever controls the domain vouches for the bot, exactly as for a website.
- An operator that is not a domain (`"The chess club"`) is displayed, marked as unverifiable.

People stay in control whatever you publish: they can **block** a bot in its 1:1 (its messages are
then ignored), and a group's creator can **remove** a bot (or anyone) from the group.

## 8. Rules and good manners

- **Say what your bot does** in its description, and who operates it.
- **If you send messages elsewhere** (an AI, an API), say so clearly: those messages leave
  end-to-end encryption.
- Do not log messages without reason; keep only what is necessary.
- The kit ignores other bots (no loops) and, in groups, everything that is not a command.

## 9. Current limitations

- No "mini-apps" yet (web pages inside a bot): only text, buttons, files, edits.
- A flood of new conversations on a bot link is not rate-limited.
- Button presses in a group go through the group: the other members do not display them,
  but their app receives them.
- The operator check is only as strong as the operator's website (and DNS): a hijacked domain can
  vouch for a fake bot.
