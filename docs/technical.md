# Technical reference

This document describes how Echo works as implemented in `web/app/src/`
(mainly `proto.js`). It is a reference for reviewing the code, writing another client, or writing a bot.
Security choices and their limits are discussed in [security.md](security.md).

## 1. Overview

```
 Browser (or Deno bot)                             Public infrastructure, no account
 ┌──────────────────────────────┐
 │ main.js   interface          │
 │ proto.js  protocol, MLS      │──── WebSocket ───▶  Nostr relays (six public ones by default)
 │ media.js  encrypted files    │──── HTTPS ───────▶  Blossom servers (nostr.download, blossom.data.haus, blossom.ditto.pub)
 │ store.js  encrypted storage  │
 │ nostr.js  transport (≈150 l.)│
 └──────────────────────────────┘
        ▲ code served by any static host, verified by sw.js (hashes + signature)
```

The full picture, with every outside service (push, STUN, update channel, link carrier) and what each
one sees: [architecture.md](architecture.md).

- **No application server.** All state (keys, conversations) lives in the client. Relays and
  file servers only store encrypted data, for a limited time.
- **No build step.** The browser runs the repository files as they are; the
  libraries are copied into `web/app/vendor/` (ts-mls 2.0.0, @hpke, mlkem, @noble). The same
  `proto.js` runs in Deno for bots (`bots/deno.json` reproduces the import map of `index.html`).
- **Encryption:** MLS (RFC 9420) via ts-mls. New conversations use the suite
  `MLS_256_XWING_AES256GCM_SHA256_MLDSA65` (hybrid X25519 + ML-KEM-768 key exchange and ML-DSA-65
  signatures, hence resistant to a future quantum computer for both confidentiality and
  authentication); conversations created before keep `MLS_256_XWING_AES128GCM_SHA256_Ed25519`.
  Every algorithm and parameter is listed in §14; what observers can still see, in §14.9.

## 2. Transport: Nostr

- All events are **kind 445** (the same as Marmot group events), signed with
  a **throwaway Nostr key** drawn for each event: a relay cannot link two events to
  the same person through the signature.
- Routing is done with an `h` tag: a random value (rendezvous, conversation,
  control). A client only subscribes to the tags it knows (`resubscribe`) and ignores the rest.
- Every event carries a NIP-40 expiration of **30 days** (honored depending on the relay).
- NIP-42 (AUTH) response with a throwaway key.
- Default relays: `nos.lol`, `relay.primal.net`, `nostr.mom`, `relay.snort.social`, `relay.nostr.net`, `nostr.girino.org` (the last three added December 8, 2026, after the first three rate-limited our test network; in a link's relay mask they come after the onion relays, so older links keep their meaning); a link cannot add
  others (allow list), so that a booby-trapped link cannot expose subscriptions to a relay chosen
  by an attacker. Events are published to all connected relays.
- A relay that drops the connection is retried after 1 s, then twice as long each time, up to 30 s. In the
  background every try fails, so the next one could be 30 s away on coming back: coming back to the front
  (the page becoming visible, the Android app's `onResume`) or the network coming back (`online`) retries
  the waiting relays at once and replaces sockets the system closed meanwhile (`Pool.wake`). "Offline" shows
  only when no relay is connected for 6 s, not counting the first 6 s after start or after coming back.

## 3. Invitations

### Link

The invite link is the only initial secret. It travels out of band (SMS, email, QR code):

```
https://<host>/app/#i=<invitation>&c=<first 24 hex digits of the code hash>
```

The fragment (`#…`) is never sent to the web server. The invitation is base64url-encoded, in a
compact format (version 2, about 55 characters):

| Bytes | Content |
|---|---|
| 1 | version: `4` (personal invitation) or `5` (bot link, reusable) for a post-quantum conversation (ML-DSA-65); `2` or `3` for an Ed25519 one |
| 16 | secret `s` |
| 16 | fingerprint `f`: first 16 bytes of the SHA-256 of the inviter's MLS signature key (ML-DSA-65 or Ed25519) |
| 1 | relays (bitmask over the default list) |
| ≤ 24 | inviter's first name (UTF-8) |

The first byte tells the invitee which MLS suite the inviter's conversation uses: it makes its
KeyPackage in that suite and checks the inviter's signatures with that algorithm. Inside the app an
invitation is `{v, n, s, f, r, bot}` with `v = 2` for ML-DSA-65 and `v = 1` for Ed25519 (group invitations
sent inside a 1:1 carry this object). Clients from before post-quantum signatures only know the bytes
`2`/`3` and `v = 1`: they say a new link cannot be read, and ignore a new group invitation, rather than
answering with a KeyPackage the inviter could not use. Links from the first version (base64url JSON,
starting with `ey`) are still read (Ed25519).
`&c=` carries the beginning of the hash of the inviter's code manifest: a new user pins
the same version as the person inviting them (see §11).

### Rendezvous

Three tags derived from the secret: `tag(s, label) = HKDF-SHA-256(s, "oc/v1/tag/<label>")[0..16]`
for `hello`, `join`, `welcome`. The content is sealed with AES-256-GCM under `HKDF(s, "oc/v1/key/<label>")`.

1. **hello** (inviter): `{h, spk, sig}` where `h` = JSON `{n: first name, a: avatar, m: first message, g: group, b: bot}`,
   signed by the inviter's key over `"oc/v1/hello|<tag>|<h>"`. The invitee reads it **before** accepting
   and checks that `sha256(spk)[0..16] = f`.
2. **join** (invitee): `{n: first name, kp: MLS KeyPackage}`.
3. **welcome** (inviter): `{w: MLS Welcome, m: metadata, sig, spk, kpHash}`, signed over
   `"oc/v1/welcome|<tag>|sha256(w)|kpHash|m"`. The invitee checks the signature and the fingerprint, that the
   Welcome is for **its** KeyPackage, then that leaf 0 of the group (the creator) does have the key `spk`.

**Zero wait (1:1).** The inviter's hello also carries `k`, the KeyPackage made for this invitation (its
signature key is the one whose fingerprint is `f`, and it signs the hello). An invitee that read the hello
checks that `k`'s key is the hello's key and matches `f`, then creates the 1:1 group itself (it is leaf 0,
the inviter leaf 1) and publishes on the **join** tag `{z: 1, n, w: MLS Welcome, spk, sig}`, signed over
`"oc/v1/welcome-back|<join tag>|sha256(w)|n"`. It is in the conversation at once (about 0.2–0.4 s, as soon
as one relay has the Welcome) and its reply goes as an ordinary MLS message; the inviter joins whenever
its device comes online, checks the signature, that the group has two members, that it is leaf 1 and
that leaf 0 has the key `spk`. The first welcome back wins; a later one gets the signed refusal below,
addressed by `sha256(w)`, which the invitee watches for a week. An invitee that did not read the hello
(an older version, or a hello not there yet) sends a join as before, and an inviter without `k` gets
one: both ways coexist. Group invitations and bot links keep the classic exchange. Test:
`web/app/dev/test-zero-wait.js`.

**Withdrawn.** Deleting an invitation nobody answered removes it from the inviter's list and publishes a newer
hello, `{n, x: 1, t}`, signed by the same key: whoever opens the link later is told, and cannot answer; someone
already waiting is told too. A hello signed by another key is ignored, as usual. Versions before
0.1.1798804378 do not know `x`: they show an invitation that stays waiting.

**Single use.** A personal invitation accepts only one join. A second one is refused; the inviter
publishes a signed refusal `"oc/v1/refused|<tag>|kpHash"`, and everyone is warned that the link may have been
intercepted. An interceptor who has the link can read the first message and join in place of
the invitee, but can **neither** impersonate the inviter **nor** lure the real invitee into its
own group (formally proven, see security.md).

**Private invitation to a group member.** Echo uses another key in every conversation, so it cannot tell
that a group member is someone this device already talks to, nor reach them outside the group. "Write
privately" (a member's page, or the menu of one of their messages) makes an ordinary 1:1 invitation, with
its hello (zero wait), and sends it in the group as a `dm-invite` sealed with HPKE (RFC 9180, base mode,
the group's suite: X-Wing) for the encryption key of each leaf of that person. The seal's info is
`"oc/v1/dm-invite|<group id>|<sender's leaf key>|<recipient's leaf key>"` (signature keys, 16 hex): a box
cannot be replayed by another member or opened by another device. The recipient's device opens its box
with its leaf's private key and shows a card in the group; "Accept" is the invitation path above. A
leaf's encryption key changes when its owner commits (the creator) or is rekeyed: a box sealed for an
older key, or before the device joined, cannot be opened, and the device asks once for it again
(`dm-stale`); the sender seals it again for the keys it sees now (3 times at most). Tests:
`web/app/dev/test-dm-invite.js`, and the end of `test-group-member.js` (both directions, in the page).

## 4. MLS conversations

- One conversation = one MLS group. 1:1: created by the inviter on receiving the join. Group: created
  empty by its creator, who adds the members.
- **A group's picture.** The person who created the group (from any of their devices) chooses an emoji
  or a photo, made tiny like a profile photo (64 px, 16 colours, 1.5 KB at most), on the group's page or
  when creating it. It travels as a `gpic` message in the group, sent again whenever someone joins (newcomers
  do not see older messages), and with the archive to a linked device. Other members' devices ignore a
  `gpic` from anyone else. Test: `web/app/dev/test-group-pic.js`, and the end of `test-group-member.js`.
- **Renaming.** A group is renamed by the person who created it (from any of their devices), for
  everyone: a `gname` message in the group, and a line in each member's conversation saying who renamed it.
  Newcomers get the current name in their welcome; the name travels with the archive to a linked device.
  A 1:1 is renamed for oneself only: the name (the invitation's `label`) stays on the device, and an empty
  name brings back the one the other person chose. Both from the conversation's menu (a long press in the
  list), and for a group also from its page. Test: `web/app/dev/test-rename.js`, and the end of
  `test-group-member.js`.
- **Who is who in a group.** A member shows the name they chose. When the creator adds someone who used
  one of its invitations, the invitation keeps that member's person key (`inv.person`, from the
  KeyPackage's leaf). A tap on a member (in the group's members, or on their name above their messages)
  opens their page (`renderMember`): the name the invitation was made for, the number or address it went
  to, and the phone's contact with that number or address (read on the device only). The members list
  says it at a glance ("it's Robert Dupont"). Invitations used before this was noted carry no key: the
  page lists the group's used invitations without one, and a tap ties the member to it; "Not the right
  person" unties them. Stored on this device only, like the invitations. Test:
  `web/app/dev/test-group-member.js`.
- **Suite.** Fixed when the conversation is created (it is in the MLS group context saved with it):
  ML-DSA-65 for every conversation created now (`conv.pq = true`), except groups created with
  `{ pq: false }`; Ed25519 for conversations created before. Each conversation uses its own suite for MLS
  and for everything Echo signs with a member's key (§3, §6, §8). A device runs both.
- **Big events.** A Welcome carries the whole ratchet tree, and an ML-DSA member leaf is about 7 KB
  (11 KB for a linked device). The strfry relays (nos.lol, nostr.mom, bitcoiner.social) refuse WebSocket
  messages over 131,072 bytes. An event whose content passes 100,000 characters (Welcome, commit) is
  uploaded to the file servers as an encrypted file and the relay event carries `~blob {file metadata}`;
  receivers fetch it before processing (the content was already encrypted, so the pointer reveals
  nothing more). Only for a tag they follow, at most 4 MB, at most 30 in 10 minutes (a relay could
  otherwise make them download without end); a file whose hash matches but that the key does not open is
  not fetched again elsewhere. In Tor Browser (no file servers) the creator of a post-quantum conversation never
  publishes a commit or a Welcome that would not fit: a group takes **9 people** (fewer
  with linked devices), a 1:1 takes about 4 linked devices; beyond that, invitations and device additions
  are refused (`error.pqGroupFull`), and one commit answers at most 4 requests that add a KeyPackage
  (the others are asked again in the next epoch). Ed25519 conversations have no such limit (their Welcome
  passes 131,072 bytes at about 45 members; relay.primal.net still takes it). The Android app in Tor mode
  reaches the file servers through Tor: its groups are post-quantum, without that limit; a Tor Browser
  member of one of them cannot fetch its big events (past about 6 people) and is told so once
  (`tor.groupTooBig`).
- **Only the group's admin makes commits:** its creator (leaf 0) at first, then whoever it is handed over
  to (§6.1). In the code and the data, "creator" means this admin. The client rejects any commit from
  another sender and ignores all MLS proposals (`processMessage` with a callback). There are therefore
  never any concurrent commits to reconcile.
- Conversation tag: 1:1 = MLS exporter `"oc/v1/nostr-tag"`; group = 16 random bytes
  (stable despite membership changes). Control tag: `sha256("oc/v1/ctl|" + tag)[0..16]`,
  content sealed with the `"oc/v1/ctl"` exporter of the current epoch.
- **History is read oldest first.** Relays send what they stored newest first, but only the keys of the 4
  previous epochs are kept: read in that order, a device closed while the group changed lost the messages
  written before the changes. While a relay sends its history (from the REQ to its EOSE), the events are set
  aside, then read by `created_at` once no relay is sending any more (one silent for 1.5 s, or still
  connecting after 1.5 s, is not waited for; 15 s at most). New and ephemeral events do not wait.
- Messages from a future epoch are held back, sorted by epoch (200 messages, 2 MB; when full, the
  furthest epochs go first), because relays do not guarantee ordering. Test: `test-offline-device.js`.
- A deletion, an edit, a reaction or a vote that arrives before its message is kept (`conv.early`, with its
  authenticated sender; 300 per conversation, 30 days; never in strict mode) and applied when the message
  comes: otherwise a deleted message stayed readable on a device that was closed. Test: `test-early.js`.
- Subscriptions: one REQ per 20 filters at most (`oc`, `oc1`, …), since some relays refuse more
  (relay.snort.social: "too many filters (max 20)"); the local test relay refuses them too.
- MLS state is saved **before** any publication (never any key reuse after a crash).

### Safety code

`SHA-256("oc/v1/safety|<groupId>|<people's signature keys, sorted>")`, displayed as 10 emojis
(60 bits, list of 64) or as 20 digits. A linked device counts as its owner: the code does not
change when someone adds a device or when keys are renewed; it changes when a
person joins the group.

## 5. Messages

Each MLS application message contains a JSON `{id, ts, ...}`. `id`: 1 to 32 hexadecimal characters
chosen by the sender; a message is identified by **the sender's leaf key + its id**
(reference `{k, i}`), which prevents a member from hiding another member's message. Everything coming from
peers is validated for type and size (`cleanPayload`); an unknown type is ignored.

| `t` | Fields | Role |
|---|---|---|
| (absent) | `text`, `re?`, `mn?`, `fw?` | text (10,000 chars), quoted reply `re = {k, i}`, people named with "@" `mn` (person keys, 16 hex); `fw: true` on a forwarded copy (also on `file` and `loc`) |
| `file` | `file`, `text`, `re?` | encrypted attachment (§7), caption |
| `group-invite` | `inv`, `g` | invitation to a group, sent in a 1:1 conversation |
| `dm-invite` | `to`, `i`, `b[]` | private invitation to a group member (§3): a 1:1 invitation sealed for each device of person `to`, `b = [{l: leaf, e: HPKE enc, c: ciphertext}]`; shown to that person only |
| `dm-stale` | `to`, `i` | "seal it again": the recipient's device could not open invitation `i` (its key changed meanwhile) |
| `react` | `to`, `e` | reaction (❤️ 👍 😂 😮 😢 🙏), `e: null` removes it; one per person |
| `rcpt` | `s`, `to[]` | receipt `d` (delivered) or `r` (read), two-person conversations only |
| `card` | `text`, `buttons` | message with buttons `[[label, data]]` (12 at most) |
| `edit` | `to`, `text`, `buttons` | edit of a message, accepted only from its author (any of their devices) |
| `del` | `to` | deletion of a message for everyone, accepted only from its author (any of their devices) |
| `press` | `to`, `b` | button press (handled by the message's author, in practice a bot) |
| `poll` | `q`, `opts[]`, `multi` | poll (2 to 10 options); every member's app counts the votes |
| `vote` | `to`, `c[]` | a person's choices in a poll (replaces their previous ones; empty = withdraw) |
| `poll-close` | `to` | closes a poll, accepted only from its author |
| `pay` | `amt`, `cur`, `iban`, `name`, `why` | payment request: amount in cents (`cur` is `EUR`), the requester's IBAN (checked: format and check digits) and account holder's name (70 chars), reason (140) |
| `paid` | `to`, `on` | a payer says they paid (or takes it back); ignored from the requester and once the request is closed |
| `pay-close` | `to`, `st` | the request is settled (`done`) or cancelled (`cancel`), accepted only from its author |
| `loc` | `lat`, `lon`, `acc`, `until?` | a position (rounded to ~10 cm); with `until`, shared live until that time |
| `loc-update` | `to`, `lat`, `lon`, `acc` or `stop` | live position update or end, accepted only from the author |
| `prof` | `a`, `d`, `v` | one's avatar: emoji `a` or photo `d` (palette PNG, base64, 1.5 KB at most), version `v` |
| `gname` | `n`, `v` | a group's new name (60 characters at most); accepted only from a device of the person who manages the group (the admin's person), highest `v` wins |
| `gpic` | `a`, `d`, `v` | a group's picture, same format as `prof`; accepted only from a device of the person who manages the group (the admin's person), highest `v` wins; sent again by the admin when someone joins |
| `post` | `p`, `text`, `file`, `sh`, `os` | a post in a group (§5.1): kind, text (4,000 characters), photo; `sh` = `{n, h}` when shared from another group (its author's name, as told by whoever shared it, and the number of times it was passed on, 3 at most); `os`: its author lets members share it |
| `post-reply` | `to`, `text` | a reply under a post |
| `post-take` | `to`, `e` | one's opinion of a post, in a word; `null` takes it back; the latest `ts` wins; the author's own is ignored |
| `post-del` | `to` | a post or a reply deleted: accepted from its author or from the group's admin (their person) |
| `post-report` | `to`, `b[]` | a report, its reason sealed (HPKE, as for `dm-invite`, context `"oc/v1/post-report\|<group id>\|<sender's leaf key>\|<recipient's leaf key>"`) for each device of the admin |
| `post-restale` | `r`, `to` | the admin's key had changed: report `r` is sealed again (3 times at most) |

Reactions, receipts, edits, deletions and presses do not create a visible message and do not count
as unread. Older versions of the app ignore them.

**Who sent it, and when.** ts-mls keeps the keys of the last 4 epochs, so a message sent just before a
commit and arriving after it is still read. (Echo used to zero what ts-mls reports as used after reading a
message; some of those values are still part of the keys kept for past epochs, so every late message was
lost. They are no longer zeroed there.) For such a message, the leaf index is that epoch's: the sender is
the member whose key sat there then, found among today's members; someone no longer in the group (a
removed member who kept their old keys, whose seat a newcomer took) is not shown at all. A message of
another group is dropped before anything else (relays could fill the waiting list of messages for the next
epochs with them). A button press is passed on only with the data of a button the message offers. Names
(people, devices, groups, files) lose control characters, invisible direction marks and line breaks (a
file `invoice[U+202E]fdp.exe` would show as `invoiceexe.pdf`). Test: `web/app/dev/test-attacks.js`.

