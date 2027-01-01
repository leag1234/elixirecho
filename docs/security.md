# Echo security

This document says what protects your messages, what has been verified and how, and above all **what
has not**. We prefer an honest list of limitations to a promise.

## In short

**Solid:**
- message and file contents encrypted end to end (MLS, RFC 9420), with a **post-quantum** key exchange
  (X-Wing: ML-KEM-768 + X25519), so recorded traffic stays unreadable for a future quantum computer;
- conversations created now also have **post-quantum signatures** (ML-DSA-65, FIPS 204): a future quantum
  computer could not impersonate their members either;
- no server of ours, no account, no directory: nothing at the center to hack, seize or shut down;
- inviter authenticity, group rules, key renewal, rejoining, linked devices and resistance to a future
  quantum computer **formally proven** (ProVerif);
- application code verified by hash and signed: a host cannot modify it silently.

**Worth knowing:**
- still in beta, **not audited** by a third party yet; the MLS library used (ts-mls) is not audited either;
- your IP address is visible to relays and file servers, unless you use Tor mode (in the Android app or
  in Tor Browser);
- conversations created before December 2026 (and groups created in Tor Browser) still have classical
  signatures: post-quantum for confidentiality, not for
  authentication; so does the release signature of the application code;
- an invite link is a secret: whoever intercepts it can reply in your contact's place
  (this is detected, not prevented);
- a bot reads everything written to it, and the whole group it is in.

## What Echo does not protect

Plainly, before the details. Echo does **not** protect against:

1. **A compromised or unlocked device.** Spyware, or someone holding your unlocked phone, reads
   everything, as with any messenger. A passcode (Profile and settings) protects a copy of the files,
   not a device in use.
2. **The people you write to.** They can screenshot, copy, forward or keep anything, including
   "ephemeral" messages. A modified app can ignore erasing.
3. **Bots.** A bot reads everything sent to it, and everything in a group it belongs to. If it forwards
   messages to an outside service (an AI, for example), they leave end-to-end encryption.
4. **Someone who intercepts an invite link before your contact.** They can take your contact's place.
   Both sides are warned, but only comparing the safety code proves who is on the other end.
5. **Someone who scans your linking QR code.** Linking hands over your whole history. Echo asks you
   to confirm matching codes first; never scan someone else's.
6. **Your IP address.** Relays, file servers, push services and STUN servers see it; during a call, your
   contact sees it too. Only Tor mode hides it from relays and file servers (in Tor Browser: no files, no
   voice messages; calls are off in Tor mode everywhere).
7. **Metadata.** Relays see when a device publishes, how big events are, and which events belong to the
   same conversation (not who is in it, nor what it says). A patient observer of the network can guess
   who talks to whom from timing.
8. **The link carrier.** Your SMS or email provider sees that you invited this person, your first name,
   and the link.
9. **Availability.** Public relays and file servers can drop data or go down; files are kept about 30
   days, not guaranteed. Echo is not an archive: keep what matters elsewhere.
10. **A malicious host of the web app, in one case.** The browser fetches `sw.js` without Echo being able
    to check it: whoever controls the host could replace it. The Android app does not have this weakness
    (its code is inside the signed APK).
11. **A leak of the release signing key.** Whoever has it can publish an update that browsers accept.
12. **Bugs.** Echo is still in beta. Neither Echo nor its MLS library (ts-mls) has been audited by a third
    party. Automated checks, formal proofs of the core protocols and two internal reviews are not an
    audit.
13. **The future, partly.** Message contents are protected against a future quantum computer; calls
    (classical DTLS), the release signature and conversations created before December 2026 (or in Tor
    mode) are authenticated with classical cryptography only.

Who sees what, machine by machine: [architecture.md](architecture.md).

## 1. Threat model

We assume the attacker can:
- control the Nostr relays and file servers: read, delete, replay, reorder, inject;
- intercept an invite link (SMS, email);
- be a member of a group, or be its creator;
- control the hosting of the web application;
- see a QR code displayed on screen (screen sharing, shoulder surfing).

We assume the user's browser, operating system and device are sound. A compromised device
(spyware) sees everything, as with any messenger.

### 1.1 Strict privacy mode

