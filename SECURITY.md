# Security policy

Echo is in **beta**. Its protocol is checked with formal models (ProVerif), its code has been reviewed
and is covered by an end-to-end test suite; an independent security audit is still to come. Until then,
do not rely on Echo alone for conversations on which someone's safety depends.

Details of the protections, of what has been verified (formal proofs, code review, tests) and of the
known limitations are in [docs/security.md](docs/security.md).

## Reporting a vulnerability

- Use the GitHub repository's **private reporting** (the "Security" tab, "Report a vulnerability"),
  visible only to maintainers.
- Describe the scenario (inputs, effect), the version (code hash: Profile and settings → How it
  works) and, if possible, a proof of concept.
- Do not publish anything before a fix, or until 90 days after the report if there is no response.
- We acknowledge receipt, fix, then credit the reporter if they wish. No bug bounty for now.

**In scope:** the web client (`web/app`), the protocol (invitations, groups, key renewal, linked
devices, files, bots), the code integrity mechanism (service worker, signed manifest), the bot kit and
the HTTP bridge (`bots/kit`).

**Out of scope:** the public Nostr relays and file servers themselves; attacks that assume an already
compromised device; third-party bots (each operator is responsible for their own).

## Release signing key

Ed25519 public key (also in `web/app/sw.js`): `iZTLNiMErWLF3Zy7bGzsG7MiQXEUAx0QtxhFLPnTMNI=`.
The private key is not in the repository. If it is compromised, a release that changes the key in
`sw.js` must be published and users must be warned through another channel.
