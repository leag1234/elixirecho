# Echo architecture

Echo has **no application server**: no accounts, no directory, no database of users or messages. All the
logic and every key live in the client (a web page, the Android app, or a bot). Clients talk to each other
through public infrastructure that only ever carries encrypted data.

This page shows every machine an Echo client talks to, what passes through it, what it can see, and what
it could do if it were hostile or down. The protocol itself is in [technical.md](technical.md); the
security analysis in [security.md](security.md).

## 1. Diagram

```mermaid
flowchart LR
  subgraph you["Your devices (all keys stay here)"]
    web["Echo in a browser<br/>(web app, PWA)"]
    apk["Echo Android app<br/>(same code, packaged)"]
    bot["Bot<br/>(same protocol, Deno)"]
  end

  peer["Your contact's devices"]

  subgraph site["elixirecho.org (static host)"]
    code["Application files<br/>signed manifest"]
    upd["android.json + echo.apk"]
    fwd["Push forwarder<br/>(stateless)"]
  end

  relays[("Nostr relays<br/>6 public, or 2 onion in Tor mode")]
  mesh[("Nearby Echo phones<br/>Bluetooth, experimental, off by default")]
  blossom[("Blossom file servers<br/>nostr.download, blossom.data.haus, blossom.ditto.pub")]
  pushsvc["Push services<br/>Google, Apple, Mozilla<br/>UnifiedPush: ntfy.sh, push.murena.com"]
  stun["STUN servers<br/>2 drawn per call from 8 in Europe"]
  carrier["SMS / email / other messenger<br/>(carries the invite link)"]
  wk["Bot operator's domain<br/>/.well-known/echo-bots.json"]

  code -->|"HTTPS, checked by hash and signature"| web
  upd -->|"HTTPS, checked by SHA-256, Echo's ML-DSA signature and Android's"| apk
  web & apk & bot <-->|"WebSocket: MLS ciphertext only"| relays
  relays <-->|"MLS ciphertext only"| peer
  apk <-.->|"Bluetooth: MLS ciphertext only, if offline mode is on"| mesh
  mesh <-.->|"same encrypted events"| peer
  web & apk <-->|"HTTPS: AES-256-GCM encrypted files"| blossom
  blossom <--> peer
  web & apk -->|"empty wake-up"| fwd --> pushsvc
  web & apk -->|"empty wake-up (Mozilla, UnifiedPush)"| pushsvc
  pushsvc -->|"wake-up, no content"| peer
  web & apk -->|"learn public address"| stun
  web & apk <-.->|"call: audio/video direct, DTLS-SRTP"| peer
  web & apk -->|"invite link (secret part never sent to a server)"| carrier --> peer
  web & apk -.->|"only on tap: check a bot's operator"| wk
```

The same picture as text, for places that do not draw diagrams:

```
                              ┌──────────────── elixirecho.org (static host) ─────────────────┐
                              │ application files   android.json + APK     push forwarder    │
                              └───────┬─────────────────────┬──────────────────────┬──────────┘
                    code checked by   │     APK checked by  │       empty wake-up  │
                    hash + signature  ▼     SHA-256+Android ▼                      ▼
 ┌───────────────────────────┐                                         ┌──────────────────────┐
 │ YOUR DEVICE               │ ── MLS ciphertext ──▶ Nostr relays ───▶ │ YOUR CONTACT'S       │
 │ browser / Android / bot   │ ── encrypted files ─▶ Blossom servers ▶ │ DEVICES              │
 │ keys, history, contacts   │ ── empty wake-up ───▶ push services ──▶ │                      │
 │ (encrypted at rest)       │ ── public address? ─▶ STUN             │                      │
 │                           │ ◀═══════ call audio/video, direct ════▶ │                      │
 │                           │ ── invite link ─────▶ SMS / email ────▶ │                      │
 └───────────────────────────┘                                         └──────────────────────┘
```

## 2. Who sees what

