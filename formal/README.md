# Formal models (ProVerif)

Ten symbolic (Dolev-Yao) models of the web client: the invitation and its zero-wait variant, groups, key
renewal, a member taken in again after falling behind, linked devices (linking channel, device
certificate), an attacker with a quantum computer, ephemeral messages in strict mode, and the private
invitation to a group member.
`gen.py` generates the variants and checks them; the "control" variants remove a protection and
must yield an attack, which shows that the proof really relies on it.

```bash
python3 formal/gen.py                  # every model
python3 formal/gen.py zerowait dminvite # only these models
```

You need `proverif` (2.05) in your PATH. Without GTK: `brew install ocaml`, then the sources
(<https://bblanche.gitlabpages.inria.fr/proverif/proverif2.05.tar.gz>, `./build`); the final failure on
`ocamlfind` only concerns the graphical interface, the `proverif` binary is produced.

## Invitation (`invite.pv.in`)

`invite.pv.in` models the web client's invitation (link, first message, join, signed Welcome,
first conversation message). Four variants:

1. `invite-1-secret-link`: link transmitted secretly;
2. `invite-2-intercepted-link`: link intercepted (the attacker reads it and can use it);
3. `invite-3-intercepted-no-fingerprint-check`: link intercepted, **without** the invitee checking the fingerprint (control);
4. `invite-4-intercepted-no-welcome-signature`: link intercepted, **without** the inviter signing the Welcome (control: this was the first version of the code).

### Results (ProVerif 2.05, Dec 7, 2026)

| Property | 1 secret | 2 intercepted | 3 no fingerprint check | 4 no Welcome signature |
|---|---|---|---|---|
| Q1 first message confidential | proved | false (expected) | false | false |
| Q2 conversation confidential | proved | false (expected) | false | false |
| Q3 the invitee only joins the group of the inviter named by the link | proved | **proved** | false (expected) | false (expected) |
| Q4 every accepted join comes from an honest invitee, once | proved | false (expected) | false | false |

Reading: when the link stays secret, everything is proved. When it is intercepted, whoever holds it can
join in place of the invitee (Q1, Q2, Q4 fall: it is a bearer secret, which the app points out);
but the real invitee can never be lured into a group other than the inviter's (Q3 holds).
Variants 3 and 4 show that Q3 relies on both mechanisms: without the fingerprint check
or without the Welcome signature, ProVerif finds the attack. Variant 4 rediscovers the serious flaw of the
first version of the code (review of Dec 6, 2026).

A first formulation of Q3 also failed in 2: the attacker sent the invitee a link carrying its
own fingerprint. That is not an attack (the link designates the attacker); Q3 is therefore about links that
carry the inviter's fingerprint.

## Groups (`group.pv.in`)

Creator A, honest members B and C, malicious member M who controls the network and knows everything
a member knows (epoch secret, its signature key). A removes M.

| Property | `group-1` | `group-2-any-member-commits` (control) | `group-3-unsigned-messages` (control) |
|---|---|---|---|
| G1 B only moves to a new epoch on a commit by the creator | proved | false (expected) | proved |
| G2 a message shown as "from C" was really written by C | proved | proved | false (expected) |
| G3 once removed, M can no longer read what B writes | proved | false (expected) | proved |

Reading: the rule "only the creator commits" prevents a malicious member from modifying the group or
keeping access after being removed; signing messages with the sender's key prevents a
member from writing in someone else's name (group encryption alone is not enough: control 3).

## Key renewal (`rekey.pv.in`)

The attacker copies B's local state at epoch 0; B then renews its keys twice
(signed request, bound to the epoch, Remove + Add by the creator). R2 = post-compromise security.

| What the attacker steals | R1 epoch 1 confidential | R2 epoch 2 confidential |
|---|---|---|
| `rekey-1-state-stolen`: epoch secret + B's key | proved | proved |
| `rekey-2-state-and-pending-request-stolen`: same + the pending renewal request | false (expected) | **proved** |
| `rekey-3-no-epoch-binding`: same, without binding the request to the epoch (control) | false | false (expected: replay of the old request) |
| `rekey-4-signature-key-stolen`: same + B's signature key | false | false (limit) |

