// Echo's own signature on Android updates (ML-DSA-87, post-quantum), on top of Android's APK signature
// (RSA or elliptic curves): the app installs an update only if both hold, so forging one needs both
// broken. The key's 32-byte seed lives in the macOS Keychain (item echo-update-mldsa), never in a file.
//   deno run --allow-run=security --config bots/deno.json tools/update-key.js gen         creates the key, prints the public key
//   deno run --allow-run=security --allow-read --allow-write --config bots/deno.json tools/update-key.js sign <android.json>
//   deno run --allow-read --config bots/deno.json tools/update-key.js verify <android.json>
// The public key is UPDATE_KEY in web/app/src/update-sig.js (inside the APK). Keep a copy of the seed
// somewhere safe: without it, no update can be installed by itself (the app falls back to asking).
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { UPDATE_KEY, updateMessage, UPDATE_CONTEXT, b64d } from "../web/app/src/update-sig.js";

const ITEM = "echo-update-mldsa";
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const run = async (args) => {
  const out = await new Deno.Command("security", { args, stdout: "piped", stderr: "piped" }).output();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr).trim() || "security failed");
  return new TextDecoder().decode(out.stdout).trim();
};
const seed = async () => b64d(await run(["find-generic-password", "-s", ITEM, "-w"]));

const [cmd, file] = Deno.args;
if (cmd === "gen") {
  try { await run(["find-generic-password", "-s", ITEM]); console.error(`the Keychain already has ${ITEM}: not replaced`); Deno.exit(1); } catch {}
  const s = crypto.getRandomValues(new Uint8Array(32));
  await run(["add-generic-password", "-a", "echo", "-s", ITEM, "-w", b64(s)]);
  console.log(`seed stored in the Keychain (${ITEM}); public key for web/app/src/update-sig.js:`);
  console.log(b64(ml_dsa87.keygen(s).publicKey));
} else if (cmd === "sign" && file) {
  const j = JSON.parse(await Deno.readTextFile(file));
  const { secretKey, publicKey } = ml_dsa87.keygen(await seed());
  if (b64(publicKey) !== UPDATE_KEY) throw new Error("the Keychain's key is not UPDATE_KEY in web/app/src/update-sig.js");
  j.sig = b64(ml_dsa87.sign(updateMessage(j), secretKey, { context: UPDATE_CONTEXT }));
  if (!ml_dsa87.verify(b64d(j.sig), updateMessage(j), publicKey, { context: UPDATE_CONTEXT })) throw new Error("signature does not verify");
  await Deno.writeTextFile(file, JSON.stringify(j) + "\n");
  console.log(`signed ${file} (ML-DSA-87, ${b64d(j.sig).length} bytes)`);
} else if (cmd === "verify" && file) {
  const j = JSON.parse(await Deno.readTextFile(file));
  const ok = !!j.sig && ml_dsa87.verify(b64d(j.sig), updateMessage(j), b64d(UPDATE_KEY), { context: UPDATE_CONTEXT });
  console.log(ok ? "update signature OK" : "update signature INVALID");
  Deno.exit(ok ? 0 : 1);
} else {
  console.error("usage: update-key.js gen | sign <android.json> | verify <android.json>");
  Deno.exit(2);
}