Strict mode (1:1, both people agree) is for conversations that should leave as little as possible behind:
after the countdown, no device of either person keeps the message, relays are not supposed to keep it, and
the keys that could decrypt a copy are gone. Beyond the attacker above, we assume this one may:
- keep a copy of every event, ephemeral ones included (a relay that ignores the rule, a network observer);
- later seize or steal a device of either person, with its storage (and the passcode, if it has one).

| What happens | Protected? | How it is known |
|---|---|---|
| A copy kept by a relay, decrypted with a device that displayed the message, after erasing | **yes**: the message key is deleted when used, and the keys are renewed | ProVerif `ephemeral-1` (control: key kept → read) |
| Same copy, decrypted with a device that was **offline** when the message was sent | **after 10 minutes**: the MLS library keeps the keys of skipped messages and of past epochs for late messages; in strict conversations Echo drops them 10 minutes after the device kept them. Before that, or while the device has received nothing sent after the message, it can decrypt a copy | ProVerif `ephemeral-3` (before) and `ephemeral-4` (after); `test-strict.js` (control: without the purge, the copy is still decrypted) |
| A relay replaying the message later (to a device that comes back) | **yes**: the sender's time is inside the encryption; older than 20 s + 2 min, never shown | `test-strict.js` (assumes clocks within a few seconds) |
| The device stolen **before** the countdown ends | **no**: the message is still there, as in any messenger | — |
| The other person keeps it (screenshot, photo, modified app) | **no** | — |
| A thief of a device's state, after the erasing | the next epochs are confidential again after a key renewal | ProVerif `rekey` |
| Metadata: when each side publishes, sizes, that a message existed and was erased | **no**: control messages (agreement, receipts, `gone`) are stored events without content; no padding yet | roadmap 1.5 (set aside) |
| IP addresses | only with Tor mode | §4 |

What strict mode is not: a guarantee against the other person, against spyware on either device, or
against someone who reads the screen. It reduces what is left after the fact, on devices and at relays.

## 2. Protections

| Threat | Protection |
|---|---|
| Messages read in transit or on relays | MLS, X-Wing suite (X25519 + ML-KEM-768) + AES-128-GCM; relays only see ciphertext |
| Future decryption by a quantum computer ("store now, decrypt later") | X-Wing hybrid post-quantum key exchange |
| Theft of a device's keys | renewal every 24 h: confidentiality returns at the next renewal |
| Fake inviter, interceptor who traps the real invitee | fingerprint of the inviter's key in the link; Welcome, first message and rejection signed with that key |
| Second use of a link | refused, both sides warned |
| Malicious member | only the group's admin (its creator, or whom it handed the group to) makes commits; messages signed by the sender; message identifiers bound to the sender |
| Malformed message that blocks the app | strict validation of everything coming from peers; unknown types ignored |
| Person in the middle during an invitation | safety code (10 emojis) to compare |
| Fake "Bob's device" | device certificate signed by Bob's key, checked by every member |
| Third party who sees the linking QR | ECDH channel: they read nothing; the new device sends nothing before the code is confirmed |
| Malicious file or file server | per-file encryption, hash checked, bounded size, restricted MIME types, never SVG |
| Host who modifies the application | per-file hashes, signed releases (Ed25519), rollback refused, strict CSP |
| Copy of the browser's files | encrypted storage (non-exportable key, or passcode with PBKDF2 600,000 iterations) |
| Relay chosen by an attacker | allowlist of relays; a link cannot add one |
| Bot impersonating a company or a service | operator checked against the domain's `/.well-known/echo-bots.json`, on request; warning on official-sounding unverified names; block and remove |

### Algorithms

No home-made cryptography: standard constructions, implemented by maintained libraries (ts-mls, @hpke,
mlkem, @noble) and the browser's WebCrypto. Full list with parameters: [technical.md §14](technical.md#14-cryptography-reference).