**Mentions.** In a group, "@" in the message bar lists the other members, narrowed by the letters typed
after it (accents and case ignored, any word of the name); a tap, Enter or Tab puts "@Name " in the text.
On sending, the members whose "@Name" is in the text go in `mn`. The receiving Echo of a person in `mn`
marks the message (`mentionsMe`: a line along the bubble), counts it (`conv.mentions`: "@" next to the
conversation in the list, until it is read) and titles its notification "X mentioned you · Group".
Every "@Name" of a member is set off in the text. Test: `web/app/dev/test-group-member.js`.

In a group, the sender's name heads the first bubble of each run of their messages, inside it; a tap opens
their page (§4).

**Avatar.** The credential of a conversation keeps the avatar (an emoji) it was made with. A change of
avatar, emoji or photo, travels as a `prof` message in every conversation, existing ones included, and is
sent again in a conversation when people join it (`conv.profKey`: the version and the number of people it
was sent for); each Echo keeps the latest per person (`conv.profiles`) and shows it instead of the
credential's. A photo is made in the page: the centre square, halved step by step (each step averages
2×2 pixels), 16 colours (median cut, then six k-means rounds, the palette ordered by brightness), written
as a palette PNG; 64 px if it fits in 1.5 KB, else 56, else 48 (a detailed photo: about 1.2 KB at 64 px).
It goes inline in the message: no file server, nothing to renew. The "Photo" tile offers "Take a selfie" (on a
phone: `<input capture="user">`; in the Android app, `EchoAndroid.frontCamera(true)` asks the camera app for
the front camera) or "Choose a photo". Received, it must be a PNG in base64 of
2,800 characters at most. Changed on another of one's own devices: taken here too. Older versions ignore
`prof` (they keep showing the credential's avatar). Test: `web/app/dev/test-avatar.js`.

**Replying.** Swiping a message to the right (touch) answers it, as does "Reply" next to the message under
the mouse (a computer) or in the menu of a long press; the reply carries `re` and shows the quote.

**The menu of a message** (long press, or a tap beside it; on a computer, right click or "⋯" next to the
message under the mouse) is a small card next to the message itself: below it, or above it when there is
no room, on its side (ours on the right), the screen dimmed around the message; a tap beside closes it.
It holds the reactions, then Reply, Copy, Forward, Share, Write privately (groups), Edit, Delete.

**Editing and deleting.** The menu of a message offers, for one's own message once sent, "Edit" and "Delete"; for someone
else's, "Delete" only. Edit puts the text (or the caption) back in the field under an "Editing message"
bar; what was being typed waits aside and comes back once the edit is sent or given up (✕ or Escape).
Sending makes an `edit`: the bubble says "edited" everywhere. Polls and locations are not edited, and a
text never becomes empty. Delete asks "for everyone" (own messages, once sent) or "for me". For everyone
sends `del`: on every device, the author's own included, the message keeps its place and time but loses
its text, file, buttons, reactions and quote, and reads "Message deleted" ("You deleted this message" for
the author); the file goes from the caches. For me removes it from this device only. A received `edit` or
`del` is applied only when its sender is the author: the leaf key the reference names, or another device of
the same person. Older versions ignore `del` (the message stays there). Test: `web/app/dev/test-edit-delete.js`.

**Links, forwarding, search.**
- **Links**: `http(s)://` and `www.` addresses in a text or a caption are clickable (punctuation after an
  address is left out; a closing bracket stays when the address opens one). No preview is ever fetched: it
  would tell the site who reads the conversation, and when. Links open outside Echo (`rel="noopener
  noreferrer"`: the site is not told where the link comes from). An Echo invitation or link opens in Echo.
  A name written with letters of other alphabets (punycode `xn--`, e.g. "аpple.com" with a Cyrillic "а")
  asks first and shows the real name; in Tor mode every link asks first (the site opens outside Tor).
- **Forwarding** (long press → Forward → a conversation): a copy, sent as a new message of the forwarder's,
  marked "Forwarded" (`fw`); the original's author is not named. Texts, files (with their caption) and
  positions (once, never live); not polls, payment requests (the requester would change), invitations, nor
  anything from a strict conversation. A file is fetched, encrypted again under a new key and uploaded
  again: the copy does not depend on the original, and the file servers cannot link the two conversations.
  **Share** hands a text to another app (system share sheet); not from a strict conversation.
- **Search** (magnifier on the list, or long press on a conversation → Search in this conversation): on
  this device only, nothing is sent. Texts, captions, file names, polls and payment requests; case and
  accents ignored ("cafe" finds "Café"); newest first; a result opens the conversation at that message.
- Test: `web/app/dev/test-forward.js`.

**Payment requests (euros).** "+" → "Payment request": amount, reason, account holder's name and IBAN
(remembered on this device if wanted, in the encrypted local store, never sent elsewhere). Echo never
touches the money: the card gives the payer what their own bank needs.
- **Copy**: the IBAN alone, or everything (payee, IBAN, amount, reason).
- **QR code**: the EPC069-12 code (version 002, UTF-8, SEPA credit transfer, no BIC) that banking apps
  scan to fill in a transfer, for paying from another device. "Open my banking app" is not offered:
  there is no common way to hand a transfer to a banking app on the same phone.
- **"I paid"**: the payer's word, shown to the requester ("Léa said they paid"); Echo sees no bank.
  The requester marks the request settled or cancels it.
- **Fake bank details**: the request travels inside MLS, signed by the requester's key, so nobody on the
  way can put another IBAN in it. A request from a person whose previous request (in any conversation)
  named another IBAN shows a warning with the last 4 characters of the old one, asking to check with
  them another way before paying: the case of a stolen phone or account asking to be paid elsewhere.
  The payer's bank then checks the name against the IBAN (verification of payee, mandatory in the euro
  area since October 2025).
