# Offline mode (experimental)

When there is no network at all (a festival field, a hike, a power cut, a crowded event where the mobile
network gives up), Echo phones nearby can still talk to each other over Bluetooth: messages hop from
phone to phone, and two phones within range can have a voice call. Everything stays end-to-end
encrypted, exactly as over the internet.

It is an option of the Android app, **off by default**: Settings › Security › Offline mode
(experimental). The web app and iPhones cannot use it (a browser has no access to Bluetooth in the
background).

## What works, what doesn't

| Without a network, offline mode on | |
|---|---|
| Text messages, replies, reactions, edits, deletions | yes, phone to phone |
| Polls, location, payment requests, scheduled messages | yes (small messages) |
| Voice calls between two people | yes, when the two phones are within Bluetooth range of each other |
| Photos, videos, files, voice messages | no: they go through file servers (greyed out, with an explanation) |
| Video calls, group calls | no (greyed out) |

When the network goes, the app switches within a few seconds (it follows the system's network state)
and a bar says "Offline: messages go through Echo phones nearby". When it comes back, the relays
reconnect at once, and what only nearby phones took is sent again to the relays, so that people far
away get it too.

Only one phone without a network? It still works: the phone that has one acts as a gateway. What it
hears over Bluetooth it passes on to the relays (still encrypted), and a call it makes to the offline
phone switches to Bluetooth by itself.

## How messages travel

Each Echo message is a signed Nostr event that carries an MLS ciphertext: the very bytes that would go
to the relays. In offline mode the app adds one more "relay" to its pool, `mesh://local`, backed by the
Android side:

- **Store** (`MeshStore.java`): the events this phone has seen, its own and others', at most 24 hours
  and 20 MB (and 300 per sender). It cannot read them. Turning the mode off deletes it.
- **Discovery** (`MeshService.java`): Bluetooth LE advertising of one service UUID, and scanning for it.
  The long-range PHY (LE Coded) is used when the phone supports it.
- **Sync**: when a peer is seen and this phone has something new (or every 20 s), it connects to the
  peer's GATT server, reads the list of event ids the peer has (IDS characteristic: a random node id,
  then 8-byte prefixes of its 63 newest ids) and writes what it lacks (INBOX characteristic, frames of
  length + node id + event, in 512-byte writes). Small, recent events go first (a call signal never
  waits behind a big old event), at most ~8 KB per sync, and what a peer already got is not sent again.
  The connection asks for a short connection interval: a call signal weighs about 5 KB (post-quantum
  signatures), and this makes transfers several times faster.
- **Relaying**: an event received over Bluetooth is stored and passed on to the next phones met (up to
  24 hours), so a message can cross a crowd hop by hop. If this phone has a network, it also publishes
  it to the internet relays.
- **App closed**: an event that arrives wakes the background page, which shows the notification.

## How calls travel

A Bluetooth call is not WebRTC: there is no IP link between the phones. It is a direct Bluetooth LE
channel between the two phones, with its own audio path (`BleCall.java`).

1. **Ring.** The caller draws a random 32-byte key and an 8-byte token, and sends an offer inside the
   conversation (MLS-encrypted, over the mesh like any message). From the first ring it listens on an
   L2CAP channel (`listenUsingInsecureL2capChannel`, no pairing) and advertises the token and the
   channel's PSM in a short-lived, connectable advertisement.
2. **Answer.** The callee scans for that token and opens the L2CAP channel straight away (about a second
   after "Answer"); the link coming up is the answer for the caller. Android often fails a first L2CAP
   connection: it retries for up to 30 seconds. The mesh pauses during the call, leaving the radio to it.
3. **Radio.** Once connected, both sides ask for the LE Coded PHY with S8 coding (125 kbit/s on air,
   the longest range) and a high connection priority.
4. **Audio.** Microphone at 16 kHz (voice communication source, echo cancellation and noise suppression
   when available), Opus at about 12 kbit/s, three 20 ms frames per packet. Each packet is encrypted with
   AES-256-GCM under the call key; the nonce is the direction and a 64-bit counter sent with the packet,
   and a counter at or below the last one accepted is refused (no replay). A jitter buffer of 60 to
   300 ms adapts to the link; playback follows the audio track's own clock, at the decoder's output rate.
5. **Flow control.** The receiver acknowledges every 3 packets and every ping; the sender keeps at most 8
   packets unacknowledged and drops audio beyond that. A weak link loses a bit of speech instead of piling
   up seconds of delay. A ping every 2 seconds measures the round trip.
6. **At the ear.** The proximity sensor turns the screen off (no stray touches); a loudspeaker button
   switches the output. Hanging up on either side ends both (over the channel itself, and over the mesh).

Measured between two Pixels side by side, in airplane mode: ring in 4 to 10 seconds, voice 1 to 2
seconds after answering, round trip about 100 ms, no audio dropped. Range outdoors and battery use are
still to be measured.

## What nearby people can see

- That an Echo phone is nearby (the service UUID), and the time and size of its encrypted traffic.
- A random node id, kept only in memory and renewed every 15 minutes: no stable identifier to follow a
  phone with. Android also randomises the Bluetooth address; the device name is never advertised.
- Like a relay, each event's conversation tag (a random value per conversation, which says nothing about
  who is in it). Nobody can read or alter the messages.
- During a call, a short-lived advertisement with a random token, useless without the encrypted offer.
  The call's audio is encrypted with a key that only the two phones have.

See also [privacy.md](privacy.md) (personal data) and [architecture.md](architecture.md).

## Limits

- Android only, and only between phones that have the mode on.
- Each hop takes seconds; a message across a crowd can take minutes, and nothing is guaranteed.
- Calls are between two phones within range of each other: no relaying through a third phone (too slow
  for live audio), no video, no group calls.
- More battery while the mode is on (Bluetooth scanning and advertising); a notification says it is on.
- Experimental: the code is new, tested on a few phones (Pixel 5, Pixel 8, Fairphone 6).

## Code

| | |
|---|---|
| `android/src/io/github/leag1234/echo/MeshService.java` | advertising, scanning, GATT server and sync, the radio following Bluetooth on and off |
| `android/src/io/github/leag1234/echo/MeshStore.java` | the store of carried events (24 h, 20 MB) |
| `android/src/io/github/leag1234/echo/MeshBridge.java` | the page's access to the store and the switch |
| `android/src/io/github/leag1234/echo/BleCall.java`, `BleCallBridge.java` | Bluetooth calls: L2CAP link, Opus, encryption, flow control |
| `android/src/io/github/leag1234/echo/MainActivity.java` | the network callback, the proximity sensor, the loudspeaker |
| `web/app/src/mesh.js` | the `mesh://local` relay of the page's pool |
| `web/app/src/call.js` | the choice between WebRTC and Bluetooth (`callPath`) and the Bluetooth call states |
| `web/app/dev/test-mesh-relay.js`, `web/app/dev/test-ble-call-choice.js` | tests (in `tools/test-all.sh`) |
