// Checks a translation against the English source:
//   deno run --allow-read web/app/dev/i18n-check.js de
// Same keys, same {placeholders}, plural objects with the categories the language needs.
const lang = Deno.args[0];
if (!lang) { console.error("usage: i18n-check.js <lang>"); Deno.exit(2); }
const base = new URL("../src/i18n/", import.meta.url);
const en = (await import(new URL("en.js", base))).default;
const tr = (await import(new URL(`${lang}.js`, base))).default;
const locales = { en: "en", de: "de", nl: "nl", fr: "fr", es: "es", it: "it", zh: "zh-CN" };
const needed = new Set(new Intl.PluralRules(locales[lang] || lang).resolvedOptions().pluralCategories);
const ph = (v) => [...new Set((typeof v === "string" ? v : Object.values(v).join(" ")).match(/\{[a-zA-Z0-9_]+\}/g) || [])].sort().join(",");
const errors = [];
for (const k of Object.keys(en)) {
  if (!(k in tr)) { errors.push(`missing: ${k}`); continue; }
  const a = en[k], b = tr[k];
  if (typeof a !== typeof b) { errors.push(`type differs (string vs plural object): ${k}`); continue; }
  if (typeof b === "object") {
    // "many" (fr, es, it: round millions) falls back to "other": not required.
    for (const c of needed) if (!(c in b) && c !== "other" && c !== "many") errors.push(`plural category "${c}" missing: ${k}`);
    if (!("other" in b)) errors.push(`plural "other" missing: ${k}`);
    for (const c of Object.keys(b)) if (!needed.has(c)) errors.push(`plural category "${c}" not used by ${lang}: ${k}`);
  }
  // Placeholders must be the same set (a plural object may use {n} in only some forms).
  const pa = ph(a).split(",").filter((x) => x && x !== "{n}"), pb = ph(b).split(",").filter((x) => x && x !== "{n}");
  if (pa.join() !== pb.join()) errors.push(`placeholders differ: ${k} (en ${pa.join(" ")} / ${lang} ${pb.join(" ")})`);
  if (typeof b === "string" && !b.trim()) errors.push(`empty: ${k}`);
}
for (const k of Object.keys(tr)) if (!(k in en)) errors.push(`extra key: ${k}`);
console.log(`${lang}: ${Object.keys(en).length} keys in English, ${Object.keys(tr).length} in ${lang}, ${errors.length} problem(s)`);
for (const e of errors) console.log(`  ${e}`);
Deno.exit(errors.length ? 1 : 0);
