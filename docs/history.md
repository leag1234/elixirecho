# History of the proofs of concept

> The project was called OpenContact until December 2026; it is now **Echo**. Internal identifiers (protocol labels `oc/v1/…`, storage names) keep the old prefix so existing data stays readable.

## Current direction (December 4, 2026): web client + Nostr relays + MLS

Decided in session: invitation by SMS, email or QR to a **default web client**, with no account and no
server of ours; transport over public Nostr relays, MLS encryption (ts-mls, X-Wing hybrid post-quantum
suite), code executed = code in the repository, with no build step. See
[web/app/README.md](web/app/README.md) for how it works, measurements and limitations.

Published on December 4, 2026: <https://opencontact-poc-69b23b.pages.e.foundation/app/>
(public repository <https://gitlab.e.foundation/gael/opencontact-poc>, web client only).
Update of December 6 (code `8c029dab…`): you **write to someone** in your contacts, the message leaves
encrypted with the link sent by SMS or email, and the person reads it and replies from their browser;
**encrypted groups** with several people (contacts invited through their existing conversation, others
by link). Then encrypted photos, videos and files (public Blossom servers), and a security batch (code
`13536d2e…`): fixes from an independent code review (11 issues, 3 of them severe), key renewal every
24 h, encrypted local storage with passcode lock, signed releases. See [SECURITY.md](SECURITY.md)
and the formal model [formal/](formal/) (verified with ProVerif). Release signing key:
`~/.config/opencontact/release-ed25519.pem` (outside the repository); publish with `python3 tools/oc_manifest.py --sign`.

The track below (a layer on top of chatmail core, transport through the existing mailbox) remains
valid as a gateway to email and to Delta Chat users, but is no longer the core of the product.

---

## Email track: "path B" PoC (chatmail core)

A **contact-first** layer on top of [chatmail core](https://github.com/chatmail/core) (MPL-2.0, v2.69.0),
without modifying the core or running an application server.

Hypothesis tested: *you can invite someone from your address book by their email or phone number,
establish a verified encrypted conversation, and attach the resulting key to the contact's entry,
without a central account.*

## What the PoC does

| Component | Role | File |
|---|---|---|
| Alice agent | vCard address book → invitation → system mailto:/sms: → key ↔ contact-entry binding | [oc/agent.py](oc/agent.py), CLI [oc/cli.py](oc/cli.py) |
| Invite link | wraps the core's SecureJoin v3 link **without modifying it**: any chatmail client accepts it | [oc/invite.py](oc/invite.py) |
| Static page | explains, shows the fingerprint, hands the invitation to the installed app; no network requests (CSP `default-src 'none'`), erases the secret from the history | [web/invite/](web/invite/) |
| Enriched address book | vCard export with `KEY` (same format as the core, re-importable as an encrypted contact) + provenance | [oc/vcard.py](oc/vcard.py) |
| Demo | Alice and Bob in the same process, scenes 1 to 6, JSON report | [demo/demo.py](demo/demo.py) |

Provenance recorded for each binding:
`in-person` (QR shown face to face), `remote-link` (link sent by email/SMS: anyone reading the
channel could have used it), `confirmed` (fingerprint compared out of band). The core, for its part,
marks all these cases as "verified" in the same way.

## Running

```bash
python3 -m venv .venv && .venv/bin/pip install deltachat-rpc-server deltachat-rpc-client
.venv/bin/python -m unittest discover -s tests -v     # offline
.venv/bin/python demo/demo.py --offline               # invitation step only
python3 -m http.server 8787 --directory web           # page: http://localhost:8787/invite/#…
```

End to end: everyone keeps **their own address at their own provider**, and no account is created
anywhere. To test without risk to real mailboxes, a local mail server plays two independent providers
(`alice@a.test`, `bob@b.test`):

```bash
.venv/bin/python demo/demo.py --alice login:alice.json --bob login:bob.json
```

With your real address on Alice's side (only after validation on the local server, see below):

```bash
.venv/bin/python -m oc init --name "Alice" --relay mailbox:alice@son-fournisseur.example
.venv/bin/python -m oc import samples/famille.vcf
.venv/bin/python -m oc invite urn:uuid:5f0c2a54-bob --via email --open
.venv/bin/python -m oc watch
```

## What is verified (offline, 7 tests)

- the core recognizes an Echo link as an invitation (`askVerifyContact`);
- the fingerprint computed from the key exported by the core matches the one in the invitation;
- a vCard written by Echo re-imports into the core as an encrypted contact;
- global revocation works;
- with a single relay, the SMS invitation is 241 characters in GSM-7, i.e. 2 SMS (more with several relays in `r=`).

## Verified on real mailboxes (December 4, 2026)

Two existing email mailboxes at an ordinary provider, no account created anywhere else, no project server. Two complete runs, identical results:

| Step | Result |
|---|---|
| SecureJoin handshake via the Echo link | ~23 s on Alice's side, ~31 s on Bob's side (4 emails round trip) |
| Binding of the key ↔ Bob's vCard entry | automatic, provenance `remote-link` |
| Message Alice → Bob / Bob → Alice | 7 to 8 s, encrypted |
| Bound fingerprint = Bob's actual key | yes, provenance changed to `confirmed` |
| 10 ordinary emails per mailbox (5 before, 5 while the client is running) | all present, flags unchanged, folders unchanged |

Note: chat messages stay in the INBOX, visible as encrypted emails in the webmail.

**Not yet verified**: Bob changing address (scene 5, requires a third mailbox),
invitation received on a real phone with Delta Chat, actual sending through the mail/SMS composer.

## Findings on the core (to report upstream)

1. **You cannot tell which invitation was used.** The `SecurejoinInviterProgress` event gives the
   contact, not the secret used. The agent guesses (a single pending invitation, or a name chosen by
   the contact) and otherwise asks. Wish: an invitation label returned in the event.
2. **Invitation secrets do not expire and are not single-use.** Only revocation of *all* invitations
   exists. For a link sent by email, this is the main weak point.
   Wish: `get_securejoin_qr(ttl, single_use)` and per-invitation revocation.
3. **SecureJoin v3** encrypts Bob's first message with a secret derived from the link
   (`securejoin/{fpr}/{auth}`). A browser client (openpgp.js + JMAP) could therefore perform the
   handshake without an app: a lead for phase 2.

## Field finding: antivirus intercepting TLS

On the test Mac, Avast ("Mail Shield") intercepts IMAP (port 993) and presents an "Avast trusted CA"
certificate installed in the system keychain. SMTP was not intercepted. The core (rustls, with its own
root authorities) rightly rejects this certificate, but the user only sees "Could not find your mail
server. Please check your internet connection.".
For a consumer product, this case must be detected (`UnknownIssuer` + known antivirus issuer) and
explained, without ever offering to accept an invalid certificate.

## Testing on existing mailboxes

1. Two **dedicated test mailboxes** (never real mailboxes until the coexistence test is green),
   ideally on two different domains.
2. Copy `alice.json.example` → `alice.json` and `bob.json.example` → `bob.json`, and fill them in
   (files excluded from the repository; the password never goes through the conversation).
3. Run:

```bash
.venv/bin/python demo/cohabitation.py --cleanup
```

The script drops ordinary emails into both INBOXes (via IMAP APPEND, nothing is sent), once before
and once while the client is running, runs the demo, then checks that every email is still there with
the same flags and that the folders have not changed.
Results: `demo/out/report.json` (demo) and `demo/out/cohabitation.json` (coexistence).

## Transport choice

The Echo transport is the mailbox everyone already has, at their own provider: no account is
created anywhere. chatmail relays (accounts created on the fly, the Delta Chat model) are not part of
the Echo path; `--relay auto|chatmail:` remains in the code for comparison.

Risk no. 1: chatmail core officially supports a regular address only if it is dedicated to it.
Coexistence with normal mail is precisely what `cohabitation.py` measures.

## Out of scope for the PoC

Groups, multi-device, full browser client, proximity transports, iOS.
