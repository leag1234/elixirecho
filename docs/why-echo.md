# Why Echo

*Working version, to be redone by a designer before the website.*

![Who can read your messages on the way?](img/echo-schema.svg)

## In one sentence

With Echo, **only your phone and your contact's phone can read your messages**. Nobody in between: no
company, no server, no snooper on the network. And you give **no account and no phone number**.

## How it works, simply

On its way, a message crosses many machines you do not control: the Wi-Fi you are on, your operator's
network, Internet routers, servers, sometimes other countries. Without end-to-end encryption, any of
them can read it, copy it or keep it.

1. Your phone **puts the message in a sealed envelope** (it encrypts it) before it leaves.
2. The envelope takes the same path across the Internet, through **public relays** instead of a
   company's server. Every machine on the way sees only an envelope it cannot open: no content, and no
   name either (Echo has no accounts).
3. Only your contact's phone has **the key to open it**. Keys never leave your devices.
4. There are many relays, run by different people and organisations, and any can be swapped: **no
   company can shut Echo down, read your messages or list its users**.

Audio and video calls go **straight** from one phone to the other, encrypted too.

## Comparison

*As of December 2026, from each service's public information.*

| | Echo | Signal | WhatsApp | Telegram | iMessage | Messenger | SMS | Email |
|---|---|---|---|---|---|---|---|---|
| Content end-to-end encrypted, by default | **Yes** | Yes | Yes | **No** (only one-to-one "secret chats", never groups) | Yes (between Apple devices) | Yes (private chats) | **No** | **No** (usually) |
| Protected against future quantum computers | **Yes** | Yes | Being tested | No | Yes | Not announced | No | No |
| Phone number required | **No** | Yes | Yes | Yes | Yes (or Apple account) | Meta account | Yes | Email address |
| Account with a company | **None** | Signal | Meta | Telegram | Apple | Meta | Carrier | Provider |
| Under which country's law | **No single one**: relays run by different operators in several countries, each seeing only sealed envelopes | United States (US organisation, partly on Amazon Web Services) | United States (Meta) | United Arab Emirates and others (company based in Dubai, servers worldwide) | United States (Apple) | United States (Meta) | Your carrier's country | Your provider's country |
| Who knows who you talk to | **Nobody at the centre** | Signal, very little | Meta | Telegram | Apple | Meta | Carrier | Providers |
| A central server that can be shut down, hacked or compelled | **No** | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Your contact must install an app | **No** (a link is enough) | Yes | Yes | Yes | Yes (iPhone) | Yes | No | No |

## Other good choices

Some messengers are left out of the table on purpose: they are good choices too, made with care, and
we gladly recommend them, even if they work differently from Echo (an app to install, an account or an
identifier, sometimes a server to choose or a paid app). Most are European:

- **Element (Matrix)**: an open standard, federated like email (anyone can run a server), end-to-end
  encrypted by default in private conversations. European public services build on it, such as France's
  Tchap and the German armed forces' messenger. Great for teams and communities.
- **Threema** (Switzerland): end-to-end encrypted, no phone number or email needed, a paid app.
- **Olvid** (France): no phone number and no central directory of users; certified by France's
  cybersecurity agency (ANSSI).
- **Wire** (Switzerland and Germany): end-to-end encrypted, made for organisations, built on MLS, the
  same encryption standard as Echo.
- **Session** and **SimpleX Chat**: no phone number and no user identifier to give, designed to reveal
  as little as possible about who talks to whom.

## What you risk elsewhere

- **SMS**: your carrier can read your messages, and they can be intercepted (fake cell towers, SIM
  swapping).
- **Email**: every provider, on your side and your contact's, can read the content.
- **Telegram**: normal chats and **all groups** are not end-to-end encrypted. Telegram can read them,
  and hands phone numbers and IP addresses to authorities on legal request (since 2024).
- **WhatsApp and Messenger**: the content is encrypted, but Meta knows who you talk to, when, how often
  and from where, which is exactly what advertisers and investigators are after. Backups are protected
  only if you turn that on.
- **iMessage**: encrypted, but Apple devices only, and your iCloud backups are end-to-end protected only
  with "Advanced Data Protection".
- **Signal**: excellent encryption, but it requires your phone number and depends on one organisation's
  servers. That organisation is American and runs partly on Amazon Web Services, so US law applies to the
  service and to its host, whatever the encryption; and when AWS went down in October 2025, Signal went
  down with it.

## And Echo's limits, honestly

- Echo is **still in beta**. Neither Echo nor its encryption library has been audited by a third party yet.
- Relays see **your IP address**, except in Tor mode, and when you send; never who you are.
- **Audio and video calls** from a mobile network need **IPv6** on both sides, since Echo uses no relay server. Echo
  tells you when that is what is missing.
- Your contact can always **take a screenshot**, as with any messenger.

All the details: [security.md](security.md), [architecture.md](architecture.md).