Reading: after a theft of the encrypted in-memory state, confidentiality returns at the next
renewal (2). It relies on binding the request to the epoch: without it, the attacker replays
the old request whose private key it knows, and reads everything (3). If the signature key is stolen (4),
the attacker can request a renewal in B's place and take its place, without the safety
code changing (same signature key). This is the limit shared by messaging apps (Signal, MLS): whoever
holds the identity key is the person. B, for its part, ends up blocked without any warning (idea: detect that a
renewal replaced its leaf with a key it did not create).

## Linked devices: the linking channel (`link.pv.in`)

The new device (PC) shows a QR code (secret + ECDH key); the existing device (phone) scans it,
opens the channel, sends the history and the PC's keys; the PC then sends back its own new
conversations. The user compares the code shown on both screens.

| Variant | Q1 history confidential | Q2 what the PC sends back confidential | Q3 the PC really talks to the phone |
|---|---|---|---|
| `link-1-qr-seen`: QR seen by a third party, codes compared | proved | proved | proved |
| `link-2-qr-seen-no-confirmation`: QR seen by a third party, **without** comparison (first version of the code) | proved | **false** | **false** |
| `link-3-qr-seen-no-ecdh`: QR seen, channel without ECDH (control) | false (expected) | false | proved |
| `link-4-attacker-qr`: the attacker's QR scanned by the victim (phishing) | false (limit) | proved | proved |

Reading: thanks to ECDH, seeing the QR (screen sharing, over the shoulder) does not make it possible to read
the history. But the model found an attack against the first version of the code (variant 2):
a third party who sees the QR answers before the phone; the PC links to it and then sends it its own
conversations (and a certified "device" in them). Fix (Dec 7, 2026): the new device
sends nothing until the user has confirmed that both codes are identical; the
phone → PC direction does not need it, the camera guarantees it is the right QR. Variant 4 is the limit
shared with others (WhatsApp, Signal): scanning someone else's QR gives them everything.

## Linked devices: the device certificate (`device.pv.in`)

The attacker controls the network **and** the group creator (it can put any leaf in
the tree). Carol shows a key as "Bob's device" if the certificate verifies with Bob's key.

| Variant | Carol only shows as Bob's device what Bob certified for this group |
|---|---|
| `device-1`: certificate over (group, device key), checked by every member | proved |
| `device-2-no-verification`: no check by the members (control) | false (expected) |
| `device-3-certificate-without-group`: certificate without the group identifier (control) | false (expected: replay in another group) |

## A member left behind (`rejoin.pv.in`)

