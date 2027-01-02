# Echo

End-to-end encrypted messaging that is **as simple as SMS** and depends on **no company and no central
server**. You write to someone in your contacts; they get a link by SMS or email, read the message in
their browser and reply. No account, no phone number to hand over, nothing to install. Groups, photos,
multiple devices and **bots** all work the same way.

> **Beta.** The code has not been audited by a third party yet. Do not use it yet for conversations on
> which anyone's safety depends. Everything that has been verified, and everything that has not, is
> written down in [docs/security.md](docs/security.md).

📣 **Follow what's new in Echo:** join the official information channel, inside Echo itself —
**[open the Elixir Echo channel](https://elixirecho.org/app/#c=AQbvoClymKeJKiZTSjQSsisOszA_Wqc-bwxhMpEtT8IxyrT6tNzt4UtcpRlU-RtquQAAAAA)**. New versions and what's coming, a few posts a month; you read,
and nobody (not even the channel's owner) sees who follows.

## What's new

<!-- news -->
**January 2, 2027**

- Searching public channels works every time, and the ones you follow are marked.
- This list of changes shows again for people who follow a channel.
- On a computer: a chat's actions, "Delete chat" included, are behind the … button of the list; the buttons of a message can be reached with the keyboard.
- Accent colours are visible again in Appearance.

Earlier changes: [CHANGELOG.md](CHANGELOG.md).
<!-- /news -->

## Why this project

We needed a messenger that is **very easy to use** and **very secure**. In practice, that does not
really exist today, for two reasons.

**1. Almost everything depends on a central entity.** WhatsApp depends on Meta, Signal on the Signal
Foundation and its servers (and on a phone number), Telegram on Telegram, which does not even encrypt
groups end to end. Matrix is federated, but every account depends on a server and its administrator. If
the entity shuts down, gets bought, changes its rules or receives a court order, everyone is affected.

Echo relies on **no server of ours** and requires none. It reuses public infrastructure that
already exists and that anyone can run:
- encrypted messages travel through public, interchangeable **Nostr relays** that only see unreadable
  data;
- encrypted files are stored on public **Blossom servers**;
- the application itself is a plain web page, served by any host and **verified by hash**: the host
  cannot modify it without it showing.

There is no directory, no account, no sign-up. No entity can shut down the service, list its users or
read the messages.

**2. You often have to choose between simple and secure.** The most secure messengers require you to
install an app, create an identity, exchange keys and understand technical concepts. The simplest ones
sacrifice security or privacy. We try to do **both**:
- the recipient installs nothing: a link opened in their browser is enough;
- security is automatic: end-to-end encryption (MLS, with post-quantum protection), key renewal every
  24 h, verified and signed code, encrypted local storage;
- advanced checks exist (an emoji safety code to compare) without being mandatory;
- the interface speaks plain language, not cryptography.

**3. Bots, like in Telegram, but encrypted.** A bot is a participant like any other: a small program
that answers commands, sends buttons, runs polls, posts news. Writing one takes ten lines, in JavaScript
or in any language through an HTTP bridge. See [docs/bots.md](docs/bots.md).

### What already exists, honestly

Other projects share some of these goals, and we draw on them:
- **SimpleX**: no identifier, very strong privacy; you have to install the app, and messages go through
  SMP servers (run by the project by default, or self-hosted).
- **Delta Chat**: messaging over email, with no dedicated server; you need an email address and the app.
- **White Noise / Marmot**: MLS over Nostr, like us; an app to install, aimed at Nostr users.
- **Signal**: the benchmark for security, but centralized and tied to a phone number.

What Echo adds: **nothing to install for the person you invite**, invitation through the channel
they already use (SMS, email, QR code), and **no infrastructure of the project's own**.

## What you can do

- Write to someone in your contacts: the message leaves encrypted, and the person reads it through a link.
- Encrypted groups; only the creator adds members, and everyone sees it.
- Photos, videos, files (up to 20 MB), encrypted before they leave the device.
- Reactions, quoted replies, delivery and read receipts (can be turned off), emojis.
- Built-in polls (single or multiple answers, live results), location (once or live for 15 min / 1 h),
  messages sent later, voice messages.
- Clickable links (never a preview), forwarding (files re-encrypted under a new key), search on the device.
- Write privately to a group member: an invitation sealed for their devices only, inside the group.
- A picture for each group (emoji or photo), chosen by the person who created it.
- Renaming: a group by the person who manages it, for everyone; a 1:1 for yourself, on your device.
- Posts in groups: one feed of what your groups post, newest first, with no algorithm, no likes and no counts;
  opinions in words, replies, sharing only if the author allows it, reports only the group's admin can read.
- Information channels (Write → New information channel): one owner and the moderators they name post to
  any number of readers who join by an invite link and need nobody online to do so. Readers read and react;
  they don't see each other, and the owner sees how many read each post, never who. The link can be changed
  when it has spread too far (readers follow on their own), the channel can be handed over, and the owner
  can list it in a public directory that anyone searches (Write → Find a public channel), with hide and
  report. Not an MLS group: a shared key in the link, posts signed with post-quantum (ML-DSA) keys. See
  [docs/channels.md](docs/channels.md).
- Handing a group over: the person who manages it (its creator at first) can hand it to another member, then leave.
- Payment requests in euros: IBAN and amount to copy, SEPA transfer QR code (EPC), "I paid"; a warning
  when someone asks to be paid on another IBAN than last time. Echo never touches the money.
- A 10-emoji safety code to check that nobody is sitting between you.
- Multiple devices (phone and computer) with history, via QR code.
- Bots: commands, buttons, polls, scheduled messages; operator verified by its domain (no API key, no authority), block, remove from a group.
- Notifications while the app is open in the background; passcode lock.
- Strict privacy mode for 1:1 chats (messages erased after reading, nothing stored on relays) and a Tor mode
  that hides your IP address: built into the Android app (onion and ordinary relays, all through Tor;
  your contacts need not use Tor), or in Tor Browser (onion relays only).
- Experimental offline mode (Android, off by default): with no network at all, nearby Echo phones carry encrypted
  messages from phone to phone over Bluetooth, and two phones within range can have an encrypted voice call. What
  needs a network is greyed out; when it comes back, everything goes on to the relays. See [docs/offline-mode.md](docs/offline-mode.md).
- Four colour themes, light and dark (Prairie gives each chat its own colour).
- Installable as an app (PWA) on Android, iPhone/iPad and desktop; updates itself, installed or not.
- Notifications even when the app is closed, without content ("New message"), through the browser's own push service.
- Audio and video calls between two people, directly from one device to the other.
- Notifications that say who wrote and what (or less, as you choose), also when the Android app is closed; on phones without a push distributor, Echo checks every 10 minutes.
- Group calls without any server: each sends straight to the others, video only to the screens that show it, and a participant relays the audio of two who cannot reach each other.
- Seven languages: English, German, Dutch, French, Spanish, Italian, Simplified Chinese (chosen from the
  browser, changeable in Profile and settings).

## Try it

The live version: <https://elixirecho.org/app/> (the Android app: <https://elixirecho.org/echo.apk>).
To hear about new versions, join the [official Elixir Echo channel](https://elixirecho.org/app/#c=AQbvoClymKeJKiZTSjQSsisOszA_Wqc-bwxhMpEtT8IxyrT6tNzt4UtcpRlU-RtquQAAAAA).

The application is a static web page with no build step: the browser runs the files from the
repository as they are.

```bash
python3 -m http.server 8787 --bind 127.0.0.1 --directory web
```

Then open <http://localhost:8787/app/>. To use it across several phones, it has to be served over HTTPS
(any static file hosting will do).

Run a first bot (requires [Deno](https://deno.com) 2):

```bash
deno run --allow-net --allow-read --allow-write --allow-env --config bots/deno.json bots/examples/parrot.js
```

## Quality and security

Echo is still in beta, but it is built and checked like a security product.

- **Encryption.** Every conversation is an MLS group (RFC 9420). New conversations use a hybrid
  post-quantum suite: X-Wing key exchange (ML-KEM-768 + X25519) and ML-DSA-65 signatures (FIPS 204).
- **Formal proofs.** Ten protocol models are verified with ProVerif against an active network attacker:
  invitations (classic and zero-wait), groups, key renewal, rejoining after falling behind, linking a
  device, device certificates, an attacker with a quantum computer, ephemeral messages in strict mode,
  private invitations to a group member. Each model has "control"
  variants with one protection removed, which must fail: one of them found a real attack in our code,
  since fixed. See [docs/security.md](docs/security.md) §3.1 and [formal/](formal/).
- **Independent review.** A separate review of the code found 11 issues (3 severe), all fixed but one
  documented limit. It is not a professional audit.
- **Code integrity.** The app checks every file against a signed release manifest before running it,
  and an invitation carries the inviter's code version, so a tampered server is detected.
- **Automated tests** at every change (`tools/test-all.sh`, about 3 minutes, also run by GitHub
  Actions), against a local Nostr relay that behaves like the public ones (size limits, ephemeral
  events), so the suite never floods public relays; a light run on the real relays before a release:

| Test | What it proves |
|---|---|
| Languages (7) | every text is translated, with its placeholders and plural forms |
| Contrast | every theme, light and dark, meets the WCAG contrast ratios |
| Contact cards | contact files (vCard 2.1 to 4.0) are read safely |
| Sending | a slow relay never delays the next message |
| Zero wait | an invitee is in the conversation at once, even with the inviter offline; a second use of the link is refused; older versions still connect |
| Strict mode | ephemeral messages are delivered live only and never stored |
| Bots | the bot kit, its commands and the check of who runs a bot |
| Notifications | content-free wake-ups through Mozilla's push service |
| Post-quantum | post-quantum conversations and groups end to end, key renewal, safety codes, linked devices, relay size limits, older links |
| Browser self-test | the whole protocol in a real browser: invitation, offline catch-up, link interception, hostile group member, forged messages, files, linked devices, an attacker who sees the pairing QR code |
| QR scanner | a real invitation read by the camera opens in the app; the fallback without a QR decoder |
| Invitation from a computer | WhatsApp and Signal open the person's chat with the invitation, from national or international numbers |
| Android browser | the Echo app is offered from the first screen (direct APK), in a standing bar and in the Contacts tab; the browser stays possible |
| Browser to app | "Install the app" in the browser puts the conversations into the downloaded APK; the app, opened from the installer, starts on the conversation without asking anything or opening the browser |

  The full run adds a 14-person post-quantum group, the HTTP bridge with a Python bot, and Tor mode.
- **Real devices.** The Android app and the move from the browser to the app are tested end to end on
  an Android 15 emulator and on phones: Pixel 5 with /e/OS, Pixel 8 with stock Android 16, Pixel 8 with
  LineageOS.

Limits are written down as plainly as the protections: [what Echo does not protect](docs/security.md#what-echo-does-not-protect), then the details in [docs/security.md](docs/security.md) §4.

## Documentation

| Document | Contents |
|---|---|
| [docs/why-echo.md](docs/why-echo.md) | Why Echo, for everyone: a simple diagram, a comparison with other messengers, the limits |
| [docs/architecture.md](docs/architecture.md) | Architecture: every machine a client talks to, what passes through it, what it sees |
| [docs/technical.md](docs/technical.md) | Technical reference: architecture, protocol, formats, storage, code integrity, every cryptographic algorithm |
| [docs/security.md](docs/security.md) | Security: threat model, protections, formal proofs, tests, risks and limitations |
| [docs/offline-mode.md](docs/offline-mode.md) | Offline mode: messages from phone to phone and voice calls over Bluetooth LE, how they travel, what nearby people can see, limits |
| [docs/channels.md](docs/channels.md) | Information channels: roles, invite links, rotation, what relays and subscribers can see, limits |
| [docs/privacy.md](docs/privacy.md) | Personal data: what is processed, where each server is (EU or not), how long it stays, how to take it with you or erase it |
| [docs/bots.md](docs/bots.md) | Tutorial: your first bot, three examples, JavaScript bot kit and HTTP bridge |
| [docs/roadmap.md](docs/roadmap.md) | What comes next: strict privacy mode (Tor, ephemeral messages, post-quantum signatures), audio and video calls |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability |
| [web/app/README.md](web/app/README.md) | Web application notes and detailed measurements |
| [formal/README.md](formal/README.md) | ProVerif formal models |
| [docs/history.md](docs/history.md) | History of the proofs of concept (including the email track) |

## Repository layout

```
web/app/        the application (HTML, CSS, JavaScript with no build) and its vendored libraries
web/app/src/    proto.js (protocol), main.js (interface), nostr.js, media.js, store.js
bots/kit/       bot kit (Deno) and HTTP bridge
bots/examples/  Parrot, Poll, Oracle (Python)
formal/         ProVerif models
android/        the Android app (the web app in the system WebView, contacts, ~1 MB)
tools/          oc_manifest.py (release signing), test-all.sh, build-android.sh, publish-app.sh
docs/           documentation
```

## Status

Beta, tested end to end on public relays (self-tests in the browser and in Deno) and on
a few real Android phones. Not yet used at scale, no external audit.

## License

Echo is free software under the [GNU General Public License, version 3](LICENSE) (GPL-3.0). The
third-party libraries keep their own licenses: their license files are with them in `web/app/vendor`, and
`android/libs/LIBS.json` says where each native library of the Android app comes from.

## How it was made

Echo is a personal project by [Gaël Duval](https://gaelduval.com). It was initiated and supervised by him, and developed with
large language models working as coding agents under his direction. Every change goes through automated
tests (in the browser, in Deno against public relays, through Tor and Mozilla's push service) and the
protocol is checked with formal models (ProVerif) before it is published.
