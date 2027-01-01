# Personal data: what Echo processes, where it is, how to take it back or erase it

Echo has no account, no phone number to hand over and no server of its own that stores messages. This page
says, plainly, which personal data exists anyway, who sees it, where it is physically, how long it stays,
and what you can do with it. The technical details are in [architecture.md](architecture.md) (every machine
a device talks to) and [security.md](security.md) (threat model and limits).

Locations were checked on 20 December 2026 from each server's IP address. A server behind Cloudflare (a
US company whose network sits in front of the real server) does not reveal where it actually runs: it is
written "unknown" below.

## 1. Who is responsible

Echo is a personal, free software project by Gaël Duval (France), with no company behind it. He publishes
the app and runs one website, **elixirecho.org**. He runs no server that stores messages, contacts or
files, and has no way to read them: everything is end-to-end encrypted on the devices.

Questions about personal data: open an issue on
[github.com/leag1234/elixirecho](https://github.com/leag1234/elixirecho/issues) or use the contact details
on [gaelduval.com](https://gaelduval.com).

## 2. On your device

Your keys, conversations, contacts (if you allow Echo to use them), photos and settings are stored **only on
your devices**, encrypted (see security.md). Nobody else holds a copy that can be read.

## 3. What elixirecho.org processes

| What | Why | What is kept |
|---|---|---|
| The web app's files and the Android app (APK) | to deliver them | **No access log.** Only an anonymous count of a few files (time, file, status, size: no IP address, no browser), 90 days, to know how many downloads and launches there are. Server errors are logged (they can contain an IP address), 14 days. |
| The push forwarder (`/push`), only for Chrome and Safari with notifications on | to pass an empty wake-up to the browser's push service | Nothing stored: the sender's IP address stays in memory 5 seconds, against floods. |

Hosting: Hetzner, **Helsinki, Finland (EU)**. No cookies, no trackers, nothing loaded from other sites.
Legal basis: legitimate interest (delivering the software asked for). Nothing is sold or shared.

## 4. Third parties a device talks to

None of them can read a message, a file or a name: they only carry encrypted data. Each Nostr event is
signed with a **new throw-away key**, so a relay cannot tie two events to the same person by their key.
What they can see is listed in [architecture.md](architecture.md); in short, the IP address of the device
and the time.

### Relays (messages, encrypted)

Every message goes to all six relays (copies are what make delivery reliable).

| Relay | Operator / host | Where |
|---|---|---|
| nos.lol | Hetzner | Falkenstein, **Germany (EU)** |
| nostr.mom | Hetzner (same server as nos.lol) | Falkenstein, **Germany (EU)** |
| relay.snort.social | LNVPS | Dublin, **Ireland (EU)** |
| relay.primal.net | behind Cloudflare | unknown |
| relay.nostr.net | behind Cloudflare | unknown |
| nostr.girino.org | behind Cloudflare | unknown |

Retention: every event asks relays to delete it after **30 days** (NIP-40 "expiration"); relays that honour
it do. Messages of strict conversations are never stored at all (ephemeral events).

### File servers (photos, videos, voice messages, files: encrypted)

| Server | Host | Where |
|---|---|---|
| nostr.download | LNVPS | Dublin, **Ireland (EU)** |
| blossom.data.haus | Hetzner | Falkenstein, **Germany (EU)** |
| blossom.ditto.pub (spare) | DigitalOcean | **United States (outside the EU)** |

A small file is copied to the first two, and to the third only if one of them fails; a large one (a video)
goes to the first that accepts it. Retention: about 30 days requested, not guaranteed. Few public servers
accept encrypted files without an account: six of 25 tried on 1 January 2027. Until then the second one was
blossom.yakihonne.com (Singapore), which now refuses encrypted files: nothing is sent there any more, but
older messages may still be read from it.

### Calls

Two STUN servers drawn at random among eight **European** operators (France, Netherlands, Germany,
Luxembourg) tell each phone its public address; audio and video then go directly between the two phones.

### Information channels

A channel's invite link carries its shared key in the part after `#`, so the web server never sees it.
Relays receive padded, encrypted events signed with throw-away Nostr keys and can group them by a
channel tag, but cannot read posts, reactions, or rosters. The owner and moderators sign events inside
the encrypted payload. Subscribers use random reaction keys; reactions and views are shown as counts only (views to the owner
and moderators). There is no member list and no subscriber list; the owner and moderators see a subscriber count
(apps that said they are here in the last 30 days, under random keys). Relays can estimate a channel's
size from those events and from view events, not who reads. The owner's display name and moderator names
are part of the channel information and are visible to subscribers.
A public channel listing makes its name, description, picture, and invite link public, and reports are
public events signed by a random per-device key. Nobody moderates the directory; the app only folds a
channel after three distinct reporter keys and renews listings every seven days.

### Notifications (only if you turn them on)

The wake-up is empty and encrypted; the push service only learns that this device is woken, and when.
Depending on the device: Google (Android with Google services, Chrome), Apple (Safari, iPhone), Mozilla
(Firefox), Microsoft (Edge), or a UnifiedPush distributor (ntfy.sh, or push.murena.com on /e/OS).

### Offline mode (Bluetooth, experimental, off by default)

Only if you turn it on in the Android app, Echo phones exchange the same encrypted events over
Bluetooth when the network is unavailable. What leaves your phone is the Echo event already encrypted
for the relays, plus a random id that is renewed every 15 minutes while the mode is running. A nearby
Echo phone can see that this phone runs Echo, the time and size of the encrypted traffic and, as a
relay does, each event's conversation tag; it cannot read or alter the events.

An Echo phone carrying traffic for others stores their encrypted events for 24 hours, at most 20 MB.
It cannot read them. Those copies are deleted when the owner turns offline mode off.

When there is no network, offline mode also supports 1:1 voice calls between two Android phones.
The call audio is encrypted end to end with a per-call key that travels inside the encrypted call
offer. To find the other phone, a nearby phone sees a short-lived Bluetooth advertisement containing
a random call token; it cannot use that token to identify you or listen to the call.

### Sending the first link

The first message of a conversation leaves as a link in an SMS, an email or another messenger that **you**
choose. That service sees that a link was sent, and to whom. The message itself is not in the SMS: it is
fetched, encrypted, from the relays. But the link is a secret: someone who reads it before your contact
could open it (see security.md, "Someone who intercepts an invite link").

## 5. Taking your data with you

- **Another device**: "Linked devices" in the settings copies your conversations and their history to your
  other phone or computer, end-to-end encrypted (the new device gets its own keys). Moving from the browser
  to the Android app takes everything along, keys included.
- **Leaving Echo**: the code is free software (GPL-3.0) and the protocols are open standards (Nostr, MLS
  RFC 9420, Blossom). Any compatible client can read the same relays; nothing ties you to elixirecho.org.
- **Not yet**: there is no export of a conversation to a file.

## 6. Erasing your data

- **One conversation**: delete it in the app; it is erased from your device. "Delete for everyone" also
  erases a message you sent on the other members' devices.
- **Everything on a device**: uninstall the Android app, or erase the site's data in the browser
  (elixirecho.org). The keys go with it.
- **On relays and file servers**: what they hold is encrypted, and the keys exist only on the devices. Once
  the devices are erased, those copies can no longer be read by anyone, and they expire after about 30 days.
  Because each event uses a throw-away key, there is no identity under which to ask a relay for deletion:
  nothing there is tied to you.
- **elixirecho.org** keeps nothing about you to erase (section 3).

## 7. What is still weak, said plainly

- Three of the six relays are behind Cloudflare: where they really run is unknown.
- One of the two file servers is outside the EU (Singapore).
- Relays and file servers are run by third parties: they may keep data longer than asked, or go away.
- Relays see the IP address of the device. Tor mode (Android app) or a VPN hides it.