| Purpose | Algorithm | Quantum-resistant |
|---|---|---|
| Key exchange in conversations | MLS with **X-Wing** = ML-KEM-768 (FIPS 203) + X25519 | yes (hybrid) |
| Message encryption | AES-256-GCM (MLS) in conversations created now, AES-128-GCM in older ones; keys deleted after use | yes (NIST category 5; category 1 for AES-128) |
| Files, local storage, rendezvous | AES-256-GCM | yes |
| Hashing, derivation | SHA-256, HKDF-SHA-256, MLS exporter | yes |
| Signatures in conversations created now (members, invitations, devices, bots) | **ML-DSA-65** (FIPS 204) | yes |
| Signatures in older conversations and in groups created in Tor Browser | Ed25519 | **no** |
| Release signature | Ed25519 | **no**: migration to ML-DSA planned |
| Linking a device | ECDH P-256 mixed with a secret that only travels in the QR code | yes as long as the QR is not seen |
| Passcode | PBKDF2-SHA-256, 600,000 iterations | — |
| Relay events | Schnorr/secp256k1 with a throw-away key per event (no security role) | — |

**Why the remaining classical signatures are acceptable for now:** new conversations use the suite
`MLS_256_XWING_AES256GCM_SHA256_MLDSA65` (ML-DSA-65, FIPS 204), and everything Echo signs with a member's
key follows the conversation's suite. Ed25519 remains in conversations created before (a conversation
keeps its suite for life; starting a new one moves to ML-DSA), in groups created in Tor Browser, and for the release signature. A quantum computer that appears in the future cannot use Ed25519 to read past
conversations (confidentiality is post-quantum everywhere); it could only impersonate someone from the
day it exists, so these must move to ML-DSA before that day. The cost of ML-DSA is size: a signature
grows from 64 bytes to 3,309 and a public key from 32 to 1,952, so a member's leaf in the MLS tree grows
from about 1.6 KB to 7 KB. Relays refuse events over 128 KB, and a Welcome carries the whole tree: such
events go through the file servers as encrypted files (the relay event only points to them), so
post-quantum groups have no size limit, except in Tor Browser (no file servers), where they stop at 9 people. In the Android app, Tor mode reaches the file servers through Tor, so its groups are post-quantum too; a member who uses Tor Browser in such a group can read it up to about 6 people, then is told the group has grown too big for Tor Browser. ML-DSA is used alone, not combined with Ed25519:
it is a NIST standard, but younger than Ed25519.

## 3. What has been verified

### 3.1 Formal proofs (ProVerif 2.05, December 2026)

Ten symbolic models (Dolev-Yao attacker), in [formal/](../formal/). Each has "control" variants that
remove a protection: they **must** find an attack, which shows that the proof really does rely on that
protection.

| Model | Proven | Controls (attack found without…) |
|---|---|---|
| Invitation | secret link: everything confidential and authentic. Intercepted link: the real invitee only joins the group of the inviter named by the link | the fingerprint check; the Welcome signature (1st version of the code) |
| Zero-wait invitation | secret link: everything confidential and authentic. Intercepted link: what the real invitee writes only reaches the inviter, and what it reads as the inviter's comes from the inviter | the fingerprint check; the hello's signature over the inviter's KeyPackage |
| Groups | only the creator changes the group; a message displayed as "from C" comes from C; a removed member can no longer read | the creator rule; message signatures |
| Key renewal | after theft of the local state, the epoch following a renewal is confidential again | binding the request to the epoch (replay) |
| Linking channel | seeing the QR does not allow reading the history; with code confirmation, what the PC sends back only goes to the phone | the ECDH; the confirmation (**attack found in our code, fixed**) |
| Device certificate | a member only displays as Bob's device what Bob has certified for this group, even with a malicious creator | the check; the group identifier in the certificate |
| Member left behind (rejoin) | after theft of its old state, the member taken in again gets a confidential epoch; nobody can take its place or lure it into another group | the signatures on both sides; encrypting the Welcome to the new KeyPackage (the sealing key alone is read by the thief) |
| Quantum computer | recorded conversations stay unreadable for a future quantum computer, older ones included, even if the SMS or email carrier kept the link; with ML-DSA, a quantum computer available *now* still cannot lure an invitee into another group | ML-KEM in the key exchange (X25519 alone: everything read). Limit found as expected: with Ed25519 (older conversations), a quantum computer available now forges the inviter's signature |
| Ephemeral messages (strict mode) | a message erased on a device that displayed it cannot be decrypted from that device later, even from a relay's copy; nor from a device that missed it, once the kept keys are dropped | deleting the key once used. **Limit found**: a device that was offline when the message was sent kept what decrypts it for 4 key renewals; fixed (dropped after 10 minutes, see §1.1) |
| Private invitation to a group member | against a malicious member: the invitation stays secret, the private conversation is between the two people, a card "from A" comes from A and A's invitation cannot be replayed as someone else's | HPKE (without it the member answers first and A talks to them); the sender in the HPKE info (replay); the MLS sender signature (a forged card) |

