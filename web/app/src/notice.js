// A message from the project to everyone who uses Echo: for what cannot wait (a security problem, an update
// to install now), a few times a year at most. Everyday news goes to the official channel, which people choose.
//
// It is an ordinary event on the relays, so no server of ours is needed. Relays are asked only for the events
// of NOTICE_AUTHOR, so nobody can bury a notice under others; what makes it genuine is the ML-DSA-87 signature
// by Echo's update key (update-sig.js, its own context). Text only: no link is ever made clickable, and the app
// shows it in a card, without a notification. Sent with tools/notice.js.
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { UPDATE_KEY, b64d } from "./update-sig.js";

export const NOTICE_AUTHOR = "418ddcc9764f5413a14d88305512809b742afa5ca37234c0a3be1975dcc57cf6";
export const NOTICE_CONTEXT = new TextEncoder().encode("echo-notice");
export const NOTICE_MAX_DAYS = 30; // as long as relays keep events
const DAY = 86400000, TEXT_MAX = 400;
const clean = (s) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ").trim().slice(0, TEXT_MAX) : "");

// Event -> { at, until, text: { en, fr… } } or null. `text` empty: the project withdrew its last notice.
export function readNotice(evt, now = Date.now(), { author = NOTICE_AUTHOR, key = UPDATE_KEY } = {}) {
  try {
    if (evt?.pubkey !== author || typeof evt.content !== "string" || evt.content.length > 20000) return null;
    const { b, s } = JSON.parse(evt.content);
    if (typeof b !== "string" || typeof s !== "string") return null;
    if (!ml_dsa87.verify(b64d(s), new TextEncoder().encode(b), b64d(key), { context: NOTICE_CONTEXT })) return null;
    const n = JSON.parse(b);
    if (n.v !== 1 || !Number.isFinite(n.at) || !Number.isFinite(n.until) || n.at > now + DAY || n.until <= now || n.until - n.at > NOTICE_MAX_DAYS * DAY) return null;
    const text = {};
    for (const [lang, v] of Object.entries(n.text || {}).slice(0, 20)) if (/^[a-z]{2}$/.test(lang) && clean(v)) text[lang] = clean(v);
    if (Object.keys(text).length && !text.en) return null;
    return { at: n.at, until: n.until, text };
  } catch { return null; }
}
