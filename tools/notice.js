// A message from the project to everyone who uses Echo (web/app/src/notice.js). Rare: what cannot wait.
//   D="deno run --allow-run=security --allow-net --allow-read --config bots/deno.json tools/notice.js"
//   $D author                     the relay identity notices come from (NOTICE_AUTHOR in notice.js)
//   $D check notice.json          shows what people would read; sends nothing
//   $D send notice.json           signs and sends it to the default relays
//   $D withdraw                   replaces the last one by nothing
// notice.json: { "days": 7, "text": { "en": "…", "fr": "…", "de": "…", "nl": "…", "es": "…", "it": "…", "zh": "…" } }
// Signed with Echo's update key (macOS Keychain, echo-update-mldsa); the relay identity is derived from it.
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { UPDATE_KEY, b64d } from "../web/app/src/update-sig.js";
import { NOTICE_AUTHOR, NOTICE_CONTEXT, NOTICE_MAX_DAYS, readNotice } from "../web/app/src/notice.js";
import { Pool, signEvent } from "../web/app/src/nostr.js";
import { DEFAULT_RELAYS } from "../web/app/src/proto.js";

const te = new TextEncoder();
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const LANGS = ["en", "fr", "de", "nl", "es", "it", "zh"];
async function keys() {
  const out = await new Deno.Command("security", { args: ["find-generic-password", "-s", "echo-update-mldsa", "-w"], stdout: "piped", stderr: "piped" }).output();
  if (!out.success) throw new Error("no update key in the Keychain");
  const seed = b64d(new TextDecoder().decode(out.stdout).trim());
  const k = ml_dsa87.keygen(seed);
  if (b64(k.publicKey) !== UPDATE_KEY) throw new Error("the Keychain's key is not UPDATE_KEY");
  return { secretKey: k.secretKey, sk: hex(hkdf(sha256, seed, undefined, te.encode("echo-notice-relay"), 32)) };
}
const [cmd, file] = Deno.args;
if (cmd === "author") { console.log(hex(schnorr.getPublicKey(Uint8Array.from((await keys()).sk.match(/../g), (h) => parseInt(h, 16))))); Deno.exit(0); }
if (!["check", "send", "withdraw"].includes(cmd) || (cmd !== "withdraw" && !file)) { console.error("usage: tools/notice.js author | check <file> | send <file> | withdraw"); Deno.exit(2); }
const src = cmd === "withdraw" ? { days: NOTICE_MAX_DAYS, text: {} } : JSON.parse(await Deno.readTextFile(file));
if (cmd !== "withdraw") {
  const missing = LANGS.filter((l) => !src.text?.[l]?.trim());
  if (missing.length) { console.error(`missing languages: ${missing.join(", ")}`); Deno.exit(1); }
}
if (!(src.days >= 1 && src.days <= NOTICE_MAX_DAYS)) { console.error(`days: 1 to ${NOTICE_MAX_DAYS}`); Deno.exit(1); }
for (const l of LANGS) if (src.text[l]) console.log(`${l}  ${src.text[l]}`);
if (cmd === "check") Deno.exit(0);
const { secretKey, sk } = await keys(), at = Date.now();
const b = JSON.stringify({ v: 1, at, until: at + src.days * 86400000, text: src.text });
const evt = signEvent({ content: JSON.stringify({ b, s: b64(ml_dsa87.sign(te.encode(b), secretKey, { context: NOTICE_CONTEXT })) }), ttl: src.days * 86400, sk });
if (!readNotice(evt)) throw new Error(`the app would not accept it (author ${NOTICE_AUTHOR})`);
const pool = new Pool(DEFAULT_RELAYS, {});
pool.start();
const acks = await pool.publish(evt);
for (const a of acks) console.log(`${a.ok ? "sent   " : "refused"} ${a.relay || a.url || ""} ${a.ok ? "" : a.reason || a.message || ""}`);
pool.close();
Deno.exit(acks.some((a) => a.ok) ? 0 : 1);