Limitations of the models: MLS is abstracted (we verify our rules on top of MLS, not MLS itself); a
bounded number of sessions and epochs; availability (creator offline, lost message), time (the 2-hour
limit on rejoin requests, the online window of strict mode) and IP-level privacy (Tor mode) are not
modeled: the latter are covered by tests and the release audit.

### 3.2 Independent code review (December 6, 2026)

A review by a separate agent, with no knowledge of our design choices, found **11 issues**, 3 of them
severe, all fixed except the `sw.js` root of trust (see §4):
- **severe**: an interceptor of the link could lure the real invitee into their own group with the
  inviter (the fingerprint check was not enough) → Welcome, first message and rejection signed;
- **severe**: a malformed message from a member permanently blocked the others' app → strict validation;
- **severe**: the holder of the link could inject fake messages into an open conversation → rendezvous
  content ignored once the conversation is established;
- **medium**: commit from a non-creator accepted, hiding someone else's message via its identifier,
  adding a relay through a link, etc.

This is **not** a professional audit.

**Fixed on December 31, 2026**: in a 1:1, the person whose app manages the conversation could, with a
modified app, add a third person, who then read what followed (it showed: "joined the group", and the
safety code changed). Every change of a 1:1 that brings someone new is now refused, and said in the
conversation; new devices of the two people still come in (`web/app/dev/test-two-people.js`).

### 3.2b Second review (December 10, 2026)

