// Linking a computer to the phone (Deno, local relay; the file servers for the encrypted contacts):
//   deno run -A --config bots/deno.json web/app/dev/test-link-book.js
// The phone shows the link code at once (its conversations follow meanwhile); once the code is confirmed
// on the computer, the phone's contacts reach it, end to end encrypted, again when they change (not when
// they did not); unlinked, the computer is told to drop them.
import { Client, decodeLinkOffer } from "../src/proto.js";
const mem = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); }, persist: async () => true, locked: false, mode: "memory" }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return; await sleep(200); } throw new Error("timeout: " + what); };
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
setTimeout(() => { console.log("LINK BOOK FAILED: still running after 4 minutes"); Deno.exit(1); }, 240000);
try {
  const phone = new Client(mem(), {}); await phone.init(); await phone.setName("Gaël");
  const friend = new Client(mem(), {}); await friend.init(); await friend.setName("Ana");
  // A conversation on the phone, so that there is something to send.
  const { fragment } = await phone.createInvite({ label: "Ana", text: "Salut" });
  const { decodeInvite } = await import("../src/proto.js");
  await friend.acceptInvite(decodeInvite(fragment), { reply: "Coucou" });
  await until(() => phone.convs.length === 1, "the phone's conversation");
  const pc = new Client(mem(), {}); await pc.init();
  const books = [];
  pc.onBook = (list, link) => { books.push({ list, from: link.label }); };
  const { fragment: lf } = await pc.startLink("PC");
  const t0 = Date.now();
  const link = await phone.acceptLink(decodeLinkOffer(lf), "Téléphone");
  const ms = Date.now() - t0;
  check(!!link.code && ms < 5000, `the phone has the code at once (${ms} ms), before its conversations are sent`);
  await until(() => pc.links[0]?.status === "active", "the computer's side");
  check(pc.links[0].code === link.code, "same code on both");
  await pc.confirmLink(pc.links[0].id);
  await until(() => !link.sharing && pc.convs.length === 1, "the conversation on the computer", 90000);
  check(true, "the conversations follow");
  const book = [{ name: "Robert Dupont", tels: ["0612345678"], emails: ["robert@example.org"] }];
  await phone.sendBook(book);
  await until(() => books.length === 1, "the contacts on the computer");
  check(books[0].list[0].name === "Robert Dupont" && books[0].from === "Téléphone", "the phone's contacts reach the computer");
  await phone.sendBook(book);
  await sleep(3000);
  check(books.length === 1, "unchanged: not sent again");
  await phone.sendBook([...book, { name: "Zoé", tels: ["0798765432"], emails: [] }]);
  await until(() => books.length === 2, "the changed contacts");
  check(books[1].list.length === 2, "changed: sent again");
  // No network when Echo opens: nothing is shown (nobody sent anything), messages do not wait, and it goes next time.
  const notes = []; const say = phone.onNotice; phone.onNotice = (m) => notes.push(m);
  const upload = phone.uploadFile; let held;
  phone.uploadFile = () => new Promise((_, no) => { held = () => no(new Error("network error")); });
  const more = [...book, { name: "Zoé", tels: ["0798765432"], emails: [] }, { name: "Ali", tels: ["0611111111"], emails: [] }];
  const failing = phone.sendBook(more);
  await until(() => held, "the upload begins");
  const tq = Date.now(); await phone.enqueue(() => 1);
  check(Date.now() - tq < 1000, `other work goes on meanwhile (${Date.now() - tq} ms)`);
  held(); await failing;
  check(notes.length === 0 && books.length === 2, "failed: no alert");
  phone.uploadFile = upload; phone.onNotice = say;
  await phone.sendBook(more);
  await until(() => books.length === 3, "the contacts, next time");
  check(books[2].list.length === 3, "sent the next time");
  await phone.unlink(link.id);
  await until(() => books.length === 4, "told to drop them");
  check(books[3].list === null, "unlinked: the computer is told to drop them");
  console.log("\nLINK BOOK OK");
  Deno.exit(0);
} catch (e) {
  console.log("error:", e.message);
  Deno.exit(1);
}
