// deno run web/app/dev/test-vcard.js
import { parseVCards } from "../src/vcard.js";
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log("FAIL", what, JSON.stringify(a), "!=", JSON.stringify(b)); Deno.exit(1); } };
eq(parseVCards("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Léa Martin\r\nN:Martin;Léa;;;\r\nTEL;TYPE=CELL:+33 6 12 34 56 78\r\nEMAIL;TYPE=INTERNET:lea@example.org\r\nEND:VCARD\r\n"),
  [{ name: "Léa Martin", tel: "+33612345678", email: "lea@example.org" }], "vCard 3.0");
// Android export: vCard 2.1, quoted-printable UTF-8, folded with "=".
eq(parseVCards("BEGIN:VCARD\nVERSION:2.1\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Dupr=C3=A9;Jos=C3=A9;;;\nFN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Jos=C3=A9 Dupr=\n=C3=A9\nTEL;CELL:06 98 76 54 32\nEND:VCARD\n"),
  [{ name: "José Dupré", tel: "0698765432", email: "" }], "vCard 2.1 quoted-printable");
// vCard 4.0 with tel: URI, folded line, no FN.
eq(parseVCards("BEGIN:VCARD\nVERSION:4.0\nN:Weber;Anna;;;\nTEL;VALUE=uri;TYPE=cell:tel:+49-170-\n 1234567\nEND:VCARD"), [{ name: "Anna Weber", tel: "+491701234567", email: "" }], "vCard 4.0");
// Several cards (a group), junk ignored, bad email dropped.
eq(parseVCards("junk\nBEGIN:VCARD\nFN:A\nTEL:1\nEND:VCARD\nBEGIN:VCARD\nFN:B\nEMAIL:not-an-email\nEND:VCARD\nBEGIN:VCARD\nEND:VCARD").length, 2, "several cards");
eq(parseVCards("BEGIN:VCARD\nitem1.TEL:+1 555 0100\nFN:Sam\nEND:VCARD"), [{ name: "Sam", tel: "+15550100", email: "" }], "grouped property");
console.log("VCARD OK");