Two separate agents read the protocol (`proto.js`, `nostr.js`, `media.js`, `sw.js`, `boot.js`) and the
interface with the Android wrapper, without our design notes. 16 points; each was checked in the code, and
the serious ones were reproduced by a test before being fixed (`web/app/dev/test-attacks.js`, the browser
self-test, `test-transfer.js`):
- **critical**: at its first launch, the app took a transfer (profile, keys, conversations, linked
  devices) from any source (a copy of the APK with a mark, an app link, another app's intent), so its
  maker could read every later conversation → the app now asks the browser of this phone, with a one-time
  code, whether it made that transfer, and takes nothing otherwise;
- **high**: a removed member could still write with the keys of a past epoch, under the name of whoever
  took their seat → the sender of such a message is the member whose key sat there then, and someone no
  longer in the group is not shown. Found on the way: every message arriving after a commit was lost (Echo
  zeroed values ts-mls still kept), fixed;
- **high**: someone who saw the linking QR code and answered first could plant conversations and contacts
  on the new device → nothing is opened before the codes are confirmed;
- **medium**: Welcomes for key renewals and new devices could come from any member (they are now signed
  by the creator); a relay could replay an "online only" message later (the sender's encrypted time now
  decides), or make devices download up to 48 MB per event (now only for followed tags, 4 MB, 30 per
  10 minutes); the browser skipped its warning for a link received within 6 hours of "Install the app"
  (always shown now);
- **low**: invisible direction marks in names and file names, button presses with data not offered,
  messages of another group in the waiting list, the service worker's sender check, the first message of
  a zero-wait conversation pointing to the wrong person, Android: `intent:` links with a selector or any
  scheme, an inexact host check for location, files opened from conversations sharing one folder, the site
  not refusing to be framed (header added to the server configuration).

Accepted, see §4: a sender can date a message in the past (it then sorts among older ones); the update
manifest of the APK (`android.json`) is not signed (Android itself installs an update only if it is
signed with the same key, and never an older version).

### 3.3 Automated tests

The browser self-test and the Deno tests (see [technical.md](technical.md) §13) replay, for every
release, on a local test relay: link interceptor, booby-trapped messages, identifier spoofing, commit
from a non-creator, fake device requested by another member, linking-QR eavesdropper, second use of a
link, wrong file key. Manual tests in Chrome: signed release accepted, unsigned release → prompt,
rollback refused, altered `index.html` or manifest → startup blocked.

### 3.4 Audit before every release

`tools/audit.py` runs first in `tools/deploy-site.sh` and `tools/publish-app.sh`: if it blocks, nothing
is published. It writes its report to `docs/audit/<version>.md`.
- **Libraries.** `web/app/vendor/VENDOR.json` lists each library copied into the app (name, exact
  version, npm package and its integrity hash, hash of every file). The audit checks that the folder holds
  those files and nothing else, downloads each npm package again, checks it against the registry's hash,
  and checks that every copied file is byte for byte the published one: a file changed here, even with its
  hash updated in VENDOR.json, blocks.
- **Known vulnerabilities.** Each library and version is looked up in OSV.dev (CVE and GitHub advisories;
  only the names and versions are sent). A known vulnerability blocks, unless `tools/audit-accepted.json`
  names it with the reason it does not apply. A newer version is reported without blocking.
- **Web code.** No HTML built from strings (one place in `boot.js`, fixed markup and escaped values, is
  marked), no `eval`, no plain `http://`, every `window.open()` cut from its opener, and a strict
  Content-Security-Policy (nothing by default; scripts from the site only, no inline, no eval; no frames,
  no forms, no `blob:` fetches).
- **Android.** No backup, no cleartext traffic, only the expected permissions and exported components,
  WebView without file access or mixed content and kept to Echo's site, debugging in debug builds only,
  certificate errors never ignored, updates installed only when their hash matches, push broadcasts only
  for Echo's own token.
- **Secrets.** No private key, signing key or test identity in what is published.

The audit was checked against planted problems (a changed library file, with and without its hash
updated, an extra file, `innerHTML`, `eval`, `window.open()`, `'unsafe-inline'`, a new permission, an
exported receiver, backup allowed, a private key in `web/`): each one blocks. It does not replace a review
of the code, made at each public release, nor an independent audit before Echo opens to the public.

## 4. Known risks and limitations

**Code and dependencies**
- No external audit. ts-mls (an MLS implementation in TypeScript) is not audited.
- **`sw.js` root of trust**: the browser fetches this file itself; a malicious host can replace it and
  disable verification. Only a packaged application or an extension would solve this.
- If the release signing key leaks, an attacker can publish a release that is accepted without a prompt
  until the key is changed in `sw.js`.
- The browser keeps plaintext data in memory while in use.

**Invitations and identity**
- The link is a **bearer secret**: if intercepted and used before your contact, it hands the
  conversation to the interceptor. This is detected (your contact is warned), not prevented. Compare the
  safety code to be sure.
- Authentication relies on the link, the inviter's signatures and the safety code; there is no key
  directory (`unsafeTestingAuthenticationService` from ts-mls).
- **Theft of a member's signing key** (compromised device) makes it possible to take their place during a
  renewal, without the safety code changing. A limitation common to messengers; no alert for now.
- **Linked devices**: scanning someone else's QR gives them the entire history (phishing, as with
  WhatsApp or Signal). Messages sent during linking may be missing.
- **The push forwarder** (`https://elixirecho.org/push`, for Chrome and Safari, whose push services refuse
  web pages) sees the sender's IP address and the push address it passes the empty wake-up to; it keeps
  and logs nothing (no access log, nothing in memory but the last 5 seconds per address against floods).
- **Updates of the Android app** come from the website: `android.json` (version, size, SHA-256) over HTTPS,
  then the APK, checked against that hash; Android itself only installs it over Echo if it is signed with
  the same key, and asks the person. Whoever controls the website could offer an old version or nothing,
  not a version signed by someone else.
- **Notifications in the Android app** go through the phone's UnifiedPush distributor and its server
  (`push.murena.com` for the ntfy built into /e/OS, or `ntfy.sh`): it sees that a wake-up for this phone
  arrived and when, never a name or content (the wake-up is encrypted and empty). Only servers on the
  release's list are used, so a contact cannot learn who writes to them by giving their own server.
- **Address book**: when the person chooses "Use my contacts", names, numbers and addresses are read on
  the phone and kept in Echo's local storage (encrypted like the rest of it); nothing is sent
  to relays or anyone. Someone with access to the unlocked phone and Echo sees them, like in the phone's
  own Contacts app.
