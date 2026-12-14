// RFC 8291 encryption against the test vector of the RFC (Appendix A), then a real key pair.
//   deno run web/app/dev/test-webpush.js
import { encryptWebPush, newWebPushKeys, cleanPushTarget } from "../src/push.js";
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const check = (ok, what) => { if (!ok) { console.log("FAILED:", what); Deno.exit(1); } };
const V = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};
const body = await encryptWebPush(dec(V.plaintext), V.uaPublic, V.auth, { asPrivate: V.asPrivate, asPublic: V.asPublic, salt: V.salt });
check(b64u(body.slice(0, 86)) === V.header, "header (salt, rs, sender key) as in RFC 8291");
check(b64u(body.slice(86)) === V.ciphertext, "ciphertext as in RFC 8291");
console.log("RFC 8291 test vector: header and ciphertext identical");
const keys = await newWebPushKeys();
const wake = await encryptWebPush(new TextEncoder().encode("{}"), keys.p256dh, keys.auth);
check(wake.length > 0 && wake.length <= 4096, "a wake-up fits UnifiedPush's 1–4096 bytes");
const t = cleanPushTarget({ e: "https://push.murena.com/upAbCd123?up=1", vp: "B".repeat(87), vk: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43), d: "d".repeat(43) }, k: keys.p256dh, a: keys.auth });
check(t?.k === keys.p256dh && t?.a === keys.auth, "a UnifiedPush target keeps its keys");
check(cleanPushTarget({ ...t, e: "https://evil.example/up" }) === null, "an endpoint on an unlisted server is refused");
console.log(`wake-up: ${wake.length} bytes; target checks OK`);
console.log("WEBPUSH OK");