B missed a commit: it can no longer read the group, and the creator cannot read its renewal requests
(sealed with the old epoch's control secret). B asks again in a message of its old epoch, which the
creator still decrypts: a fresh KeyPackage, a tag `wt` and a key `wk` for the answer, signed by its leaf
key. The creator replaces B's leaf and sends the Welcome on `wt`, sealed with `wk` and signed. The attacker
controls the network and stole B's state at the old epoch, so it reads the request (`wt`, `wk` included).

| Variant | J1 the new epoch stays confidential | J2 the creator only installs a KeyPackage B made | J3 B only joins an epoch the creator welcomed it into |
|---|---|---|---|
| `rejoin-1-old-state-stolen` | proved | proved | proved |
| `rejoin-2-pending-request-stolen`: same + the request's private KeyPackage | false (limit) | proved | proved |
| `rejoin-3-unsigned-request`: the creator does not check B's signatures (control) | false | false (expected) | proved |
| `rejoin-4-welcome-only-sealed`: Welcome sealed with `wk` only, not encrypted to the KeyPackage (control) | false (expected) | proved | proved |
| `rejoin-5-welcome-unsigned`: B does not check the creator's signatures (control) | proved | proved | false (expected) |

Reading: someone who copied B's old state reads the request, but cannot take B's place (J2: B's
signature) or read the new epoch (J1: the Welcome is encrypted to the new KeyPackage; `wk` alone would
not be enough, control 4), nor lure B into another group (J3). If the theft happens while the request is
pending (2), the attacker reads the new epoch until B's next key renewal, as with a renewal request
(`rekey-2`). The signatures checked in the model stand for the MLS sender signature and the rejoin
signature (`oc/v1/rejoin|…`), and for the GroupInfo signature and the `request-welcome` signature: each
pair is checked in the code. Not modelled: replaying an old request after a later renewal; the creator
refuses a request older than 2 hours (its time is inside the encryption), and ts-mls deletes each message
key once used, past epochs included, so the same request cannot be decrypted twice.

## A quantum computer (`pq.pv.in`)

A quantum computer is a token: whoever holds it computes the private key of any classical public key
(X25519, Ed25519), never of an ML-KEM or ML-DSA key. The model runs the invitation, a first exchange and
the next key renewal. "Later" (store now, decrypt later): the attacker records everything and gets the
token after the conversation; it also gets the link then, since the SMS or email provider that carried
it can keep it. "Now": it has the token from the start and intercepts the link.

| Variant | P1 P2 first messages | P4 after the next renewal | P3 the invitee only joins the inviter's group |
|---|---|---|---|
| `pq-1-mldsa-quantum-later-link-kept` (conversations created now) | proved | proved | proved |
| `pq-2-ed25519-quantum-later-link-kept` (older conversations) | proved | proved | proved |
| `pq-3-x25519-only-quantum-later-link-kept` (control: no ML-KEM in the key exchange) | false (expected) | false (expected) | proved |
| `pq-4-mldsa-quantum-now-intercepted-link` | false (bearer link) | false (bearer link) | **proved** |
| `pq-5-ed25519-quantum-now-intercepted-link` | false | false | false (limit) |

Reading: recorded conversations stay unreadable for a future quantum computer in every conversation,
old ones included, thanks to X-Wing (1, 2); without ML-KEM the attacker reads everything (3). A quantum
computer available *during* the conversation changes nothing with ML-DSA (4: as without it, an intercepted
link is a bearer secret, but the real invitee is never lured into another group), while with Ed25519 the
attacker forges the inviter's signature and lures the invitee (5): this is why conversations created
before December 2026 should be replaced by new ones before such a computer exists. A first version of
this model ran without the link being kept: the control did not fail, because the Welcome is also sealed
with the link secret and every later epoch secret derives from it. That holds only as long as the link
stays secret, which an SMS or email carrier does not guarantee.

## Ephemeral messages in strict mode (`ephemeral.pv.in`)

An ephemeral message, then the next one; then erasing and a key renewal. The attacker keeps a copy of
every event (a relay can keep an ephemeral event although it should not), then steals one of Bob's devices.
MLS message keys come from a hash chain per sender and per epoch; ts-mls deletes a key once used, keeps
the keys of skipped generations (up to 10) and the secret trees of 4 past epochs.

| Variant | E1 the erased message stays secret |
|---|---|
| `ephemeral-1-device-that-read-it` | proved |
| `ephemeral-2-message-key-kept` (control: the key is not deleted) | false (expected) |
| `ephemeral-3-device-that-missed-it`: a device that was offline when the message was sent, before the purge | **false** |
| `ephemeral-4-device-that-missed-it-after-purge`: same device, after the purge of kept keys | proved |

Reading: on a device that displayed the message, its key is gone, and a copy recorded by a relay can no
longer be decrypted from that device (1). A device that never received the message (online-only delivery:
it was offline) held what decrypts it: the key of the skipped generation, or the chain secret kept in a
past epoch's secret tree, for 4 more key renewals (3: days in a quiet conversation). Fixed on Dec 11, 2026:
in strict conversations, Echo drops these kept keys 10 minutes after the device first kept them (4; checked
end to end by `web/app/dev/test-strict.js`, whose control fails without the purge). 10 minutes, not the
20 s + 2 min online window, so that late control messages (stored events, out of order between relays) and
a member left behind asking to rejoin (after 2 minutes) still work. What remains: a device that has not yet
received anything sent after the message still holds the current chain secret, which it needs to read
what comes next.

## Zero-wait invitation (`zerowait.pv.in`)

The 1:1 invitation as most people now use it: the inviter's hello carries a KeyPackage made for this
invitation, signed by the key whose fingerprint is in the link; the invitee creates the conversation
with it (it is leaf 0, the inviter leaf 1) and sends the Welcome back on the join tag, signed. The
invitee checks that the hello's key matches the link's fingerprint and that the hello's signature
covers the KeyPackage.

| Property | 1 secret link | 2 intercepted | 3 no fingerprint check | 4 KeyPackage not signed |
|---|---|---|---|---|
| Z1 first message confidential | proved | false (expected) | false | false |
| Z2 what the inviter writes confidential | proved | false (expected) | false | false |
| Z3 what the invitee writes, to a link naming the inviter, only reaches the inviter | proved | **proved** | false (expected) | false (expected) |
| Z4 the inviter only joins a conversation an honest invitee created, once | proved | false (expected) | false | false |
| Z5 what the invitee reads as the inviter's comes from the inviter | proved | **proved** | false (expected) | false (expected) |

Reading: as with the classic invitation, an intercepted link is a bearer secret: whoever holds it reads
the first message and can be first to answer, and the inviter then talks to them (Z1, Z2, Z4). The
real invitee, on the other hand, never talks to anyone but the inviter (Z3, Z5): the conversation is
encrypted to the KeyPackage the inviter signed, which an interceptor cannot replace. This is stronger
than the classic exchange, where the invitee's guarantee was only not to be lured into another group.
Controls 3 and 4 show it relies on both checks. As for Q3, Z3 and Z5 are about links carrying the
inviter's fingerprint: a link with the attacker's own fingerprint legitimately leads to the attacker.

## Private invitation to a group member (`dminvite.pv.in`)

"Write privately" in a group: A sends B, inside the group's MLS messages (encrypted with the epoch
secret, signed by the sender's leaf key), a 1:1 invitation sealed with HPKE for B's leaf encryption key,
with info (group, A's leaf key, B's leaf key); B opens it, shows "A invites you privately" and, if it
accepts, follows the zero-wait path. The attacker is a malicious member M: it knows the epoch secret,
its own keys, and controls the network.

| Property | `dminvite-1` | 2 not sealed (control) | 3 sender not in the info (control) | 4 group messages unsigned (control) |
|---|---|---|---|---|
| D1 the invitation stays secret from the other members | proved | false (expected) | proved | proved |
| D2 what B writes in a conversation accepted from a card "from A" only reaches A | proved | proved | proved | false (expected) |
| D3 what A writes in the private conversation stays confidential | proved | false (expected) | proved | proved |
| D4 A's private conversation is the one B created from A's card | proved | false (expected) | proved | proved |
| D5 a card "from A" carries an invitation A sent | proved | proved | proved | false (expected) |
| D6 A's invitation is only shown as coming from A | proved | false | false (expected: replay) | proved |

Reading: each protection has its job. HPKE keeps the invitation from the other members: without it, M
reads the link and answers first, and A talks to M believing it is B (control 2, D3 D4); B itself stays
safe, because the zero-wait KeyPackage is A's (D2). The sender's key in the HPKE info stops M from
taking A's sealed box and sending it again as its own invitation (control 3). The MLS sender signature
is what makes "from A" true: without it, M sends B a card "from A" leading to M's own conversation
(control 4). Not modelled: the "ask again" exchange (`dm-stale`), which only makes the sender seal the
same invitation again for the keys it sees.

## Limits

MLS is abstracted (Welcome = encryption to the KeyPackage's init key, GroupInfo and commits = signatures,
commit = secret encrypted to the remaining members): we check Echo's rules on top of MLS, not
MLS itself (studied elsewhere). A single session per model, a bounded number of epochs (2);
availability (creator offline, lost Welcome) is not covered. Time is not modelled (the 2-hour limit on
rejoin requests, the online window of strict mode), and neither is IP-level privacy (Tor mode): it is
checked by tests and the release audit, not by these models.