- **In-app scanner**: camera frames are decoded in memory on the device (the browser's QR detector),
  never kept or sent. A scanned code only opens an invitation or a linking offer, exactly as if its link
  had been tapped: the same warnings apply.

**Metadata**
- Relays and file servers see IP addresses, times and sizes; messages are padded to at least 256 bytes
  only. A conversation's relay tag is stable: a relay can group the events of one conversation (not
  know who is in it). Details in [technical.md §14.9](technical.md#149-what-observers-can-see-metadata).
  The strict privacy mode on the [roadmap](roadmap.md) addresses this.

**Groups**
- The group's admin (its creator, unless handed over) is a single point: their app must be open to
  process requests (renewals, devices). If they disappear without handing the group over, it no longer
  changes (messages keep flowing).
- A member that misses a commit cannot read the group until it is taken in again. Commits and the
  Welcomes answering requests are kept by the creator until a relay accepts them (sent again every
  minute and on wake-up); a member unable to read for 2 minutes asks, from its old epoch, to be taken in
  again (`rejoin`), which works as long as the creator still keeps that epoch (4 epochs). Messages sent
  in the epoch it missed stay unreadable for it. Seen on real phones in December 2026 (a commit made
  while the relays were reconnecting, then the app frozen): `web/app/dev/test-rejoin.js`.
- Big events of post-quantum groups (Welcomes, commits over 100 KB) depend on a file server being
  reachable; the file server sees an encrypted blob, its size and the uploader's IP address. In Tor mode
  (no file servers) a post-quantum group takes at most 9 people and a 1:1 about 4 linked devices.
- The admin can remove a member (all their devices). A member can leave: a signed request makes the
  admin's app remove all their devices. The admin can hand the group over to another member (one commit
  every member applies, with a certificate signed by the old admin), then leave it. A member that missed
  the hand-over follows the chain of certificates when it is taken in again; it trusts the chain it is
  shown, so a former admin could lead such a member (only one that fell behind) into a copy of the group
  of its own.

**Strict privacy mode (first version)**
- Messages are erased on every device of both people a while after being read, and the keys are renewed.
  On a device that displayed a message, its key is deleted at once. A device that was offline when it was
  sent keeps what would decrypt a copy recorded somewhere (the MLS library keeps the keys of skipped
  messages and of past epochs for late messages) for 10 minutes in strict conversations, then drops it
  (§1.1). Without this, it was 4 key renewals: days in a quiet conversation.
- Erasing relies on the other person's app: a modified app, a screenshot or a photo of the screen can
  keep a message. This is true of every messenger.
- Messages are ephemeral relay events: relays are expected not to store them, but some keep them for a
  while (relay.primal.net replayed one about 15 s later to a new subscription). Echo drops an ephemeral
  event that arrives after the 20 s delivery window, so "online only" holds on the receiving side; what a
  relay keeps is ciphertext whose keys are soon erased.
- A file's encrypted copy stays on the file servers until they drop it; its key is erased with the
  message.
- Post-quantum signatures (ML-DSA-65) for conversations started from December 2026; older ones keep
  Ed25519. See [roadmap.md](roadmap.md).

**Calls**
- Audio and video go directly between the two devices: each side sees the other's IP address (shown
  on the call screen). In a group call, every participant sees the IP address of every other one
  (said on the ringing screen). The two STUN servers drawn for the call (from 8 European operators, a new draw for each call) see
  each side's IP address and that a call is being set up,
  not the content.
- No relay server at all (no TURN, by decision): a call between a mobile network without IPv6 and
  another network usually cannot connect, nor can calls on networks that forbid direct connections
  (some companies). Echo then says that IPv6 is missing, and on which side.
- In a group call, two participants that cannot reach each other hear each other through a third one,
  connected to both, which forwards their audio (it is in the call and hears both anyway; it could alter
  what it forwards, as it could speak itself). Video goes only to the screens that show it.
- The media keys are negotiated by the browsers (DTLS, classical cryptography); they are authenticated
  through MLS. Post-quantum media encryption (SFrame with keys from MLS) is on the roadmap.