| Component | Run by | What passes through it | What it can see | If it is hostile or down |
|---|---|---|---|---|
| **Your device** | you | everything | everything (decrypted messages, keys, contacts) | a compromised device (spyware, someone with the unlocked phone) sees everything, as with any messenger |
| **Nostr relays** (nos.lol, relay.primal.net, nostr.mom, relay.snort.social, relay.nostr.net, nostr.girino.org) | independent volunteers and companies | MLS ciphertext, padded to at least 256 bytes, signed with a throw-away key per event | IP address of each device, times, sizes, a conversation's tag (stable: a relay can group one conversation's events, not know who is in it) | can drop, delay, replay or reorder events (detected or harmless: no forged or readable message). If all six are down, nothing goes through |
| **Onion relays** (Tor mode only) | volunteers | same | same, except the IP address (hidden by Tor) | only two: if both are down, Tor mode is cut off |
| **Nearby Echo phones** (Bluetooth, experimental, off by default) | Echo users who turn the mode on | the same MLS ciphertext that would go to relays, plus a random id renewed every 15 minutes | that an Echo phone is nearby, the time and size of encrypted traffic, a conversation's tag (as a relay); the carrier cannot read the events | can drop or delay events; if no phone is nearby, offline mode carries nothing |
| **Blossom file servers** | independent operators | photos, videos, voice messages, files and big group events, each encrypted with its own AES-256-GCM key | IP address of uploader and downloader, size and time of each encrypted file | can delete files early (≈30 days requested, not guaranteed) or refuse uploads; cannot read or alter them (hash checked) |
| **elixirecho.org: application files** | Gaël Duval | the web app's code | visitors' IP addresses, not logged: only an anonymous count (time, file, status) of web app launches and home page visits; never the `#` part of a link (the browser does not send it) | could withhold an update; a modified file is refused (hash and signature), **except `sw.js` itself**, which the browser fetches unchecked (see security.md §4) |
| **elixirecho.org: android.json and APK** | Gaël Duval | the Android app and its version file | IP address of phones checking for updates, not logged: only an anonymous count (time, file, status) of checks and APK downloads | could withhold an update; cannot install anything not signed with both Echo's update key (ML-DSA-87, checked by the app) and its APK key (checked by Android) |
| **elixirecho.org: push forwarder** | Gaël Duval | empty wake-ups for Chrome and Safari, whose push services refuse web pages | sender's IP address, time, an opaque push address; keeps no log | could drop wake-ups (messages still arrive when the app opens) |
| **Push services** (Google FCM, Apple, Mozilla, ntfy.sh, push.murena.com) | those companies or projects | an empty, encrypted wake-up | that this device is woken, and when | could drop or delay wake-ups |
| **STUN servers** (two drawn at random per call from 8 European operators: Linphone, ippi, Voys, 1&1, Deutsche Telekom, easybell, Nextcloud, POST Luxembourg) | those companies | a "what is my public address?" request at the start of a call | each side's IP address, and that a call is being set up | a call may fail to connect; content never goes through them |
| **Your contact's device during a call** | your contact | audio and video, directly | your IP address (shown on the call screen) | same trust as the conversation itself |
| **The link carrier** (SMS, email, WhatsApp…) | your operator or provider | the invitation text and link | your first name, that you invited this person, the link secret | whoever uses the link before your contact can take their place (detected: both sides are warned; compare the safety code) |
| **A bot operator's domain** | whoever runs the bot | one request, only when you tap "check" | your IP address | could vouch for a fake bot (trust in a domain, like a website) |

Not in the picture, on purpose: there is no server that holds accounts, phone numbers, contact lists,
keys, conversation lists or message history. Nothing at the center can be hacked, seized, subpoenaed for
content, or shut down to stop Echo. Any static host can serve the application; any Nostr relay or Blossom
server can be added to the release's list.

## 3. What happens when…

**You send a message.** Your device encrypts it with the conversation's MLS key (post-quantum key
exchange), wraps it in a Nostr event signed by a throw-away key, and publishes it to the relays. Your
contact's devices, subscribed to the conversation's tag, receive it and decrypt it. Then your device sends
an empty wake-up to each of their devices that asked for one.

**You send a photo or a file.** Your device draws a fresh AES-256 key, encrypts the file, uploads the
ciphertext to the Blossom servers, and sends the key, the hash and the addresses inside an MLS message.
Your contact downloads the ciphertext, checks the hash, and decrypts. Both devices keep their copy in
encrypted local storage.

**You invite someone.** Your device makes a link whose secret part (after `#`) never reaches any server.
You send it by SMS or email. Your contact opens it in a browser, which fetches the app from the static host,
reads your sealed first message from the relays, and joins the conversation.

**You publish an information channel.** The owner's device draws a 256-bit channel key and an ML-DSA channel
signing key. The relay tag is derived from the channel key with HKDF (`oc/v1/channel/tag/events`), and event
content is sealed with AES-256-GCM using HKDF label `oc/v1/channel/key/event`, then padded into coarse size
classes. The Nostr event itself is signed by a throw-away key. Inside the sealed payload, the owner or
moderator signs the event with ML-DSA. Invite links carry the channel key, a 16-byte hash of the owner key,
and the epoch; rotation, roster, transfer, and close events update the shared state without a member list.

**You call.** The offer and answer travel as MLS messages over the relays (so each side knows it talks to
the right device). The browsers then connect directly; audio and video never go through a server.

**You update.** In a browser, `sw.js` downloads the new signed manifest, checks the signature and every
file's hash, and refuses older versions. In the Android app, the web code is inside the APK; the app reads
`android.json`, checks Echo's post-quantum signature on it (ML-DSA-87), downloads the APK, checks its
SHA-256, and Android installs it only if it also carries the APK signature of the installed app.
