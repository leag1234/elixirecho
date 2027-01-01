// CHANGELOG.md and the README's "What's new", from web/app/src/whatsnew.js (what the app shows after an update).
//   deno run --allow-read --allow-write tools/changelog.js           writes them
//   deno run --allow-read tools/changelog.js --check                 exit 1 if they are behind, or a language is missing
import { NEWS } from "../web/app/src/whatsnew.js";
const check = Deno.args.includes("--check");
const LANGS = ["en", "fr", "de", "nl", "es", "it", "zh"];
const problems = [];
NEWS.forEach((n, i) => {
  for (const l of LANGS) if (n.notes[l]?.length !== n.notes.en.length || n.notes[l].some((x) => !x.trim())) problems.push(`entry ${n.id}: ${l} does not match English`);
  if (n.id !== NEWS.length - i || (i && n.date > NEWS[i - 1].date) || !/^\d{4}-\d\d-\d\d$/.test(n.date)) problems.push(`entry ${n.id}: ids and dates must go down by one`);
});
const day = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const entry = (n, level) => `${level} ${day(n.date)}\n\n${n.notes.en.map((x) => `- ${x}`).join("\n")}\n`;
const blocks = { "CHANGELOG.md": NEWS.map((n) => entry(n, "##")).join("\n"), "README.md": `${entry(NEWS[0], "**").replace(/^\*\* (.*)$/m, "**$1**")}\nEarlier changes: [CHANGELOG.md](CHANGELOG.md).\n` };
for (const [file, text] of Object.entries(blocks)) {
  const path = new URL(`../${file}`, import.meta.url);
  const old = await Deno.readTextFile(path);
  const next = old.replace(/(<!-- news -->\n)[\s\S]*?(<!-- \/news -->)/, (_, a, z) => a + text + z);
  if (!old.includes("<!-- news -->")) problems.push(`${file}: no <!-- news --> block`);
  else if (next !== old) { if (check) problems.push(`${file} is behind whatsnew.js: run tools/changelog.js`); else { await Deno.writeTextFile(path, next); console.log(`${file} written`); } }
}
for (const p of problems) console.log(`PROBLEM ${p}`);
console.log(problems.length ? "CHANGELOG FAILED" : "CHANGELOG OK");
Deno.exit(problems.length ? 1 : 0);