**Notifications when the app is closed**
- A wake-up carries **no content**: no text, no sender, no conversation. The phone shows "New message".
- The push service (Google, Apple or Mozilla, chosen by the browser) learns that this device is woken,
  and when; Google and Apple already know which browser is on the phone. The forwarder, when one is
  used, sees the sender's IP address, the time and an opaque endpoint; it keeps nothing.
- The members of a conversation hold the device's push address and VAPID key: a member could send
  empty wake-ups (spam), not read anything. Turning notifications off withdraws the address; removing
  a member does not rotate it yet.
- An invitation carries the inviting device's push address too (inside its sealed first message, not
  in the link), so that the invitee's app can wake it when joining: whoever holds the link can send that
  device empty wake-ups as well.
- Not used in strict conversations nor in Tor mode.
- In the Android app, a wake-up tells the device one thing: a call or not (`{"c":1}` / `{"c":0}`, the same
  size, encrypted to its push keys). The push server cannot tell them apart. The keys sit in the app's
  private storage (not in Echo's encrypted store) so that the app can read a wake-up while the page is
  not running; whoever reads that storage learns only whether past wake-ups were calls.
- An incoming call opens Echo over the lock screen (like a phone call): a native cover hides the page
  until its call screen is up, and Echo leaves the lock screen when the call ends. Answering does not
  need unlocking.

**Tor mode**
- Hides the IP address from relays. In the Android app, Tor runs inside Echo and every request goes
  through it (files included); Echo then uses the two onion relays **and the ordinary relays, reached
  through Tor**: those see a Tor exit, never the person, and Tor mode no longer depends on two relays.
  Its invitations name both kinds, so a contact outside Tor mode can answer them (their own IP address is
  then visible to the relays, as always outside Tor mode). The ordinary relays are added only once the app
  has confirmed that every request of the page goes through Tor; until then, onion relays only.
  Conversations stay on the phone.
- In a browser, Tor mode is meant for Tor Browser, which erases site data when it closes: the identity,
  keys and conversations of Echo go with it. There Echo cannot tell that every request goes through Tor,
  so it uses the two onion relays only. Two is little redundancy, and at times one of them has refused
  events from keys outside its "web of trust" (Echo's keys are always new): if both are down or refuse,
  nothing goes through. In December 2026 no other free public onion relay could be found alive.
- **Each conversation stays on its network.** A conversation, invitation or join belongs to the mode it
  was made in (Tor or not). In the other mode it waits: not watched, nothing sent, not even key renewals.
  So no relay ever sees, on one connection, a conversation known from your IP address next to one made
  through Tor. (Before December 14, 2026, a conversation of the other mode was still watched, which could
  let a relay present on both sides, such as nostr.girino.org, link the two.)
- In Tor Browser, Echo may not be able to check its own code (no service worker in that mode): it then
  says so on the first screen.
- The onion relays are run by volunteers; like every relay they see encrypted events, timing and sizes,
  but not who sends them.
- In Tor Browser, files, voice messages and the bot operator check are off (they would leave Tor); in the
  Android app files and voice messages work, through Tor. Calls are always off in Tor mode.

**Bots**
- A bot is a member: in a group, it **reads all messages** (unavoidable in MLS). All members are warned
  (badge, system message, change of the safety code).
- The operator is **declared by the bot**. When it is a domain, the user can check it on request:
  the app fetches `https://<domain>/.well-known/echo-bots.json` and looks for the bot's key
  fingerprint. This is trust in the domain's owner (like a website), not in an authority; a hijacked
  domain or DNS can vouch for a fake bot. The check reveals the user's IP address to that domain, so
  it only happens on a tap, and it is the only request the app makes to a host it does not know in
  advance (CSP `connect-src https://*/.well-known/echo-bots.json`).
- A bot whose name sounds official ("support", "bank", "Echo"…) and that nobody vouches for gets an
  extra warning. A user can block a bot (its messages are dropped); a group's creator can remove it.
- A bot that forwards messages to an outside service (for example an AI) takes them out of end-to-end
  encryption: it is the operator's responsibility to say so.
- A bot's link is public by nature; a flood of requests can overwhelm it (no rate limiting for now).

**Metadata**

| Who | Sees |
|---|---|
| Nostr relays | IP address, times, sizes, conversation tags (constant: a relay can group the messages of a conversation); never the content or the names |
| File servers | IP address, size and time of the encrypted files |
| SMS / email operator | that a link was sent, and to whom; never the message (which is not in the SMS) |
| App host | visitors' IP addresses; never the `#` fragment of the link |
| Members of a conversation | first names, avatars, read receipts (can be turned off), linked devices |

A web page cannot route itself through Tor: use Tor Browser or a VPN to hide your IP.

**Availability and storage**
- Public relays and file servers can delete or refuse at any time (30 days of retention requested, not
  guaranteed). Only two file servers currently accept anonymous uploads.
- Safari erases a site's data after 7 days without a visit if the app has not been added to the home
  screen. A short passcode (6 digits) can be brute-forced from a copy of the files; prefer a passphrase.

### Links

Echo never fetches a link preview (it would tell the site who reads the conversation, and when). A link
opens outside Echo without a referrer. A look-alike name written with letters of other alphabets is shown
as it really is (`xn--…`) before opening; in Tor mode, every link asks first, since the site opens outside
Tor and sees the device's IP address. A forwarded message does not name its original author, and nothing
from a strict conversation can be forwarded or shared (Echo cannot stop a screenshot, though).

### Private conversations from a group

"Write privately" to a group member sends them, inside the group's MLS messages, a 1:1 invitation sealed
with HPKE for their devices' encryption keys only, and bound to the sender's and the recipient's keys:
another member can neither read it nor take the invitation in their place, nor replay it as their own.
The recipient knows who it comes from as surely as for any group message (MLS authenticates the sender).
What the other members' devices can see is that a sealed invitation went from one member to another; the
app does not show it. The new conversation has its own keys and its own safety code: Echo does not link
it to the group, and a member who changes devices later is not re-invited automatically. Proved in ProVerif
(`formal/dminvite.pv.in`), with controls for each of these protections.

### Payment requests

Echo never holds or moves money: a request card gives the payer an IBAN, an amount and a reason for
their own bank. The request is signed by the requester's key inside MLS: a relay or a network attacker
cannot change the IBAN. What Echo cannot rule out is the requester's own account being used by someone
else (a stolen, unlocked phone): a request naming another IBAN than the same person's previous one is
flagged, and the bank's verification of payee compares the account holder's name with the IBAN. "I paid"
is the payer's word only. Remembered bank details stay in the encrypted local store.

### Dates chosen by the sender

A message carries the time its sender's device gave it (needed for messages delivered late, sometimes
days later). A member can therefore date a message in the past: it sorts among older messages. It
cannot pass for someone else's, and an "online only" message too old for its window is not shown.

### Messages from the project

The project can show a short text in every Echo app (a "notice"). It is signed with the update key, so a relay or
the web host cannot make one. Whoever steals that key could: they could write a false warning to everyone, though
without a clickable link, and each notice says that Echo never asks for a code, a password or money. The same
theft would already allow worse (see below, APK updates, together with Android's key). A relay can hide a notice.

### APK updates

Updates install by themselves in the background (no prompt), so two signatures guard them:
- Android's: an update must be signed with the same key as the installed app (RSA or elliptic curves,
  the only ones Android knows), and never an older version;
- Echo's own: `android.json` (version, size, SHA-256 of the APK) carries an **ML-DSA-87** signature
  (post-quantum, FIPS 204) by a key kept in the release machine's Keychain (`tools/update-key.js`).
  The app checks it (`web/app/src/update-sig.js`, inside the APK) and installs only an APK whose SHA-256
  it approved this way.

Forging an update thus needs both keys, or both kinds of cryptography broken. Someone controlling the web
server can still withhold an update. If the update key's seed were lost, the app would stop offering
updates by itself (people could still install a new APK by hand, which Android accepts if its APK key is
the same): keep a copy of the seed with the APK signing key.

## 5. Advice for users

- Compare the safety code (10 emojis) with the people who matter, in person or screen to screen.
- If the app tells you an invitation has already been used, warn the person through another channel.
- Never scan someone else's linking QR.
- For IP address privacy, use Tor Browser or a VPN.
- Protect the app with a passphrase (Profile and settings) if other people have access to your browser.

## 6. Reporting a vulnerability

See [SECURITY.md](../SECURITY.md). Please do not publish anything before a fix (or 90 days without a
response).
