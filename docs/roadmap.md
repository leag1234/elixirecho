# Echo roadmap

What comes next, in order, and how it is meant to work. Each item states its limits up front: if
something cannot be guaranteed by a web page, this document says so.

Done recently: notifications that say who and what even when the Android app is closed (and a check every 10 minutes on phones without ntfy), conversation header with one state line, group calls sending video only to those who show it and relaying audio through a participant, handing a group over to another member (then leaving it if wanted), Tor mode in the Android app over the ordinary relays too (through Tor), renaming groups and conversations, a picture for each group, writing privately to a group member (a sealed invitation in the group), clickable links, forwarding, search, payment requests in euros (IBAN, EPC QR code, warning when the IBAN changes), Tor inside the Android app (Tor mode with files, December 2026), group calls without a server (mesh), notification settings (detail level, lock screen, calls, per-conversation mute), on Android a locked phone rings and shows the call, silent Android updates signed with a post-quantum key (ML-DSA-87), 1:1 audio and video calls (peer to peer), notifications when the app is closed (content-free Web Push; a forwarder operator is still to choose for Chrome/Android and iPhone), leaving a group, privacy mode badge, polls, location (once or live), messages sent later, voice messages, bot operator
verification, blocking and removing bots, 7 languages.

## Priorities (December 2026)

The sections below say how each item is meant to work; this list says in which order.

**High**
1. **More onion relays**: Tor mode must not depend on a single relay (1.2). Done for the Android app
   (December 14, 2026): there Tor mode also uses the ordinary relays, through Tor. Tor Browser still has
   only the two onion relays.
2. **Formal verification**: ProVerif models extended to what changed since (post-quantum signatures,
   rekey and rejoin, online-only delivery), and a threat model for strict mode (1.6): done in December
   2026; what remains is in 1.6. Credibility rests on it. Tor mode's relay rules are checked by tests and
   the release audit (a symbolic model says nothing about IP addresses).
3. **Payment requests in euros** (IBAN, EPC QR code, signed request; §3): done in December 2026
   (technical.md §5). Still to come: the identity proof with the EUDI wallet, Wero when it opens.
4. **Forwarding and sharing messages, search, clickable links** (§4): done in December 2026 (technical.md §5).

**Later, at an easy pace**
- Post-quantum everywhere (1.1, crypto agility in §3): what is quick to do now, the rest without hurry.
  Quantum computers able to break today's public-key cryptography are not a matter of weeks or months.
- Group calls: SFrame, the post-quantum second layer (§2).
- UI redesign, dictation (translation is harder).

**Set aside for now**
- Fewer traces: padding, renewed relay tags, cover traffic (1.5).
- Updating the web code without a new APK: today's release path works, and Apple does not accept apps
  that download new code, so not before it can be done the same way everywhere.
- Anonymous mode for public inboxes: may already be covered by a public invitation link; to check.

**Watch**: the digital euro. **Long term**: Lightning.

---

## 1. Strict privacy mode

An option for conversations that need more than the default: a journalist and a source, a lawyer and a
client, an activist. The default mode already encrypts everything end to end; strict mode also works
against **an observer of the network** (who talks to whom, when, from where) and against **what stays
behind** (copies of messages). It starts with **1:1 conversations**; groups come later.