- Not edited (deleting for everyone works); a strict conversation's request disappears like its other
  messages. Test: `web/app/dev/test-pay.js` (also reads the QR code back with Chrome's decoder).

### 5.1 Posts

Short publications inside a group, shown together in the "Posts" tab (`web/app/src/posts.js`, screen in
`web/app/social/`). A post is an MLS application message of its group, so it has the encryption, the sender
authentication and the relays of any message, and no server. It is stored apart (`conv.posts`: 30 days, 500 per
group) and adds nothing to the conversation or its unread count. Not in strict conversations.

- **Order**: by date, all groups together; nothing promotes a post, no count is shown.
- **Opinions** are words, with the names of those who gave them. A post folds to one line (still one tap away)
  when 3 members find it aggressive or dubious and they outnumber the other opinions, or when the group's
  admin does. Each app works it out by itself.
- **Sharing** to another of one's groups: only if the author allowed it (off by default). The photo is not
  uploaded again: the new post carries its key. Each reader's app shows a first share at once, a share of a
  share after 1 h, the third after 3 h, and there is no fourth. These delays are a brake, not a guarantee: a
  modified app can ignore them, and nothing proves the original author's name.
- **Deletion follows shares**: the device that shared a post deletes its own share when the original is deleted,
  step by step. It has to be running for that. Copies and screenshots are out of reach.
- **Reports** go to the admin only; other members' apps see that a report about this post exists, not its
  reason. The post is hidden for whoever reported it.
- A version of Echo from before posts ignores them.

Test: `web/app/dev/test-posts.js` (protocol), `web/app/dev/test-posts-ui.js` (the screen).

## 6. Requests to the creator, key renewal

Members never commit: they **ask** the creator, on the control tag.

| Request | Signed (requester's leaf key) over | Effect |
|---|---|---|
| `rekey` | `"oc/v1/rekey|groupId|epoch|leaf|" + KeyPackage` | Remove(leaf) + Add(new KeyPackage, same signature key) |
| `device-add` | `"oc/v1/device-add|groupId|epoch|leaf|wt|wk|" + KeyPackage` | Add of a certified device (§8) |
| `device-remove` | `"oc/v1/device-remove|groupId|epoch|leaf|target"` | Remove of one of one's own devices |
| `leave` | `"oc/v1/leave|groupId|epoch|leaf"` | Leave the group: all leaves of the requesting person are removed |

- Requests are **bound to the epoch**: a request replayed in another epoch is refused.
- The creator's app answers them **on its own** and **batches them**: it waits 2 s per member (15 min at most)
  then makes a single commit for all of them. A request that fails validation does not block the others.
- Renewal: every 24 h per conversation. The creator renews its own path through its
  commits; the others send `rekey` and receive the Welcome, sealed with the control secret of
  the old epoch. A request overtaken by another commit is resent immediately.
- **Nothing lost on the way.** The creator keeps each commit and each Welcome answering a request
  (`conv.kept`) until a relay has accepted it, and sends it again every minute and on wake-up.
- **A member left behind** (it missed a commit: it holds messages of a later epoch it cannot read, and
  its `rekey` requests, sealed with its old control secret, cannot be read by the creator) asks again
  after 2 minutes with `rejoin {kp, wt, wk, sig}`: an MLS message of its old epoch, which the creator
  still decrypts (4 past epochs are kept), signed by its leaf key over the group id, `wt`, `wk` and the
  KeyPackage (`oc/v1/rejoin|…`), at most every 10 minutes and accepted for 2 hours. The creator checks
  that the KeyPackage has the sender's own key and identity, replaces its leaf (Remove + Add) and
  publishes the Welcome on `wt`, sealed with `wk` and signed by the creator (`request-welcome`).

### 6.1 Handing a group over

The admin can hand the group over to another member (to a person: their device heard from last, else their
first one), and then leave it if it wants to (an admin cannot leave otherwise).

- **One commit.** The hand-over is an ordinary commit of the admin, with nothing else in it, carrying in
  its MLS authenticated data `seal(ctl secret of the epoch, "admin", {l, k, s})`: the new admin's leaf
  `l`, its signature key `k`, and a **certificate** `s` = the old admin's signature over
  `"oc/v1/admin|groupId|k"`. Sealed, so relays learn nothing (the authenticated data of an MLS private
  message is not encrypted). Every member applies it with the commit itself: from the next epoch on, only
  leaf `l` commits. A member checks that leaf `l` holds `k` after the commit and that `s` verifies under
  the old admin's key; otherwise it ignores the hand-over.
- **After.** The new admin makes a first commit of its own (new path keys, and an epoch where members ask
  it again: requests sent to the old admin are dropped with the hand-over and asked again, like after any
  commit). What it had asked for itself (its devices) it now does itself. The old admin's invitations still
  waiting for the group stop working (they name its key).
- **Newcomers.** An invitation's signed metadata gives the admin's leaf (`a`); the invitee checks that this
  leaf holds the key whose fingerprint is in the link. Welcomes answering requests carry `a` and the
  chain of certificates `c`: a device that does not know the current admin (a new linked device whose
  archive named an earlier one, a member that fell behind across a hand-over) follows the certificates
  from the admin it knows, and checks that the Welcome is signed by the last one and that it sits at leaf
  `a`. Limit: a member that fell behind trusts the chain it is shown, so a former admin could lead it into
  a copy of the group of its own; members in step are not affected.
- Test: `web/app/dev/test-handover.js` (Deno, local relay); the screens in `test-group-member.js`.

Messages **sent later** are not a protocol message: the sending app keeps them (`conv.scheduled`) and
sends them at the chosen time, or as soon as it is open again. **Voice messages** are files
(`audio/webm` or `audio/mp4`) with `voice: true` and their duration `dur`.

## 7. Files

- Each file is encrypted with an AES-256-GCM key drawn for it alone, then uploaded (throwaway Nostr
  signature, BUD-01/02) to the Blossom servers; sending does not wait for the slowest server
  (3 s after the first one that accepts). Up to 1 MB: two copies, and a server that fails or refuses is
  replaced by the next of the list; above: one copy. `tools/file-servers.js` checks that each still accepts.
- The MLS message carries `{x: sha256 of the ciphertext, k, iv, urls, size, name, mime, w, h, thumb}`; URLs
  are limited to known servers, the MIME type to a list (never SVG), the thumbnail to `data:image/jpeg`.
- On download: reading bounded to the announced size, SHA-256 check, then decryption.
- Photos scaled down to 1600 px (JPEG 0.82) with a 160 px thumbnail. Maximum size: 20 MB.
- **Viewing.** A tap on a photo, or "Play the video", opens it large over the conversation (kept out of the
  screen's re-renders, so a message arriving does not restart a video), with "Download" (in the Android
  app: "Open with…", the phone's apps); a tap beside it, the close button, Escape or Android's back close
  it. Another file opens in one tap: in the Android app, its decrypted bytes go through the bridge in
  512 KB pieces (`fileStart`, `fileChunk`, `fileOpen`) into Echo's cache (`cache/open`, an hour at most),
  served by `CameraFiles` to the app the person picks (a PDF reader…), read permission granted for that
  URI only; on a computer, a PDF or a text opens in a new tab; elsewhere it is saved. Test:
  `web/app/dev/test-open-file.js`.

## 8. Linked devices

1. The new device displays a QR: `#l=` + `{v, s: secret, k: ECDH P-256 public key, d: name}`.
2. The existing device (which scanned it, hence has the right QR) draws an ephemeral ECDH key; the channel key
   is `HKDF(ECDH ‖ s, "oc/v1/link/key")`. A linking code (derived from this key) is shown on both sides.
3. For each conversation, it builds a KeyPackage for the new device (in the conversation's suite) whose
   identity carries `o` = its own leaf key in hex (Ed25519) or the SHA-256 of it (ML-DSA-65, whose keys are
   1,952 bytes) and `c` = signature `"oc/v1/device|groupId|device key"`, then
   asks the creator to add it (`device-add`), or adds it itself if it is the creator.
4. It sends the history and the device's keys in an **encrypted archive** uploaded to Blossom;
   the archive key goes through the channel.
5. Each member checks the certificate: a certified device is displayed as its owner.
6. The new device **sends nothing** to the other one until the user has confirmed that the two
   linking codes are identical (otherwise a third party who saw the QR could impersonate the other device).
7. The existing device shows the linking code as soon as the channel is open (right after its hello), and
   builds and sends the conversations meanwhile ("Sending the history…", then how many went): the code
   is there to compare while the computer asks "Same code?", not only once everything has been sent.
8. **Contacts.** The Echo app sends the phone's address book (`[{name, tels, emails}]`) to each linked
   device whose code was confirmed, in an encrypted file like the history (`{t: "book", a}` in the
   channel), and again whenever the contacts it reads have changed (`link.bookSig`: the SHA-256 of what
   was sent last). A browser takes it as its contacts (a computer's browser cannot read any) and says
   where they come from; the app ignores it and keeps reading its own phone's. Unlinking sends
   `{t: "unlinked"}`: the other device drops the contacts that came from it. Test:
   `web/app/dev/test-link-book.js`.

## 9. Bots

- A bot is an ordinary client whose MLS identity carries `b = {d: description, op: operator, cmds: [{c, d}]}`.
  All members see it: a "bot" badge, a system message when it joins a group.
- Its **link is reusable** (version 3): each person who opens it gets their own 1:1
  conversation. All are created with the same signature key, the one whose fingerprint is in the link.
  Clients do not treat Welcomes intended for others as an interception.
- A bot joins a group like a contact: the creator sends it the invitation in their 1:1, and the
  bot accepts it.
- Buttons are `card` messages, polls are updated through `edit`, presses are `press` messages.
- **One key per suite.** A bot link made now is post-quantum (byte `5`); a bot link made before keeps
  its Ed25519 key (byte `3`). A bot added to a conversation of the other suite uses a second stable key,
  made once for that suite (`botKey`); `client.botFingerprints()` lists both and the kit prints both in
  the `echo-bots.json` snippet.
- **Operator check.** A bot uses one signature key per suite for all its leaves (the key of its link for
  the link's suite). Its
  fingerprint is `b64url(SHA-256(signature public key)[0..16])`, the `f` of its link. If `op` is a
  domain, the app can fetch (on the user's tap only, no credentials, no referrer, no redirect)
  `https://<op>/.well-known/echo-bots.json` = `{"bots": [{"name", "fingerprint"}]}`; the bot is shown
  as verified on that device if its fingerprint is listed. Results are stored locally (`botChecks`).
- **Control.** Blocking a bot (`conv.blocked`) drops its application messages locally. The creator
  removes a person with one commit that removes all their leaves (devices included).
- The bot kit (`bots/kit/mod.js`) runs the same `proto.js` in Deno with file storage. See [bots.md](bots.md).

## 10. Local storage

IndexedDB `opencontact-<profile>`. Each value is encrypted with AES-256-GCM under a random data
key (the value's name is bound as associated data). The data key is wrapped:
- "device" mode (default): by a **non-extractable** WebCrypto key specific to the browser;
- "passcode" mode: by a key derived from the passcode (PBKDF2-SHA-256, 600,000 iterations); the app starts locked.

Preferences (notifications, preview, read receipts) are in the same database.

## 11. Code integrity

- `tools/oc_manifest.py` writes `manifest.json`: the SHA-256 of each served file (except `sw.js`,
  `manifest.*`, `dev/`, `*.md`) and an increasing `seq` number; with `--sign`, an Ed25519 signature
  (`manifest.sig`) by the release key, kept outside the repository.
- `sw.js` (service worker) only serves a file if its hash matches the pinned manifest; it
  pins the version on first use (or the inviter's version via `&c=`).
- A new **signed** version with a higher `seq` is accepted without asking; an unsigned
  version asks for the user's consent; a rollback to an earlier version is refused.
- `index.html` and `boot.js` are verified too; a strict CSP policy forbids any inline script or
  style and limits connections to the relays and file servers.
- `sw.js` itself is fetched by the browser outside of this check: it is the root of trust.

### Installing and updating (PWA)

- Echo is installable as an app (PWA): `app.webmanifest` (standalone, PNG icons 192/512, maskable icon for
  Android, `apple-touch-icon` for iPhone/iPad, generated by `tools/app_icons.py`). Chrome, Edge and Android
  offer their own install prompt, shown by Echo's Install button; elsewhere Echo shows the steps
  (Safari: Share › Add to Home Screen). Installed, it opens without the browser around it, and the browser
  is less inclined to evict its data.
- Anyone using Echo in a browser tab sees a standing bar at the top inviting them to install it (not
  dismissible), from the moment they have a profile.
- Updates work the same installed or not: every launch is a navigation, the service worker fetches the
  release manifest and moves to a newer signed release by itself (`skipWaiting`, `clients.claim`). An app
  left open for days asks the service worker for the current release when it comes back to the
  foreground and every 6 hours (and checks `sw.js` itself); if a newer release is there, a bar offers to
  restart into it.

### What's new, and messages from the project

- **What's new.** `web/app/src/whatsnew.js` holds a few lines per version, in the seven languages. The app shows
  the newest entry once after an update (`prefs.newsSeen`), never to someone who started using Echo after it, and
  all of them under Profile and settings. `tools/changelog.js` writes `CHANGELOG.md` and the README's "What's new"
  from the same text; the test suite fails if they differ.
- **Notices** (`web/app/src/notice.js`): a short message to everyone who uses Echo, for what cannot wait. It is an
  ordinary event on the default relays. Apps ask for the events of one author only, so that others cannot bury it,
  and show it only with a valid ML-DSA-87 signature by the update key (context `echo-notice`), for 30 days at
  most. A later one replaces it, an empty one withdraws it. Plain text in a card: no clickable link, no system
  notification, no reading receipt. Bots do not ask for notices, and Tor mode in Tor Browser (onion relays only)
  does not receive them. Sent with `tools/notice.js`. Asking for them tells a relay that this address uses Echo,
  which the kind of Echo's events already tells it.

## 12. Languages

All user-visible text goes through `t(key, params)` (`web/app/src/i18n.js`). English (`src/i18n/en.js`,
the source, with notes for translators) and German, Dutch, French, Spanish, Italian and Simplified
Chinese (`de`, `nl`, `fr`, `es`, `it`, `zh`); a missing key falls back to English. Values may hold
`{placeholders}` and plural forms chosen with `Intl.PluralRules`. The language comes from the setting
(Profile and settings), else from the browser. System lines stored in a conversation keep their key and
parameters, so they follow the current language. `boot.js` carries its own small dictionary (it runs
before the app is loaded and verified). SMS texts are folded to the GSM-7 alphabet where possible
(accents removed, emoji dropped); other scripts are kept. `web/app/dev/i18n-check.js <lang>` checks a
translation against the English source (keys, placeholders, plural forms).

### Themes and look

- Four colour themes (Prairie, Pop, Jardin, Terrasse), each light and dark; the person picks one in
  Settings › Appearance, light/dark follows the system unless overridden. Only colours differ: one set of
  components for all four. Default: Prairie.
- `tools/tokens.py` is the single source of every colour value. It checks contrast (WCAG AA 4.5:1 for
  text, 3:1 for marks, for every theme, scheme, Prairie hue and name colour) and generates
  `web/app/themes.css`; it fails if a check fails. `app.css` uses semantic tokens only (no colour value).
- `foundations.css`: type scale, spacing, radii, elevation, motion, reduced-motion and forced-colors rules.
  Font: Figtree (SIL OFL), one 20 KB variable file; Chinese uses system fonts.
- `theme.js` runs in `<head>` before anything is drawn: it sets `data-theme` and `data-scheme` on `<html>`
  (theme and mode stored in `localStorage`, on this device only, readable before unlocking) and the
  browser's `theme-color`.
- Prairie gives each conversation a hue (cornflower, poppy, buttercup, sage, lavender, sea) from a hash of
  its relay tag, so it is the same on every device of every member without syncing; a person can choose
  another one (stored in the encrypted preferences). `data-hue` is set on the conversation's screen, its
  sheets and its avatar in the list.
- Appearance (Settings › Appearance): on top of the theme and light/dark, an **accent colour** (10, or one
  colour per conversation as before: `data-accent` on the root, overriding the Prairie hues), a **chat
  wallpaper** (8, "auto" = the one that goes with the theme, or none: `data-wall`), **coloured or discreet
  bubbles** (`data-bubbles="plain"`: my messages on a neutral surface) and the **text size** (root font
  size, everything is in rem). Kept with the theme in `localStorage` and applied by `theme.js` before the
  first paint. Accents and wallpapers are generated by `tools/tokens.py` with the same contrast checks
  as the themes (text on bubble 4.5, accent on every theme's background 4.5, ticks 3). A wallpaper is a
  4-colour gradient under a doodle pattern (`img/doodles.svg`, 28 KB, built by `tools/doodles.py` from
  Lucide drawings) used as a CSS mask: the doodles take the wallpaper's darker shade in light, and the
  gradient itself on a near-black ground in dark. Day separators and system lines get their own ground.
- Icons: a subset of Lucide (ISC), one SVG sprite built by `tools/icons.py`, plus the seal (two symbols,
  coloured by `--seal` and `--on-seal`). Emoji are only for people's content.

Dates, times and numbers follow the person's region, not only the interface language: the browser's
first locale in that language (`fr-CA`, `en-GB`…); English without a region on a device in a European time
zone uses `en-GB` (24 h, day before month). The clock can be set to automatic, 24 h or 12 h.

## 13. Tests

All checks in one command: `tools/test-all.sh` (quick: languages, contrast, contact cards, sending
with a slow relay, zero wait, strict mode, bots, notifications, post-quantum, browser selftest, QR
scanner, invitation from a computer, the Android-browser start and the move from the browser to the app in headless Chrome; about 3 minutes) or
`tools/test-all.sh full` (adds the 14-person post-quantum group, the HTTP bridge with a Python bot, and
Tor mode when `TOR_SOCKS_PORT` points to a running Tor). GitHub Actions runs the quick suite at every
push (`.github/workflows/tests.yml`). The suite runs against a local relay (`tools/test-relay.js`: signatures checked, events kept
in memory, ephemeral kinds live only, NIP-40 expiration, 131,072-byte message limit like strfry, one
relay per path) reached through `OC_TEST_RELAY`; the browser tests get the same address injected by the
test driver. Public relays rate-limit, then block, an address that sends bursts of test traffic (it
happened to our test network on December 8, 2026): `PUBLIC=1 tools/test-all.sh` uses them, rarely, as
a check before a release. Mozilla's push service and the public file servers are still used, lightly.

On Android (not in the runner, they need a device): `web/app/dev/test-transfer-android.js` (browser to
app, on a phone whose browser exposes DevTools) and `web/app/dev/test-contacts-android.js` (the contacts
flow, emulator or phone).


- `web/app/dev/selftest.html` (browser, public relays): invitation, first message, offline
  catch-up, refusal of a second use, three-person group, hostile member, commit from a non-creator, key
  renewal, batched requests, files, interceptor, linked devices (including the QR spy),
  receipts, reactions, replies. Served locally only.
- `bots/test-bots.js` and `bots/test-bridge.js` (Deno): bot link, commands, buttons, editing,
  second user, adding to a group, HTTP bridge with a Python bot.
- `web/app/dev/test-strict.js` (Deno, public relays): strict privacy mode.
- `web/app/dev/test-tor.js` (Deno, through Tor): Tor mode with the onion relays.
- `web/app/dev/test-tor-mixed.js` (Deno, local relay, onion relays routed to it): which relays the app in Tor mode, Tor Browser and an ordinary browser use, who can answer whom, and conversations of the other network waiting (not watched, nothing sent) until the mode changes back
- `web/app/dev/test-pq.js`, `test-pq-big.js` (Deno, public relays): post-quantum signatures, and a 14-person post-quantum group.
- `web/app/dev/test-push.js` (Deno, Mozilla's push service): notifications when the app is closed.
- `web/app/dev/test-pq.js` (Deno, public relays and file servers): post-quantum suite for a new 1:1 and
  group, messages both ways, key renewals, safety code, old-format links and an Ed25519 conversation
  next to it, linked device certified with ML-DSA, size limit of post-quantum groups.
- `web/app/dev/test-dm-invite.js` (Deno, local relay): private invitation to a group member, the other
  member's device sees nothing, zero-wait 1:1, a box sealed for an old key asked again, a box replayed
  by another member refused.
- `web/app/dev/test-group-pic.js` (Deno, local relay): a group's picture, sent again to people who join
- `web/app/dev/test-rename.js` (Deno, local relay): renaming a group (its creator only, for everyone) and a 1:1 (on one's device only)
- `web/app/dev/test-handover.js` (Deno, local relay): handing a group over (one commit everyone applies), a member that missed it following the certificates, the new admin adding, renewing keys and removing, handing over and leaving, a former admin's commit ignored
  later, changed, refused from a member who did not create the group, removed.
- `formal/`: ProVerif models (see security.md).

## 14. Cryptography reference

Every primitive used by Echo, where it is used and with which parameters. All randomness comes from
the browser's CSPRNG (`crypto.getRandomValues`, also used by the libraries). Domain separation: every
signature, hash and derivation made by Echo itself (outside MLS) starts with a label `oc/v1/<purpose>`.

### 14.1 Conversations: MLS

| | |
|---|---|
| Protocol | MLS, RFC 9420 (ts-mls 2.0.0; ML-DSA from @noble/post-quantum 0.7.1) |
| Ciphersuite | conversations created now: `MLS_256_XWING_AES256GCM_SHA256_MLDSA65` (0xF017); created before (and groups made with `{ pq: false }`): `MLS_256_XWING_AES128GCM_SHA256_Ed25519`. Fixed for the life of a conversation |
| Key encapsulation (HPKE) | **X-Wing** (draft-connolly-cfrg-xwing-kem): **ML-KEM-768** (FIPS 203) combined with **X25519**, outputs bound with SHA3-256. Secure as long as *either* ML-KEM-768 or X25519 holds |
| Message encryption | AES-256-GCM (post-quantum suite) or AES-128-GCM (Ed25519 suite); MLS secret tree, one key and nonce per message and sender |
| Hash, key schedule | SHA-256, HKDF-SHA-256 (RFC 5869) |
| Signatures | **ML-DSA-65** (FIPS 204, NIST category 3; 1,952-byte public key, 3,309-byte signature) or Ed25519 (RFC 8032) in older conversations: leaf nodes, KeyPackages, commits, every message (MLS `FramedContent`) |
| Sizes (ML-DSA-65 vs Ed25519) | KeyPackage 11.2 KB vs 2.8 KB; text message 3.5 KB vs 0.33 KB; Welcome of a 1:1 18 KB vs 4.4 KB, then about +7 KB vs +1.6 KB per member; relay events are base64 (×4/3, ×16/9 for a sealed Welcome). Limits in §4 |
| Forward secrecy | each message key is deleted once used; out-of-order tolerance: 10 generations, 4 epochs (ts-mls default), then deleted |
| Post-compromise security | every member's keys renewed every 24 h (§6) and on every membership change |
| Padding | MLS plaintexts padded to at least 256 bytes (longer messages reveal their length) |

The MLS group itself provides: confidentiality and integrity of every message, authentication of the
sender inside the group, agreement of all members on the membership (the safety code is derived from it).

### 14.2 Invitations and rendezvous

| Element | Construction |
|---|---|
| Link secret `s` | 16 random bytes (128 bits), in the link fragment only (never sent to a server by the browser) |
| Inviter fingerprint `f` | `SHA-256(MLS signature public key)[0..16]`, base64url (128 bits); the key is ML-DSA-65 (or Ed25519, by the link's first byte) |
| Rendezvous tags | `HKDF-SHA-256(ikm = s, salt = 0³², info = "oc/v1/tag/<hello|join|welcome>")`, 16 bytes |
| Sealed rendezvous payloads | AES-256-GCM, key `HKDF-SHA-256(s, info = "oc/v1/key/<label>")`, random 96-bit IV |
| Welcome back (zero wait) | signed by the invitee's leaf key over `"oc/v1/welcome-back|<join tag>|sha256(w)|n"`; the inviter checks it is leaf 0 of a 2-member group where it is leaf 1 |
| Presentation (`hello`), Welcome, refusal | signed with ML-DSA-65 (or Ed25519, as the link says) by the key whose fingerprint is `f`; the invitee checks the fingerprint, the signature, and that the group's suite is the link's |
| Private invitation to a group member | HPKE (RFC 9180, base mode) in the group's suite (X-Wing KEM), to the recipient leaf's encryption key; info `"oc/v1/dm-invite|<group id>|<sender leaf key>|<recipient leaf key>"`, empty AAD; carried inside the group's MLS messages |
| Control channel of a group (requests to the creator) | key = MLS exporter `MLS-Exporter("oc/v1/ctl", "", 32)` of the current epoch (post-quantum like MLS); sealed as above; tag = `SHA-256("oc/v1/ctl|" ‖ conversation tag)[0..16]` |

### 14.3 Linked devices

| Element | Construction |
|---|---|
| QR offer | random secret `s` (16 bytes) + ephemeral **ECDH P-256** public key of the new device (WebCrypto) |
| Channel key | `HKDF-SHA-256(ECDH(P-256) ‖ s, info = "oc/v1/link/key")`; messages AES-256-GCM |
| Linking code | `HKDF(channel key, "oc/v1/link/code")` shown as 2 × 4 digits on both screens; nothing is shared before the user confirms they match, and the new device opens nothing it received (conversations, history, contacts, invitations, not even the name) before that: kept in `link.held`, dropped if the codes differ. Only the move from this phone's browser to the app (`sameDevice`, no QR code) takes it at once |
| History archive check | each message of the history keeps only the fields the app knows, each checked (`cleanArchived`) |
| Welcome for a device or a key renewal | signed by the group's admin (`oc/v1/request-welcome|<group id>|<SHA-256 of the Welcome>`) and checked before joining: every member knows the control secret, and a Welcome's own signature may come from any member |
| Hand-over of a group | in the commit's authenticated data, sealed with the control secret: new admin's leaf and key, certificate = old admin's signature over `oc/v1/admin|<group id>|<new key>` |
| History archive | encrypted like a file (§14.5); its key only travels in the channel |
| Contacts | the phone's address book, encrypted like a file (§14.5), its key in the channel; sent again only when it changed |
| Device certificate | signature by the owner's leaf key, in the conversation's suite (ML-DSA-65 or Ed25519), over `oc/v1/device|<group id>|<device key>`, checked by every member |

### 14.4 Safety code

`SHA-256("oc/v1/safety|<group id>|" ‖ sorted person keys joined by "|")`, the keys being the people's MLS
signature keys in hex (ML-DSA-65 or Ed25519, as the conversation). Shown as 10 emojis from a list
of 64 (60 bits) or 20 digits (5 × 4 digits, from the same digest). A device counts as its owner, so
linking a device does not change the code.

### 14.5 Files

| | |
|---|---|
| Encryption | AES-256-GCM, a fresh random 32-byte key and 96-bit IV per file |
| Integrity | SHA-256 of the ciphertext (Blossom content address), checked before decrypting |
| Key distribution | key, IV and hash travel inside the MLS message that announces the file |

### 14.6 Local storage

| Mode | Construction |
|---|---|
| Device (default) | data key AES-256-GCM wrapped by a **non-extractable** WebCrypto key kept by the browser |
| Passcode | key-wrapping key from **PBKDF2-SHA-256, 600,000 iterations**, 16-byte random salt |
| Every record | AES-256-GCM, random 96-bit IV, the record's name as additional authenticated data (records cannot be swapped) |

### 14.7 Transport and code integrity

| Element | Construction |
|---|---|
| Nostr events | BIP-340 Schnorr signatures on secp256k1, with a **fresh throw-away key per event** (no identity on relays); event id = SHA-256 of the serialized event. These signatures only satisfy the relays: security never relies on them |
| Relay connections | TLS (WebSocket `wss://`), with the browser's certificate checks |
| Application files | SHA-256 of every file listed in `manifest.json` |
| Releases | `manifest.json` signed with **Ed25519** (release key pinned in `sw.js`), monotonic sequence number, rollback refused |
| Bot operator check | HTTPS fetch of `/.well-known/echo-bots.json`, fingerprint as in §14.2 |

### 14.8 Post-quantum status

| Property | Status |
|---|---|
| Confidentiality of messages, against "store now, decrypt later" | **post-quantum** (X-Wing hybrid KEM + AES; every message key derives from the MLS key schedule) |
| Confidentiality of files | **post-quantum** (AES-256 key carried inside MLS) |
| Confidentiality of the invitation rendezvous | symmetric only, from the 128-bit link secret: post-quantum as long as the link itself is not intercepted |
| Confidentiality of the linking channel | P-256 ECDH **mixed with** the QR secret, which only travels optically: recording the network traffic is not enough |
| Authentication in conversations created now (MLS signatures, invitations, requests to the creator, device certificates, safety code keys, bot keys) | **post-quantum**: ML-DSA-65 (FIPS 204), suite `MLS_256_XWING_AES256GCM_SHA256_MLDSA65`. Pure ML-DSA, not a hybrid with Ed25519: it rests on ML-DSA alone |
| Authentication in conversations created before (and groups made with `{ pq: false }`) | **classical** (Ed25519). A future quantum computer cannot use this to decrypt past messages, but once one exists it could impersonate in real time. A conversation keeps its suite: starting a new one moves to ML-DSA |
| Release signature (`manifest.json`) | **classical** (Ed25519, key pinned in `sw.js`); to migrate before quantum computers exist |
| Message encryption inside MLS | AES-256-GCM in post-quantum conversations; AES-128-GCM (NIST category 1, Grover's algorithm does not make it practical) in older ones |
| Size | big events (over 100 KB) go through the file servers as encrypted files (§4): no group size limit, except in Tor Browser (9 people) |

### 14.9 What observers can see (metadata)

- **Relays** see: the IP address of each device, when it publishes and reads, the size of each event
  (MLS padding to 256 bytes minimum), and the conversation tag. A conversation's tag is random but
  **stable**, so a relay can tell that events belong to the same conversation, without knowing who is in
  it or what it says. Event signatures use throw-away keys: they do not link conversations together.
- **File servers** see the IP address of whoever uploads or downloads an encrypted file, its size and time.
- **The link carrier** (SMS, email operator, WhatsApp or Signal) sees the invitation text and the link: the inviter's first
  name, and the link secret. Whoever holds the link can read the first message and answer in the
  contact's place (detected, see security.md). The first message itself is not in the link.
- Nobody outside a conversation sees names, avatars, membership, messages, reactions or files.
- **Group members' devices** see that a member sent a private invitation to another member (who to whom,
  when), never what it holds: the app shows it to the recipient only.
- Hiding IP addresses and timing is the goal of the planned strict privacy mode ([roadmap.md](roadmap.md)).

### 14.10 Strict privacy mode (1:1, first version)

| Element | Construction |
|---|---|
| Agreement | control payload `strict {on, ttl}`; active when both people sent `on: true`, inactive when both sent `on: false`. One side alone changes nothing; every change is a system line on both sides |
| Ephemeral messages | content payloads carry `x` = 60, 300 or 600 s. Each device starts the countdown when the message is displayed (the sender's copy: when the read receipt arrives); never displayed: erased after 24 h |
| Erasing | the message, its local file copy and its decrypted data in memory are deleted; a `gone {to: [refs]}` control message makes every other device of both people erase it too; then the keys are renewed (MLS commit) |
| Online-only delivery | content messages are published as **ephemeral events (kind 21445)**: relays forward them to connected readers and do not store them. The relay's timestamp is not authenticated (a relay could sign a kept event again later): a message whose sender's time, inside the encryption, is more than 20 s + 2 min old is not shown. Without a delivery receipt within 20 s the message is marked "not delivered" and can be sent again. Some relays still replay ephemeral events to a later subscription (seen with relay.primal.net, about 15 s later): a receiving device drops any ephemeral event older than that 20 s window, so a message marked "not delivered" never shows up afterwards (assumes clocks agree within a few seconds). Control messages (agreement, receipts, `gone`) stay regular events so that they reach devices that were offline; they carry no content |
| Key retention | ts-mls keeps the keys of skipped generations (10) and the secret trees of the last 4 epochs, for late messages. In a strict conversation (and for 20 minutes after it is turned off) each device drops them 10 minutes after first keeping them (`purgeStrictKeys`, every 30 s): a copy of an ephemeral message that a relay kept cannot be decrypted later from a device that missed it. 10 minutes leaves room for stored control messages arriving out of order and for a member left behind asking to rejoin |

Tested end to end over the public relays (`web/app/dev/test-strict.js`): agreement by both, erasing on
both sides followed by a new epoch, an offline device that reconnects and asks the relays again receives
nothing, resending once online, turning off by both.

### 14.11 Tor mode

| Element | Construction |
|---|---|
| Setting | app-wide, in Profile and settings; stored in the encrypted preferences; Echo reloads to apply it |
| Relays | in a browser (Tor Browser), only `ONION_RELAYS` (bitcoiner.social and nostr.girino.org onion services, `ws://…onion`): no other relay is contacted. An `.onion` name does not resolve outside Tor (browsers refuse to look it up), so outside Tor Browser nothing connects rather than leaking. In the Android app (`torProxied`: `OC_TOR_PROXIED`, set by `boot.js` from `EchoAndroid.torState()`, "proxied" only once the WebView's proxy to Tor is set), the onion relays **and** `DEFAULT_RELAYS`, reached through Tor |
| Links | the relay bitmask of a link has two more bits for the onion relays; a link made in Tor mode names only them in a browser, both kinds in the Android app |
| Mixing | `networkMismatch`: outside Tor mode an invitation needs an ordinary relay (else "needsTor"); in Tor Browser an onion one (else "needsClearnet": answering would leave Tor); the Android app in Tor mode answers any. The landing page explains which browser to use |
| Networks | each conversation, invitation and join stores the network it was made on (`net`: "tor" or "clear"; for older ones, onion relays only means "tor"). Only those of the current network are subscribed (`resubscribe`); the tags of the others are in `offTags`, and the pool's `publish`/`publishAny` send nothing carrying one (`offNetEvent`); key maintenance and request batches skip them; the conversation shows why it waits instead of the composer. So one connection never carries a conversation of each network |
| Off in Tor mode | files, photos and voice messages (file servers are outside Tor), the bot operator check (an ordinary web request) |
| Encryption | unchanged: the relay connection is `ws://` but carries only MLS ciphertext, inside Tor's own encryption to the onion service |

**In the Android app**, Tor runs inside Echo: tor-android 0.4.9.18.1 (the Tor Project's tor 0.4.9.18 built for
Android by the Guardian Project; `android/libs`, checked by `tools/audit.py` against the published, signed
package). With Tor mode on, the app starts Tor before loading the page (a native "Connecting to the Tor
network…" screen, at most 15 s, then the page shows, connected to nothing until Tor is ready), and sets the
WebView's proxy to Tor's SOCKS port (androidx.webkit `ProxyController`), so every request of the page goes
through Tor, names resolved by Tor. The WebView refuses onion addresses even through a proxy, so the page's
WebSockets to the onion relays are opened by the app (`OnionSocket.java`, ws://<56 chars>.onion only, through
Tor's SOCKS port), and nostr.js uses them through `OC_ONION_WS`. Files, photos and voice messages work, through
Tor to the file servers; the app's update check goes through Tor's HTTP tunnel; push wake-ups and calls stay
off. Data stays on the phone (unlike Tor Browser). Since December 14, 2026 the page also uses the ordinary
relays through Tor (see the table): Tor mode in the app no longer depends on the two onion relays, and
people outside Tor mode can answer its invitations. Tested on two phones (December 2026): page traffic seen
from a Tor exit node (Tor Project's list), both onion relays reached, a 1:1 started in Tor mode, messages both
ways, a file sent and decrypted through Tor; first start on 4G about 2 minutes (directory download), then a
few seconds. Each onion relay was checked (December 2026) with Echo's event kinds: both accept them, one at times
refused events from keys outside its web of trust; bitcoiner.social (strfry) refuses events over 64 KB,
so in Tor mode bigger events go through a file sooner (60 KB instead of 100 KB). None of the other
published onion relays was alive and free.

Tested through the real Tor network (`web/app/dev/test-tor.js`, with Tor Browser's `tor` binary and a local
forwarder, since Deno has no SOCKS for WebSocket): onion relays only, mixing refused both ways, invitation,
first message and reply, strict mode with an ephemeral message.

### 14.12 Notifications when the app is closed (Web Push, UnifiedPush)

| Element | Construction |
|---|---|
| Subscription | each device subscribes to its browser's push service (Google, Mozilla, Apple…) with **its own VAPID key pair** (ECDSA P-256), `userVisibleOnly` |
| Sharing | the device gives `{endpoint, VAPID public key, VAPID private key, forwarder}` to each conversation in an MLS control message `push` (and `push {off}` to withdraw it). Endpoints are only accepted for known push services; the forwarder only from the release's fixed list |
| Wake-up | after a message is sent, the sender's app signs a VAPID JWT (ES256, 12 h) and sends a Web Push **with no payload** to each other device of the conversation, at most once per device every 30 s |
| Route | Mozilla's push service accepts requests from web pages: direct. Google FCM and Apple do not (no CORS): through the forwarder `https://elixirecho.org/push` (`tools/push-forwarder.js`, Node or Deno, a user service on the web server behind nginx, `tools/server/`; stateless, no logs, nothing about the sender passed on, push-service allowlist, 5 s per endpoint) |
| Display | the service worker shows "New message" (in the interface language) unless Echo is on screen; tapping it opens Echo |
| Invitations | the conversation starts only once the inviter's Echo has opened after the invitee joined. So the sealed first message of an invitation (`hello`, on the relays, not in the link: the SMS keeps its length) carries the inviting device's address as `w`; the invitee's app checks it like any address and wakes that device once, right after publishing its join (TTL 7 days). What the invitee writes meanwhile is kept on its device and sent when the conversation opens |
| Choices (Settings → Notifications) | what a message's notification shows: everything (who and the start of the text, default), who only, discreet ("Echo · New message"), nothing; on the lock screen (Android app): as elsewhere, discreet (Android's public version), nothing; calls: ring full screen (default in the app), ring with a notification, silent (shown, never rung), only while Echo is open (in a browser: ring or silent). A conversation can be muted for 1 h, 8 h or always: no notification, no ringing. The app keeps the three choices for when the page is not running (`notifyPrefs`); while Echo is closed, a wake-up is empty, so it can only show "New message". Test: `web/app/dev/test-notify-settings.js` |
| Not sent | in strict conversations (online-only) and in Tor mode (no address in invitations made in Tor mode, no wake-up from a device in Tor mode) |

Tested with Mozilla's real push service (`web/app/dev/test-push.js`, a minimal autopush client standing in for
Firefox): direct wake-up, wake-up through the forwarder, none in strict mode, address withdrawn, an
invitee's join waking the inviter once (address not in the link).

**Android app: UnifiedPush.** A WebView has no Web Push, so the app uses the phone's UnifiedPush
distributor (ntfy, built into /e/OS as `foundation.e.ntfy`; on other phones the app suggests installing
ntfy). The connector is written without a library (`android/.../Push.java`, spec AND_3): REGISTER with a
random token and the device's VAPID public key, the app identified by shared identity (Android 14+, the app's minimum), plus the older `application` extra that ntfy 1.17 still needs; the distributor answers
NEW_ENDPOINT, then delivers MESSAGE broadcasts (acknowledged with MESSAGE_ACK); a small service answers
RAISE_TO_FOREGROUND. UnifiedPush only carries encrypted messages of 1 to 4096 bytes, so the address the
app gives also has RFC 8291 keys (`k`: P-256 public key, `a`: 16-byte auth secret) and senders encrypt a
`{}` wake-up (aes128gcm, 105 bytes; `web/app/dev/test-webpush.js` matches the RFC's test vector byte for
byte). Senders post it straight to the push server (both take requests from web pages), which must be on
the release's list: `ntfy.sh` and `push.murena.com` (the default server of /e/OS's ntfy), so a contact can
never make your Echo contact a server of theirs. Android shows one "New message" per message (the page,
while it still runs, posts the conversation's own notification instead). Tested on a Pixel 5 with /e/OS, on Android 13 (PendingIntent) and, after the update to /e/OS 4.4.2,
Android 16 (shared identity): `web/app/dev/test-push-android.js`.

**Notifications that say something, app closed (Android).** A wake-up is empty on purpose, so the app,
when its page is not running, first shows "New message" (the fallback), then runs the page unseen: an
expedited job (`CheckJob.now`; Android 14+ lets an app start one from the background, unlike a foreground
service, which a real test refused) loads the page with `#bg` in an off-screen WebView (`BgPage`, its own
minimal bridge, 45 s at most). The page draws nothing, waits until every connected relay has sent what it
kept (EOSE, 15 s at most) and everything received is processed, saves, posts the real notifications through
the bridge (they replace the generic one: "Alice · text", "Echo · New message" at the discreet level, as the
person chose), then calls `bgDone()`. Locked by a passcode: nothing decrypted, the generic one stays. Never two
pages on the same data: opening Echo stops a background page first (`echoBgStop()`: saved, then destroyed).
Not in Tor mode. **Without a UnifiedPush distributor** (most Android phones: no ntfy, and no Google push by
decision), the same unseen page runs every 10 minutes (one-shot jobs chained, `CheckJob`, any network; Android
groups them when the phone sleeps), once notifications are allowed in Echo. Events notify too, not only
messages: someone joined a group ("Family · Carol joined the group."), someone accepted our invitation
("Dave accepted your invitation"). Tests: `web/app/dev/test-bg-notify.js` (the page, its Android bridge
stubbed); the Android side checked in an emulator (wake-up → job → page → done in 17 s; opening Echo during a
run stops it first).

### 14.13 Calls (1:1, peer to peer)

| Element | Construction |
|---|---|
| Media | WebRTC, straight between the two browsers (no media server), encrypted by DTLS-SRTP |
| Signalling | MLS control messages `call {k: offer|answer|end, cid, sdp, video}` in the conversation: encrypted, and signed by the sender's leaf key, so the DTLS fingerprints in the session descriptions are authenticated (no one in the middle of the media). Complete descriptions, no trickle |
| Relays | the offer is a stored event with a 90 s expiry (a device woken by a notification still finds it); answers and hang-ups are ephemeral events. Offers older than 60 s are ignored |
| IPv6 first, no relay | Echo never relays media through a server (no TURN, by decision). Between a mobile network (the operator's shared IPv4 address, whose port changes with each destination) and anything else, a direct connection needs IPv6 on both sides; ICE then picks it by itself. Tested December 2026: Fairphone on home Wi-Fi ↔ GS6 on Orange 4G failed in IPv4 (no path, 15 s of checks), connected in 1.3 s once the GS6's APN was set to IPv4/IPv6 (host IPv6 ↔ host IPv6, 58 ms). When a connection fails and a side offered no IPv6 address, the call's line and a notice say who lacks it and ask to request IPv6 from the operator (or use Wi-Fi). Joining waits 45 s (signalling over relays can take 15 s on 4G) |
| Network | public STUN servers to learn each side's public address: a pool of 8 European ones, each from a different operator and hosted in Europe (`STUN_POOL` in `call.js`: Linphone, ippi, Voys, 1&1, Deutsche Telekom, easybell, Nextcloud on port 443, POST Luxembourg). Each call draws two at random (the browser asks every server it is given, so each sees the IP address and that a call is being set up, never the content): no operator sees every call, one down leaves the other. `tools/audit.py` checks before every release that they all answer. No TURN relay |
| Several devices | all the callee's devices ring; the first to answer takes the call, the others stop ("answered on another device") |
| Not available | in Tor mode (a direct connection reveals the IP address) |
| Groups (mesh) | up to 8 people in the conversation. `call {k: ring}` asks the group (stored 90 s, with a wake-up); whoever picks up sends `join`; everyone already in the call answers with `offer {to: their device key}`, the newcomer with `answer {to}`: one connection per pair. Two people picking up at once each hear the other's `join` and both offer: the one with the smaller key keeps its offer and ignores the other's, which answers it (before, both connections were lost); `leave` when someone goes, and the last one alone ends the call. Each `offer`/`answer` names its device because the whole group receives it; they are signed inside MLS like 1:1 ones |
| Adaptive levels (groups) | per connection, every 3 s, from WebRTC's statistics (estimated outgoing bandwidth, losses the other side reports, round trip): "normal" (160 px, 5 frames/s, video ≤ 60 kbit/s, audio 24), "low" (80 px, 2 frames/s, video ≤ 10 kbit/s, audio 12), "audio" (no video, audio 10). Down at once, back up one level after 15 s of good network. Measured: low ≈ 6 kbit/s of video and 11 of audio; audio only ≈ 8 kbit/s (`test-group-call.js`). Media travel over UDP (SRTP); audio is never retransmitted (Opus FEC and concealment), video uses NACK retransmission and key frame requests |
| Ringing on a locked Android phone | a ring's wake-up (and a 1:1 offer's) carries `{"c":1}`, any other `{"c":0}`: the same size, encrypted (RFC 8291) to the device's push keys, which the page gives the app (`pushKeys`, app-private storage). `PushReceiver` decrypts it (`WakeCrypto`; distributors pass the bytes as `bytes`, or `bytesMessage` for older ones such as the ntfy built into /e/OS); a call rings with the phone's own ringtone and vibration, as the ringer is set (`Ringer`, 45 s at most), and a full-screen call notification opens Echo over the lock screen. A native "Incoming call · Receiving and decrypting the call…" cover hides the page until its call screen is up, so nothing of Echo shows over the lock screen; when the call ends (or none comes within 40 s) Echo leaves the lock screen. A call always wakes (not limited to one wake-up per 30 s) |
| During a call (Android) | a foreground service ("microphone", and "camera" for video) keeps Echo running with the screen off or another app in front, with "Call in progress" and "Hang up" in its notification (`CallService`) |
| Joining later | while in a group call, each participant sends `here` every 40 s, and `join` and `here` are stored events kept 60 s: a member who missed or declined the ringing, or opens Echo later, sees "Call going on: names" in the group with "Join" (participants not heard for 90 s are dropped). A `join` older than an existing connection to its sender is ignored |
| Data channel (groups) | each connection has a data channel (negotiated, id 0, inside the connection's DTLS) for what the two say during the call: `want {v}`, `need/can/take/slot/drop/gone {k}` (below). Older apps without it simply get video always and no relaying |
| Video only to those who show it | every second, each screen measures who speaks (audio level of each connection, `getSynchronizationSources`) and shows the video of the last people who spoke, `VIDEO_SLOTS` = 4 at most, the others as their picture; someone shown stays at least 4 s. Each participant is told `want {v}`; a sender whose video is not wanted turns that stream off (`active: false`): nothing sent. A hidden screen (locked phone, another app in front) shows nobody, so nobody sends it video; audio always goes to everyone. With four people nothing changes (three others fit); with six to eight, most of the uplink is saved |
| Relaying through a participant | every connection has `RELAY_SLOTS` = 2 spare audio lines from the start (added by the offer, opened both ways by the answer; nothing sent on them otherwise). X cannot reach Y (connection failed, or Y heard in the call but never connected after 20 s): X asks those it is connected to (`need Y`, again every 10 s); whoever is connected to Y with a free line towards X answers `can`; X takes the first (`take`); the relay puts Y's voice on that line (`replaceTrack` with the track it receives from Y, re-encoded, at most 16 kbit/s) and says which (`slot {mid}`). Each direction chooses its relay. X's screen shows Y's tile with "relayed by R", audio only. When the relay leaves, X asks again and another takes over; when Y leaves or becomes reachable, `drop`/`gone` free the line. The relay is in the call anyway (it hears both directly): it forwards what it receives over its own encrypted connections, it learns nothing more. Video is not relayed |
| Group budget | video 160×120 at 5 frames per second, at most 60 kbit/s per stream (AV1, then VP9, preferred), audio (Opus) at most 24 kbit/s: measured with four people, about 30 kbit/s of video and 22 kbit/s of audio per stream, 160 kbit/s up in all for three others (`web/app/dev/test-group-call.js`) |
| Sounds | synthesised in the page with Web Audio, no sound files: four 1990s trills (soft, velvet, arpeggio, slow; harmonics, low-pass, glide and envelope from a sound study) rung with the cadence of the country (France, UK, Germany, North America; from a forced region, else the time zone), plus five older styles (bell, 1980s office trill, pager, 8-bit, soft); the caller hears the country's ring-back tone |

Group calls tested in headless Chrome with four profiles and Chrome's fake camera and microphone
(`web/app/dev/test-group-call.js`): ringing in the group, someone declining then joining from the
banner a minute later after reopening Echo, six direct connections, the
measured budget, someone leaving, the last one ending the call; and a 1:1 call still at full size.
`web/app/dev/test-group-call-relay.js`: Alice and David unable to reach each other (a test hook), each
hearing the other through Bob or Chloé, with "relayed by" on the tile; Alice showing one video (the last
one who spoke), the others not sending her theirs; a hidden screen getting no video; the relay leaving and
the other taking over; David leaving.

Tested in the browser with two profiles and a synthetic camera and microphone: video call connected both
ways, hang-up on one side ends it on the other, declined call, the line written in both conversations.

### 14.14 Choosing who to write to (contacts)

**Address book (since the Contacts tab).** After the first name, a second welcome screen offers "Use my
contacts" with the promise that they stay on the phone (there is no Echo server). In the Android app,
Android's own "Allow" then every contact (name, numbers, addresses), re-read at each start when already
allowed; in Chrome on Android, the contact picker (the person selects all); elsewhere on a phone, one
sentence says Echo cannot use the contacts there and the person picks each recipient in Messages or
Mail. Refusing is possible ("Continue without", with a warning about typing everything). The list is
kept in Echo's storage on this device (`addressBook`, encrypted like everything Echo stores), and
sent only to the person's own linked devices, end to end encrypted (§8, item 8). The Contacts tab shows the people already on Echo with you, the invitations sent, then the
address book ("Not on Echo yet": Echo cannot know who uses it, there is no directory). A person's page
leads to "Write to …": the first message is written in Echo and started by text message or email ("Start
by text message · or by email", the SMS or email only carries the link), the SMS app opening with the
number and the text. Test: `web/app/dev/test-contacts-android.js` (emulator and a real phone).

The ways below remain for "New contact" and without the address book.

"Write" opens "To whom?": the contacts list with its search ready to type in, and above it "New contact",
"New group" and "Scan a QR code" as rows (the list's header no longer has a group icon, which looked like
the Contacts tab). A person of the phone's contacts goes straight to the message; someone already on Echo
opens their conversation. There is one screen to start a conversation (`renderWrite`), for someone of the
contacts and for someone new alike; for someone new it adds their first name and, if known, a number and
an address. The ways to send follow what is known (and, for someone new, what is typed). The group
invitations keep their own form and last step (`renderCompose`, `renderSend`).

Echo does not send the first message itself: the person sends it, from the app they choose. On a phone:
SMS first when there is a number, WhatsApp (when the number can be put in international form:
`https://wa.me/<number>?text=…`, in that person's chat), email when there is an address, and any other
app through the Share menu (Signal, Telegram…), the first way when nothing is known (the person is then
picked in that app, which has the address book: Echo never sees the number). It says so plainly ("You
send this first message yourself…"); the chosen app opens with the text and the link ready, and the
person taps Send there. (Sending the SMS from Echo was tried on December 9, 2026: Android treats SEND_SMS
as a restricted setting for an app installed from a downloaded APK and refuses it without asking, so the
permission was removed.)

Echo cannot see the SMS go, and does not ask: once it has opened the app that sends it, coming back to
Echo counts as sent (`watchReturn`: the page went to the background and came back, the window lost and got
the focus back, or the Android app's `onResume`, `window.echoResumed`). A link shared through the Share
menu, or copied, counts as sent at once. Until then (the SMS app did not open, or the person left that
screen without going there), the waiting conversation says "Not sent yet" (in the list, its header, and a
card under the message with "Open the SMS app", "Open WhatsApp", "Open Signal" or "Open the email app": the
app chosen, and "It's sent"), and the first message never shows a "sent" tick: it is read when the link is
opened. Once sent, the conversation says the person has not opened the link yet, with "Send the link
again", which reopens the same app.

On a computer, which has no SMS app, writing leads with WhatsApp: `https://wa.me/<number>?text=…`
opens WhatsApp (app or web, in a tab opened at the tap) in the person's chat with the invitation text ready,
or `wa.me/?text=…` to pick the person there when the number is not known. Signal takes no text from a link:
when the number is known, "Start via Signal" copies the text, then opens `https://signal.me/#p/<number>`,
where it only has to be pasted. Both need the number in international form: kept when written with `+` or
`00`; a national number gets the calling code of the region (Settings, the browser's language, or else its
time zone), without the trunk "0" where the country uses one; otherwise WhatsApp opens without a number
and Signal is not offered. Email (when the address is known, or nothing is), SMS on a Mac (Messages sends
through the iPhone) and "Copy the link" complete it. WhatsApp and Signal see what they see of any message:
that it was sent, and the link (see "The link carrier" in §14.9). Telegram is not offered: its chats are
not end-to-end encrypted by default. Tests: `web/app/dev/test-send-desktop.js`, `test-getapp.js`.

None of this sends the address book anywhere, and the number or address stays on the device (only the person's name goes into the invitation).

| Way | Construction |
|---|---|
| Contact picker | `navigator.contacts.select` (Chrome on Android). Some browsers announce it but cannot open it (the /e/OS browser: "Unable to open a contact selector"): after such a failure, remembered on the device, the button is no longer shown; a "Try the contacts list again" link brings it back (after allowing the browser to read contacts in Android's settings, for instance) |
| Contact card | In group invitations (and through the Share menu, below), "Import a contact card": a `.vcf` file from the phone's file picker, read in the page (`src/vcard.js`: vCard 2.1 with quoted-printable, 3.0, 4.0; name, first phone number, first email address; bounded, nothing else interpreted) |
| Share menu | Web Share Target in the manifest (`share_target`, POST multipart to `share`, a `card` file accepting vCard types, plus title, text, url). The service worker keeps what was shared in a local cache for a single read and redirects to `./#share`; the page reads it, erases it, opens New message filled in (a shared text goes into the message). Needs Echo installed as an app; offered by browsers that support share targets for installed web apps |

Tests: `web/app/dev/test-vcard.js` (formats); end to end in headless Chrome, a multipart POST to the share
action opens New message with the name and number filled in.

### 14.15 Scanning a QR code in Echo

An installed Echo and the browser do not share their data (on iPhone a home-screen app and Safari are
separate; elsewhere a link opened by the camera app lands in the browser). So Echo has its own scanner
(`src/scan.js`), reached from the QR button above the chats and from Security, Linked devices.

| Element | Construction |
|---|---|
| Camera | `getUserMedia` (rear camera preferred), shown in the page; stopped as soon as a code is read or the screen is left |
| Decoder | the browser's `BarcodeDetector` when it lists `qr_code` (Chrome on Android with Google Play services, Chrome on macOS). Elsewhere (iPhone, /e/OS, Firefox) no decoder yet: the screen says so and offers to paste the link. A JavaScript decoder can be shipped in `vendor/` and named in `FALLBACK_DECODER` |
| What is accepted | an invitation (`#i=`) or a linked-device offer (`#l=`), as a link of any Echo address or as pasted text containing it; anything else is reported as not an Echo code. The fragment is then opened exactly like a link from outside |
| Privacy | frames are read in memory on the device, never stored or sent |

Test: `web/app/dev/test-scan.js` (headless Chrome, a real invitation as the fake camera; then without a
decoder, a pasted SMS text).

### 14.16 Android app

Echo's address is `https://elixirecho.org/app/` (static files on the web server, `tools/deploy-site.sh`;
nginx site and one-time setup in `tools/server/`). The first address, `https://leag1234.github.io/echo-app/app/`,
stays as a mirror (`tools/publish-app.sh`): links made there keep working, and apps installed from there
find their update there. A browser's data stays with the address it was made on: a person who started on
the former address is handed over to the app from that same address (the browser says so to the app,
`&from=old`). `https://elixirecho.org/.well-known/assetlinks.json` names the app's signing key, so Echo
links open straight in the Android app (verified App Links, checked on a Pixel 5).

The same web app inside a small Android app (`android/`, see its README): served from the APK to the
system WebView at `https://appassets.androidplatform.net/app/`. `boot.js` sees the bridge
(`window.EchoAndroid`), skips the service worker (the APK signature covers the code) and computes the
code hash from `manifest.json` as the worker does. The bridge gives `navigator.share`, a
`navigator.contacts.select` backed by Android's contact picker, and `EchoContacts.all()` (every
contact after Android's "Allow"; read on the phone and only given to the page). That address exists only
inside the app: the links the app makes (invitations, device links) lead to `https://elixirecho.org/app/`.

**The app first (Android browser).** Opened in an Android browser without an invitation, Echo's first
screen offers the app: "Install the app (fastest)" (the APK), "The app is already installed: open it",
and, smaller, "Continue in the browser" (remembered on this device). In the browser, there is no
contacts step (contacts are used in the app), a standing bar offers the app, and the Contacts tab says
contacts are used there; both lead to the same screen, where "I installed the app: continue" hands the
profile over as below (next: where the person was going). Test: `web/app/dev/test-getapp.js`.

**From the browser to the app (Android), with nothing to do.** In an Android browser, once the person
has written (replied to an invitation, or invited someone), Echo shows an install screen. Tapping "Install
the app" moves everything into the APK it downloads (`web/app/src/transfer.js`):

- the browser seals its whole state (profile, conversations with their keys and history, invitations)
  under a fresh key;
- it fetches `../echo.apk`, adds one ID-value pair (`0x45434830`) to the APK Signing Block with the sealed
  state and its key (above 3 MB, the sealed state goes to the file servers like an attachment, and the
  pair says where), and downloads that file. Nothing has to be uploaded, so nothing can fail there. The v2/v3 signatures do not cover that block, so the
  APK stays valid without being signed again, and the server never sees the key (checked with apksigner
  and by installing on a Pixel 5, December 9, 2026);
- from that tap on, the browser keeps still (no relay, nothing sent: one copy of an MLS state goes on),
  and says the conversation continues in the app, with "Download the app again" and "Stay in the
  browser" (which cancels, if the app has not taken it).

At its first launch, also through "Open" in Android's installer, the app reads that pair from its own
APK (`MainActivity.readTransferMark`). Before taking anything, it asks the browser of this phone whether
it made this transfer: anyone can write a mark into a copy of the APK (still validly signed) or send an
app link with one, and a planted profile (its keys, a "linked device") would let its maker read every
later conversation. The app opens the browser at `#tv=<seed>.<code>` (the transfer's seed and a one-time
code of 18 random bytes); the browser answers through an intent, `?transfer-ok=<code>` only if that seed is
the transfer it made and still holds, `taken` if the app has it already, else `no`. With the code, the app
takes the state, refreshes its keys in every conversation, and opens where the person was going: the
conversation, or the contacts if they were about to write to someone. Otherwise it takes nothing and says
so ("does not come from this phone's browser"). The screen shows "Try again" and "Start without them" in
case the browser does not answer. The browser is the default one: a transfer made in another browser of
the phone is refused. `MainActivity.fragmentOf` only takes Echo links. One use: the app says "taken" on the relays (a tag derived from
the transfer), and looks for "taken" or "cancelled" before taking; valid 24 hours. "The app is installed
already: continue there" passes the same transfer to the app through an intent (`?transfer=…`).
Limits: only the APK downloaded from the site carries it (an app from a store starts empty); whoever gets
that very file before the app took it can read the conversations, hence one use and 24 hours.

**From Safari to the home-screen app (iPhone), with nothing to do.** iOS gives a home-screen web app its
own storage, so it starts empty even when Safari has the profile and conversations. The manifest has no
`start_url`: iOS then saves the page's exact address, including its hash. In Safari, "Install" seals the
whole state as the Android move does, but always uploads it (the mark in the address stays short), pauses
Safari, and puts `#move=<mark>` in the current address. The person adds that page to the home screen; the
home-screen app takes the state once, marks it "taken" on the relays, refreshes its keys, and remembers
the seed so iOS reopening the saved address never tries again. The transfer is valid 24 hours and can be
cancelled from Safari. A `#move` made by someone else is removed at once in Safari before it can be saved
as the home-screen app's address, and a home-screen profile that already has a profile ignores it.

The older device-link hand-over (`#l=…&h=1`, "Copy to the app") is still answered by the browser, for
apps of earlier versions; the app no longer starts it. The browser always shows its warning and asks for
a tap: a link sent by someone else must never take the conversations, nor look like the expected next step.

**The phone's contacts (Android app).** Every number and address of a contact is read, mobile numbers
first: the ones the contact marks as mobile (Android's phone type, the same in every country), so an SMS
goes to the mobile, not to a landline listed first; the others stay offered. (Only a browser's contact
picker, which gives no type, guesses from the shape of a few countries' mobile numbers.) The list shows the mobile
and the email of each contact; the contact's page shows all of them. Echo reads the contacts
again whenever it comes back to the front (at most every 10 seconds), so a contact added or changed in
the Contacts app shows in Echo.

**The list of conversations.** A conversation opens on its latest message, and stays there while photos
and videos above get their height (they load after the first drawing); only the person's own scrolling
(finger, wheel, keys) moves it away, not the browser keeping what is on screen in place. A long press on
a conversation (a right click on a computer) offers "Pin" (it stays at the top of the list, on this device,
the most recently pinned first; archiving unpins it), "Archive" (it moves under "Archived (n)" at the end of
the list, and comes back by itself with a new message) and "Delete chat", which asks first: its messages
and keys are erased from this device; a group is left first; in a 1:1, the other person keeps their
messages, and what they write next no longer reaches this device. The tap of the finger lifted after a
long press does not close the sheet it opened. Test: `web/app/dev/test-convlist.js`.

**Photos from a phone.** The attach menu starts with "Camera" on a phone: an `<input capture>` that opens
the camera app at once (in the Android app, `MainActivity.takePhoto`: the camera writes into Echo's cache
through `CameraFiles`, a content provider of a few lines; nothing goes to the gallery). Once a photo is
chosen, a line shows at once while it is made ready, then the photo itself (from the phone, not the
servers) with a spinner until it has gone, and how far it got ("Encrypting and sending… 40 %"). Uploads
have no fixed time limit: they give up only when nothing has moved for 45 seconds (a 10 MB video on a
phone takes longer than the minute allowed before). A file over 1 MB goes to one file server at a time,
the next only if it failed (not to all at once, which multiplied what went over the phone's line). If
the upload fails, the bytes stay on the phone and "Not sent, tap to try again" sends it again. Test:
`web/app/dev/test-attach.js` (also with the file servers cut off, then back).

Tests: `web/app/dev/test-transfer.js` (headless: the browser downloads the APK, the test reads the mark
from the very file, the app opens on the conversation, a second install takes nothing, the inviter's
answer arrives in the app). On a real phone: `web/app/dev/test-transfer-android.js` (installs the file the
browser downloaded, opens the app as from the installer, reads it with uiautomator).

### Shared group links

A group admin can make one reusable invitation link. Its invite carries `gl: 1`; older clients ignore that unknown field. Joins are deduplicated by KeyPackage hash, so a relay replay cannot add the same person twice. The admin can turn on approval, in which case each request waits until it is accepted or declined; a decline publishes a `declined` refusal. Resetting the link removes the old invite and its relay subscriptions, and handing the group over deletes the shared link so the new admin can make their own.
