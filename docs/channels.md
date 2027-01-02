# Information channels

An information channel is a one-way broadcast: one owner writes, named moderators can write or relay
shareable group posts, and everyone else reads and reacts. Nobody has to be online for a subscriber to
join, and there is no member list.

To create one in the app: **Write**, then **New information channel**, and give it a name. The channel's
info screen then shows the invite link, its QR code, and the owner's tools.

## Roles

- **Owner**: creates the channel, posts, names and removes moderators, deletes any post, rotates the
  invite link, hands the channel over, and can close it. The owner's linked devices have the same powers.
- **Moderator**: posts, relays a group post only when its author allowed sharing, and can delete their own
  posts. A moderator cannot delete someone else's post, change the link, or name moderators.
- **Subscriber**: reads and reacts. Subscribers do not see each other, and the owner does not learn who
  subscribed. There is no member list; the owner and moderators see how many subscribers there are.

## The invite link

The owner's app makes a link like `https://<app base>/#c=<71 characters>`. The part after `#` never reaches
the web server. It contains:

- a 32-byte random channel key;
- a 16-byte hash of the owner's channel signing key, used as the trust anchor;
- the epoch at which the link was made.

Anyone with the link can join and read what the relays still have. The owner can rotate the link: the app
publishes a signed rotation on the old channel, subscribers move to the new key silently, and the old link
stops letting people join or read new posts. A subscriber who was offline follows the chain of rotations
when they come back. Old keys are kept so old posts still open.

A link can be passed on: whoever has it reads the channel until the owner changes the link. That is what
rotation is for.

## Public channels and search

The owner can make a channel public from its info screen. A public channel appears in the directory that
anyone can search from **Write**, then **Find a public channel**. The directory shows the channel's name,
description, and picture, and tapping a result opens the normal join screen with the channel's invite link.

A listing is a public Nostr event (kind 30445) signed by a random per-channel listing key. It contains the
name, description, picture, invite link, and the owner's ML-DSA signature of that content. The app checks
that signature after opening the link; if it does not match the channel's owner, it says so and does not
offer to join. Relays are asked to keep listings for 30 days, and the owner's app renews them after 7 days.
Turning the switch off, closing the channel, or handing the channel over removes the old owner's listing;
a new owner can choose to list it again.

Search is local over what the relays return: the app ignores expired, malformed, oversized, and hidden
listings, and matches words in the name and description without regard to case or accents. Hiding is
stored only on that device. Reports are public Nostr events (kind 1984) signed by a stable random
reporter key that is not linked to the person's identity. Nobody moderates the directory, but when three
or more distinct reporter keys report the same channel, other devices fold it behind a "Hidden after
reports" row that can still be opened.

## Moderators and hand-over

The owner names a moderator, or hands the channel over, from a 1:1 conversation with that person. The
offer travels inside that end-to-end encrypted conversation and shows there with Accept and Decline. On
Accept, the person's app makes its own channel signing key and sends the public half back; only an answer
from the conversation the offer was sent to counts. The owner then publishes a signed list of moderators.

A hand-over is a certificate: the current owner signs the new owner's key and the epoch at which it takes
effect. Readers check the chain of certificates back to the first owner, whose key hash is in the link, so
a channel keeps working for everyone after one or more hand-overs.

## What the relays see

Channel events are ordinary Nostr events signed with a throw-away Nostr key. Their content is sealed with
AES-256-GCM using a key derived from the channel key, and padded into coarse size classes. A relay sees the
IP address, time, size, expiration, and the channel's relay tag. It can group events by tag, but cannot read
them or tell who is subscribed.

Inside the sealed content, posts, deletes, rosters, rotations, transfers, and close events are signed with
ML-DSA channel signing keys. Readers accept only the current owner and current moderators. Reactions use a
random per-channel key and are shown only as counts, never with names.

A post or a delete signed by a key that is not (yet) the owner's or a moderator's is not shown. It waits on the
device for a day at most (50 in all, 10 per key), in case the event that names its author arrives after it.

## Subscribers

The owner and moderators see how many people are in the channel: "N subscribers" in the channel's info
and its header. A reader's app says it is here when it joins, then again every week while the channel
stays on the device, and says goodbye when it leaves; each time in one sealed event signed with its random
per-channel key, so the count names nobody. The number is the apps heard from in the last 30 days: someone
who uninstalled Echo drops out after a month, and a person reading on two linked devices counts once.
Anyone holding the channel key could count these events too; relays see one small event per reader per
week, so they can estimate a channel's size, not who reads it. A new owner after a hand-over starts from
zero and has the full count within a week.

## Views

The owner and moderators see, under each post, how many readers' apps showed it. When a channel is on
screen, a reader's app sends one sealed event listing the posts it shows for the first time, signed with
its random per-channel reaction key: each reader counts once per post, and nobody is named. Subscribers'
apps ignore these events; anyone holding the channel key could still count them. Relays see one more
event per reader visit with new posts, so they can estimate how active a channel's audience is, not who
it is.

## Limits

- Relays are asked to keep events for 30 days, as with Posts. A new subscriber sees only what is still there.
- Text and photos follow the same limits as Posts; photos use the same encrypted Blossom path.
- A determined spammer with many reaction keys can inflate reaction, view and subscriber counts. One key still counts
  once per post: one reaction (a new one replaces the old one) and one view.
- The owner's name and moderator names are part of the channel information and are visible to subscribers.
- Closing a channel tells subscribers that it is closed and stops polling, but does not erase old relay events.