**Status (December 2026):** a first version is in the app for 1:1 chats: agreement by both people,
ephemeral messages erased on both sides followed by a key renewal (1.4), and online-only delivery through
ephemeral relay events (1.3, option A), Tor mode with two onion relays, in Tor Browser
(1.2, phase 1) and inside the Android app (1.2, phase 2), and ML-DSA-65 signatures with AES-256 for every new
conversation (1.1). Still to do: more onion relays (only one currently accepts Echo's events, 1.2), Tor
outside Android (desktop, iPhone), post-quantum large groups, linking channel and release signature (1.1), zero
key retention after an erase, fixed-size padding and renewed relay tags (1.5), deleting files from file
servers, ProVerif models (1.6).

Turning it on is a decision of both people: the conversation shows it on both sides, and it can only be
turned off with the agreement of both (never silently).

### 1.1 Post-quantum everywhere

**Status (December 2026): done for conversations.** Every conversation created now (1:1, group, bot)
uses the suite `MLS_256_XWING_AES256GCM_SHA256_MLDSA65`: X-Wing key exchange (ML-KEM-768 + X25519),
**AES-256-GCM**, and **ML-DSA-65** signatures (FIPS 204) instead of Ed25519. Everything Echo signs with
a member's key follows (invitations, requests to the creator, device certificates, bot keys). The link
keeps its length; its first byte tells the invitee the suite. Conversations created before keep
Ed25519 (a conversation's suite is fixed); older clients refuse the new links cleanly.

- Cost, measured: a KeyPackage grows from 2.8 KB to 11.2 KB, a text message from 0.33 KB to 3.5 KB, the
  Welcome of a 1:1 from 4.4 KB to 18 KB and then by about 7 KB per member instead of 1.6 KB. Signing takes
  about 7 ms and verifying about 1 ms (pure JavaScript, Deno, Apple M-series).
- Size: relays refuse events over 131,072 bytes, and a post-quantum group's Welcomes and commits grow
  past that. **Done:** such events go through the file servers as encrypted files, with a pointer in the
  relay event, so post-quantum groups (now the default) have no size limit (tested with 14 people). In
  Tor Browser there are no file servers: groups there are created with Ed25519, and post-quantum ones stay
  limited to 9 people. In the Android app's Tor mode the file servers are reached through Tor: its groups
  are post-quantum (December 14, 2026).
- Moving an existing conversation to the new suite (MLS ReInit): not needed, decided on December 14,
  2026. The Ed25519 conversations date from the test period; new ones are post-quantum. Lower priority, looked at in
  December 2026: the linking channel for devices from P-256 to X-Wing (its key already mixes the QR
  code's secret, which never crosses the network: a recording plus a quantum computer is not enough,
  one would also need to have seen the QR code), and the release signature to ML-DSA (forging it would
  still require serving files from Echo's site, whose owner could already change the service worker).

### 1.2 Hiding IP addresses (Tor)

What a web page can and cannot do: a page cannot route its own traffic through Tor. Options, in order:

1. **Tor Browser** (phase 1). A strict conversation connects **only** to relays and file servers
   reached through a `.onion` address (an allowlist, like today's relays). An `.onion` address only
   resolves through Tor, so a strict conversation cannot leak outside Tor by mistake: in an ordinary
   browser it simply does not connect, and says why. Relays then see neither the IP address nor the country.
2. **Tor inside the Android app** (phase 2, done in December 2026). tor-android (the Tor Project's tor,
   built for Android by the Guardian Project, about 3 MB) runs inside Echo: every request of the page goes
   through it, the onion relays through the app's own socket, files to the file servers through Tor, and
   conversations stay on the phone (unlike Tor Browser). Details in technical.md.
3. **Elsewhere** (to evaluate): Arti, the Rust implementation of Tor, for a desktop app, or experimentally
   in WebAssembly over a WebSocket bridge. iPhone stays on the web app: Tor there means Onion Browser.

**Still to do:** more onion relays. Checked in December 2026: of the 25 or so onion relays published in
public lists, only the two Echo uses were alive and free (the others were down, paid or restricted to
approved keys). Ways forward, with no relay run by Echo (no infrastructure): ask the operators of the
clearnet relays Echo already uses to publish an onion address (relay.nostr.net has one, not reachable
when tested), and, in the Android app only, where every request goes through Tor, let Tor mode also use
ordinary relays reached through Tor (the relay then sees a Tor exit, not the person). **Done for the
Android app (December 14, 2026)**: its invitations name both kinds of relays, so people outside Tor mode
can answer them; each conversation stays on the network it was made on (in the other mode it waits,
unwatched), so that no relay sees a Tor conversation and an ordinary one on the same connection.

### 1.3 Online-only delivery, nothing stored

In strict mode a message is delivered **only if the other device is online**, otherwise it is not sent
(the app says so and lets you retry). Two ways to get there:

| | A. Ephemeral relay events | B. Direct connection (WebRTC) |
|---|---|---|
| How | Nostr "ephemeral" events (kinds 20000–29999): relays forward them to connected readers and are expected not to store them (a relay that stores them anyway only gets ciphertext whose keys are soon deleted, see 1.4) | a data channel straight between the two devices, set up through an encrypted MLS message |
| Compatible with Tor | **yes** | no (WebRTC uses UDP; the two devices learn each other's IP address) |
| Servers involved | relays (which only relay, store nothing) | public STUN servers to discover addresses (they see the IP). **No TURN relay, by decision (December 2026): no infrastructure.** Direct connections need IPv6 on both sides whenever one is on a mobile network without a public IPv4 address; Echo says so when a call fails for that reason |
| What an observer sees | timing and size of encrypted events, through Tor | a direct flow between two IP addresses |

**Decided (December 2026):** A, ephemeral relay events over Tor, is the default in strict mode: it
combines with Tor and stores nothing. B stays an explicit choice ("direct connection: your contact will
see your IP address"), mainly for calls (§2).

### 1.4 Ephemeral messages

- A timer chosen per conversation: **5 or 10 minutes after display**, or **as soon as it is read**.
- When it expires, on **every device of both people**: the text, the thumbnail and the local file copy
  are erased; the encrypted file is deleted from the file server (signed Blossom deletion); a deletion
  request is sent to relays (NIP-09), and events carry a short expiry (NIP-40). With 1.3 there is
  nothing on relays to delete anyway.
- **The strong guarantee comes from the keys, not from deletion requests:** right after an ephemeral
  message is read, strict mode renews the conversation keys and keeps no old keys (MLS key retention set
  to zero). Any copy that may still exist somewhere, on a relay or in a recording of the network, can no
  longer be decrypted by anyone, including the two participants.
- **What no messenger can prevent, and Echo will say so:** a photo of the screen, a screenshot, a
  modified app on the other side. A web page cannot even detect screenshots.

### 1.5 Fewer traces

- Padding to fixed sizes (for example 1 KB / 4 KB / 16 KB) so that sizes reveal almost nothing.
- Relay tags renewed at every key renewal, so that a relay cannot link a conversation over time.
- No read receipts, no "typing", no link previews, notifications without content.
- Passcode required; files in strict conversations only through a direct connection, or disabled.
- Optional cover traffic (decoy events at random times), to be evaluated against battery use.

### 1.6 Verification

- Done (December 2026): ProVerif models for rejoining after falling behind, a quantum attacker (later and
  now, ML-DSA and Ed25519, X-Wing against X25519 alone) and ephemeral messages after erasing; a strict
  mode threat model in security.md (§1.1). They confirmed one limit: a device that was offline when an
  ephemeral message was sent keeps, for 4 key renewals, what would decrypt a recorded copy.
  Fixed the same day: in strict conversations, kept keys are dropped after 10 minutes.
- Done (December 12, 2026): the zero-wait 1:1 invitation and the private invitation to a group member
  (formal/README.md). Even with an intercepted link, the real invitee of a zero-wait invitation only
  talks to the inviter.

---

## 2. Audio and video calls (1:1 first)

- **WebRTC**, peer to peer. The call setup (offer, answer, network candidates) travels as **MLS messages**
  in the conversation: encrypted, signed by the caller, invisible to relays.
- The setup includes the **DTLS fingerprints** of both devices: since it is signed inside MLS, nobody can
  put themselves in the middle of the media path without breaking MLS.
- **A second, end-to-end encryption layer for the media (SFrame, RFC 9605)** through the browser's
  encoded transforms (`RTCRtpScriptTransform`), with keys from the MLS exporter. Benefits: media stay
  encrypted even through a TURN relay, and their confidentiality is **post-quantum** like the
  conversation (the WebRTC DTLS handshake alone is classical).
- **Limits, said in the app:** a direct call reveals each device's IP address to the other one. No TURN
  relay, by decision (no infrastructure): when one side is on a mobile network without a public IPv4
  address, the call needs IPv6 on both sides, and Echo says so when a call fails for that reason. In the
  Android app a call rings even when the phone is locked; in a browser, only while Echo is open.
- **Group calls without any server (first version done, December 2026: mesh, audio and video at 160×120
  and 5 frames per second, about 160 kbit/s up for four people; video only to the people who show it and
  relaying of audio through a participant done (December 14, 2026); still to do: the post-quantum second
  layer; joining a call already
  going on works, from a "Call going on" banner in the group; adaptive levels down to about 6 kbit/s of
  video, or audio only; on Android, a locked phone rings and shows the call).** Each participant
  sends directly to each other one (mesh), with tight bitrate budgets instead of a media server: Opus at
  16 to 24 kbit/s, video at 160×120 and 5 frames per second (a few tens of kbit/s per stream, AV1 or
  VP9 where available), video only to the people who show it (the last speakers), audio only beyond
  that. Quality is traded for reach: a group call must fit a mobile uplink. Media encrypted a second time with keys from the MLS group (post-quantum). When two participants
  cannot reach each other, another participant connected to both relays their audio (spare audio lines of
  its own connections, re-encoded): it is in the call and hears both anyway. Accepted limits: small groups (about 6), some networks (companies) will
  fail; mobile data usually works.

---

## 3. Decided in December 2026

- **Tor built into the Android app** (one app, no Orbot; a few MB more is fine): done (1.2), files included.
- **Crypto agility.** Move an existing conversation to another MLS suite without losing anything (MLS
  ReInit, already in ts-mls; history is stored locally, apart from MLS keys), when a suite has to be
  dropped (not for the Ed25519 conversations of the test period: not needed). An emergency switch in the signed release manifest (minimum suite: one
  release makes every app migrate its conversations). Releases signed twice (Ed25519 and a post-quantum
  signature, SLH-DSA). Silent Android updates checked against Echo's own post-quantum signature as well as
  Android's (RSA/EC): done (ML-DSA-87, `tools/update-key.js`). Later: a secret exchanged in person mixed into MLS (PSK), so that a conversation
  verified in person stays confidential even if all public-key cryptography fell.
- **Verification in person by QR code**: each scans the other's code, both get "Verified in person";
  a key change afterwards is flagged. NFC set aside (does not work with iPhones, little gain over a QR).
- **Payment requests (euros), Echo never touches the money.** A request card in the conversation
  (amount, reason), paid in one or two taps from the payer's own bank: IBAN, amount and reason ready to
  copy, EPC QR code for another device, "Open my banking app". The request is signed by the requester's
  key, so nobody can slip in another IBAN (fake bank details fraud); the bank's verification of payee
  checks the IBAN against the name. Optional identity proof with the European digital identity wallet
  (EUDI): the requester shares their verified legal name (selective disclosure, nothing else), the payer
  types that name and the bank confirms the IBAN belongs to that person. Wero when it offers third-party
  payment requests (no public API today).
- **Anonymous mode for public inboxes** (not urgent): a public link where each visitor gets their own
  conversation with an organisation (whistleblowing channels required by law, journalists, help lines),
  with no name, a code to come back, and Tor if wanted.
- **Long term**: Lightning payments through the person's own wallet (Nostr Wallet Connect), for paying
  bots per use and an anti-spam "stamp" on public links.
- **Watch**: the digital euro (no issuance before 2029; brief in `briefs/veille-euro-numerique.md`).
- **Not doing**: Monero (slow, being pushed out of EU platforms from July 2027), Cashu, expense splitting,
  signed agreements, contact links for classified ads (would look like a scam). Offline messaging belongs
  to the separate OpenMesh project.

## 4. Also planned

- **Dictation and translation**, on the device only (nothing sent to an online service).
- **UI redesign** from the specification being prepared.
- **Publications (a social layer)**: under discussion, not decided. A preview is in the app since
  December 2026 (`web/app/social/`, the "Posts" tab): example posts only, nothing leaves the device. It
  shows the intended rules: one feed from people you follow and your groups, newest first, no algorithm,
  no suggestions and no counts; post types the reader can filter; opinions in words from people you follow,
  which can fold a post but never promote it; at most 2 posts per person per day; shares of shares delayed
  (1 h, then 3 h); "why am I seeing this?", reporting, and a group admin deleting a post for the whole
  group. The module is self-contained: deleting the folder removes the tab.
- Rate limiting on bot links.
- **Updating the web code without a new APK**: the app would load a newer signed web bundle (manifest
  signed like today's releases), so that most fixes reach phones without reinstalling.
- **Faster ringing when the app is fully closed**: show the call screen before the page has loaded.
- **Group calls**: the post-quantum second layer (SFrame) (§2).
